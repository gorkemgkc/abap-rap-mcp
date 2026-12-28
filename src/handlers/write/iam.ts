import type { AdtClient } from '../../adt/client.js';
import {
  createCloudIamObject,
  deleteCloudIamObject,
  hasCloudIamUpdateChanges,
  iamObjectUrl,
  needsCloudIamFollowUpUpdate,
  parseCloudIamSource,
  publishCloudIamObject,
  updateCloudIamObject,
} from '../../adt/iam-cloud.js';
import { isPublishableIamType, type LocalIamCreateType } from '../../adt/iam-definition-type.js';
import { checkOperation, checkPackage, OperationType } from '../../adt/safety.js';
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
  const opType =
    action === 'delete' ? OperationType.Delete : action === 'update' ? OperationType.Update : OperationType.Create;
  checkOperation(client.safety, opType, `${action[0]!.toUpperCase()}${action.slice(1)}${type}`);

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
  // Allow top-level typeName / domainName / searchHelp convenience on AUTH create/update
  if (type === 'AUTH') {
    const fallbackDe = args.typeName ?? args.domainName;
    if (typeof fallbackDe === 'string' && fallbackDe.trim() && def.dataElement === undefined) {
      def.dataElement = fallbackDe.trim().toUpperCase();
    }
    if (typeof args.searchHelp === 'string' && args.searchHelp.trim() && def.searchHelp === undefined) {
      def.searchHelp = args.searchHelp.trim().toUpperCase();
    }
  }
  const shouldPublish = isPublishableIamType(type) && def.publish === true;

  if (action === 'update') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    const hasFields = hasCloudIamUpdateChanges(type, def);
    if (!hasFields && !shouldPublish) {
      return errorResult(`SAPWrite update for ${type} ${name}: source changes nothing.`);
    }
    try {
      if (hasFields) {
        await updateCloudIamObject(client.http, client.safety, type, name, def, transport);
      }
      if (shouldPublish && isPublishableIamType(type)) {
        await publishCloudIamObject(client.http, client.safety, type, name);
      }
    } finally {
      invalidate();
    }
    return textResult(`Saved ${type} ${name.toUpperCase()}.${shouldPublish ? ' Published locally.' : ''}`);
  }

  // action === 'create'
  if (type === 'SIA7' && (!def.catalogId || !def.appId)) {
    return errorResult('Creating SIA7 requires `source` with `{"catalogId": "Z...", "appId": "Z..."}`.');
  }
  if (type === 'SIA9' && (!def.roleTemplateId || !def.catalogId)) {
    return errorResult(
      'Creating SIA9 requires `source` with `{"roleTemplateId": "Z_BR_...", "catalogId": "Z_BC_..."}`.',
    );
  }
  if (type === 'AUTH' && !def.dataElement && !def.xml) {
    return errorResult('Creating AUTH requires `source` with `{"dataElement": "ZDE_..."}` (or `typeName`).');
  }
  if (type === 'SIA5' && !def.authField && !def.xml && name.trim().length > 10) {
    return errorResult(
      'Creating SIA5 requires `source` with `{"authField": "Z_AUTH_FLD"}` (the 1–10 char AUTH field name).',
    );
  }

  const pkg = String(args.package ?? '').trim().toUpperCase();
  if (!pkg) return errorResult(`${type} create requires "package" (e.g. ZMY_PKG).`);
  await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());
  if (!transport) {
    const resolved = await resolveCreateTransport(client, url, pkg, Boolean(config?.minimalErrors));
    if (resolved.error) return errorResult(resolved.error);
    transport = resolved.transport;
  }

  const defaultDesc = type === 'SIA9' ? (def.catalogId ?? name.toUpperCase()) : name.toUpperCase();
  try {
    await createCloudIamObject(client, type, name, pkg, def.description ?? defaultDesc, def, transport);
    if (needsCloudIamFollowUpUpdate(type, def)) {
      await updateCloudIamObject(client.http, client.safety, type, name, def, transport);
    }
    if (shouldPublish && isPublishableIamType(type)) {
      await publishCloudIamObject(client.http, client.safety, type, name);
    }
  } finally {
    invalidate();
  }

  return textResult(
    `Created ${type} ${name.toUpperCase()} in package ${pkg}${transport ? ` (transport ${transport})` : ''}.${shouldPublish ? ' Published locally.' : ''}`,
  );
}
