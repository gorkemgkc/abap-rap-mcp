import type { AdtClient } from '../../adt/client.js';
import { AdtError } from '../../adt/errors.js';
import { checkPackage } from '../../adt/safety.js';
import { deleteUi5App, deployUi5App, getAppInfo } from '../../adt/ui5-repository.js';
import type { CachingLayer } from '../../cache/caching-layer.js';
import { errorResult, type ToolResult, textResult, toolJson } from '../shared.js';

interface Ui5DeploySourceInput {
  sourceDir?: string;
  description?: string;
  testMode?: boolean;
}

function parseUi5DeploySource(source: string): Ui5DeploySourceInput {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    // Convenience: allow passing the directory path directly as a plain string
    if (source.trim()) return { sourceDir: source.trim() };
    throw new AdtError('BSP_DEPLOY source must be a JSON object `{"sourceDir": "C:/path/to/dist", "testMode"?: boolean}`.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AdtError('BSP_DEPLOY source must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  return {
    sourceDir: typeof obj.sourceDir === 'string' ? obj.sourceDir.trim() : undefined,
    description: typeof obj.description === 'string' ? obj.description : undefined,
    testMode: typeof obj.testMode === 'boolean' ? obj.testMode : false,
  };
}

export async function writeUi5Deploy(
  client: AdtClient,
  action: string,
  name: string,
  args: Record<string, unknown>,
  cachingLayer: CachingLayer | undefined,
): Promise<ToolResult> {
  if (action !== 'create' && action !== 'update' && action !== 'delete') {
    return errorResult('SAPWrite type=BSP_DEPLOY supports create, update, and delete.');
  }
  const transport = typeof args.transport === 'string' ? args.transport.trim() || undefined : undefined;

  if (action === 'delete') {
    const existing = await getAppInfo(client.http, client.safety, name);
    if (!existing) return errorResult(`BSP/UI5 application ${name} does not exist.`);
    if (existing.package) {
      await checkPackage(client.safety, existing.package, client.getPackageHierarchyResolver());
    }
    await deleteUi5App(client.http, client.safety, name, transport);
    cachingLayer?.invalidate('BSP_DEPLOY', name, 'all');
    return textResult(`Deleted UI5/BSP application ${name.toUpperCase()}.`);
  }

  const source = typeof args.source === 'string' ? args.source : '';
  const parsed = parseUi5DeploySource(source);
  if (!parsed.sourceDir) {
    return errorResult(
      'SAPWrite BSP_DEPLOY requires `source` with `{"sourceDir": "C:/path/to/fiori-app/dist"}` (or webapp directory).',
    );
  }

  const existing = await getAppInfo(client.http, client.safety, name);
  const pkg = String(args.package ?? existing?.package ?? '').trim().toUpperCase();
  if (!pkg) {
    return errorResult('SAPWrite BSP_DEPLOY requires "package" (e.g. ZMY_PKG).');
  }
  await checkPackage(client.safety, pkg, client.getPackageHierarchyResolver());

  const description =
    typeof args.description === 'string' && args.description.trim()
      ? args.description.trim()
      : (parsed.description ?? existing?.description ?? name.toUpperCase());

  const result = await deployUi5App(client.http, client.safety, {
    name,
    package: pkg,
    description,
    transport,
    sourceDir: parsed.sourceDir,
    testMode: parsed.testMode,
  });
  cachingLayer?.invalidate('BSP_DEPLOY', name, 'all');
  return textResult(toolJson(result));
}
