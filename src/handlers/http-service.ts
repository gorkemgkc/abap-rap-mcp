import type { AdtClient } from '../adt/client.js';
import {
  createHttpService,
  deleteHttpService,
  getHttpService,
  httpServiceAvailable,
  httpServiceObjectUrl,
  parseHttpServiceSource,
  publishHttpService,
  updateHttpService,
} from '../adt/http-services.js';
import { checkPackage } from '../adt/safety.js';
import type { CachingLayer } from '../cache/caching-layer.js';
import type { ServerConfig } from '../server/types.js';
import { type CacheSecurityContext, invalidateInactiveList } from './cache-security.js';
import { errorResult, type ToolResult, textResult, toolJson } from './shared.js';
import { enforceAllowedPackageForObjectUrl } from './write-helpers.js';
import { resolveCreateTransport } from './write/create-transport.js';

const METADATA_ACCEPT = 'application/vnd.sap.adt.uconn.http.v1+xml, application/xml';

export async function readHttpService(client: AdtClient, args: Record<string, unknown>): Promise<ToolResult> {
  const name = String(args.name ?? '').trim();
  if (!name) return errorResult('Missing required "name" parameter for SAPRead type=HTTP.');
  if (!httpServiceAvailable(client.http)) {
    return errorResult('HTTP services (UCON) are not advertised in ADT discovery on this system.');
  }
  const info = await getHttpService(client.http, client.safety, name);
  if (!info.package) {
    const [lookup] = await client.lookupObjects([name], { objectTypes: ['HTTP'] }).catch(() => []);
    const pkg = lookup?.matches?.[0]?.packageName;
    if (pkg) info.package = pkg;
  }
  return textResult(toolJson(info));
}

export async function writeHttpServiceObject(
  client: AdtClient,
  action: string,
  name: string,
  args: Record<string, unknown>,
  config: ServerConfig,
  cachingLayer: CachingLayer | undefined,
  cacheSecurity: CacheSecurityContext,
): Promise<ToolResult> {
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return errorResult('SAPWrite type=HTTP supports create, update, and delete.');
  }
  if (!httpServiceAvailable(client.http)) {
    return errorResult('HTTP services (UCON) are not advertised in ADT discovery on this system.');
  }
  const url = httpServiceObjectUrl(name);
  const label = `Operations on HTTP '${name}'`;
  let transport = typeof args.transport === 'string' ? args.transport.trim() || undefined : undefined;
  const invalidate = () => {
    cachingLayer?.invalidate('HTTP', name, 'all');
    invalidateInactiveList(cachingLayer, client, cacheSecurity);
  };

  if (action === 'delete') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    try {
      const res = await deleteHttpService(client.http, client.safety, name, transport);
      return textResult(`Deleted HTTP service ${name.toUpperCase()}${res.transport ? ` (transport ${res.transport})` : ''}.`);
    } finally {
      invalidate();
    }
  }

  const def = parseHttpServiceSource(typeof args.source === 'string' ? args.source : '');
  if (typeof args.description === 'string' && def.description === undefined) {
    def.description = args.description;
  }

  if (action === 'update') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    const hasFields = def.description !== undefined || def.handlerClass !== undefined;
    if (!hasFields && !def.publish) {
      return errorResult(`SAPWrite update for HTTP ${name}: provide handlerClass, description, or publish=true.`);
    }
    try {
      if (hasFields) {
        await updateHttpService(client.http, client.safety, name, def, transport);
      }
      if (def.publish) {
        await publishHttpService(client.http, client.safety, name);
      }
    } finally {
      invalidate();
    }
    return textResult(`Saved HTTP service ${name.toUpperCase()}.${def.publish ? ' Published locally.' : ''}`);
  }

  const pkg = String(args.package ?? '').trim().toUpperCase();
  if (!pkg) return errorResult('HTTP service create requires "package" (e.g. ZMY_PKG).');
  await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());
  if (!transport) {
    const resolved = await resolveCreateTransport(client, url, pkg, config.minimalErrors);
    if (resolved.error) return errorResult(resolved.error);
    transport = resolved.transport;
  }
  try {
    await createHttpService(client.http, client.safety, name, {
      package: pkg,
      description: def.description ?? name.toUpperCase(),
      handlerClass: def.handlerClass,
      transport,
    });
    if (def.publish) {
      await publishHttpService(client.http, client.safety, name);
    }
  } finally {
    invalidate();
  }
  return textResult(
    `Created HTTP service ${name.toUpperCase()} in package ${pkg}${transport ? ` (transport ${transport})` : ''}.${def.publish ? ' Published locally.' : ''}`,
  );
}
