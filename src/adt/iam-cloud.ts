/**
 * S/4HANA Public Cloud & ABAP Cloud IAM authoring (SIA1 Business Catalog, SIA6 IAM App,
 * SIA7 Catalog–App Assignment, SIA8 Business Role Template, SIA9 Role Template–Catalog Assignment).
 *
 * Supports transportable customer packages (Z*, /NS/*) as well as local packages, plus:
 *   - Create SIA1, SIA6 (appType EXT or MBC), SIA7 (catalogId + appId), SIA8 (role template), SIA9 (roleTemplateId + catalogId)
 *   - Update SIA1 / SIA6 / SIA8 (description, ui5AppId, OData service binding / services, fioriSpaceId, scopeDependent, or full XML)
 *   - Publish Locally:
 *       SIA6 -> POST /sap/bc/adt/aps/cloud/iam/sia6/publish?application={NAME}
 *       SIA1 -> POST /sap/bc/adt/aps/cloud/iam/sia1/$publish?businessCatalogID={NAME}
 *       SIA8 -> POST /sap/bc/adt/aps/cloud/iam/sia8/$publish?brtID={NAME}
 *   - Delete via /sap/bc/adt/deletion/check + /sap/bc/adt/deletion/delete
 */
import { XMLValidator } from 'fast-xml-parser';
import type { AdtClient } from './client.js';
import { postCreate } from './create-request.js';
import { updateObject, withLockedMutation } from './crud.js';
import { AdtError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import type { LocalIamCreateType } from './iam-definition-type.js';
import { encodeObjectNameSegment } from './path-safety.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { getSystemInformationUser } from './system-information.js';
import { escapeXmlAttr, parseXml } from './xml-parser.js';

const BLUES_V1 = 'application/vnd.sap.adt.blues.v1+xml';

export interface IamServiceInput {
  serviceType?: string;
  serviceName: string;
}

export interface CloudIamDefinition {
  description?: string;
  appType?: 'EXT' | 'MBC';
  ui5AppId?: string;
  serviceBinding?: string;
  services?: IamServiceInput[];
  catalogId?: string;
  appId?: string;
  roleTemplateId?: string;
  fioriSpaceId?: string;
  scopeDependent?: boolean;
  xml?: string;
  publish?: boolean;
}

export function iamObjectUrl(type: LocalIamCreateType, name: string): string {
  const term = type.toLowerCase();
  return `/sap/bc/adt/aps/cloud/iam/${term}/${encodeObjectNameSegment(name.toLowerCase())}`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function parseCloudIamSource(type: LocalIamCreateType, source: string): CloudIamDefinition {
  if (!source.trim()) return {};
  // Allow passing raw SIA1/SIA6 XML directly if it starts with '<'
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

function replaceOrInsertIamTag(xml: string, prefix: string, tag: string, innerXml: string): string {
  const qName = `${prefix}:${tag}`;
  const re = new RegExp(`<${qName}(?:\\s[^>]*)?\\/>|<${qName}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${qName}>`);
  const replacement = innerXml === '' ? `<${qName}/>` : `<${qName}>${innerXml}</${qName}>`;
  if (re.test(xml)) return xml.replace(re, () => replacement);
  const closeContent = `</${prefix}:content>`;
  const idx = xml.indexOf(closeContent);
  if (idx === -1) throw new AdtError(`Could not locate ${closeContent} in SAP IAM XML.`);
  return `${xml.slice(0, idx)}${replacement}${xml.slice(idx)}`;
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
  const collection = `/sap/bc/adt/aps/cloud/iam/${term}`;
  const user = (await getSystemInformationUser(client.http, client.safety)) || '';
  const language = escapeXmlAttr(client.http.language ?? 'EN');
  const upperName = name.toUpperCase();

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
  } else if (type === 'SIA1') {
    content = `<sia1:businessCatalogID>${escapeXmlAttr(upperName)}</sia1:businessCatalogID>`;
  } else {
    const appType = def.appType ?? 'EXT';
    content = `<sia6:appID>${escapeXmlAttr(upperName)}</sia6:appID><sia6:appType>${appType}</sia6:appType>`;
  }

  const respAttr = user ? ` adtcore:responsible="${escapeXmlAttr(user)}"` : '';
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<${term}:${term} xmlns:${term}="http://www.sap.com/iam/${term}" xmlns:adtcore="http://www.sap.com/adt/core"
  adtcore:type="${type}" adtcore:name="${escapeXmlAttr(upperName)}" adtcore:masterLanguage="${language}" adtcore:language="${language}"${respAttr}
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
  if (type === 'SIA8') {
    return Boolean(def.xml || def.fioriSpaceId !== undefined || def.scopeDependent !== undefined);
  }
  return Boolean(
    def.xml || def.ui5AppId !== undefined || def.serviceBinding || (def.services && def.services.length > 0),
  );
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
      if (type === 'SIA6' && def.ui5AppId !== undefined) {
        body = replaceOrInsertIamTag(body, 'sia6', 'ui5AppId', escapeXmlAttr(def.ui5AppId));
      }
      if (type === 'SIA6' && (serviceFragment || def.services)) {
        const customServices = (def.services ?? [])
          .map(
            (s) =>
              `<sia6:service><sia6:serviceName>${escapeXmlAttr(s.serviceName)}</sia6:serviceName>` +
              `<sia6:serviceType>${escapeXmlAttr(s.serviceType ?? 'ODATA_V4')}</sia6:serviceType></sia6:service>`,
          )
          .join('');
        body = replaceOrInsertIamTag(body, 'sia6', 'services', `${serviceFragment}${customServices}`);
      }
      if (type === 'SIA8' && def.fioriSpaceId !== undefined) {
        body = replaceOrInsertIamTag(body, 'sia8', 'fioriSpaceID', escapeXmlAttr(def.fioriSpaceId));
      }
      if (type === 'SIA8' && def.scopeDependent !== undefined) {
        body = replaceOrInsertIamTag(body, 'sia8', 'scopeDependent', def.scopeDependent ? 'true' : 'false');
      }
    }
    await updateObject(session, safety, url, body, lock.lockHandle, BLUES_V1, transport ?? (lock.corrNr || undefined));
  });
}

