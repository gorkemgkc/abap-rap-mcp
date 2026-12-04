/**
 * Inbound HTTP Services (R3TR HTTP / UCON — IF_HTTP_SERVICE_EXTENSION) for S/4HANA Cloud & ABAP Cloud.
 *
 * Verified live against S/4HANA Public Cloud ADT (/sap/bc/adt/ucon/httpservices):
 *   collection: /sap/bc/adt/ucon/httpservices
 *   media type: application/vnd.sap.adt.uconn.http.v1+xml
 *   namespace : xmlns:http="http://www.sap.com/uc_object_type_group/http/abapxml"
 *   read      : GET  /sap/bc/adt/ucon/httpservices/{name lowercase}
 *   create    : POST /sap/bc/adt/ucon/httpservices[?corrNr=...]
 *   update    : lock -> GET fresh XML -> patch http:handler_servicehandler / description -> PUT -> unlock
 *   publish   : POST /sap/bc/adt/ucon/httpservices/{name lowercase}/publish
 *   delete    : POST /sap/bc/adt/deletion/check -> /sap/bc/adt/deletion/delete
 */
import { postCreate } from './create-request.js';
import { updateObject, withLockedMutation } from './crud.js';
import { AdtError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import { encodeObjectNameSegment } from './path-safety.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { escapeXmlAttr, parseXml } from './xml-parser.js';

export const HTTP_SERVICE_COLLECTION = '/sap/bc/adt/ucon/httpservices';
const HTTP_MIME = 'application/vnd.sap.adt.uconn.http.v1+xml';
const HTTP_NS = 'http://www.sap.com/uc_object_type_group/http/abapxml';

export interface HttpServiceInfo {
  name: string;
  description: string;
  package: string;
  handlerClass: string;
  canonicalUrl: string;
}

export interface HttpServiceDefinition {
  description?: string;
  handlerClass?: string;
  publish?: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return value === undefined || value === null || typeof value === 'object' ? '' : String(value).trim();
}

export function httpServiceObjectUrl(name: string): string {
  return `${HTTP_SERVICE_COLLECTION}/${encodeObjectNameSegment(name.toLowerCase())}`;
}

export function httpServiceAvailable(http: AdtHttpClient): boolean {
  return http.hasDiscoveryCollection(HTTP_SERVICE_COLLECTION) !== false;
}

export function parseHttpServiceXml(xml: string): HttpServiceInfo {
  const parsed = parseXml(xml);
  const root = record(
    parsed.abap ?? parsed.httpService ?? Object.values(parsed).find((v) => typeof v === 'object' && v !== null),
  );
  if (!root['@_name']) throw new Error('SAP response is not an HTTP service (HTTP) document.');
  return {
    name: text(root['@_name']),
    description: text(root['@_description'] ?? root['@_text_shorttext'] ?? root.description),
    package: text(record(root.packageRef)['@_name']),
    handlerClass: text(root['@_handler_servicehandler'] ?? root.handler_servicehandler ?? root['@_handlerClass']),
    canonicalUrl: text(root['@_header_canonicalurl'] ?? root.header_canonicalurl ?? root.canonicalUrl),
  };
}

export async function getHttpService(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
): Promise<HttpServiceInfo> {
  checkOperation(safety, OperationType.Read, 'GetHTTPService');
  const resp = await http.get(httpServiceObjectUrl(name), { Accept: `${HTTP_MIME}, application/xml, */*` });
  return parseHttpServiceXml(resp.body);
}

export function parseHttpServiceSource(source: string): HttpServiceDefinition {
  if (!source.trim()) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new AdtError(
      'HTTP service source must be a JSON object `{"handlerClass": "ZCL_...", "description"?: "...", "publish"?: boolean}`.',
    );
  }
  const obj = record(raw);
  if (obj !== raw) throw new AdtError('HTTP service source must be a JSON object.');
  const def: HttpServiceDefinition = {};
  if (typeof obj.description === 'string') def.description = obj.description;
  if (typeof obj.handlerClass === 'string' && obj.handlerClass.trim()) {
    def.handlerClass = obj.handlerClass.trim().toUpperCase();
  }
  if (typeof obj.publish === 'boolean') def.publish = obj.publish;
  return def;
}

