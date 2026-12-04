import type { AdtClient } from '../../adt/client.js';
import { activate } from '../../adt/devtools.js';
import { AdtError } from '../../adt/errors.js';
import { buildOrMergeSfpfAffJson, uploadFormObjectLayout } from '../../adt/form-objects.js';
import { checkPackage } from '../../adt/safety.js';
import {
  createServerDrivenObject,
  ensureServerDrivenSupport,
  getServerDrivenObject,
  serverDrivenObjectUrl,
  serverDrivenUnavailableMessage,
  updateServerDrivenObjectSource,
} from '../../adt/server-driven.js';
import type { CachingLayer } from '../../cache/caching-layer.js';
import type { ServerConfig } from '../../server/types.js';
import { type CacheSecurityContext, invalidateInactiveList } from '../cache-security.js';
import { errorResult, type ToolResult, textResult } from '../shared.js';
import { enforceAllowedPackageForObjectUrl } from '../write-helpers.js';
import { resolveCreateTransport } from './create-transport.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * SAPWrite handler for ABAP Cloud Form Objects (`SFPF` / `SFPF/5F`).
 *
 * Supports:
 * - Creating a Form Object (`POST /sap/bc/adt/formobjects/sfpf5f`)
 * - Binding/updating its RAP Service Definition (`SRVD`) via `generalInformation.dataprovider`
 *   (or shorthand `serviceDefinition` / `dataprovider`)
 * - Uploading an `.xdp` Adobe layout via `layoutPath`, `layoutXml`, or `layoutBase64` in `source`
 * - Optional inline activation via `activate: true`
 */
