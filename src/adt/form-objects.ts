/**
 * ABAP Cloud Form Object (`SFPF` / `SFPF/5F`) helpers.
 *
 * `SFPF` is a server-driven blue object (`/sap/bc/adt/formobjects/sfpf5f/{name}`) whose
 * `/source/main` AFF JSON (`IF_AFF_SFPF_V1`) binds a RAP Service Definition (`SRVD`) via
 * `generalInformation.dataprovider`, and whose `.xdp` Adobe layout and `.xsd` data schema are
 * exchanged via server-driven actions (`actions/upload`, `actions/download`, `actions/downloadxsd`).
 *
 * Verified live against S/4HANA Cloud Public Edition (`CL_SFPF_ACTION_HANDLER_SIMPLE`,
 * `CL_SFPF_UPLOAD_PARAM_HANDLER`, `SADT_SD_ACTION_INPUT`, `SADT_SD_ACTION_RESULT`).
 */

import { readFileSync } from 'node:fs';
import { AdtError } from './errors.js';
import type { AdtHttpClient } from './http.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import { getServerDrivenObject, serverDrivenObjectUrl } from './server-driven.js';
import { escapeXmlAttr, parseXml } from './xml-parser.js';

export const ACTION_SIMPLE_INPUT_V1 = 'application/vnd.sap.adt.serverdriven.actions.simple.input.v1+xml';
export const ACTION_SIMPLE_RESULT_V1 = 'application/vnd.sap.adt.serverdriven.actions.simple.result.v1+xml';
export const MAX_FORM_LAYOUT_BYTES = 20 * 1024 * 1024;

export interface ParsedSfpfWriteInput {
  /** Normalized AFF v1 JSON object ready for PUT /source/main (undefined if neither source nor serviceDefinition given). */
  affObject?: Record<string, unknown>;
  /** Serialized AFF v1 JSON string. */
  affJson?: string;
  /** Optional Base64-encoded `.xdp` layout payload to upload via `actions/upload`. */
  layoutBase64?: string;
  /** Resolved description (<= 60 chars). */
  description?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return undefined;
}

/**
 * Resolve `.xdp` layout bytes as Base64 from `layoutPath`, `layoutXml`, or `layoutBase64`.
 */
