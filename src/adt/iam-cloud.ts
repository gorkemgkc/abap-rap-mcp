/**
 * S/4HANA Public Cloud & ABAP Cloud IAM and Authorization authoring:
 *   - AUTH (alias AUTH_FIELD): Authorization Field (/sap/bc/adt/aps/iam/auth)
 *   - SUSO (subtype SUSO/B): Authorization Object (/sap/bc/adt/aps/iam/suso)
 *   - SIA5: Restriction Field (/sap/bc/adt/aps/cloud/iam/sia5)
 *   - SIA2: Restriction Type (/sap/bc/adt/aps/cloud/iam/sia2) + Publish Locally
 *   - SIA1: Business Catalog (/sap/bc/adt/aps/cloud/iam/sia1) + Restrictions + Publish Locally
 *   - SIA6: IAM App (/sap/bc/adt/aps/cloud/iam/sia6) + Services + Authorizations + Restrictions + Publish Locally
 *   - SIA7: Business Catalog – IAM App Assignment (/sap/bc/adt/aps/cloud/iam/sia7)
 *   - SIA8: Business Role Template (/sap/bc/adt/aps/cloud/iam/sia8) + Publish Locally
 *   - SIA9: Business Role Template – Business Catalog Assignment (/sap/bc/adt/aps/cloud/iam/sia9)
 */
