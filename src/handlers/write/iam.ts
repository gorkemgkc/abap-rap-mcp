import type { AdtClient } from '../../adt/client.js';
import {
  createCloudIamObject,
  deleteCloudIamObject,
  iamObjectUrl,
  needsCloudIamFollowUpUpdate,
  parseCloudIamSource,
  publishCloudIamObject,
  updateCloudIamObject,
} from '../../adt/iam-cloud.js';
import type { LocalIamCreateType } from '../../adt/iam-definition-type.js';
import { checkPackage } from '../../adt/safety.js';
import type { CachingLayer } from '../../cache/caching-layer.js';
import type { ServerConfig } from '../../server/types.js';
import { type CacheSecurityContext, invalidateInactiveList } from '../cache-security.js';
import { errorResult, textResult } from '../shared.js';
import { enforceAllowedPackageForObjectUrl } from '../write-helpers.js';
import { resolveCreateTransport } from './create-transport.js';

const METADATA_ACCEPT = 'application/vnd.sap.adt.blues.v1+xml';

export async function writeLocalIamObject(
  client: AdtClient,
  type: LocalIamCreateType,
  name: string,
  args: Record<string, unknown>,
  cachingLayer: CachingLayer | undefined,
  cacheSecurity: CacheSecurityContext,
  config?: ServerConfig,
) {
  const action = String(args.action ?? '');
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return errorResult(`${type} supports create, update, and delete.`);
  }
  const url = iamObjectUrl(type, name);
  const label = `Operations on ${type} '${name}'`;
  let transport = typeof args.transport === 'string' ? args.transport.trim() || undefined : undefined;
  const invalidate = () => {
    cachingLayer?.invalidate(type, name, 'all');
    invalidateInactiveList(cachingLayer, client, cacheSecurity);
  };

  if (action === 'delete') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    try {
      const res = await deleteCloudIamObject(client.http, client.safety, type, name, transport);
      return textResult(`Deleted ${type} ${name.toUpperCase()}${res.transport ? ` (transport ${res.transport})` : ''}.`);
    } finally {
      invalidate();
    }
  }

  const rawSource = typeof args.source === 'string' ? args.source : '';
  const def = parseCloudIamSource(type, rawSource);
  if (typeof args.description === 'string' && def.description === undefined) {
    def.description = args.description;
  }
  const shouldPublish = (type === 'SIA1' || type === 'SIA6') && def.publish === true;

  if (action === 'update') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    const hasFields = needsCloudIamFollowUpUpdate(type, def) || def.description !== undefined;
    if (!hasFields && !shouldPublish) {
      return errorResult(`SAPWrite update for ${type} ${name}: source changes nothing.`);
    }
    try {
      if (hasFields) {
        await updateCloudIamObject(client.http, client.safety, type, name, def, transport);
      }
      if (shouldPublish && (type === 'SIA1' || type === 'SIA6')) {
        await publishCloudIamObject(client.http, client.safety, type, name);
      }
    } finally {
      invalidate();
    }
    return textResult(`Saved ${type} ${name.toUpperCase()}.${shouldPublish ? ' Published locally.' : ''}`);
  }

  // action === 'create'
  const pkg = String(args.package ?? '').trim().toUpperCase();
  if (!pkg) return errorResult(`${type} create requires "package" (e.g. ZMY_PKG).`);
  await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());
  if (!transport) {
    const resolved = await resolveCreateTransport(client, url, pkg, Boolean(config?.minimalErrors));
    if (resolved.error) return errorResult(resolved.error);
    transport = resolved.transport;
  }

  try {
    await createCloudIamObject(client, type, name, pkg, def.description ?? name.toUpperCase(), def, transport);
    if (needsCloudIamFollowUpUpdate(type, def)) {
      await updateCloudIamObject(client.http, client.safety, type, name, def, transport);
    }
    if (shouldPublish && (type === 'SIA1' || type === 'SIA6')) {
      await publishCloudIamObject(client.http, client.safety, type, name);
    }
  } finally {
    invalidate();
  }

  return textResult(
    `Created ${type} ${name.toUpperCase()} in package ${pkg}${transport ? ` (transport ${transport})` : ''}.${shouldPublish ? ' Published locally.' : ''}`,
  );
}
