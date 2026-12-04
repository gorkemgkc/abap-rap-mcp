/**
 * Communication Scenarios (SCO1), Inbound Services (SCO2), and Outbound Services (SCO3)
 * for S/4HANA Cloud / ABAP Cloud.
 *
 * Verified live against S/4HANA Public Cloud ADT (/sap/bc/adt/discovery + GET):
 *   read    GET  /sap/bc/adt/aps/cloud/com/{sco1|sco2|sco3}/{name lowercase}  blues.v1 XML
 *   create  POST /sap/bc/adt/aps/cloud/com/{sco1|sco2|sco3}?corrNr=...        minimal metadata XML -> 201
 *   update  lock -> GET fresh XML -> patch fields -> PUT -> unlock
 *   delete  POST /sap/bc/adt/deletion/check -> /sap/bc/adt/deletion/delete
 *   publish POST /sap/bc/adt/aps/cloud/com/sco1/$publish?name={NAME}          (SCO1 Publish Locally)
 */
import { postCreate } from './create-request.js';
import { updateObject, withLockedMutation } from './crud.js';
import { AdtError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { escapeXmlAttr, getNestedArray, parseXml } from './xml-parser.js';

export type CommunicationObjectType = 'SCO1' | 'SCO2' | 'SCO3';

const BLUES_V1 = 'application/vnd.sap.adt.blues.v1+xml';
const COLLECTIONS: Record<CommunicationObjectType, string> = {
  SCO1: '/sap/bc/adt/aps/cloud/com/sco1',
  SCO2: '/sap/bc/adt/aps/cloud/com/sco2',
  SCO3: '/sap/bc/adt/aps/cloud/com/sco3',
};
const NAMESPACES: Record<CommunicationObjectType, string> = {
  SCO1: 'http://www.sap.com/com/sco1',
  SCO2: 'http://www.sap.com/com/sco2',
  SCO3: 'http://www.sap.com/com/sco3',
};
const LABELS: Record<CommunicationObjectType, string> = {
  SCO1: 'Communication Scenario',
  SCO2: 'Inbound Service',
  SCO3: 'Outbound Service',
};

export const INBOUND_SERVICE_TYPES = ['HTTP', 'WEBI', 'IWSG', 'SRFC', 'IDOC', 'SADT', 'SOAP'] as const;

export const OUTBOUND_SERVICE_TYPES = [
  'REST',
  'SPRX',
  'SRFC',
  'IDOC',
  'UIL',
  'ODBC',
  'SMTP',
  'STCP',
  'DESD',
  'COTA',
] as const;

export function communicationObjectUrl(type: CommunicationObjectType, name: string): string {
  return `${COLLECTIONS[type]}/${encodeURIComponent(name.toLowerCase())}`;
}

export function communicationObjectAvailable(http: AdtHttpClient, type: CommunicationObjectType): boolean {
  return http.hasDiscoveryCollection(COLLECTIONS[type]) !== false;
}

export function communicationObjectUnavailableMessage(type: CommunicationObjectType): string {
  return `${LABELS[type]}s (${type}) are not available on this system: ADT discovery does not list ${COLLECTIONS[type]}.`;
}

function text(value: unknown): string {
  return value === undefined || value === null || typeof value === 'object' ? '' : String(value).trim();
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// ─── Read models ────────────────────────────────────────────────────

export interface Sco1InboundService {
  inboundID?: string;
  ibsID: string;
  ibsType?: string;
  ibsTypeText?: string;
  text?: string;
  isHidden?: boolean;
  srvcType?: string;
  srvcName?: string;
}

export interface Sco1OutboundService {
  outboundID?: string;
  obsID: string;
  obsType?: string;
  obsTypeText?: string;
  text?: string;
  isMandatory?: boolean;
  supportsPing?: boolean;
  defaultUrl?: string;
  isVirtual?: boolean;
}

export interface CommunicationScenarioInfo {
  name: string;
  description: string;
  package: string;
  communicationScenarioID: string;
  communicationScenarioType: string;
  scopeDependent: boolean;
  scopeStatus: string;
  scopeStatusText: string;
  containsInbound: boolean;
  containsOutbound: boolean;
  allowedInstances: string;
  allowCreateByKey: boolean;
  publishStatus: string;
  ibBasicAuth: boolean;
  ibX509Auth: boolean;
  ibOAuth2Auth: boolean;
  obNoneAuth: boolean;
  obBasicAuth: boolean;
  obX509Auth: boolean;
  obOAuth1Auth: boolean;
  obOAuth2Auth: boolean;
  obOAuth2ClientProfile: string;
  obOAuth2GrantType: string;
  obOAuth2TargetPath: string;
  inboundServices: Sco1InboundService[];
  outboundServices: Sco1OutboundService[];
}

export interface InboundServiceInfo {
  name: string;
  description: string;
  package: string;
  id: string;
  ibsType: string;
  srvcName: string;
  srvcType: string;
  urlPath: string;
  scopeDependent: boolean;
}

export interface OutboundServiceInfo {
  name: string;
  description: string;
  package: string;
  id: string;
  type: string;
  scopeDependent: boolean;
  urlPath: string;
  serviceInterface: string;
  rfcServiceID: string;
  idocType: string;
  idocMsgType: string;
  desdSchema: string;
  cotaId: string;
  leadingBOType: string;
  publishAPIHub: boolean;
}

export function parseCommunicationScenario(xml: string): CommunicationScenarioInfo {
  const root = record(parseXml(xml).sco1);
  if (!root['@_name']) throw new Error('SAP response is not a Communication Scenario (SCO1) document.');
  const content = record(root.content);
  return {
    name: text(root['@_name']),
    description: text(root['@_description']),
    package: text(record(root.packageRef)['@_name']),
    communicationScenarioID: text(content.communicationScenarioID),
    communicationScenarioType: text(content.communicationScenarioType),
    scopeDependent: text(content.scopeDependent) === 'true',
    scopeStatus: text(content.scopeStatus),
    scopeStatusText: text(content.scopeStatusText),
    containsInbound: text(content.containsInbound) === 'true',
    containsOutbound: text(content.containsOutbound) === 'true',
    allowedInstances: text(content.allowedInstances),
    allowCreateByKey: text(content.allowCreateByKey) === 'true',
    publishStatus: text(content.publishStatus),
    ibBasicAuth: text(content.ibBasicAuth) === 'true',
    ibX509Auth: text(content.ibX509Auth) === 'true',
    ibOAuth2Auth: text(content.ibOAuth2Auth) === 'true',
    obNoneAuth: text(content.obNoneAuth) === 'true',
    obBasicAuth: text(content.obBasicAuth) === 'true',
    obX509Auth: text(content.obX509Auth) === 'true',
    obOAuth1Auth: text(content.obOAuth1Auth) === 'true',
    obOAuth2Auth: text(content.obOAuth2Auth) === 'true',
    obOAuth2ClientProfile: text(content.obOAuth2ClientProfile),
    obOAuth2GrantType: text(content.obOAuth2GrantType),
    obOAuth2TargetPath: text(content.obOAuth2TargetPath),
    inboundServices: getNestedArray(content, 'inboundServices', 'inboundService').map((s) => ({
      inboundID: text(s.inboundID),
      ibsID: text(s.ibsID),
      ibsType: text(s.ibsType),
      ibsTypeText: text(s.ibsTypeText),
      text: text(s.text),
      isHidden: text(s.isHidden) === 'true',
      srvcType: text(s.srvcType),
      srvcName: text(s.srvcName),
    })),
    outboundServices: getNestedArray(content, 'outboundServices', 'outboundService').map((s) => ({
      outboundID: text(s.outboundID),
      obsID: text(s.obsID),
      obsType: text(s.obsType),
      obsTypeText: text(s.obsTypeText),
      text: text(s.text),
      isMandatory: text(s.isMandatory) === 'true',
      supportsPing: text(s.supportsPing) === 'true',
      defaultUrl: text(s.defaultUrl),
      isVirtual: text(s.isVirtual) === 'true',
    })),
  };
}

export function parseInboundService(xml: string): InboundServiceInfo {
  const root = record(parseXml(xml).sco2);
  if (!root['@_name']) throw new Error('SAP response is not an Inbound Service (SCO2) document.');
  const content = record(root.content);
  return {
    name: text(root['@_name']),
    description: text(root['@_description']),
    package: text(record(root.packageRef)['@_name']),
    id: text(content.id ?? content.ibsID ?? root['@_name']),
    ibsType: text(content.ibsType ?? content.type),
    srvcName: text(content.srvcName ?? content.serviceName),
    srvcType: text(content.srvcType),
    urlPath: text(content.urlPath),
    scopeDependent: text(content.scopeDependent) === 'true',
  };
}

export function parseOutboundService(xml: string): OutboundServiceInfo {
  const root = record(parseXml(xml).sco3);
  if (!root['@_name']) throw new Error('SAP response is not an Outbound Service (SCO3) document.');
  const content = record(root.content);
  return {
    name: text(root['@_name']),
    description: text(root['@_description']),
    package: text(record(root.packageRef)['@_name']),
    id: text(content.id),
    type: text(content.type),
    scopeDependent: text(content.scopeDependent) === 'true',
    urlPath: text(content.urlPath),
    serviceInterface: text(content.serviceInterface),
    rfcServiceID: text(content.rfcServiceID),
    idocType: text(content.idocType),
    idocMsgType: text(content.idocMsgType),
    desdSchema: text(content.desdSchema),
    cotaId: text(content.cotaId),
    leadingBOType: text(content.leadingBOType),
    publishAPIHub: text(content.publishAPIHub) === 'true',
  };
}

export async function getCommunicationScenario(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
): Promise<CommunicationScenarioInfo> {
  checkOperation(safety, OperationType.Read, 'GetSCO1');
  const metadata = await http.get(communicationObjectUrl('SCO1', name), { Accept: BLUES_V1 });
  return parseCommunicationScenario(metadata.body);
}

export async function getInboundService(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
): Promise<InboundServiceInfo> {
  checkOperation(safety, OperationType.Read, 'GetSCO2');
  const metadata = await http.get(communicationObjectUrl('SCO2', name), { Accept: BLUES_V1 });
  return parseInboundService(metadata.body);
}

export async function getOutboundService(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
): Promise<OutboundServiceInfo> {
  checkOperation(safety, OperationType.Read, 'GetSCO3');
  const metadata = await http.get(communicationObjectUrl('SCO3', name), { Accept: BLUES_V1 });
  return parseOutboundService(metadata.body);
}

// ─── Write input parsing ────────────────────────────────────────────

export interface CommunicationObjectDefinition {
  description?: string;
  // SCO1
  communicationScenarioType?: string;
  scopeDependent?: boolean;
  allowedInstances?: string;
  allowCreateByKey?: boolean;
  ibBasicAuth?: boolean;
  ibX509Auth?: boolean;
  ibOAuth2Auth?: boolean;
  obNoneAuth?: boolean;
  obBasicAuth?: boolean;
  obX509Auth?: boolean;
  obOAuth1Auth?: boolean;
  obOAuth2Auth?: boolean;
  obOAuth2ClientProfile?: string;
  obOAuth2GrantType?: string;
  obOAuth2TargetPath?: string;
  inboundServices?: Sco1InboundService[];
  outboundServices?: Sco1OutboundService[];
  publish?: boolean;
  // SCO2
  ibsType?: string;
  srvcName?: string;
  srvcType?: string;
  // SCO2 & SCO3
  type?: string;
  urlPath?: string;
  serviceInterface?: string;
  rfcServiceID?: string;
  idocType?: string;
  idocMsgType?: string;
  desdSchema?: string;
  cotaId?: string;
  leadingBOType?: string;
  publishAPIHub?: boolean;
}

const SCO1_BOOL_FIELDS = new Set([
  'scopeDependent',
  'allowCreateByKey',
  'ibBasicAuth',
  'ibX509Auth',
  'ibOAuth2Auth',
  'obNoneAuth',
  'obBasicAuth',
  'obX509Auth',
  'obOAuth1Auth',
  'obOAuth2Auth',
  'publish',
]);

const SCO1_STR_FIELDS = new Set([
  'description',
  'communicationScenarioType',
  'allowedInstances',
  'obOAuth2ClientProfile',
  'obOAuth2GrantType',
  'obOAuth2TargetPath',
]);

const SCO1_READONLY = new Set([
  'name',
  'package',
  'communicationScenarioID',
  'scopeStatus',
  'scopeStatusText',
  'containsInbound',
  'containsOutbound',
  'publishStatus',
]);

const SCO2_BOOL_FIELDS = new Set(['scopeDependent']);
const SCO2_STR_FIELDS = new Set(['description', 'ibsType', 'type', 'srvcName', 'srvcType', 'urlPath']);
const SCO2_READONLY = new Set(['name', 'package', 'id']);

const SCO3_BOOL_FIELDS = new Set(['scopeDependent', 'publishAPIHub']);
const SCO3_STR_FIELDS = new Set([
  'description',
  'type',
  'urlPath',
  'serviceInterface',
  'rfcServiceID',
  'idocType',
  'idocMsgType',
  'desdSchema',
  'cotaId',
  'leadingBOType',
]);
const SCO3_READONLY = new Set(['name', 'package', 'id']);

export function parseCommunicationSource(
  type: CommunicationObjectType,
  source: string,
): { definition: CommunicationObjectDefinition; ignored: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new AdtError(`${type} source must be a JSON object (the SAPRead answer, or the fields to set).`);
  }
  const input = record(raw);
  if (input !== raw) throw new AdtError(`${type} source must be a JSON object.`);

  const definition: CommunicationObjectDefinition = {};
  const ignored: string[] = [];
  const bools = type === 'SCO1' ? SCO1_BOOL_FIELDS : type === 'SCO2' ? SCO2_BOOL_FIELDS : SCO3_BOOL_FIELDS;
  const strs = type === 'SCO1' ? SCO1_STR_FIELDS : type === 'SCO2' ? SCO2_STR_FIELDS : SCO3_STR_FIELDS;
  const ro = type === 'SCO1' ? SCO1_READONLY : type === 'SCO2' ? SCO2_READONLY : SCO3_READONLY;

  for (const [key, value] of Object.entries(input)) {
    if (ro.has(key)) {
      ignored.push(key);
      continue;
    }
    if (bools.has(key)) {
      if (typeof value !== 'boolean') throw new AdtError(`"${key}" must be true or false.`);
      (definition as Record<string, unknown>)[key] = value;
      continue;
    }
    if (strs.has(key)) {
      if (typeof value !== 'string') throw new AdtError(`"${key}" must be a string.`);
      if (type === 'SCO3' && key === 'type' && !(OUTBOUND_SERVICE_TYPES as readonly string[]).includes(value)) {
        throw new AdtError(`Invalid SCO3 type "${value}". Allowed: ${OUTBOUND_SERVICE_TYPES.join(', ')}.`);
      }
      (definition as Record<string, unknown>)[key] = value;
      continue;
    }
    if (type === 'SCO1' && key === 'inboundServices') {
      if (!Array.isArray(value)) throw new AdtError('"inboundServices" must be an array.');
      definition.inboundServices = value.map((item) => {
        const o = record(item);
        if (typeof o.ibsID !== 'string' || !o.ibsID.trim())
          throw new AdtError('Each inboundServices entry requires "ibsID".');
        return {
          inboundID: typeof o.inboundID === 'string' ? o.inboundID : undefined,
          ibsID: o.ibsID.trim(),
          ibsType: typeof o.ibsType === 'string' ? o.ibsType : undefined,
          text: typeof o.text === 'string' ? o.text : undefined,
          isHidden: typeof o.isHidden === 'boolean' ? o.isHidden : false,
        };
      });
      continue;
    }
    if (type === 'SCO1' && key === 'outboundServices') {
      if (!Array.isArray(value)) throw new AdtError('"outboundServices" must be an array.');
      definition.outboundServices = value.map((item) => {
        const o = record(item);
        if (typeof o.obsID !== 'string' || !o.obsID.trim())
          throw new AdtError('Each outboundServices entry requires "obsID".');
        return {
          outboundID: typeof o.outboundID === 'string' ? o.outboundID : undefined,
          obsID: o.obsID.trim(),
          obsType: typeof o.obsType === 'string' ? o.obsType : undefined,
          text: typeof o.text === 'string' ? o.text : undefined,
          isMandatory: typeof o.isMandatory === 'boolean' ? o.isMandatory : false,
          supportsPing: typeof o.supportsPing === 'boolean' ? o.supportsPing : true,
          defaultUrl: typeof o.defaultUrl === 'string' ? o.defaultUrl : '',
          isVirtual: typeof o.isVirtual === 'boolean' ? o.isVirtual : false,
        };
      });
      continue;
    }
    throw new AdtError(`Unknown ${type} field "${key}".`);
  }

  return { definition, ignored };
}

// ─── XML builders & patchers ────────────────────────────────────────

export function buildCommunicationCreateXml(
  type: CommunicationObjectType,
  name: string,
  pkg: string,
  description: string,
  definition: CommunicationObjectDefinition,
): string {
  const prefix = type.toLowerCase();
  let content = '';
  if (type === 'SCO3') {
    content = `<sco3:content><sco3:type>${escapeXmlAttr(definition.type ?? 'REST')}</sco3:type></sco3:content>`;
  } else if (type === 'SCO2') {
    const ibsType = definition.ibsType ?? definition.type ?? 'HTTP';
    content =
      `<sco2:content><sco2:ibsType>${escapeXmlAttr(ibsType)}</sco2:ibsType>` +
      (definition.srvcName ? `<sco2:srvcName>${escapeXmlAttr(definition.srvcName)}</sco2:srvcName>` : '') +
      `</sco2:content>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<${prefix}:${prefix} xmlns:${prefix}="${NAMESPACES[type]}" xmlns:adtcore="http://www.sap.com/adt/core" adtcore:type="${type}" adtcore:name="${escapeXmlAttr(name)}" adtcore:description="${escapeXmlAttr(description)}">
  <adtcore:packageRef adtcore:name="${escapeXmlAttr(pkg)}"/>
  ${content}
</${prefix}:${prefix}>`;
}

function replaceOrInsertTag(xml: string, prefix: string, tag: string, innerXml: string): string {
  const qName = `${prefix}:${tag}`;
  const fullRe = new RegExp(`<${qName}(?:\\s[^>]*)?\\/>|<${qName}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${qName}>`);
  const replacement = innerXml === '' ? `<${qName}/>` : `<${qName}>${innerXml}</${qName}>`;
  if (fullRe.test(xml)) {
    return xml.replace(fullRe, () => replacement);
  }
  const closeContent = `</${prefix}:content>`;
  const idx = xml.indexOf(closeContent);
  if (idx === -1) throw new AdtError(`Could not locate ${closeContent} in SAP's metadata document.`);
  return `${xml.slice(0, idx)}${replacement}${xml.slice(idx)}`;
}

function replaceDescriptionAttr(xml: string, description: string): string {
  const attrRe = /adtcore:description="[^"]*"/;
  const attr = `adtcore:description="${escapeXmlAttr(description)}"`;
  if (attrRe.test(xml)) return xml.replace(attrRe, () => attr);
  return xml.replace(/(<(?:sco1:sco1|sco2:sco2|sco3:sco3)\b)/, `$1 ${attr}`);
}

export function applyCommunicationDefinition(
  type: CommunicationObjectType,
  xml: string,
  definition: CommunicationObjectDefinition,
): string {
  const prefix = type.toLowerCase();
  let updated = xml;
  if (definition.description !== undefined) {
    updated = replaceDescriptionAttr(updated, definition.description);
  }

  const scalarKeys =
    type === 'SCO1'
      ? [
          'communicationScenarioType',
          'scopeDependent',
          'allowedInstances',
          'allowCreateByKey',
          'ibBasicAuth',
          'ibX509Auth',
          'ibOAuth2Auth',
          'obNoneAuth',
          'obBasicAuth',
          'obX509Auth',
          'obOAuth1Auth',
          'obOAuth2Auth',
          'obOAuth2ClientProfile',
          'obOAuth2GrantType',
          'obOAuth2TargetPath',
        ]
      : type === 'SCO2'
        ? ['ibsType', 'srvcName', 'srvcType', 'urlPath', 'scopeDependent']
        : [
            'type',
            'scopeDependent',
            'urlPath',
            'serviceInterface',
            'rfcServiceID',
            'idocType',
            'idocMsgType',
            'desdSchema',
            'cotaId',
            'leadingBOType',
            'publishAPIHub',
          ];

  for (const key of scalarKeys) {
    const val = (definition as Record<string, unknown>)[key];
    if (val === undefined) continue;
    updated = replaceOrInsertTag(updated, prefix, key, escapeXmlAttr(String(val)));
  }

  if (type === 'SCO1' && definition.inboundServices !== undefined) {
    const inner = definition.inboundServices
      .map((s, idx) => {
        const id = s.inboundID ?? String(idx + 1).padStart(4, '0');
        return (
          `<sco1:inboundService>` +
          `<sco1:inboundID>${escapeXmlAttr(id)}</sco1:inboundID>` +
          `<sco1:ibsID>${escapeXmlAttr(s.ibsID)}</sco1:ibsID>` +
          (s.ibsType ? `<sco1:ibsType>${escapeXmlAttr(s.ibsType)}</sco1:ibsType>` : '') +
          (s.text ? `<sco1:text>${escapeXmlAttr(s.text)}</sco1:text>` : '') +
          `<sco1:isHidden>${s.isHidden ? 'true' : 'false'}</sco1:isHidden>` +
          `</sco1:inboundService>`
        );
      })
      .join('');
    updated = replaceOrInsertTag(updated, 'sco1', 'inboundServices', inner);
    updated = replaceOrInsertTag(updated, 'sco1', 'containsInbound', definition.inboundServices.length > 0 ? 'true' : 'false');
  }

  if (type === 'SCO1' && definition.outboundServices !== undefined) {
    const inner = definition.outboundServices
      .map((s, idx) => {
        const id = s.outboundID ?? String(idx + 1).padStart(4, '0');
        return (
          `<sco1:outboundService>` +
          `<sco1:outboundID>${escapeXmlAttr(id)}</sco1:outboundID>` +
          `<sco1:obsID>${escapeXmlAttr(s.obsID)}</sco1:obsID>` +
          (s.obsType ? `<sco1:obsType>${escapeXmlAttr(s.obsType)}</sco1:obsType>` : '') +
          (s.text ? `<sco1:text>${escapeXmlAttr(s.text)}</sco1:text>` : '') +
          `<sco1:isMandatory>${s.isMandatory ? 'true' : 'false'}</sco1:isMandatory>` +
          `<sco1:supportsPing>${s.supportsPing === false ? 'false' : 'true'}</sco1:supportsPing>` +
          `<sco1:defaultUrl>${escapeXmlAttr(s.defaultUrl ?? '')}</sco1:defaultUrl>` +
          `<sco1:isVirtual>${s.isVirtual ? 'true' : 'false'}</sco1:isVirtual>` +
          `</sco1:outboundService>`
        );
      })
      .join('');
    updated = replaceOrInsertTag(updated, 'sco1', 'outboundServices', inner);
    updated = replaceOrInsertTag(updated, 'sco1', 'containsOutbound', definition.outboundServices.length > 0 ? 'true' : 'false');
  }

  return updated;
}

export function needsCommunicationFollowUpSave(
  type: CommunicationObjectType,
  definition: CommunicationObjectDefinition,
): boolean {
  const createOnly =
    type === 'SCO3'
      ? new Set(['description', 'type'])
      : type === 'SCO2'
        ? new Set(['description', 'ibsType', 'type', 'srvcName'])
        : new Set(['description', 'publish']);
  return Object.keys(definition).some((k) => !createOnly.has(k));
}

// ─── HTTP mutations ─────────────────────────────────────────────────

export async function createCommunicationObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: CommunicationObjectType,
  name: string,
  options: {
    package: string;
    description: string;
    definition: CommunicationObjectDefinition;
    transport?: string;
  },
): Promise<void> {
  checkOperation(safety, OperationType.Create, `Create${type}`);
  const body = buildCommunicationCreateXml(type, name, options.package, options.description, options.definition);
  const url = options.transport
    ? `${COLLECTIONS[type]}?corrNr=${encodeURIComponent(options.transport)}`
    : COLLECTIONS[type];
  await postCreate(http, url, body, BLUES_V1, { Accept: BLUES_V1 });
}