export function buildHttpServiceCreateXml(
  name: string,
  pkg: string,
  description: string,
  handlerClass?: string,
): string {
  const upperName = name.toUpperCase();
  const handlerAttr = handlerClass
    ? ` http:handler_id="${escapeXmlAttr(upperName)}" http:handler_serviceorder="01" http:handler_servicehandler="${escapeXmlAttr(handlerClass.toUpperCase())}"`
    : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<http:abap xmlns:http="${HTTP_NS}" xmlns:adtcore="http://www.sap.com/adt/core"${handlerAttr}
  http:header_id="${escapeXmlAttr(upperName)}" http:text_shorttext="${escapeXmlAttr(description)}"
  adtcore:abapLanguageVersion="cloudDevelopment" adtcore:type="HTTP" adtcore:name="${escapeXmlAttr(upperName)}" adtcore:description="${escapeXmlAttr(description)}">
  <adtcore:packageRef adtcore:name="${escapeXmlAttr(pkg.toUpperCase())}"/>
</http:abap>`;
}

export async function createHttpService(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
  opts: { package: string; description: string; handlerClass?: string; transport?: string },
): Promise<void> {
  checkOperation(safety, OperationType.Create, 'CreateHTTPService');
  const body = buildHttpServiceCreateXml(name, opts.package, opts.description, opts.handlerClass);
  const url = opts.transport
    ? `${HTTP_SERVICE_COLLECTION}?corrNr=${encodeURIComponent(opts.transport)}`
    : HTTP_SERVICE_COLLECTION;
  await postCreate(http, url, body, HTTP_MIME, { Accept: `${HTTP_MIME}, application/xml` });
}

export async function updateHttpService(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
  def: HttpServiceDefinition,
  transport?: string,
): Promise<void> {
  checkOperation(safety, OperationType.Update, 'UpdateHTTPService');
  const url = httpServiceObjectUrl(name);
  await withLockedMutation(http, safety, url, async (session, lock) => {
    const fresh = await session.get(url, { Accept: `${HTTP_MIME}, application/xml` });
    let body = fresh.body;
    if (def.description !== undefined) {
      const esc = escapeXmlAttr(def.description);
      body = body.replace(/adtcore:description="[^"]*"/, `adtcore:description="${esc}"`);
      body = body.replace(/http:text_shorttext="[^"]*"/, `http:text_shorttext="${esc}"`);
    }
    if (def.handlerClass !== undefined) {
      const esc = escapeXmlAttr(def.handlerClass.toUpperCase());
      if (/http:handler_servicehandler="[^"]*"/.test(body)) {
        body = body.replace(/http:handler_servicehandler="[^"]*"/, `http:handler_servicehandler="${esc}"`);
      } else {
        body = body.replace(
          /<http:abap\b/,
          `<http:abap http:handler_id="${escapeXmlAttr(name.toUpperCase())}" http:handler_serviceorder="01" http:handler_servicehandler="${esc}"`,
        );
      }
    }
    await updateObject(session, safety, url, body, lock.lockHandle, HTTP_MIME, transport ?? (lock.corrNr || undefined));
  });
}

export async function publishHttpService(http: AdtHttpClient, safety: SafetyConfig, name: string): Promise<void> {
  checkOperation(safety, OperationType.Update, 'PublishHTTPService');
  await http.post(`${httpServiceObjectUrl(name)}/publish`, '', 'application/xml', { Accept: 'application/xml, */*' });
}

export async function deleteHttpService(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
  transport?: string,
): Promise<{ transport?: string }> {
  checkOperation(safety, OperationType.Delete, 'DeleteHTTPService');
  const url = httpServiceObjectUrl(name);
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
    throw new AdtError(`SAP does not allow deleting HTTP service ${name}.`);
  }
  const locking = record(record(checked.lockingTransport).lockingTransport);
  const effectiveTransport = transport ?? (text(locking.trkorr) || undefined);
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
