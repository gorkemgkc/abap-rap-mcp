/**
 * OData client for SAP ABAP Repository Service (UI5 / Fiori BSP app deployment & inspection).
 *
 * Endpoints under `/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV`:
 *   GET    /Repositories('<NAME>')?$format=json
 *   POST   /Repositories[?TestMode=true]           (create new BSP/UI5 app from Base64 zip)
 *   PUT    /Repositories('<NAME>')[?TestMode=true] (update existing BSP/UI5 app from Base64 zip)
 *   DELETE /Repositories('<NAME>')[?TransportRequest=...]
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { AdtApiError, AdtError } from './errors.js';
import type { AdtHttpClient, AdtResponse } from './http.js';
import { checkOperation, OperationType, type SafetyConfig } from './safety.js';
import type { BspDeployInfo } from './types.js';
import { escapeXmlAttr } from './xml-parser.js';

export const SERVICE_PATH = '/sap/opu/odata/UI5/ABAP_REPOSITORY_SRV';

const EXCLUDED_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.idea', '.vscode']);
const EXCLUDED_FILES = new Set(['.DS_Store', 'Thumbs.db']);

export async function getAppInfo(
  http: AdtHttpClient,
  safety: SafetyConfig,
  appName: string,
): Promise<BspDeployInfo | undefined> {
  checkOperation(safety, OperationType.Read, 'GetBSPDeployInfo');

  const path = `${SERVICE_PATH}/Repositories('${encodeURIComponent(appName)}')?$format=json`;
  let resp: AdtResponse;
  try {
    resp = await http.get(path, {
      Accept: 'application/json',
    });
  } catch (err) {
    if (err instanceof AdtApiError && err.statusCode === 404) {
      return undefined;
    }
    throw err;
  }

  const data = JSON.parse(resp.body);
  const d = data.d;
  if (!d) throw new Error('Unexpected OData response: missing "d" property');
  return {
    name: d.Name ?? '',
    package: d.Package ?? '',
    description: d.Description ?? '',
    info: d.Info ?? '',
  };
}

function walkFiles(rootDir: string, currentDir = rootDir, out: Array<{ relPath: string; fullPath: string }> = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      walkFiles(rootDir, join(currentDir, entry.name), out);
    } else if (entry.isFile()) {
      if (EXCLUDED_FILES.has(entry.name)) continue;
      const fullPath = join(currentDir, entry.name);
      const relPath = relative(rootDir, fullPath).split(sep).join(posix.sep);
      out.push({ relPath, fullPath });
    }
  }
  return out;
}

/**
 * Build a standard PKZIP archive (deflate, UTF-8 filenames) in memory from a directory
 * using Node's built-in `node:zlib` (zero external dependencies) and return Base64.
 */
export function buildZipBase64FromDirectory(sourceDir: string): { base64: string; fileCount: number; totalBytes: number } {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(sourceDir);
  } catch {
    throw new AdtError(`UI5 deploy source directory does not exist: ${sourceDir}`);
  }
  if (!st.isDirectory()) {
    throw new AdtError(`UI5 deploy source path is not a directory: ${sourceDir}`);
  }
  const files = walkFiles(sourceDir);
  if (files.length === 0) {
    throw new AdtError(`UI5 deploy source directory is empty: ${sourceDir}`);
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  let totalBytes = 0;

  for (const file of files) {
    const raw = readFileSync(file.fullPath);
    totalBytes += raw.length;
    const compressed = deflateRawSync(raw);
    const crc = crc32(raw) >>> 0;
    const nameBuf = Buffer.from(file.relPath, 'utf-8');

    // Local file header (30 bytes + filename)
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // signature
    local.writeUInt16LE(20, 4); // version needed (2.0)
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // compression method: deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length

    localParts.push(local, nameBuf, compressed);

    // Central directory header (46 bytes + filename)
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 flag
    central.writeUInt16LE(8, 10); // deflate
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42); // local header offset

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const zipBuf = Buffer.concat([...localParts, centralBuf, eocd]);
  return { base64: zipBuf.toString('base64'), fileCount: files.length, totalBytes };
}