export function resolveFormLayoutBase64(input: Record<string, unknown>): string | undefined {
  const layoutPath = typeof input.layoutPath === 'string' ? input.layoutPath.trim() : '';
  const layoutXml = typeof input.layoutXml === 'string' ? input.layoutXml : '';
  const layoutBase64 = typeof input.layoutBase64 === 'string' ? input.layoutBase64.trim() : '';

  const providedCount = [Boolean(layoutPath), Boolean(layoutXml), Boolean(layoutBase64)].filter(Boolean).length;
  if (providedCount === 0) return undefined;
  if (providedCount > 1) {
    throw new AdtError('Specify at most one of "layoutPath", "layoutXml", or "layoutBase64" in SFPF source.');
  }

  if (layoutPath) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(layoutPath);
    } catch (err) {
      throw new AdtError(
        `Cannot read XDP layout file "${layoutPath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (bytes.byteLength === 0) {
      throw new AdtError(`XDP layout file "${layoutPath}" is empty.`);
    }
    if (bytes.byteLength > MAX_FORM_LAYOUT_BYTES) {
      throw new AdtError(`XDP layout file "${layoutPath}" exceeds maximum size (${MAX_FORM_LAYOUT_BYTES} bytes).`);
    }
    return bytes.toString('base64');
  }

  if (layoutXml) {
    const bytes = Buffer.from(layoutXml, 'utf8');
    if (bytes.byteLength === 0) {
      throw new AdtError('Provided "layoutXml" is empty.');
    }
    if (bytes.byteLength > MAX_FORM_LAYOUT_BYTES) {
      throw new AdtError(`Provided "layoutXml" exceeds maximum size (${MAX_FORM_LAYOUT_BYTES} bytes).`);
    }
    return bytes.toString('base64');
  }

  const normalized = layoutBase64.replace(/\s+/g, '');
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.byteLength === 0) {
    throw new AdtError('Provided "layoutBase64" is empty or invalid Base64.');
  }
  if (decoded.byteLength > MAX_FORM_LAYOUT_BYTES) {
    throw new AdtError(`Decoded "layoutBase64" exceeds maximum size (${MAX_FORM_LAYOUT_BYTES} bytes).`);
  }
  return decoded.toString('base64');
}

/**
 * Parse and normalize `SAPWrite(type="SFPF")` input into a clean `IF_AFF_SFPF_V1` JSON document
 * plus optional Base64 `.xdp` layout payload.
 *
 * Accepts either:
 * - Full AFF JSON (`formatVersion`, `header`, `generalInformation`)
 * - Shorthand JSON (`{"dataprovider": "ZUI_SRVD", "layoutPath": "C:/.../form.xdp"}`)
 * - Top-level `serviceDefinition` parameter on `SAPWrite`
 */
export function buildOrMergeSfpfAffJson(opts: {
  name: string;
  rawSource?: string;
  topLevelDescription?: string;
  topLevelServiceDefinition?: string;
  existingAff?: Record<string, unknown>;
}): ParsedSfpfWriteInput {
  if (opts.name.length > 30) {
    throw new AdtError(`SFPF name "${opts.name}" exceeds SAP's 30-character limit.`);
  }

  let parsedInput: Record<string, unknown> | undefined;
  const trimmedSource = (opts.rawSource ?? '').trim();
  if (trimmedSource) {
    let raw: unknown;
    try {
      raw = JSON.parse(trimmedSource);
    } catch {
      throw new AdtError(
        `SFPF "source" must be valid JSON (either full AFF JSON or shorthand like {"dataprovider":"ZUI_MY_SRVD","layoutPath":"C:/path/form.xdp"}).`,
      );
    }
    if (!isPlainObject(raw)) {
      throw new AdtError('SFPF "source" must be a JSON object.');
    }
    parsedInput = raw;
  }

  const layoutBase64 = parsedInput ? resolveFormLayoutBase64(parsedInput) : undefined;

  const existingHeader = isPlainObject(opts.existingAff?.header) ? opts.existingAff.header : {};
  const existingGen = isPlainObject(opts.existingAff?.generalInformation) ? opts.existingAff.generalInformation : {};
  const inputHeader = isPlainObject(parsedInput?.header) ? parsedInput.header : {};
  const inputGen = isPlainObject(parsedInput?.generalInformation) ? parsedInput.generalInformation : {};

  const descriptionCandidate =
    (typeof opts.topLevelDescription === 'string' && opts.topLevelDescription.trim()
      ? opts.topLevelDescription.trim()
      : undefined) ??
    (typeof inputHeader.description === 'string' && inputHeader.description.trim()
      ? inputHeader.description.trim()
      : undefined) ??
    (typeof parsedInput?.description === 'string' && parsedInput.description.trim()
      ? parsedInput.description.trim()
      : undefined) ??
    (typeof existingHeader.description === 'string' && existingHeader.description.trim()
      ? existingHeader.description.trim()
      : undefined);

  if (descriptionCandidate && descriptionCandidate.length > 60) {
    throw new AdtError(`SFPF description exceeds SAP's 60-character limit (${descriptionCandidate.length} chars).`);
  }

  const rawDataprovider =
    (typeof opts.topLevelServiceDefinition === 'string' && opts.topLevelServiceDefinition.trim()
      ? opts.topLevelServiceDefinition.trim()
      : undefined) ??
    (typeof inputGen.dataprovider === 'string' && inputGen.dataprovider.trim()
      ? inputGen.dataprovider.trim()
      : undefined) ??
    (typeof parsedInput?.dataprovider === 'string' && parsedInput.dataprovider.trim()
      ? parsedInput.dataprovider.trim()
      : undefined) ??
    (typeof parsedInput?.serviceDefinition === 'string' && parsedInput.serviceDefinition.trim()
      ? parsedInput.serviceDefinition.trim()
      : undefined) ??
    (typeof existingGen.dataprovider === 'string' && existingGen.dataprovider.trim()
      ? existingGen.dataprovider.trim()
      : undefined);

  // On create with neither source, serviceDefinition, nor layout, allow metadata-only creation like other SDOs.
  if (!parsedInput && !opts.topLevelServiceDefinition && !opts.existingAff) {
    return { description: descriptionCandidate };
  }

  const dataprovider = rawDataprovider ? rawDataprovider.toUpperCase() : '';
  if (dataprovider.length > 40) {
    throw new AdtError(`SFPF dataprovider "${dataprovider}" exceeds SAP's 40-character limit.`);
  }

  const originalLanguage =
    (typeof inputHeader.originalLanguage === 'string' && inputHeader.originalLanguage.trim()) ||
    (typeof existingHeader.originalLanguage === 'string' && existingHeader.originalLanguage.trim()) ||
    'en';

  const abapLanguageVersion =
    (typeof inputHeader.abapLanguageVersion === 'string' && inputHeader.abapLanguageVersion.trim()) ||
    (typeof existingHeader.abapLanguageVersion === 'string' && existingHeader.abapLanguageVersion.trim()) ||
    'cloudDevelopment';

  const fontEmbed =
    asOptionalBoolean(inputGen.fontEmbed) ??
    asOptionalBoolean(parsedInput?.fontEmbed) ??
    asOptionalBoolean(existingGen.fontEmbed) ??
    true;

  const layoutMirroring =
    asOptionalBoolean(inputGen.layoutMirroring) ??
    asOptionalBoolean(parsedInput?.layoutMirroring) ??
    asOptionalBoolean(existingGen.layoutMirroring) ??
    false;

  const reduceDataVolume =
    asOptionalBoolean(inputGen.reduceDataVolume) ??
    asOptionalBoolean(parsedInput?.reduceDataVolume) ??
    asOptionalBoolean(existingGen.reduceDataVolume) ??
    true;

  const header: Record<string, unknown> = {
    description: descriptionCandidate ?? opts.name,
    originalLanguage,
  };
  if (abapLanguageVersion) {
    header.abapLanguageVersion = abapLanguageVersion;
  }

  const affObject: Record<string, unknown> = {
    formatVersion:
      (typeof parsedInput?.formatVersion === 'string' && parsedInput.formatVersion.trim()) ||
      (typeof opts.existingAff?.formatVersion === 'string' && opts.existingAff.formatVersion.trim()) ||
      '1',
    header,
    generalInformation: {
      dataprovider,
      fontEmbed,
      layoutMirroring,
      reduceDataVolume,
    },
  };

  return {
    affObject,
    affJson: `${JSON.stringify(affObject, null, 2)}\n`,
    layoutBase64,
    description: String(header.description),
  };
}