export async function publishCloudIamObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: 'SIA1' | 'SIA6' | 'SIA8',
  name: string,
): Promise<void> {
  checkOperation(safety, OperationType.Update, `Publish${type}`);
  const upper = name.toUpperCase();
  const publishUrl =
    type === 'SIA6'
      ? `/sap/bc/adt/aps/cloud/iam/sia6/publish?application=${encodeURIComponent(upper)}`
      : type === 'SIA8'
        ? `/sap/bc/adt/aps/cloud/iam/sia8/$publish?brtID=${encodeURIComponent(upper)}`
        : `/sap/bc/adt/aps/cloud/iam/sia1/$publish?businessCatalogID=${encodeURIComponent(upper)}`;
  await http.post(
    publishUrl,
    '',
    'application/xml',
    { Accept: 'application/xml, */*' },
    { fetchTimeoutMs: 300_000, retryTransientErrors: false },
  );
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
  if (checked['@_isDeletable'] !== 'true') {
    throw new AdtError(`SAP does not allow deleting ${type} ${name}.`);
  }
  const locking = record(record(checked.lockingTransport).lockingTransport);
  const effectiveTransport = transport ?? (typeof locking.trkorr === 'string' && locking.trkorr.trim() ? locking.trkorr.trim() : undefined);
  const transportXml = effectiveTransport
    ? `<del:transportNumber>${escapeXmlAttr(effectiveTransport)}</del:transportNumber>`
    : '';
  await http.post(
    '/sap/bc/adt/deletion/delete',
    `<?xml version="1.0" encoding="UTF-8"?><del:deletionRequest ${namespaces}><del:object ${objectRef}>${transportXml}</del:object></del:deletionRequest>`,
    'application/vnd.sap.adt.deletion.request.v1+xml',
    { Accept: 'application/vnd.sap.adt.deletion.response.v1+xml' },
    { retryTransientErrors: false },
  );
  return { transport: effectiveTransport };
}