export function buildUi5DeployAtomXml(opts: {
  name: string;
  description: string;
  package: string;
  transport?: string;
  zipBase64: string;
}): string {
  const tr = opts.transport ? `<d:TransportRequest>${escapeXmlAttr(opts.transport)}</d:TransportRequest>` : '<d:TransportRequest/>';
  return `<?xml version="1.0" encoding="UTF-8"?>
<entry xmlns="http://www.w3.org/2005/Atom"
       xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
       xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices">
  <category term="/UI5/ABAP_REPOSITORY_SRV.Repository" scheme="http://schemas.microsoft.com/ado/2007/08/dataservices/scheme"/>
  <content type="application/xml">
    <m:properties>
      <d:Name>${escapeXmlAttr(opts.name.toUpperCase())}</d:Name>
      <d:Package>${escapeXmlAttr(opts.package.toUpperCase())}</d:Package>
      <d:Description>${escapeXmlAttr(opts.description)}</d:Description>
      ${tr}
      <d:ZipArchive>${opts.zipBase64}</d:ZipArchive>
      <d:Info/>
    </m:properties>
  </content>
</entry>`;
}

export interface Ui5DeployResult {
  operation: 'created' | 'updated';
  name: string;
  package: string;
  transport?: string;
  fileCount: number;
  totalBytes: number;
  testMode: boolean;
}

export async function deployUi5App(
  http: AdtHttpClient,
  safety: SafetyConfig,
  opts: {
    name: string;
    package: string;
    description: string;
    transport?: string;
    sourceDir: string;
    testMode?: boolean;
  },
): Promise<Ui5DeployResult> {
  const existing = await getAppInfo(http, safety, opts.name);
  checkOperation(safety, existing ? OperationType.Update : OperationType.Create, 'DeployBSPApp');

  const { base64, fileCount, totalBytes } = buildZipBase64FromDirectory(opts.sourceDir);
  const body = buildUi5DeployAtomXml({
    name: opts.name,
    description: opts.description,
    package: opts.package,
    transport: opts.transport,
    zipBase64: base64,
  });

  const query = opts.testMode ? '?TestMode=true' : '';
  const headers: Record<string, string> = {
    Accept: 'application/atom+xml, application/xml, application/json',
  };
  if (opts.transport) {
    headers.TransportRequest = opts.transport;
  }

  if (existing) {
    const path = `${SERVICE_PATH}/Repositories('${encodeURIComponent(opts.name.toUpperCase())}')${query}`;
    await http.put(path, body, 'application/atom+xml;type=entry;charset=utf-8', headers, {
      fetchTimeoutMs: 300_000,
    });
    return {
      operation: 'updated',
      name: opts.name.toUpperCase(),
      package: existing.package || opts.package.toUpperCase(),
      transport: opts.transport,
      fileCount,
      totalBytes,
      testMode: Boolean(opts.testMode),
    };
  }

  const path = `${SERVICE_PATH}/Repositories${query}`;
  await http.post(path, body, 'application/atom+xml;type=entry;charset=utf-8', headers, {
    fetchTimeoutMs: 300_000,
  });
  return {
    operation: 'created',
    name: opts.name.toUpperCase(),
    package: opts.package.toUpperCase(),
    transport: opts.transport,
    fileCount,
    totalBytes,
    testMode: Boolean(opts.testMode),
  };
}

export async function deleteUi5App(
  http: AdtHttpClient,
  safety: SafetyConfig,
  name: string,
  transport?: string,
): Promise<void> {
  checkOperation(safety, OperationType.Delete, 'DeleteBSPApp');
  const query = transport ? `?TransportRequest='${encodeURIComponent(transport)}'` : '';
  const path = `${SERVICE_PATH}/Repositories('${encodeURIComponent(name.toUpperCase())}')${query}`;
  const headers: Record<string, string> = {};
  if (transport) headers.TransportRequest = transport;
  await http.delete(path, headers, { fetchTimeoutMs: 180_000 });
}