/**
 * Serialize `<actions:actionInput>` per SAP Simple Transformation `SADT_SD_ACTION_INPUT`.
 */
export function buildSdActionInputXml(opts: {
  modelJson: string;
  modelVersion: 'active' | 'inactive';
  parameterJson?: string;
}): string {
  const b64Model = Buffer.from(opts.modelJson, 'utf8').toString('base64');
  const paramBlock =
    opts.parameterJson !== undefined
      ? `  <actions:parameter>\n    <adtcore:content adtcore:type="application/json" adtcore:encoding="base64">${Buffer.from(opts.parameterJson, 'utf8').toString('base64')}</adtcore:content>\n  </actions:parameter>\n`
      : '';
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<actions:actionInput xmlns:actions="http://www.sap.com/adt/actions" xmlns:genericui="http://www.sap.com/adt/genericui" xmlns:adtcore="http://www.sap.com/adt/core">\n` +
    paramBlock +
    `  <genericui:modelInstance>\n` +
    `    <genericui:source>\n` +
    `      <adtcore:content adtcore:type="application/json" adtcore:encoding="base64">${b64Model}</adtcore:content>\n` +
    `    </genericui:source>\n` +
    `    <genericui:context>\n` +
    `      <genericui:contextEntry key="model_version" value="${escapeXmlAttr(opts.modelVersion)}"/>\n` +
    `    </genericui:context>\n` +
    `  </genericui:modelInstance>\n` +
    `</actions:actionInput>`
  );
}

export interface SdActionResultParsed {
  status: string;
  shortText?: string;
  longText?: string;
  fileText?: string;
}

function extractTextNode(node: unknown): string | undefined {
  if (typeof node === 'string') return node;
  if (isPlainObject(node) && typeof node['#text'] === 'string') return node['#text'];
  return undefined;
}

/**
 * Parse `<actions:actionResult>` per SAP Simple Transformation `SADT_SD_ACTION_RESULT`,
 * including Base64 `<genericui:uiInfo><genericui:content>` `{"file":"<base64>"}` payloads.
 */
export function parseSdActionResultXml(xml: string): SdActionResultParsed {
  const parsed = parseXml(xml);
  const root = isPlainObject(parsed.actionResult) ? parsed.actionResult : {};
  const status = typeof root['@_status'] === 'string' && root['@_status'] ? root['@_status'] : 'OK';

  const message = isPlainObject(root.message) ? root.message : undefined;
  const shortText = message ? extractTextNode(message.shortText) : undefined;
  const longText = message ? extractTextNode(message.longText) : undefined;

  let fileText: string | undefined;
  const uiInfo = isPlainObject(root.uiInfo) ? root.uiInfo : undefined;
  const outerContent = uiInfo && isPlainObject(uiInfo.content) ? uiInfo.content : undefined;
  const innerContent = outerContent ? outerContent.content : undefined;
  const rawPayload = extractTextNode(innerContent);
  const encoding =
    isPlainObject(innerContent) && typeof innerContent['@_encoding'] === 'string'
      ? innerContent['@_encoding'].toLowerCase()
      : '';

  if (rawPayload) {
    const jsonStr = encoding === 'base64' ? Buffer.from(rawPayload.trim(), 'base64').toString('utf8') : rawPayload;
    try {
      const data: unknown = JSON.parse(jsonStr);
      if (isPlainObject(data) && typeof data.file === 'string' && data.file.length > 0) {
        fileText = Buffer.from(data.file, 'base64').toString('utf8');
      }
    } catch {
      // Ignore non-JSON UI content payloads.
    }
  }

  return { status, shortText, longText, fileText };
}

/**
 * Download either the `.xdp` form layout (`download`) or the `.xsd` data schema (`downloadxsd`)
 * for an `SFPF` Form Object.
 */
export async function downloadFormObjectArtifact(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
  kind: 'layout' | 'xsd',
  version?: 'active' | 'inactive',
  metadataContentType?: string,
): Promise<string> {
  checkOperation(safety, OperationType.Read, 'DownloadFormObjectArtifact');
  const sdo = await getServerDrivenObject(http, safety, 'SFPF', name, version, metadataContentType);
  const modelVersion: 'active' | 'inactive' = sdo.version === 'inactive' ? 'inactive' : 'active';
  const modelJson = typeof sdo.source === 'string' ? sdo.source : JSON.stringify(sdo.source);
  const objUrl = serverDrivenObjectUrl('SFPF', name);
  const actionName = kind === 'xsd' ? 'downloadxsd' : 'download';

  const body = buildSdActionInputXml({ modelJson, modelVersion });
  const resp = await http.post(`${objUrl}/actions/${actionName}`, body, ACTION_SIMPLE_INPUT_V1, {
    Accept: ACTION_SIMPLE_RESULT_V1,
  });

  const result = parseSdActionResultXml(resp.body);
  if (result.status.toUpperCase() !== 'OK') {
    const detail = [result.shortText, result.longText].filter(Boolean).join(' — ');
    throw new AdtError(
      `SAP Form Object ${actionName} failed for ${name}${detail ? `: ${detail}` : ` (status=${result.status})`}.`,
    );
  }
  if (!result.fileText) {
    throw new AdtError(
      kind === 'layout'
        ? `Form Object ${name} has no uploaded XDP layout in its ${modelVersion} version.`
        : `Form Object ${name} returned an empty XSD schema.`,
    );
  }
  return result.fileText;
}

/**
 * Upload an `.xdp` layout (Base64) to an `SFPF` Form Object via `POST .../actions/upload`.
 * Callers should save `/source/main` first so an `inactive` version exists in `FPCONTEXT` and `FPLAYOUTT`.
 */
export async function uploadFormObjectLayout(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
  modelJson: string,
  layoutBase64: string,
  modelVersion: 'active' | 'inactive' = 'inactive',
): Promise<string> {
  checkOperation(safety, OperationType.Update, 'UploadFormObjectLayout');
  const objUrl = serverDrivenObjectUrl('SFPF', name);
  const parameterJson = JSON.stringify({ file: layoutBase64 });
  const body = buildSdActionInputXml({ modelJson, modelVersion, parameterJson });
  const resp = await http.post(`${objUrl}/actions/upload`, body, ACTION_SIMPLE_INPUT_V1, {
    Accept: ACTION_SIMPLE_RESULT_V1,
  });
  const result = parseSdActionResultXml(resp.body);
  if (result.status.toUpperCase() !== 'OK') {
    const detail = [result.shortText, result.longText].filter(Boolean).join(' — ');
    throw new AdtError(
      `SAP Form Object XDP layout upload failed for ${name}${detail ? `: ${detail}` : ` (status=${result.status})`}.`,
    );
  }
  return result.shortText ?? 'The file is uploaded successfully';
}
