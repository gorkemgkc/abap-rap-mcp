import { XMLValidator } from 'fast-xml-parser';
import { getCurrentContext } from '../server/context.js';
import { DataResponseBudget } from './data-result-context.js';
import { AdtError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import { IAM_DEFINITIONS, type IamDefinitionType, isIamDefinitionName } from './iam-definition-type.js';
import { encodeObjectNameSegment } from './path-safety.js';
import { RequestAttemptBudget } from './request-attempt-budget.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { normalizeDiscoveryPath, parseXml } from './xml-parser.js';

const CLOUD_CATEGORY_SCHEME = 'http://www.sap.com/aps/cloud/iam';
const CORE_IAM_CATEGORY_SCHEME = 'http://www.sap.com/aps/iam';
const MIME = 'application/vnd.sap.adt.blues.v1+xml';
const RESPONSE_LIMIT = 2 * 1024 * 1024;

type Category = { '@_term'?: string; '@_scheme'?: string };
type Template = { '@_rel'?: string; '@_template'?: string };
type DiscoveryCollection = {
  '@_href'?: string;
  category?: Category | Category[];
  templateLinks?: { templateLink?: Template | Template[] };
};
type DiscoveryService = { workspace?: { collection?: DiscoveryCollection[] }[] };
type IamDefinition = {
  '@_type'?: string;
  '@_name'?: string;
  '@_description'?: string;
  packageRef?: { '@_name'?: string };
  content?: {
    appType?: string;
    businessCatalogAppAssignmentID?: string;
    businessCatalogID?: string;
    appID?: string;
    brtID?: string;
    fioriSpaceID?: string;
    scopeDependent?: string | boolean;
    templateCatalogAssignmentID?: string;
    businessRoleTemplateID?: string;
    // SIA5
    fieldName?: string;
    pfcgFieldName?: string;
    isRangeSupported?: string | boolean;
    f4BadiClass?: string;
    rfBadiClass?: string;
    // SIA2
    id?: string;
    aggregationCategory?: string | number;
    publishStatus?: string;
    restrictionFields?: { restrictionField?: unknown };
    authObjectExtensions?: { authObjectExtension?: unknown };
    // SUSO
    objectClassName?: string;
    criticality?: string;
    privileged?: string;
    ownContext?: string;
    authFields?: { authField?: unknown };
    activities?: { activity?: unknown };
    sia2References?: { sia2references?: unknown };
  };
};

function asNodeList(value: unknown): Record<string, unknown>[] {
  if (!value) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null);
}

function boolOrNull(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string' && value !== '') return value.toLowerCase() === 'true';
  return null;
}