export async function writeFormObject(
  client: AdtClient,
  action: 'create' | 'update',
  name: string,
  args: Record<string, unknown>,
  config: ServerConfig,
  cachingLayer: CachingLayer | undefined,
  cacheSecurity: CacheSecurityContext,
): Promise<ToolResult> {
  const support = await ensureServerDrivenSupport(client.http, client.safety, 'SFPF');
  if (!support) return errorResult(serverDrivenUnavailableMessage('SAPWrite', 'SFPF'));

  const objUrl = serverDrivenObjectUrl('SFPF', name);
  const { metadataContentType } = support;
  let transport = args.transport as string | undefined;
  const rawSource = typeof args.source === 'string' ? args.source : undefined;
  const topLevelDescription = typeof args.description === 'string' ? args.description : undefined;
  const topLevelServiceDefinition = typeof args.serviceDefinition === 'string' ? args.serviceDefinition : undefined;
  const shouldActivate = args.activate === true;

  const invalidate = (): void => {
    try {
      invalidateInactiveList(cachingLayer, client, cacheSecurity);
      cachingLayer?.invalidate('SFPF', name, 'all');
    } catch {
      // Best-effort cache invalidation.
    }
  };

  if (action === 'create') {
    const pkg = String(args.package ?? '$TMP');
    await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());

    let parsed: ReturnType<typeof buildOrMergeSfpfAffJson>;
    try {
      parsed = buildOrMergeSfpfAffJson({
        name,
        rawSource,
        topLevelDescription,
        topLevelServiceDefinition,
      });
    } catch (err) {
      return errorResult(err instanceof Error ? err.message : String(err));
    }

    const dataprovider = isPlainObject(parsed.affObject?.generalInformation)
      ? String(parsed.affObject.generalInformation.dataprovider ?? '')
      : '';
    if (parsed.affJson && !dataprovider) {
      return errorResult(
        `Creating SFPF ${name} with source/layout requires a RAP Service Definition in "serviceDefinition" or source "dataprovider".`,
      );
    }

    if (!transport) {
      const resolved = await resolveCreateTransport(client, objUrl, pkg, config.minimalErrors);
      if (resolved.error) return errorResult(resolved.error);
      transport = resolved.transport;
    }

    await createServerDrivenObject(client.http, client.safety, 'SFPF', name, {
      package: pkg,
      description: parsed.description ?? topLevelDescription ?? name,
      transport,
      metadataContentType,
    });

    const steps: string[] = [`Created SFPF ${name} in package ${pkg}`];
    try {
      if (parsed.affJson) {
        await updateServerDrivenObjectSource(client.http, client.safety, 'SFPF', name, parsed.affJson, { transport });
        steps.push(`bound dataprovider ${dataprovider}`);
      }
      if (parsed.layoutBase64) {
        const modelJson =
          parsed.affJson ??
          JSON.stringify((await getServerDrivenObject(client.http, client.safety, 'SFPF', name, undefined, metadataContentType)).source);
        await uploadFormObjectLayout(client.http, client.safety, name, modelJson, parsed.layoutBase64, 'inactive');
        steps.push('uploaded XDP layout');
      }
      if (shouldActivate) {
        const act = await activate(client.http, client.safety, objUrl, { name });
        if (!act.success) {
          const msgs = act.messages.join('; ');
          return errorResult(
            `${steps.join(', ')}, but activation failed${msgs ? `: ${msgs}` : '.'} Fix any reported issues and run SAPActivate(type="SFPF", name="${name}").`,
          );
        }
        cachingLayer?.markActivated('SFPF', name);
        steps.push('activated');
      }
    } catch (cause) {
      const err = cause instanceof AdtError ? cause : new AdtError(cause instanceof Error ? cause.message : String(cause));
      err.creationOutcome = 'confirmed';
      err.extraHint = `SFPF ${name} was created in package ${pkg} (${steps.join(', ')}), but a follow-up step failed. Inspect with SAPRead(type="SFPF", name="${name}") and continue with SAPWrite(action="update") — do not repeat create.`;
      throw err;
    } finally {
      invalidate();
    }

    const nextHint = shouldActivate
      ? ''
      : parsed.layoutBase64
        ? `\nNext step: SAPActivate(type="SFPF", name="${name}").`
        : `\nNote: Upload an .xdp layout before activating (SAPWrite action="update", type="SFPF", source='{"layoutPath":"..."}').`;
    return textResult(`${steps.join(', ')}.${nextHint}`);
  }

  // action === 'update'
  if (!rawSource?.trim() && !topLevelServiceDefinition?.trim() && !topLevelDescription?.trim()) {
    return errorResult(
      `SAPWrite update for SFPF ${name} requires "source" (AFF JSON or shorthand like {"dataprovider":"...","layoutPath":"..."}) or "serviceDefinition".`,
    );
  }

  await enforceAllowedPackageForObjectUrl(client, objUrl, `Operations on SFPF '${name}'`, metadataContentType);
  const existing = await getServerDrivenObject(client.http, client.safety, 'SFPF', name, undefined, metadataContentType);
  const existingAff = isPlainObject(existing.source) ? existing.source : undefined;

  let parsed: ReturnType<typeof buildOrMergeSfpfAffJson>;
  try {
    parsed = buildOrMergeSfpfAffJson({
      name,
      rawSource,
      topLevelDescription,
      topLevelServiceDefinition,
      existingAff,
    });
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }

  if (!parsed.affJson) {
    return errorResult(`SAPWrite update for SFPF ${name}: nothing to update.`);
  }

  const steps: string[] = [];
  try {
    // Always write /source/main first so an inactive ('I') version exists in FPCONTEXT & FPLAYOUTT
    // and is recorded on a transport request before uploading XDP layout bytes.
    await updateServerDrivenObjectSource(client.http, client.safety, 'SFPF', name, parsed.affJson, { transport });
    steps.push(`Updated SFPF ${name} source`);

    if (parsed.layoutBase64) {
      await uploadFormObjectLayout(client.http, client.safety, name, parsed.affJson, parsed.layoutBase64, 'inactive');
      steps.push('uploaded XDP layout');
    }

    if (shouldActivate) {
      const act = await activate(client.http, client.safety, objUrl, { name });
      if (!act.success) {
        const msgs = act.messages.join('; ');
        return errorResult(
          `${steps.join(', ')}, but activation failed${msgs ? `: ${msgs}` : '.'} Run SAPActivate(type="SFPF", name="${name}") after resolving.`,
        );
      }
      cachingLayer?.markActivated('SFPF', name);
      steps.push('activated');
    }
  } finally {
    invalidate();
  }

  const nextHint = shouldActivate ? '' : `\nNext step: SAPActivate(type="SFPF", name="${name}").`;
  return textResult(`${steps.join(', ')}.${nextHint}`);
}
