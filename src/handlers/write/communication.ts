import type { AdtClient } from '../../adt/client.js';
import {
  type CommunicationObjectType,
  communicationObjectAvailable,
  communicationObjectUnavailableMessage,
  communicationObjectUrl,
  createCommunicationObject,
  deleteCommunicationObject,
  needsCommunicationFollowUpSave,
  parseCommunicationSource,
  publishCommunicationScenario,
  updateCommunicationObject,
} from '../../adt/communication-objects.js';
import { checkPackage } from '../../adt/safety.js';
import type { CachingLayer } from '../../cache/caching-layer.js';
import type { ServerConfig } from '../../server/types.js';
import { type CacheSecurityContext, invalidateInactiveList } from '../cache-security.js';
import { errorResult, type ToolResult, textResult } from '../shared.js';
import { enforceAllowedPackageForObjectUrl } from '../write-helpers.js';
import { resolveCreateTransport } from './create-transport.js';

const METADATA_ACCEPT = 'application/vnd.sap.adt.blues.v1+xml';

/**
 * SAPWrite for Communication Scenarios (SCO1) and Outbound Services (SCO3).
 * Supports create, update, and delete. For SCO1, setting `"publish": true` in `source`
 * also invokes SAP's "Publish Locally" endpoint (`/sap/bc/adt/aps/cloud/com/sco1/$publish`).
 */
export async function writeCommunicationObject(
  client: AdtClient,
  action: string,
  type: CommunicationObjectType,
  name: string,
  args: Record<string, unknown>,
  config: ServerConfig,
  cachingLayer: CachingLayer | undefined,
  cacheSecurity: CacheSecurityContext,
): Promise<ToolResult> {
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return errorResult(`SAPWrite type=${type} supports create, update and delete.`);
  }
  if (!communicationObjectAvailable(client.http, type)) {
    return errorResult(communicationObjectUnavailableMessage(type));
  }
  const url = communicationObjectUrl(type, name);
  const label = `Operations on ${type} '${name}'`;
  let transport = args.transport as string | undefined;
  const invalidate = () => {
    cachingLayer?.invalidate(type, name, 'all');
    invalidateInactiveList(cachingLayer, client, cacheSecurity);
  };

  if (action === 'delete') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    try {
      const result = await deleteCommunicationObject(client.http, client.safety, type, name, transport);
      return textResult(`Deleted ${type} ${name}${result.transport ? ` (transport ${result.transport})` : ''}.`);
    } finally {
      invalidate();
    }
  }

  const source = typeof args.source === 'string' ? args.source : '';
  const { definition, ignored } = source.trim()
    ? parseCommunicationSource(type, source)
    : { definition: {}, ignored: [] as string[] };
  if (typeof args.description === 'string' && definition.description === undefined) {
    definition.description = args.description;
  }
  const ignoredNote = ignored.length ? ` Read-only fields were not changed: ${ignored.join(', ')}.` : '';

  if (action === 'update') {
    await enforceAllowedPackageForObjectUrl(client, url, label, METADATA_ACCEPT);
    const shouldPublish = type === 'SCO1' && definition.publish === true;
    const hasFieldsToSave = Object.keys(definition).some((k) => k !== 'publish');
    if (!hasFieldsToSave && !shouldPublish) {
      return errorResult(`SAPWrite update for ${type} ${name}: source changes nothing.${ignoredNote}`);
    }
    try {
      if (hasFieldsToSave) {
        await updateCommunicationObject(client.http, client.safety, type, name, definition, transport);
      }
      if (shouldPublish) {
        await publishCommunicationScenario(client.http, client.safety, name);
      }
    } finally {
      invalidate();
    }
    const pubNote = shouldPublish ? ' Published locally.' : '';
    return textResult(`Saved ${type} ${name}.${pubNote}${ignoredNote}`);
  }

  const pkg = String(args.package ?? '$TMP');
  await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());
  if (!transport) {
    const resolved = await resolveCreateTransport(client, url, pkg, config.minimalErrors);
    if (resolved.error) return errorResult(resolved.error);
    transport = resolved.transport;
  }
  const shouldPublish = type === 'SCO1' && definition.publish === true;
  try {
    await createCommunicationObject(client.http, client.safety, type, name, {
      package: pkg,
      description: definition.description ?? name,
      definition,
      transport,
    });
    if (needsCommunicationFollowUpSave(type, definition)) {
      await updateCommunicationObject(client.http, client.safety, type, name, definition, transport);
    }
    if (shouldPublish) {
      await publishCommunicationScenario(client.http, client.safety, name);
    }
  } finally {
    invalidate();
  }
  const pubNote = shouldPublish ? ' Published locally.' : '';
  return textResult(
    `Created ${type} ${name} in package ${pkg}${transport ? ` (transport ${transport})` : ''}.${pubNote}${ignoredNote}`,
  );
}