export function parseIamResponseXml(body: string, subject: string): Record<string, unknown> {
  if (/<!DOCTYPE|<!ENTITY/i.test(body) || XMLValidator.validate(body) !== true) {
    throw new AdtError(`Invalid XML in ${subject}.`);
  }
  return parseXml(body);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Read the active definition in one object GET. The HTML relation is an alternate view of the same URI. */
export async function readIamDefinition(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: IamDefinitionType,
  name: string,
  requireCatalogMembership = false,
) {
  const { label, operation, family } = IAM_DEFINITIONS[type];
  checkOperation(safety, OperationType.Read, operation);
  if (!isIamDefinitionName(name)) throw new AdtError(`${type} requires an exact ${label} name.`);
  const term = type.toLowerCase();
  const isCoreIam = type === 'SUSO';
  const collectionPath = isCoreIam ? `/sap/bc/adt/aps/iam/${term}` : `/sap/bc/adt/aps/cloud/iam/${term}`;
  const expectedScheme = isCoreIam ? CORE_IAM_CATEGORY_SCHEME : CLOUD_CATEGORY_SCHEME;
  const request = {
    signal: getCurrentContext()?.signal,
    deadline: Date.now() + 15_000,
    attemptBudget: new RequestAttemptBudget(4),
    retryTransientErrors: false,
  };

  // Use the caller's discovery document so absence and a failed discovery request stay distinct.
  const discovery = await http.get(
    '/sap/bc/adt/discovery',
    { Accept: 'application/atomsvc+xml' },
    { ...request, responseBudget: new DataResponseBudget(RESPONSE_LIMIT, `${family}-discovery`, true) },
  );
  const service = parseIamResponseXml(discovery.body, 'ADT discovery').service as DiscoveryService | undefined;
  if (!Array.isArray(service?.workspace)) throw new AdtError(`Could not verify ${type} support from ADT discovery.`);
  const available = service.workspace
    .flatMap((ws) => ws.collection ?? [])
    .filter((collection) => {
      if (normalizeDiscoveryPath(collection['@_href'] ?? '') !== collectionPath) return false;
      const categories = Array.isArray(collection.category) ? collection.category : [collection.category];
      return categories.some((category) => category?.['@_term'] === term && category['@_scheme'] === expectedScheme);
    });
  if (!available.length) throw new AdtError(`${type} is unavailable: SAP does not advertise the ${label} collection.`);
  if (
    requireCatalogMembership &&
    !available.some((collection) => {
      const links = collection.templateLinks?.templateLink;
      return (Array.isArray(links) ? links : [links]).some(
        (link) =>
          link?.['@_rel'] === 'bucapps' && link['@_template'] === '/sap/bc/adt/aps/cloud/iam/sia1/$bucapps{?name}',
      );
    })
  )
    throw new AdtError('SAP does not advertise the catalog membership resource.');

  const response = await http.get(
    `${collectionPath}/${encodeObjectNameSegment(name.toLowerCase())}`,
    { Accept: MIME },
    { ...request, responseBudget: new DataResponseBudget(RESPONSE_LIMIT, `${family}-definition`, true) },
  );
  if (response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== MIME) {
    throw new AdtError(`Unexpected media type for the ${type} definition.`);
  }
  const object = parseIamResponseXml(response.body, `the ${type} definition`)[term] as IamDefinition | undefined;
  const actualType = object?.['@_type'] ?? '';
  const typeMatches = type === 'SUSO' ? actualType === 'SUSO' || actualType === 'SUSO/B' : actualType === type;
  if (!object || !typeMatches || stringOrNull(object['@_name'])?.toUpperCase() !== name.toUpperCase()) {
    throw new AdtError(`${type} definition identity does not match the requested name and type.`);
  }

  if (type === 'SIA7') {
    const assignmentId = stringOrNull(object.content?.businessCatalogAppAssignmentID);
    const catalogId = stringOrNull(object.content?.businessCatalogID);
    const appId = stringOrNull(object.content?.appID);
    if (assignmentId?.toUpperCase() !== name.toUpperCase() || !catalogId || !appId)
      throw new AdtError('SIA7 definition has missing or inconsistent assignment IDs.');
    return {
      type,
      name: object['@_name'],
      package: stringOrNull(object.packageRef?.['@_name']),
      assignmentId,
      catalogId,
      appId,
      definition: response.body,
    };
  }
  if (type === 'SIA9') {
    const assignmentId = stringOrNull(object.content?.templateCatalogAssignmentID);
    const roleTemplateId = stringOrNull(object.content?.businessRoleTemplateID);
    const catalogId = stringOrNull(object.content?.businessCatalogID);
    if (assignmentId?.toUpperCase() !== name.toUpperCase() || !roleTemplateId || !catalogId)
      throw new AdtError('SIA9 definition has missing or inconsistent assignment IDs.');
    return {
      type,
      name: object['@_name'],
      package: stringOrNull(object.packageRef?.['@_name']),
      assignmentId,
      roleTemplateId,
      catalogId,
      definition: response.body,
    };
  }
  if (type === 'SIA8') {
    return {
      type,
      name: object!['@_name'],
      package: stringOrNull(object!.packageRef?.['@_name']),
      brtId: stringOrNull(object!.content?.brtID),
      fioriSpaceId: stringOrNull(object!.content?.fioriSpaceID),
      scopeDependent: boolOrNull(object!.content?.scopeDependent),
      definition: response.body,
    };
  }
  if (type === 'SIA5') {
    return {
      type,
      name: object!['@_name'],
      description: stringOrNull(object!['@_description']),
      package: stringOrNull(object!.packageRef?.['@_name']),
      fieldName: stringOrNull(object!.content?.fieldName),
      authField: stringOrNull(object!.content?.pfcgFieldName),
      isRangeSupported: boolOrNull(object!.content?.isRangeSupported),
      f4BadiClass: stringOrNull(object!.content?.f4BadiClass),
      rfBadiClass: stringOrNull(object!.content?.rfBadiClass),
      definition: response.body,
    };
  }
  if (type === 'SIA2') {
    const restrictionFields = asNodeList(object!.content?.restrictionFields?.restrictionField).map((rf) => ({
      fieldName: stringOrNull(rf.fieldName),
      sortOrder: rf.sortOrder !== undefined ? String(rf.sortOrder) : null,
      text: stringOrNull(rf.text),
    }));
    const authObjects = asNodeList(object!.content?.authObjectExtensions?.authObjectExtension).map((ao) => ({
      authObject: stringOrNull(ao.authObject ?? ao.objectID),
      objectText: stringOrNull(ao.objectText),
    }));
    return {
      type,
      name: object!['@_name'],
      description: stringOrNull(object!['@_description']),
      package: stringOrNull(object!.packageRef?.['@_name']),
      restrictionTypeId: stringOrNull(object!.content?.id),
      aggregationCategory:
        object!.content?.aggregationCategory !== undefined ? String(object!.content.aggregationCategory) : null,
      publishStatus: stringOrNull(object!.content?.publishStatus),
      restrictionFields,
      authObjects,
      definition: response.body,
    };
  }
  if (type === 'SUSO') {
    const authFields = asNodeList(object!.content?.authFields?.authField).map((af) => ({
      name: stringOrNull(af.name),
      description: stringOrNull(af.description),
      activityField: boolOrNull(af.activityField) ?? false,
    }));
    const activities = asNodeList(object!.content?.activities?.activity).map((act) => ({
      code: act.code !== undefined ? String(act.code) : null,
      text: stringOrNull(act.text),
      accessCategory: stringOrNull(act.accessCategory),
    }));
    const restrictionTypes = asNodeList(object!.content?.sia2References?.sia2references).map((ref) => ({
      code: stringOrNull(ref.code),
      text: stringOrNull(ref.text),
    }));
    return {
      type,
      name: object!['@_name'],
      description: stringOrNull(object!['@_description']),
      package: stringOrNull(object!.packageRef?.['@_name']),
      objectClassName: stringOrNull(object!.content?.objectClassName),
      criticality: stringOrNull(object!.content?.criticality),
      privileged: stringOrNull(object!.content?.privileged),
      ownContext: stringOrNull(object!.content?.ownContext),
      authFields,
      activities,
      restrictionTypes,
      definition: response.body,
    };
  }
  // Keep the XML verbatim so nested fields, namespaces, omission and empty containers survive.
  return {
    type,
    name: object['@_name'],
    package: stringOrNull(object.packageRef?.['@_name']),
    ...(type === 'SIA6' && { appType: stringOrNull(object.content?.appType) }),
    definition: response.body,
  };
}