import { XMLValidator } from 'fast-xml-parser';
import type { AdtClient } from './client.js';
import { postCreate } from './create-request.js';
import { deleteObject, updateObject, withLockedMutation } from './crud.js';
import { AdtError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import type { LocalIamCreateType, PublishableIamType } from './iam-definition-type.js';
import { encodeObjectNameSegment } from './path-safety.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { getSystemInformationUser } from './system-information.js';
import { escapeXmlAttr, parseXml } from './xml-parser.js';

const BLUES_V1 = 'application/vnd.sap.adt.blues.v1+xml';
const COMMON_AUTH_NS = 'http://www.sap.com/aps/common/authorization';

const READ_ACTIVITY_CODES = new Set(['03', '08', '09', '27', '28', '29', '33', '71']);

export interface IamServiceInput {
  serviceType?: string;
  serviceName: string;
}

export interface SusoAuthFieldInput {
  name: string;
  activityField?: boolean;
  searchHelp?: string;
}

export interface SusoActivityInput {
  code: string;
  accessCategory?: 'R' | 'W' | 'F';
}

export interface Sia2RestrictionFieldInput {
  fieldName: string;
  sortOrder?: string;
}

export interface IamRestrictionAssignmentInput {
  id: string;
  readAccess: boolean;
  writeAccess: boolean;
  f4Access: boolean;
}

export interface Sia6AuthFieldValueInput {
  field: string;
  ranges: Array<{ low: string; high?: string }>;
}

export interface Sia6AuthorizationInput {
  authObject: string;
  status?: string;
  fields: Sia6AuthFieldValueInput[];
}

export interface CloudIamDefinition {
  description?: string;
  // SIA6
  appType?: 'EXT' | 'MBC';
  ui5AppId?: string;
  serviceBinding?: string;
  services?: IamServiceInput[];
  authorizations?: Sia6AuthorizationInput[];
  // SIA1 & SIA6
  restrictions?: IamRestrictionAssignmentInput[];
  // SIA7 & SIA9
  catalogId?: string;
  appId?: string;
  roleTemplateId?: string;
  // SIA8
  fioriSpaceId?: string;
  scopeDependent?: boolean;
  // AUTH (Authorization Field)
  dataElement?: string;
  checkTable?: string;
  searchHelp?: string;
  // SUSO (Authorization Object)
  objectClassName?: string;
  criticality?: string;
  privileged?: string;
  ownContext?: string;
  authFields?: SusoAuthFieldInput[];
  activities?: SusoActivityInput[];
  // SIA5 (Restriction Field)
  authField?: string;
  isRangeSupported?: boolean;
  f4BadiClass?: string;
  rfBadiClass?: string;
  // SIA2 (Restriction Type)
  aggregationCategory?: string;
  restrictionFields?: Sia2RestrictionFieldInput[];
  authObjects?: string[];
  // Common
  xml?: string;
  publish?: boolean;
}

export function iamCollectionPath(type: LocalIamCreateType): string {
  const term = type.toLowerCase();
  return type === 'AUTH' || type === 'SUSO' ? `/sap/bc/adt/aps/iam/${term}` : `/sap/bc/adt/aps/cloud/iam/${term}`;
}

export function iamObjectUrl(type: LocalIamCreateType, name: string): string {
  return `${iamCollectionPath(type)}/${encodeObjectNameSegment(name.toLowerCase())}`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function inferActivityAccessCategory(code: string): 'R' | 'W' | 'F' {
  const upper = code.toUpperCase();
  if (upper === 'F4') return 'F';
  if (READ_ACTIVITY_CODES.has(upper)) return 'R';
  return 'W';
}

export function parseCloudIamSource(type: LocalIamCreateType, source: string): CloudIamDefinition {
  if (!source.trim()) return {};
  if (source.trimStart().startsWith('<')) {
    if (/<!DOCTYPE|<!ENTITY/i.test(source) || XMLValidator.validate(source) !== true) {
      throw new AdtError(`Invalid XML provided in ${type} source.`);
    }
    return { xml: source };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new AdtError(`${type} source must be a JSON object (or valid IAM XML).`);
  }
  const obj = record(raw);
  if (obj !== raw) throw new AdtError(`${type} source must be a JSON object.`);

  const def: CloudIamDefinition = {};
  if (typeof obj.description === 'string') def.description = obj.description;
  if (obj.appType === 'EXT' || obj.appType === 'MBC') def.appType = obj.appType;
  if (typeof obj.ui5AppId === 'string') def.ui5AppId = obj.ui5AppId.trim();
  if (typeof obj.serviceBinding === 'string') def.serviceBinding = obj.serviceBinding.trim().toUpperCase();

  const rawCatalog = obj.catalogId ?? obj.businessCatalogId ?? obj.businessCatalogID;
  if (typeof rawCatalog === 'string' && rawCatalog.trim()) def.catalogId = rawCatalog.trim().toUpperCase();

  const rawApp = obj.appId ?? obj.appID;
  if (typeof rawApp === 'string' && rawApp.trim()) def.appId = rawApp.trim().toUpperCase();

  const rawRoleTemplate =
    obj.roleTemplateId ??
    obj.businessRoleTemplateId ??
    obj.businessRoleTemplateID ??
    obj.businessRoleTemplate ??
    obj.brtId;
  if (typeof rawRoleTemplate === 'string' && rawRoleTemplate.trim()) {
    def.roleTemplateId = rawRoleTemplate.trim().toUpperCase();
  }

  const rawSpace = obj.fioriSpaceId ?? obj.fioriSpaceID ?? obj.spaceId ?? obj.launchpadSpaceTemplate;
  if (typeof rawSpace === 'string') def.fioriSpaceId = rawSpace.trim().toUpperCase();
  if (typeof obj.scopeDependent === 'boolean') def.scopeDependent = obj.scopeDependent;

  // AUTH fields
  const rawDataElement = obj.dataElement ?? obj.rollName ?? obj.roleName ?? obj.typeName;
  if (typeof rawDataElement === 'string' && rawDataElement.trim()) {
    def.dataElement = rawDataElement.trim().toUpperCase();
  }
  if (typeof obj.checkTable === 'string') def.checkTable = obj.checkTable.trim().toUpperCase();
  const rawSearchHelp = obj.searchHelp ?? obj.colSearchHelpName;
  if (typeof rawSearchHelp === 'string') def.searchHelp = rawSearchHelp.trim().toUpperCase();

  // SUSO fields
  const rawObjectClass = obj.objectClass ?? obj.objectClassName;
  if (typeof rawObjectClass === 'string' && rawObjectClass.trim()) {
    def.objectClassName = rawObjectClass.trim().toUpperCase();
  }
  if (typeof obj.criticality === 'string' && obj.criticality.trim()) def.criticality = obj.criticality.trim().toUpperCase();
  if (typeof obj.privileged === 'string' && obj.privileged.trim()) def.privileged = obj.privileged.trim().toUpperCase();
  if (typeof obj.ownContext === 'string' && obj.ownContext.trim()) def.ownContext = obj.ownContext.trim().toUpperCase();

  if (type === 'SUSO') {
    const rawFields = obj.authFields ?? obj.fields;
    if (Array.isArray(rawFields)) {
      def.authFields = rawFields.map((entry) => {
        if (typeof entry === 'string' && entry.trim()) {
          const fieldName = entry.trim().toUpperCase();
          return { name: fieldName, activityField: fieldName === 'ACTVT' };
        }
        const rec = record(entry);
        const fieldName = String(rec.name ?? rec.fieldName ?? '').trim().toUpperCase();
        if (!fieldName) throw new AdtError('Each SUSO field entry requires "name" (or a string field name).');
        return {
          name: fieldName,
          activityField: typeof rec.activityField === 'boolean' ? rec.activityField : fieldName === 'ACTVT',
          searchHelp: typeof rec.searchHelp === 'string' ? rec.searchHelp.trim().toUpperCase() : undefined,
        };
      });
    }
    if (Array.isArray(obj.activities)) {
      def.activities = obj.activities.map((entry) => {
        if (typeof entry === 'string' || typeof entry === 'number') {
          const code = String(entry).trim().toUpperCase();
          if (!code) throw new AdtError('SUSO activity code cannot be empty.');
          return { code, accessCategory: inferActivityAccessCategory(code) };
        }
        const rec = record(entry);
        const code = String(rec.code ?? '').trim().toUpperCase();
        if (!code) throw new AdtError('Each SUSO activity entry requires "code".');
        const cat = String(rec.accessCategory ?? '').trim().toUpperCase();
        const accessCategory =
          cat === 'R' || cat === 'W' || cat === 'F' ? cat : inferActivityAccessCategory(code);
        return { code, accessCategory };
      });
    }
  }

  // SIA5 fields
  const rawAuthField = obj.authField ?? obj.pfcgFieldName ?? obj.authorizationField ?? obj.fieldName;
  if (typeof rawAuthField === 'string' && rawAuthField.trim()) {
    def.authField = rawAuthField.trim().toUpperCase();
  }
  const rawRange = obj.isRangeSupported ?? obj.rangeSupported;
  if (typeof rawRange === 'boolean') def.isRangeSupported = rawRange;
  if (typeof obj.f4BadiClass === 'string') def.f4BadiClass = obj.f4BadiClass.trim().toUpperCase();
  if (typeof obj.rfBadiClass === 'string') def.rfBadiClass = obj.rfBadiClass.trim().toUpperCase();

  // SIA2 fields
  if (obj.aggregationCategory !== undefined) {
    def.aggregationCategory = String(obj.aggregationCategory).trim() || '1';
  }
  if (type === 'SIA2') {
    const rawRestrFields = obj.restrictionFields ?? obj.fields;
    if (Array.isArray(rawRestrFields)) {
      def.restrictionFields = rawRestrFields.map((entry, idx) => {
        const defaultSort = String(idx).padStart(2, '0');
        if (typeof entry === 'string' && entry.trim()) {
          return { fieldName: entry.trim().toUpperCase(), sortOrder: defaultSort };
        }
        const rec = record(entry);
        const fieldName = String(rec.fieldName ?? rec.name ?? '').trim().toUpperCase();
        if (!fieldName) throw new AdtError('Each SIA2 restrictionFields entry requires "fieldName".');
        const sortOrder =
          rec.sortOrder !== undefined && String(rec.sortOrder).trim()
            ? String(rec.sortOrder).trim().padStart(2, '0')
            : defaultSort;
        return { fieldName, sortOrder };
      });
    }
    const rawAuthObjs = obj.authObjects ?? obj.authorizationObjects ?? obj.authObjectExtensions;
    if (Array.isArray(rawAuthObjs)) {
      def.authObjects = rawAuthObjs.map((entry) => {
        if (typeof entry === 'string' && entry.trim()) return entry.trim().toUpperCase();
        const rec = record(entry);
        const name = String(rec.authObject ?? rec.objectID ?? rec.name ?? '').trim().toUpperCase();
        if (!name) throw new AdtError('Each SIA2 authObjects entry requires an authorization object name.');
        return name;
      });
    }
  }

  // SIA1 & SIA6 restriction type assignments
  const rawRestrictions = obj.restrictions ?? obj.restrictionTypes;
  if (Array.isArray(rawRestrictions)) {
    def.restrictions = rawRestrictions.map((entry) => {
      if (typeof entry === 'string' && entry.trim()) {
        return { id: entry.trim().toUpperCase(), readAccess: true, writeAccess: true, f4Access: false };
      }
      const rec = record(entry);
      const id = String(rec.id ?? rec.restrictionTypeId ?? rec.name ?? '').trim().toUpperCase();
      if (!id) throw new AdtError('Each restriction entry requires "id" (SIA2 Restriction Type ID).');
      return {
        id,
        readAccess: typeof rec.readAccess === 'boolean' ? rec.readAccess : true,
        writeAccess: typeof rec.writeAccess === 'boolean' ? rec.writeAccess : true,
        f4Access: typeof rec.f4Access === 'boolean' ? rec.f4Access : false,
      };
    });
  }

  // SIA6 authorization object assignments
  if (Array.isArray(obj.authorizations)) {
    def.authorizations = obj.authorizations.map((entry) => {
      const rec = record(entry);
      const authObject = String(rec.authObject ?? rec.name ?? '').trim().toUpperCase();
      if (!authObject) throw new AdtError('Each SIA6 authorization entry requires "authObject".');
      const status = typeof rec.status === 'string' && rec.status.trim() ? rec.status.trim().toUpperCase() : 'U';
      const fields: Sia6AuthFieldValueInput[] = [];
      if (Array.isArray(rec.activities) && rec.activities.length > 0) {
        fields.push({
          field: 'ACTVT',
          ranges: rec.activities.map((a) => ({ low: String(a).trim().toUpperCase() })),
        });
      }
      if (Array.isArray(rec.fields)) {
        for (const f of rec.fields) {
          const fRec = record(f);
          const field = String(fRec.field ?? fRec.name ?? '').trim().toUpperCase();
          if (!field) throw new AdtError(`Authorization "${authObject}" field entry requires "field".`);
          const ranges: Array<{ low: string; high?: string }> = [];
          if (Array.isArray(fRec.ranges)) {
            for (const r of fRec.ranges) {
              const rRec = record(r);
              ranges.push({
                low: String(rRec.low ?? rRec.lowValue ?? ''),
                high: rRec.high !== undefined || rRec.highValue !== undefined ? String(rRec.high ?? rRec.highValue ?? '') : undefined,
              });
            }
          } else if (Array.isArray(fRec.values)) {
            for (const v of fRec.values) {
              ranges.push({ low: String(v) });
            }
          } else if (fRec.value !== undefined) {
            ranges.push({ low: String(fRec.value) });
          } else {
            ranges.push({ low: '' });
          }
          fields.push({ field, ranges });
        }
      }
      return { authObject, status, fields };
    });
  }

  if (typeof obj.xml === 'string') {
    if (/<!DOCTYPE|<!ENTITY/i.test(obj.xml) || XMLValidator.validate(obj.xml) !== true) {
      throw new AdtError(`Invalid XML in ${type} source.xml.`);
    }
    def.xml = obj.xml;
  }
  if (typeof obj.publish === 'boolean') def.publish = obj.publish;
  if (Array.isArray(obj.services)) {
    def.services = obj.services.map((s) => {
      const item = record(s);
      if (typeof item.serviceName !== 'string' || !item.serviceName.trim()) {
        throw new AdtError('Each entry in "services" requires "serviceName".');
      }
      return {
        serviceType: typeof item.serviceType === 'string' ? item.serviceType.trim() : 'ODATA_V4',
        serviceName: item.serviceName.trim(),
      };
    });
  }
  return def;
}

function replaceOrInsertIamTag(xml: string, prefix: string, tag: string, innerXml: string, attrs = ''): string {
  const qName = `${prefix}:${tag}`;
  const attrSuffix = attrs ? ` ${attrs}` : '';
  const re = new RegExp(`<${qName}(?:\\s[^>]*)?\\/>|<${qName}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${qName}>`);
  const replacement = innerXml === '' ? `<${qName}${attrSuffix}/>` : `<${qName}${attrSuffix}>${innerXml}</${qName}>`;
  if (re.test(xml)) return xml.replace(re, () => replacement);
  const contentCloseMatch = /<\/[a-z0-9]+:content>/i.exec(xml);
  if (!contentCloseMatch || contentCloseMatch.index === undefined) {
    throw new AdtError(`Could not locate </*:content> in SAP IAM XML for ${qName}.`);
  }
  return `${xml.slice(0, contentCloseMatch.index)}${replacement}${xml.slice(contentCloseMatch.index)}`;
}

function buildSusoFieldsXml(fields: SusoAuthFieldInput[]): string {
  return fields
    .map(
      (f) =>
        `<suso:authField>` +
        `<suso:name>${escapeXmlAttr(f.name)}</suso:name>` +
        `<suso:activityField>${f.activityField ? 'true' : 'false'}</suso:activityField>` +
        (f.searchHelp ? `<suso:searchHelp>${escapeXmlAttr(f.searchHelp)}</suso:searchHelp>` : '<suso:searchHelp/>') +
        `<suso:disable>false</suso:disable>` +
        `</suso:authField>`,
    )
    .join('');
}

function buildSusoActivitiesXml(activities: SusoActivityInput[]): string {
  return activities
    .map(
      (a) =>
        `<suso:activity>` +
        `<suso:code>${escapeXmlAttr(a.code)}</suso:code>` +
        `<suso:accessCategory>${escapeXmlAttr(a.accessCategory ?? inferActivityAccessCategory(a.code))}</suso:accessCategory>` +
        `</suso:activity>`,
    )
    .join('');
}

function buildSia2RestrictionFieldsXml(fields: Sia2RestrictionFieldInput[]): string {
  return fields
    .map(
      (f, idx) =>
        `<sia2:restrictionField>` +
        `<sia2:fieldName>${escapeXmlAttr(f.fieldName)}</sia2:fieldName>` +
        `<sia2:pfcgFieldName/>` +
        `<sia2:sortOrder>${escapeXmlAttr(f.sortOrder ?? String(idx).padStart(2, '0'))}</sia2:sortOrder>` +
        `<sia2:isSelected>false</sia2:isSelected>` +
        `</sia2:restrictionField>`,
    )
    .join('');
}

function buildSia2AuthObjectExtensionsXml(authObjects: string[]): string {
  return authObjects
    .map(
      (obj) =>
        `<sia2:authObjectExtension>` +
        `<sia2:objectID>${escapeXmlAttr(obj)}</sia2:objectID>` +
        `<sia2:authObject>${escapeXmlAttr(obj)}</sia2:authObject>` +
        `</sia2:authObjectExtension>`,
    )
    .join('');
}

function buildCommonRestrictionsInnerXml(restrictions: IamRestrictionAssignmentInput[]): string {
  return restrictions
    .map(
      (r) =>
        `<commonAuthorization:restriction>` +
        `<commonAuthorization:id>${escapeXmlAttr(r.id)}</commonAuthorization:id>` +
        `<commonAuthorization:writeAccess>${r.writeAccess ? 'true' : 'false'}</commonAuthorization:writeAccess>` +
        `<commonAuthorization:readAccess>${r.readAccess ? 'true' : 'false'}</commonAuthorization:readAccess>` +
        `<commonAuthorization:f4Access>${r.f4Access ? 'true' : 'false'}</commonAuthorization:f4Access>` +
        `</commonAuthorization:restriction>`,
    )
    .join('');
}

function buildSia6AuthsInnerXml(authorizations: Sia6AuthorizationInput[]): string {
  return authorizations
    .map((auth, idx) => {
      const instId = String(idx + 1).padStart(4, '0');
      const status = escapeXmlAttr(auth.status ?? 'U');
      const valuesXml = auth.fields
        .map((f) => {
          const isActvt = f.field === 'ACTVT' ? 'true' : 'false';
          const fvs = (f.ranges.length > 0 ? f.ranges : [{ low: '' }])
            .map(
              (r) =>
                `<commonAuthorization:fieldValue>` +
                (r.low ? `<commonAuthorization:lowValue>${escapeXmlAttr(r.low)}</commonAuthorization:lowValue>` : '<commonAuthorization:lowValue/>') +
                (r.high ? `<commonAuthorization:highValue>${escapeXmlAttr(r.high)}</commonAuthorization:highValue>` : '<commonAuthorization:highValue/>') +
                `</commonAuthorization:fieldValue>`,
            )
            .join('');
          return (
            `<commonAuthorization:value>` +
            `<commonAuthorization:field>${escapeXmlAttr(f.field)}</commonAuthorization:field>` +
            `<commonAuthorization:status>${status}</commonAuthorization:status>` +
            `<commonAuthorization:isActvt>${isActvt}</commonAuthorization:isActvt>` +
            `<commonAuthorization:fieldValues>${fvs}</commonAuthorization:fieldValues>` +
            `</commonAuthorization:value>`
          );
        })
        .join('');
      return (
        `<commonAuthorization:auth>` +
        `<commonAuthorization:authObject>${escapeXmlAttr(auth.authObject)}</commonAuthorization:authObject>` +
        `<commonAuthorization:status>${status}</commonAuthorization:status>` +
        `<commonAuthorization:authItems>` +
        `<commonAuthorization:authItem>` +
        `<commonAuthorization:authObjectInstID>${instId}</commonAuthorization:authObjectInstID>` +
        `<commonAuthorization:authObject>${escapeXmlAttr(auth.authObject)}</commonAuthorization:authObject>` +
        `<commonAuthorization:status>${status}</commonAuthorization:status>` +
        `<commonAuthorization:inactive>false</commonAuthorization:inactive>` +
        `<commonAuthorization:values>${valuesXml}</commonAuthorization:values>` +
        `</commonAuthorization:authItem>` +
        `</commonAuthorization:authItems>` +
        `</commonAuthorization:auth>`
      );
    })
    .join('');
}

async function resolveServiceBindingFragment(
  http: AdtHttpClient,
  safety: SafetyConfig,
  serviceBindingName: string,
): Promise<string> {
  checkOperation(safety, OperationType.Read, 'ReadIamServiceDetail');
  try {
    const resp = await http.get(
      `/sap/bc/adt/aps/cloud/iam/sia6/service/detail?serviceBindingName=${encodeURIComponent(serviceBindingName)}`,
      { Accept: 'application/xml, */*' },
    );
    const match = /<sia6:service\b[\s\S]*?<\/sia6:service>/.exec(resp.body);
    if (match) return match[0];
  } catch {
    // Fallback to standard service element below if endpoint differs
  }
  return `<sia6:service><sia6:serviceName>${escapeXmlAttr(serviceBindingName)}</sia6:serviceName><sia6:serviceType>ODATA_V4</sia6:serviceType></sia6:service>`;
}

export async function createCloudIamObject(
  client: AdtClient,
  type: LocalIamCreateType,
  name: string,
  pkg: string,
  description: string,
  def: CloudIamDefinition,
  transport?: string,
): Promise<void> {
  checkOperation(client.safety, OperationType.Create, `Create${type}`);
  const term = type.toLowerCase();
  const collection = iamCollectionPath(type);
  const user = (await getSystemInformationUser(client.http, client.safety)) || '';
  const language = escapeXmlAttr(client.http.language ?? 'EN');
  const upperName = name.toUpperCase();
  const adtTypeAttr = type === 'SUSO' ? 'SUSO/B' : type;

  let content: string;
  if (type === 'SIA7') {
    if (!def.catalogId || !def.appId) {
      throw new AdtError('Creating SIA7 requires `source` with `{"catalogId": "Z...", "appId": "Z..."}`.');
    }
    content =
      `<sia7:businessCatalogAppAssignmentID>${escapeXmlAttr(upperName)}</sia7:businessCatalogAppAssignmentID>` +
      `<sia7:businessCatalogID>${escapeXmlAttr(def.catalogId)}</sia7:businessCatalogID>` +
      `<sia7:appID>${escapeXmlAttr(def.appId)}</sia7:appID>`;
  } else if (type === 'SIA9') {
    if (!def.roleTemplateId || !def.catalogId) {
      throw new AdtError(
        'Creating SIA9 requires `source` with `{"roleTemplateId": "Z_BR_...", "catalogId": "Z_BC_..."}`.',
      );
    }
    content =
      `<sia9:templateCatalogAssignmentID>${escapeXmlAttr(upperName)}</sia9:templateCatalogAssignmentID>` +
      `<sia9:businessRoleTemplateID>${escapeXmlAttr(def.roleTemplateId)}</sia9:businessRoleTemplateID>` +
      `<sia9:businessCatalogID>${escapeXmlAttr(def.catalogId)}</sia9:businessCatalogID>`;
  } else if (type === 'SIA8') {
    const scopeDep = def.scopeDependent === true ? 'true' : 'false';
    const spaceXml = def.fioriSpaceId
      ? `<sia8:fioriSpaceID>${escapeXmlAttr(def.fioriSpaceId)}</sia8:fioriSpaceID>`
      : '<sia8:fioriSpaceID/>';
    content =
      `<sia8:brtID>${escapeXmlAttr(upperName)}</sia8:brtID>` +
      `<sia8:scopeDependent>${scopeDep}</sia8:scopeDependent>` +
      spaceXml;
  } else if (type === 'AUTH') {
    if (!def.dataElement) {
      throw new AdtError('Creating AUTH requires `source` with `{"dataElement": "ZDE_..."}` (or `rollName`).');
    }
    const checkTblXml = def.checkTable ? `<auth:checkTable>${escapeXmlAttr(def.checkTable)}</auth:checkTable>` : '<auth:checkTable/>';
    const shXml = def.searchHelp
      ? `<auth:col_searchhelp>true</auth:col_searchhelp><auth:col_searchhelp_name>${escapeXmlAttr(def.searchHelp)}</auth:col_searchhelp_name>`
      : '<auth:col_searchhelp>false</auth:col_searchhelp><auth:col_searchhelp_name/>';
    content =
      `<auth:fieldName>${escapeXmlAttr(upperName)}</auth:fieldName>` +
      `<auth:rollName>${escapeXmlAttr(def.dataElement)}</auth:rollName>` +
      checkTblXml +
      `<auth:search>false</auth:search>` +
      `<auth:objexit>false</auth:objexit>` +
      shXml;
  } else if (type === 'SUSO') {
    const objClass = def.objectClassName ?? 'CPAE';
    const crit = def.criticality ?? 'N';
    const priv = def.privileged ?? 'A';
    const ownCtx = def.ownContext ?? 'A';
    const fieldsXml =
      def.authFields && def.authFields.length > 0
        ? `<suso:authFields>${buildSusoFieldsXml(def.authFields)}</suso:authFields>`
        : '<suso:authFields/>';
    const actsXml =
      def.activities && def.activities.length > 0
        ? `<suso:activities>${buildSusoActivitiesXml(def.activities)}</suso:activities>`
        : '<suso:activities/>';
    content =
      `<suso:objectClassName>${escapeXmlAttr(objClass)}</suso:objectClassName>` +
      `<suso:criticality>${escapeXmlAttr(crit)}</suso:criticality>` +
      `<suso:privileged>${escapeXmlAttr(priv)}</suso:privileged>` +
      `<suso:ownContext>${escapeXmlAttr(ownCtx)}</suso:ownContext>` +
      fieldsXml +
      actsXml;
  } else if (type === 'SIA5') {
    const pfcgField = def.authField ?? (upperName.length <= 10 ? upperName : '');
    if (!pfcgField) {
      throw new AdtError('Creating SIA5 requires `source` with `{"authField": "Z_AUTH_FLD"}` (1–10 char AUTH field name).');
    }
    const rangeFlag = def.isRangeSupported === true ? 'true' : 'false';
    const f4Xml = def.f4BadiClass ? `<sia5:f4BadiClass>${escapeXmlAttr(def.f4BadiClass)}</sia5:f4BadiClass>` : '<sia5:f4BadiClass/>';
    const rfXml = def.rfBadiClass ? `<sia5:rfBadiClass>${escapeXmlAttr(def.rfBadiClass)}</sia5:rfBadiClass>` : '<sia5:rfBadiClass/>';
    content =
      `<sia5:fieldName>${escapeXmlAttr(upperName)}</sia5:fieldName>` +
      `<sia5:pfcgFieldName>${escapeXmlAttr(pfcgField)}</sia5:pfcgFieldName>` +
      `<sia5:isRangeSupported>${rangeFlag}</sia5:isRangeSupported>` +
      f4Xml +
      rfXml;
  } else if (type === 'SIA2') {
    const aggCat = def.aggregationCategory ?? '1';
    const rfXml =
      def.restrictionFields && def.restrictionFields.length > 0
        ? `<sia2:restrictionFields>${buildSia2RestrictionFieldsXml(def.restrictionFields)}</sia2:restrictionFields>`
        : '<sia2:restrictionFields/>';
    const aoXml =
      def.authObjects && def.authObjects.length > 0
        ? `<sia2:authObjectExtensions>${buildSia2AuthObjectExtensionsXml(def.authObjects)}</sia2:authObjectExtensions>`
        : '<sia2:authObjectExtensions/>';
    content =
      `<sia2:id>${escapeXmlAttr(upperName)}</sia2:id>` +
      `<sia2:aggregationCategory>${escapeXmlAttr(aggCat)}</sia2:aggregationCategory>` +
      `<sia2:createFields>false</sia2:createFields>` +
      rfXml +
      aoXml;
  } else if (type === 'SIA1') {
    content = `<sia1:businessCatalogID>${escapeXmlAttr(upperName)}</sia1:businessCatalogID>`;
  } else {
    const appType = def.appType ?? 'EXT';
    content = `<sia6:appID>${escapeXmlAttr(upperName)}</sia6:appID><sia6:appType>${appType}</sia6:appType>`;
  }

  const respAttr = user ? ` adtcore:responsible="${escapeXmlAttr(user)}"` : '';
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<${term}:${term} xmlns:${term}="http://www.sap.com/iam/${term}" xmlns:adtcore="http://www.sap.com/adt/core"
  adtcore:type="${adtTypeAttr}" adtcore:name="${escapeXmlAttr(upperName)}" adtcore:masterLanguage="${language}" adtcore:language="${language}"${respAttr}
  adtcore:description="${escapeXmlAttr(description || upperName)}">
  <adtcore:packageRef adtcore:name="${escapeXmlAttr(pkg.toUpperCase())}"/>
  <${term}:content>${content}</${term}:content>
</${term}:${term}>`;

  const queryParts = [`_package=${encodeURIComponent(pkg.toUpperCase())}`];
  if (transport) queryParts.push(`corrNr=${encodeURIComponent(transport)}`);
  await postCreate(client.http, `${collection}?${queryParts.join('&')}`, body, BLUES_V1, { Accept: BLUES_V1 });
}

export function needsCloudIamFollowUpUpdate(type: LocalIamCreateType, def: CloudIamDefinition): boolean {
  if (type === 'SIA7' || type === 'SIA9') return false;
  if (def.xml) return true;
  switch (type) {
    case 'SIA8':
      return def.fioriSpaceId !== undefined || def.scopeDependent !== undefined;
    case 'AUTH':
      return def.checkTable !== undefined || def.searchHelp !== undefined;
    case 'SUSO':
      return Boolean(
        def.objectClassName ||
          def.criticality ||
          def.privileged ||
          def.ownContext ||
          (def.authFields && def.authFields.length > 0) ||
          (def.activities && def.activities.length > 0),
      );
    case 'SIA5':
      return Boolean(
        def.authField !== undefined ||
          def.isRangeSupported !== undefined ||
          def.f4BadiClass !== undefined ||
          def.rfBadiClass !== undefined,
      );
    case 'SIA2':
      return Boolean(
        def.aggregationCategory !== undefined ||
          (def.restrictionFields && def.restrictionFields.length > 0) ||
          (def.authObjects && def.authObjects.length > 0),
      );
    case 'SIA1':
      return Boolean(def.restrictions !== undefined || def.scopeDependent !== undefined);
    case 'SIA6':
      return Boolean(
        def.ui5AppId !== undefined ||
          def.serviceBinding ||
          (def.services && def.services.length > 0) ||
          def.restrictions !== undefined ||
          def.authorizations !== undefined,
      );
    default:
      return false;
  }
}

export function hasCloudIamUpdateChanges(type: LocalIamCreateType, def: CloudIamDefinition): boolean {
  if (def.description !== undefined) return true;
  if (type === 'AUTH' && def.dataElement !== undefined) return true;
  return needsCloudIamFollowUpUpdate(type, def);
}

export async function updateCloudIamObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: LocalIamCreateType,
  name: string,
  def: CloudIamDefinition,
  transport?: string,
): Promise<void> {
  if (type === 'SIA7' || type === 'SIA9') {
    throw new AdtError(`${type} assignments cannot be updated in place; delete and recreate instead.`);
  }
  checkOperation(safety, OperationType.Update, `Update${type}`);
  const term = type.toLowerCase();
  const url = iamObjectUrl(type, name);

  let serviceFragment = '';
  if (type === 'SIA6' && def.serviceBinding) {
    serviceFragment = await resolveServiceBindingFragment(http, safety, def.serviceBinding);
  }

  await withLockedMutation(http, safety, url, async (session, lock) => {
    let body: string;
    if (def.xml) {
      const root = record(parseXml(def.xml)[term]);
      if (String(root['@_name'] ?? '').toUpperCase() !== name.toUpperCase()) {
        throw new AdtError(`Provided XML belongs to "${String(root['@_name'] ?? '')}", not ${name.toUpperCase()}.`);
      }
      body = def.xml;
    } else {
      const fresh = await session.get(url, { Accept: BLUES_V1 });
      body = fresh.body;
      if (def.description !== undefined) {
        body = body.replace(/adtcore:description="[^"]*"/, `adtcore:description="${escapeXmlAttr(def.description)}"`);
      }
      if (type === 'AUTH') {
        if (def.dataElement !== undefined) {
          body = replaceOrInsertIamTag(body, 'auth', 'rollName', escapeXmlAttr(def.dataElement));
        }
        if (def.checkTable !== undefined) {
          body = replaceOrInsertIamTag(body, 'auth', 'checkTable', escapeXmlAttr(def.checkTable));
        }
        if (def.searchHelp !== undefined) {
          body = replaceOrInsertIamTag(body, 'auth', 'col_searchhelp', def.searchHelp ? 'true' : 'false');
          body = replaceOrInsertIamTag(body, 'auth', 'col_searchhelp_name', escapeXmlAttr(def.searchHelp));
        }
      }
      if (type === 'SUSO') {
        if (def.objectClassName !== undefined) {
          body = replaceOrInsertIamTag(body, 'suso', 'objectClassName', escapeXmlAttr(def.objectClassName));
        }
        if (def.criticality !== undefined) {
          body = replaceOrInsertIamTag(body, 'suso', 'criticality', escapeXmlAttr(def.criticality));
        }
        if (def.privileged !== undefined) {
          body = replaceOrInsertIamTag(body, 'suso', 'privileged', escapeXmlAttr(def.privileged));
        }
        if (def.ownContext !== undefined) {
          body = replaceOrInsertIamTag(body, 'suso', 'ownContext', escapeXmlAttr(def.ownContext));
        }
        if (def.authFields !== undefined) {
          body = replaceOrInsertIamTag(body, 'suso', 'authFields', buildSusoFieldsXml(def.authFields));
        }
        if (def.activities !== undefined) {
          body = replaceOrInsertIamTag(body, 'suso', 'activities', buildSusoActivitiesXml(def.activities));
        }
      }
      if (type === 'SIA5') {
        if (def.authField !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia5', 'pfcgFieldName', escapeXmlAttr(def.authField));
        }
        if (def.isRangeSupported !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia5', 'isRangeSupported', def.isRangeSupported ? 'true' : 'false');
        }
        if (def.f4BadiClass !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia5', 'f4BadiClass', escapeXmlAttr(def.f4BadiClass));
        }
        if (def.rfBadiClass !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia5', 'rfBadiClass', escapeXmlAttr(def.rfBadiClass));
        }
      }
      if (type === 'SIA2') {
        if (def.aggregationCategory !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia2', 'aggregationCategory', escapeXmlAttr(def.aggregationCategory));
        }
        if (def.restrictionFields !== undefined) {
          body = replaceOrInsertIamTag(
            body,
            'sia2',
            'restrictionFields',
            buildSia2RestrictionFieldsXml(def.restrictionFields),
          );
        }
        if (def.authObjects !== undefined) {
          body = replaceOrInsertIamTag(
            body,
            'sia2',
            'authObjectExtensions',
            buildSia2AuthObjectExtensionsXml(def.authObjects),
          );
        }
      }
      if (type === 'SIA1') {
        if (def.scopeDependent !== undefined) {
          body = body.replace(
            /(<sia1:scopeDependent\b[^>]*\bsia1:value=")[^"]*(")/,
            `$1${def.scopeDependent ? 'true' : 'false'}$2`,
          );
        }
        if (def.restrictions !== undefined) {
          const hasRestr = def.restrictions.length > 0;
          body = body.replace(
            /(<sia1:restrictable\b[^>]*\bsia1:value=")[^"]*(")/,
            `$1${hasRestr ? 'true' : 'false'}$2`,
          );
          body = replaceOrInsertIamTag(
            body,
            'commonAuthorization',
            'restrictions',
            buildCommonRestrictionsInnerXml(def.restrictions),
            `xmlns:commonAuthorization="${COMMON_AUTH_NS}"`,
          );
        }
      }
      if (type === 'SIA6') {
        if (def.ui5AppId !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia6', 'ui5AppId', escapeXmlAttr(def.ui5AppId));
        }
        if (serviceFragment || def.services) {
          const customServices = (def.services ?? [])
            .map(
              (s) =>
                `<sia6:service><sia6:serviceName>${escapeXmlAttr(s.serviceName)}</sia6:serviceName>` +
                `<sia6:serviceType>${escapeXmlAttr(s.serviceType ?? 'ODATA_V4')}</sia6:serviceType></sia6:service>`,
            )
            .join('');
          body = replaceOrInsertIamTag(body, 'sia6', 'services', `${serviceFragment}${customServices}`);
        }
        if (def.authorizations !== undefined) {
          body = replaceOrInsertIamTag(
            body,
            'commonAuthorization',
            'auths',
            buildSia6AuthsInnerXml(def.authorizations),
            `xmlns:commonAuthorization="${COMMON_AUTH_NS}"`,
          );
        }
        if (def.restrictions !== undefined) {
          body = replaceOrInsertIamTag(
            body,
            'commonAuthorization',
            'restrictions',
            buildCommonRestrictionsInnerXml(def.restrictions),
            `xmlns:commonAuthorization="${COMMON_AUTH_NS}"`,
          );
        }
      }
      if (type === 'SIA8') {
        if (def.fioriSpaceId !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia8', 'fioriSpaceID', escapeXmlAttr(def.fioriSpaceId));
        }
        if (def.scopeDependent !== undefined) {
          body = replaceOrInsertIamTag(body, 'sia8', 'scopeDependent', def.scopeDependent ? 'true' : 'false');
        }
      }
    }
    await updateObject(session, safety, url, body, lock.lockHandle, BLUES_V1, transport ?? (lock.corrNr || undefined));
  });
}

export async function publishCloudIamObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: PublishableIamType,
  name: string,
): Promise<void> {
  checkOperation(safety, OperationType.Update, `Publish${type}`);
  const upper = name.toUpperCase();
  const publishUrl =
    type === 'SIA6'
      ? `/sap/bc/adt/aps/cloud/iam/sia6/publish?application=${encodeURIComponent(upper)}`
      : type === 'SIA8'
        ? `/sap/bc/adt/aps/cloud/iam/sia8/$publish?brtID=${encodeURIComponent(upper)}`
        : type === 'SIA2'
          ? `/sap/bc/adt/aps/cloud/iam/sia2/$publish?restrictionTypeID=${encodeURIComponent(upper)}`
          : `/sap/bc/adt/aps/cloud/iam/sia1/$publish?businessCatalogID=${encodeURIComponent(upper)}`;
  await http.post(
    publishUrl,
    '',
    'application/xml',
    { Accept: 'application/xml, */*' },
    { fetchTimeoutMs: 300_000, retryTransientErrors: false },
  );
}

function extractDeletionMessages(node: Record<string, unknown>): string[] {
  const raw = node.message ?? record(node.messages).message;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .map((m) => {
      const t = record(m).text;
      return typeof t === 'string' ? t.trim() : typeof record(t)['#text'] === 'string' ? String(record(t)['#text']).trim() : '';
    })
    .filter(Boolean);
}

export async function deleteCloudIamObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: LocalIamCreateType,
  name: string,
  transport?: string,
): Promise<{ transport?: string }> {
  checkOperation(safety, OperationType.Delete, `Delete${type}`);
  const url = iamObjectUrl(type, name);
  const objectRef = `adtcore:uri="${escapeXmlAttr(url)}"`;
  const namespaces = 'xmlns:adtcore="http://www.sap.com/adt/core" xmlns:del="http://www.sap.com/adt/deletion"';
  const check = await http.post(
    '/sap/bc/adt/deletion/check',
    `<?xml version="1.0" encoding="UTF-8"?><del:checkRequest ${namespaces}><del:object ${objectRef}/></del:checkRequest>`,
    'application/vnd.sap.adt.deletion.check.request.v1+xml',
    { Accept: 'application/vnd.sap.adt.deletion.check.response.v1+xml' },
  );
  const checkRaw = record(parseXml(check.body).checkResponse).object;
  const checked = record(Array.isArray(checkRaw) ? checkRaw[0] : checkRaw);
  const locking = record(record(checked.lockingTransport).lockingTransport);
  let effectiveTransport =
    transport ?? (typeof locking.trkorr === 'string' && locking.trkorr.trim() ? locking.trkorr.trim() : undefined);

  if (checked['@_isDeletable'] !== 'true') {
    const reason = extractDeletionMessages(checked).join(' ');
    throw new AdtError(`SAP does not allow deleting ${type} ${name}${reason ? `: ${reason}` : '.'}`);
  }
  const transportXml = effectiveTransport
    ? `<del:transportNumber>${escapeXmlAttr(effectiveTransport)}</del:transportNumber>`
    : '';
  const result = await http.post(
    '/sap/bc/adt/deletion/delete',
    `<?xml version="1.0" encoding="UTF-8"?><del:deletionRequest ${namespaces}><del:object ${objectRef}>${transportXml}</del:object></del:deletionRequest>`,
    'application/vnd.sap.adt.deletion.request.v1+xml',
    { Accept: 'application/vnd.sap.adt.deletion.response.v1+xml' },
    { retryTransientErrors: false },
  );
  const delRaw = record(parseXml(result.body).deletionResult).object;
  const deleted = record(Array.isArray(delRaw) ? delRaw[0] : delRaw);
  if (deleted['@_isDeleted'] === 'false') {
    const reason = extractDeletionMessages(deleted).join(' ');
    // Fallback for /sap/bc/adt/aps/iam/* (AUTH/SUSO) if SAP's batch deletion endpoint declines: try locked HTTP DELETE
    if (type === 'AUTH' || type === 'SUSO') {
      try {
        await withLockedMutation(http, safety, url, async (session, lock) => {
          effectiveTransport = effectiveTransport ?? (lock.corrNr || undefined);
          await deleteObject(session, safety, url, lock.lockHandle, effectiveTransport);
        });
        return { transport: effectiveTransport };
      } catch {
        // Report the primary deletion framework diagnostic below
      }
    }
    throw new AdtError(`SAP did not delete ${type} ${name}${reason ? `: ${reason}` : '.'}`);
  }
  return { transport: effectiveTransport };
}