export async function updateCommunicationObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: CommunicationObjectType,
  name: string,
  definition: CommunicationObjectDefinition,
  transport?: string,
): Promise<void> {
  checkOperation(safety, OperationType.Update, `Update${type}`);
  const url = communicationObjectUrl(type, name);
  await withLockedMutation(http, safety, url, async (session, lock) => {
    const fresh = await session.get(url, { Accept: BLUES_V1 });
    const body = applyCommunicationDefinition(type, fresh.body, definition);
    await updateObject(session, safety, url, body, lock.lockHandle, BLUES_V1, transport ?? (lock.corrNr || undefined));
  });
}

export async function publishCommunicationScenario(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
): Promise<void> {
  checkOperation(safety, OperationType.Update, 'PublishSCO1');
  const publishUrl = `${COLLECTIONS.SCO1}/$publish?name=${encodeURIComponent(name.toUpperCase())}`;
  await http.post(publishUrl, '', 'application/xml', { Accept: 'application/xml, */*' });
}

export async function deleteCommunicationObject(
  http: AdtHttpClient,
  safety: SafetyConfig,
  type: CommunicationObjectType,
  name: string,
  transport?: string,
): Promise<{ transport?: string }> {
  checkOperation(safety, OperationType.Delete, `Delete${type}`);
  const url = communicationObjectUrl(type, name);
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
  if (checked['@_uri'] !== url || checked['@_isDeletable'] !== 'true') {
    throw new AdtError(`SAP does not allow deleting ${type} ${name}. Nothing was deleted.`);
  }
  const locking = record(record(checked.lockingTransport).lockingTransport);
  const effectiveTransport = transport ?? (text(locking.trkorr) || undefined);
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
  if (deleted['@_uri'] !== url || deleted['@_isDeleted'] !== 'true') {
    throw new AdtError(`SAP did not delete ${type} ${name}.`);
  }
  return { transport: effectiveTransport };
}
