/**
 * Local hot-reloading multi-system SAP registry (`SAP_SYSTEMS_FILE` / `--systems-file`).
 *
 * Allows a single stdio/HTTP MCP server instance (`abap-rap-mcp`) to route all 12 tools
 * across multiple SAP systems (e.g. DEV/TST or multiple customer tenants) using a `system`
 * parameter, while isolating each system's HTTP session, cookies, source cache, feature/discovery
 * store, and package write allowlist.
 *
 * Hot-reload semantics:
 * - On every `tools/list` and `tools/call`, checks file `mtimeMs` + `size` (`statSync`, <0.05ms).
 * - When unchanged, reuses live `AdtClient` sessions, CSRF tokens, cookies, and `CachingLayer`.
 * - When only policy/safety fields change (e.g. `allowedPackages`, `allowWrites`), updates the
 *   system's `SafetyConfig` in-place via `client.withSafety(...)` without dropping its SAP session.
 * - When connection fields change or systems are added/removed, rebuilds only affected systems.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isAutoSsoEnabled } from '../adt/auto-browser-sso.js';
import { AdtClient } from '../adt/client.js';
import type { AdtClientConfig } from '../adt/config.js';
import { loadCookiesFromFile } from '../adt/cookies.js';
import { parseBlockedDataSourcesCsv } from '../adt/data-source-name.js';
import type { SafetyConfig } from '../adt/safety.js';
import type { Semaphore } from '../adt/semaphore.js';
import { CachingLayer } from '../cache/caching-layer.js';
import { MemoryCache } from '../cache/memory.js';
import { getCachedDiscovery, setCachedDiscovery, setCachedFeatures } from '../handlers/feature-cache.js';
import { errorResult, textResult, toolJson } from '../handlers/shared.js';
import type { ToolDefinition } from '../handlers/tools.js';
import { normalizeSystemLabel } from './config.js';
import { parseDenyActions, validateDenyActions } from './deny-actions.js';
import { logger } from './logger.js';
import { NATIVE_NAVIGATION_INSTRUCTIONS } from './server-instructions.js';
import type { ServerConfig } from './types.js';

const SYSTEM_ALIAS_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/i;

export interface SystemProfileInput {
  label?: string;
  url: string;
  client?: string;
  language?: string;
  username?: string;
  password?: string;
  cookieFile?: string;
  cookieString?: string;
  insecure?: boolean;
  gzipDataPreviewBody?: boolean;
  disableSaml2?: boolean;
  systemType?: 'auto' | 'btp' | 'onprem';
  abapRelease?: string;
  allowWrites?: boolean;
  allowDataPreview?: boolean;
  allowFreeSQL?: boolean;
  allowTransportWrites?: boolean;
  allowGitWrites?: boolean;
  allowedPackages?: string[] | string;
  allowedTransports?: string[] | string;
  blockedDataSources?: string[] | string;
  denyActions?: string[] | string;
  ideLinks?: 'off' | 'eclipse';
  ideSystemId?: string;
}

export interface SystemsFileSchema {
  defaultSystem?: string;
  defaults?: Partial<Omit<SystemProfileInput, 'url' | 'label'>>;
  systems: Record<string, SystemProfileInput>;
}

export interface SystemRuntimeEntry {
  readonly id: string;
  label: string;
  readonly featureKey: string;
  connectionFingerprint: string;
  config: ServerConfig;
  client: AdtClient;
  cachingLayer: CachingLayer | undefined;
  probePromise?: Promise<void>;
  ssoVerified?: boolean;
}

export interface SystemsRegistryDeps {
  buildAdtConfig: (
    config: ServerConfig,
    btpProxy?: undefined,
    bearerTokenProvider?: undefined,
    opts?: undefined,
    adtSemaphore?: Semaphore,
    dataResultSemaphore?: Semaphore,
  ) => Partial<AdtClientConfig>;
  probeClientFeatures: (config: ServerConfig, client: AdtClient) => Promise<void>;
  isAutoSsoEnabled?: () => boolean;
  adtSemaphore?: Semaphore;
  dataResultSemaphore?: Semaphore;
}

export type PreparedSystemCall =
  | { handled: true; result: Record<string, unknown> }
  | {
      handled: false;
      entry: SystemRuntimeEntry;
      args: Record<string, unknown>;
    };

function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return resolve(homedir(), trimmed.slice(2));
  }
  return isAbsolute(trimmed) ? trimmed : resolve(trimmed);
}

function parseListField(value: string[] | string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const items = Array.isArray(value)
    ? value.map((item) => String(item).trim())
    : String(value)
        .split(',')
        .map((item) => item.trim());
  return items.filter((item) => item.length > 0);
}

function parseBlockedSourcesField(
  value: string[] | string | undefined,
  sourceName: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  const csv = Array.isArray(value) ? value.join(',') : String(value);
  if (csv.trim() === '') return [];
  return parseBlockedDataSourcesCsv(csv, sourceName);
}

function parseDenyActionsField(value: string[] | string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const raw = Array.isArray(value) ? value.map((v) => String(v).trim()).filter(Boolean) : parseDenyActions(String(value));
  validateDenyActions(raw);
  return raw;
}

function buildSafetyFromConfig(config: ServerConfig): SafetyConfig {
  return {
    multiTargetWrite: config.multiTargetWrite,
    allowWrites: config.allowWrites,
    allowDataPreview: config.allowDataPreview,
    allowFreeSQL: config.allowFreeSQL,
    allowTransportWrites: config.allowTransportWrites,
    allowGitWrites: config.allowGitWrites,
    blockedDataSources: [...config.blockedDataSources],
    allowedPackages: [...config.allowedPackages],
    allowedTransports: [...config.allowedTransports],
    denyActions: [...config.denyActions],
  };
}

function computeConnectionFingerprint(config: ServerConfig): string {
  return JSON.stringify([
    config.url,
    config.client,
    config.language,
    config.username,
    config.password,
    config.cookieFile ?? '',
    config.cookieString ?? '',
    config.insecure,
    config.gzipDataPreviewBody,
    config.disableSaml2,
  ]);
}

export class SystemsRegistry {
  readonly filePath: string;
  private lastMtimeMs = -1;
  private lastSize = -1;
  private defaultSystem: string | undefined;
  private readonly entries = new Map<string, SystemRuntimeEntry>();

  constructor(
    rawFilePath: string,
    private readonly baseConfig: ServerConfig,
    private readonly deps: SystemsRegistryDeps,
  ) {
    this.filePath = expandHomePath(rawFilePath);
    this.refreshIfNeeded();
  }

  private autoSsoActive(): boolean {
    return (this.deps.isAutoSsoEnabled ?? isAutoSsoEnabled)();
  }

  /** Fast mtime/size stat check; re-parses and hot-updates entries only when the file changed. */
  refreshIfNeeded(): void {
    if (!existsSync(this.filePath)) {
      throw new Error(`SAP_SYSTEMS_FILE not found at '${this.filePath}'.`);
    }
    const stat = statSync(this.filePath);
    if (stat.mtimeMs === this.lastMtimeMs && stat.size === this.lastSize && this.entries.size > 0) {
      return;
    }

    let parsedRaw: unknown;
    try {
      const content = readFileSync(this.filePath, 'utf-8');
      parsedRaw = JSON.parse(content);
    } catch (err) {
      throw new Error(
        `Failed to parse SAP_SYSTEMS_FILE '${this.filePath}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      throw new Error(`SAP_SYSTEMS_FILE '${this.filePath}' must contain a JSON object.`);
    }

    const doc = parsedRaw as SystemsFileSchema;
    if (!doc.systems || typeof doc.systems !== 'object' || Array.isArray(doc.systems)) {
      throw new Error(`SAP_SYSTEMS_FILE '${this.filePath}' must define a "systems" object.`);
    }

    const defaults = doc.defaults ?? {};
    const autoSso = this.autoSsoActive();
    const systemsDir = dirname(this.filePath);
    const nextConfigs = new Map<string, { label: string; config: ServerConfig; fingerprint: string }>();

    for (const [rawAlias, profile] of Object.entries(doc.systems)) {
      const alias = rawAlias.trim().toLowerCase();
      if (!SYSTEM_ALIAS_PATTERN.test(alias)) {
        throw new Error(
          `Invalid system alias '${rawAlias}' in SAP_SYSTEMS_FILE. Use 1-48 alphanumeric, '-' or '_' characters.`,
        );
      }
      if (nextConfigs.has(alias)) {
        throw new Error(`Duplicate case-insensitive system alias '${rawAlias}' in SAP_SYSTEMS_FILE.`);
      }
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        throw new Error(`System '${rawAlias}' in SAP_SYSTEMS_FILE must be an object.`);
      }
      const url = typeof profile.url === 'string' ? profile.url.trim() : '';
      if (!url) {
        throw new Error(`System '${rawAlias}' in SAP_SYSTEMS_FILE requires a non-empty "url".`);
      }

      const rawLabel = typeof profile.label === 'string' && profile.label.trim() ? profile.label.trim() : rawAlias;
      const label = normalizeSystemLabel(rawLabel);

      // Fail-closed package allowlist: empty or omitted falls back to ['$TMP'], never [] (unrestricted).
      // Explicit '*' in allowedPackages unlocks all packages.
      const resolvedPackages = parseListField(profile.allowedPackages ?? defaults.allowedPackages);
      const allowedPackages = resolvedPackages && resolvedPackages.length > 0 ? resolvedPackages : ['$TMP'];

      const resolvedTransports = parseListField(profile.allowedTransports ?? defaults.allowedTransports);
      const allowedTransports = resolvedTransports ?? [...this.baseConfig.allowedTransports];

      const blockedDataSources =
        parseBlockedSourcesField(
          profile.blockedDataSources ?? defaults.blockedDataSources,
          `SAP_SYSTEMS_FILE:${alias}.blockedDataSources`,
        ) ?? [...this.baseConfig.blockedDataSources];

      const denyActions =
        parseDenyActionsField(profile.denyActions ?? defaults.denyActions) ?? [...this.baseConfig.denyActions];

      const username = String(profile.username ?? defaults.username ?? this.baseConfig.username);
      const password = String(profile.password ?? defaults.password ?? this.baseConfig.password);
      const cookieStringRaw = profile.cookieString ?? defaults.cookieString;
      const cookieString =
        typeof cookieStringRaw === 'string' && cookieStringRaw.trim() ? cookieStringRaw.trim() : undefined;

      const cookieFileRaw = profile.cookieFile ?? defaults.cookieFile;
      const hasStaticCredentials = Boolean(username || password || cookieString);
      // When SAP_AUTO_SSO=true and cookieFile is omitted on a cookie-auth cloud system, auto-assign
      // `<systemsDir>/cookies-<alias>.txt` so newly added systems work out-of-the-box without manual setup.
      const cookieFile =
        typeof cookieFileRaw === 'string' && cookieFileRaw.trim()
          ? expandHomePath(cookieFileRaw)
          : autoSso && !hasStaticCredentials
            ? join(systemsDir, `cookies-${alias}.txt`)
            : undefined;

      const systemTypeRaw = profile.systemType ?? defaults.systemType ?? this.baseConfig.systemType;
      const systemType: ServerConfig['systemType'] =
        systemTypeRaw === 'btp' || systemTypeRaw === 'onprem' ? systemTypeRaw : 'auto';

      const featureKey = `sys:${alias}`;
      const sysConfig: ServerConfig = {
        ...this.baseConfig,
        systemsFile: this.filePath,
        destinationName: featureKey,
        targetId: undefined,
        multiTargetEndpoints: false,
        multiTargetWrite: undefined,
        systemLabel: label,
        url,
        client: String(profile.client ?? defaults.client ?? this.baseConfig.client).trim() || '100',
        language: String(profile.language ?? defaults.language ?? this.baseConfig.language).trim() || 'EN',
        username,
        password,
        cookieFile,
        cookieString,
        insecure: profile.insecure ?? defaults.insecure ?? this.baseConfig.insecure,
        gzipDataPreviewBody:
          profile.gzipDataPreviewBody ?? defaults.gzipDataPreviewBody ?? this.baseConfig.gzipDataPreviewBody,
        disableSaml2: profile.disableSaml2 ?? defaults.disableSaml2 ?? this.baseConfig.disableSaml2,
        systemType,
        abapRelease: profile.abapRelease ?? defaults.abapRelease ?? this.baseConfig.abapRelease,
        allowWrites: profile.allowWrites ?? defaults.allowWrites ?? this.baseConfig.allowWrites,
        allowDataPreview: profile.allowDataPreview ?? defaults.allowDataPreview ?? this.baseConfig.allowDataPreview,
        allowFreeSQL: profile.allowFreeSQL ?? defaults.allowFreeSQL ?? this.baseConfig.allowFreeSQL,
        allowTransportWrites:
          profile.allowTransportWrites ?? defaults.allowTransportWrites ?? this.baseConfig.allowTransportWrites,
        allowGitWrites: profile.allowGitWrites ?? defaults.allowGitWrites ?? this.baseConfig.allowGitWrites,
        allowedPackages,
        allowedTransports,
        blockedDataSources,
        denyActions,
        ideLinks: profile.ideLinks ?? defaults.ideLinks ?? this.baseConfig.ideLinks,
        ideSystemId: profile.ideSystemId ?? defaults.ideSystemId ?? this.baseConfig.ideSystemId,
      };

      nextConfigs.set(alias, {
        label,
        config: sysConfig,
        fingerprint: computeConnectionFingerprint(sysConfig),
      });
    }

    const rawDefault = typeof doc.defaultSystem === 'string' ? doc.defaultSystem.trim().toLowerCase() : '';
    if (rawDefault && nextConfigs.size > 0 && !nextConfigs.has(rawDefault)) {
      throw new Error(
        `defaultSystem '${doc.defaultSystem}' in SAP_SYSTEMS_FILE does not match any configured system (${[...nextConfigs.keys()].join(', ')}).`,
      );
    }

    const isReload = this.lastMtimeMs !== -1;

    // 1. Remove deleted systems
    for (const [existingId, existingEntry] of this.entries) {
      if (!nextConfigs.has(existingId)) {
        existingEntry.cachingLayer?.cache.close();
        setCachedFeatures(undefined, existingEntry.featureKey);
        setCachedDiscovery(new Map(), existingEntry.featureKey);
        this.entries.delete(existingId);
      }
    }

    // 2. Add new systems or hot-update existing systems
    for (const [id, next] of nextConfigs) {
      const existing = this.entries.get(id);
      const featureKey = `sys:${id}`;
      if (existing && existing.connectionFingerprint === next.fingerprint) {
        // Connection unchanged — preserve live HTTP session/cookies, cache, and probe state; hot-swap safety & config!
        existing.label = next.label;
        existing.config = next.config;
        existing.client = existing.client.withSafety(buildSafetyFromConfig(next.config));
      } else {
        if (existing) {
          existing.cachingLayer?.cache.close();
          setCachedFeatures(undefined, existing.featureKey);
          setCachedDiscovery(new Map(), existing.featureKey);
        }
        const adtCfg = this.deps.buildAdtConfig(
          next.config,
          undefined,
          undefined,
          undefined,
          this.deps.adtSemaphore,
          this.deps.dataResultSemaphore,
        );
        const client = new AdtClient(adtCfg);
        const cachingLayer =
          next.config.cacheMode === 'none'
            ? undefined
            : new CachingLayer(new MemoryCache(), next.config.uiMode === 'off' ? 0 : undefined);
        this.entries.set(id, {
          id,
          label: next.label,
          featureKey,
          connectionFingerprint: next.fingerprint,
          config: next.config,
          client,
          cachingLayer,
        });
      }
    }

    this.defaultSystem = rawDefault || undefined;
    this.lastMtimeMs = stat.mtimeMs;
    this.lastSize = stat.size;

    logger.info(isReload ? 'Hot-reloaded SAP_SYSTEMS_FILE' : 'Loaded SAP_SYSTEMS_FILE', {
      file: this.filePath,
      systems: [...this.entries.keys()],
      defaultSystem: this.defaultSystem ?? '(explicit required)',
    });
  }

  /** List current system entries (refreshes if file changed on disk). */
  listEntries(): SystemRuntimeEntry[] {
    this.refreshIfNeeded();
    return [...this.entries.values()];
  }

  /** Build union ServerConfig for tools/list schema generation so tools available on any system are exposed. */
  buildToolSurfaceConfig(): ServerConfig {
    const entries = this.listEntries();
    if (entries.length === 0) {
      return {
        ...this.baseConfig,
        systemType: 'auto',
        allowWrites: true,
        allowDataPreview: true,
        allowFreeSQL: true,
        allowTransportWrites: true,
        allowGitWrites: true,
        denyActions: [],
      };
    }
    const allBtp = entries.every((e) => e.config.systemType === 'btp');
    return {
      ...this.baseConfig,
      systemType: allBtp ? 'btp' : 'auto',
      allowWrites: entries.some((e) => e.config.allowWrites),
      allowDataPreview: entries.some((e) => e.config.allowDataPreview),
      allowFreeSQL: entries.some((e) => e.config.allowFreeSQL),
      allowTransportWrites: entries.some((e) => e.config.allowTransportWrites),
      allowGitWrites: entries.some((e) => e.config.allowGitWrites),
      denyActions: [],
    };
  }

  /** Inject `system` selector property into every tool definition (and `action="systems"|"login"` on SAPManage). */
  injectSystemSchema(tool: ToolDefinition): ToolDefinition {
    const entries = this.listEntries();
    const requireSystem = entries.length > 1 && !this.defaultSystem;
    const schema = tool.inputSchema;
    const properties = (schema.properties as Record<string, unknown> | undefined) ?? {};
    const required = Array.isArray(schema.required) ? schema.required.map(String) : [];

    const systemProp: Record<string, unknown> = {
      type: 'string',
      description: this.defaultSystem
        ? `Target SAP system alias (case-insensitive; defaults to "${this.defaultSystem}"). Call SAPManage(action="systems") to list systems.`
        : 'Target SAP system alias (case-insensitive, e.g. dev/tst alias). Call SAPManage(action="systems") to list configured systems.',
    };

    if (tool.name === 'SAPManage') {
      const actionProp = (properties.action as Record<string, unknown> | undefined) ?? {};
      const existingEnum = Array.isArray(actionProp.enum) ? actionProp.enum.map(String) : [];
      const extraActions = ['systems', 'login'].filter((act) => !existingEnum.includes(act));
      const nextEnum = [...extraActions, ...existingEnum];
      return {
        ...tool,
        description:
          `${tool.description}\n` +
          '- "systems": List configured SAP systems and hot-reloaded package allowlists.\n' +
          '- "login": Verify or open the foreground browser SSO login window for the specified system.',
        inputSchema: {
          ...schema,
          properties: {
            system: systemProp,
            ...properties,
            action: {
              ...actionProp,
              enum: nextEnum,
            },
          },
          required,
        },
      };
    }

    return {
      ...tool,
      inputSchema: {
        ...schema,
        properties: {
          system: systemProp,
          ...properties,
        },
        required: requireSystem ? [...new Set(['system', ...required])] : required,
      },
    };
  }

  /** Build MCP initialize instructions summarizing configured systems within the 2,048-char budget. */
  buildServerInstructions(): string {
    const entries = this.listEntries();
    const summary = entries
      .slice(0, 12)
      .map((e) => `${e.id} (${e.label})`)
      .join(', ');
    const more = entries.length > 12 ? `, +${entries.length - 12} more` : '';
    const defaultNote = this.defaultSystem
      ? `Default system when omitted: ${this.defaultSystem}.`
      : 'Pass system="<alias>" on every tool call (no default system; never guess).';

    return [
      `Configured SAP systems (${entries.length}, hot-reloaded from SAP_SYSTEMS_FILE): ${summary}${more}.`,
      defaultNote,
      'Call SAPManage(action="systems") anytime to inspect live system URLs, clients, and hot-reloaded allowedPackages.',
      'SSO login: When SAP_AUTO_SSO=true, NEVER run external cookie scripts via terminal/shell; call SAPManage(action="login", system="<alias>") or any MCP tool (e.g. SAPRead) to open the foreground browser SSO popup automatically.',
      '',
      'Use abap-rap-mcp for SAP ABAP source, CDS/RAP, DDIC, transports, Git, ATC/Unit, SQL/data, syntax/activation and dumps/traces.',
      '- Native relationship maps: SAPNavigate(action="relations") when listed; deps is source-derived.',
      '- Understanding an object: SAPContext(action="deps") returns available KTD and dependency contracts.',
      '- Use SAPRead afterwards for exact implementation, method bodies or known references.',
      '- One method: SAPRead(type="CLAS", method="name"). Survey signatures: method="*".',
      '- Find strings: SAPRead(grep="pattern").',
      '- Blast radius of a CDS change: SAPContext(action="impact").',
      NATIVE_NAVIGATION_INSTRUCTIONS,
    ].join('\n');
  }

  private formatAvailableSystemsHint(): string {
    if (this.entries.size === 0) {
      return `none yet — add a system to ${this.filePath} (hot-reloads automatically)`;
    }
    return [...this.entries.values()].map((e) => `${e.id} (${e.label})`).join(', ');
  }

  private hasStoredCookies(entry: SystemRuntimeEntry): boolean {
    if (!entry.config.cookieFile || !existsSync(entry.config.cookieFile)) return false;
    return Object.keys(loadCookiesFromFile(entry.config.cookieFile)).length > 0;
  }

  private buildSystemsListResult(filterAlias?: string): Record<string, unknown> {
    const filter = filterAlias?.trim().toLowerCase();
    const systems = [...this.entries.values()]
      .filter((e) => !filter || e.id === filter)
      .map((e) => ({
        system: e.id,
        label: e.label,
        url: e.config.url,
        client: e.config.client,
        systemType: e.config.systemType,
        hasSavedCookies: this.hasStoredCookies(e),
        allowWrites: e.config.allowWrites,
        allowTransportWrites: e.config.allowTransportWrites,
        allowDataPreview: e.config.allowDataPreview,
        allowFreeSQL: e.config.allowFreeSQL,
        allowedPackages: e.config.allowedPackages,
      }));

    return {
      ...textResult(
        toolJson({
          systemsFile: this.filePath,
          hotReload: true,
          autoSso: this.autoSsoActive(),
          defaultSystem: this.defaultSystem ?? null,
          systemCount: systems.length,
          systems,
        }),
      ),
    };
  }

  /**
   * Ensure a cookie-based auto-SSO system has a valid authenticated session BEFORE probing features.
   * Calling `fetchCsrfToken()` without `{ probe: true }` automatically opens the foreground browser
   * SSO popup once when cookies are missing, empty, or expired (`401` / SAML HTML login page).
   */
  private async ensureSystemAuthenticated(entry: SystemRuntimeEntry, forceVerify = false): Promise<void> {
    if (!entry.config.cookieFile) return;
    const missingCookies = !this.hasStoredCookies(entry);
    if (!forceVerify && entry.ssoVerified && !missingCookies) return;
    if (missingCookies) {
      entry.client.http.markCookiesStale();
    }
    await entry.client.http.fetchCsrfToken();
    entry.ssoVerified = true;
  }

  /** Ensure one lazy feature/discovery probe has run for the selected system connection. */
  async ensureSystemProbed(entry: SystemRuntimeEntry, forceReprobe = false): Promise<void> {
    if (forceReprobe) {
      entry.probePromise = undefined;
    }
    if (!entry.probePromise) {
      entry.probePromise = (async () => {
        try {
          await this.deps.probeClientFeatures(entry.config, entry.client);
        } catch {
          setCachedDiscovery(new Map(), entry.featureKey);
        }
      })();
    }
    await entry.probePromise;
    entry.client.http.setDiscoveryMap(getCachedDiscovery(entry.featureKey));
  }

  /**
   * Hot-reload `systems.json` if modified on disk, handle `SAPManage(action="systems" | "login")`,
   * pre-authenticate auto-SSO systems before probing, and strip `system` from tool arguments.
   */
  async prepareToolCall(toolName: string, rawArgs: Record<string, unknown>): Promise<PreparedSystemCall> {
    try {
      this.refreshIfNeeded();
    } catch (err) {
      return {
        handled: true,
        result: {
          ...errorResult(err instanceof Error ? err.message : String(err)),
        },
      };
    }

    const { system: rawSystem, ...strippedArgs } = rawArgs;
    const requested = typeof rawSystem === 'string' ? rawSystem.trim().toLowerCase() : '';
    const manageAction = toolName === 'SAPManage' ? String(strippedArgs.action ?? '').trim().toLowerCase() : '';

    if (manageAction === 'systems') {
      if (requested && !this.entries.has(requested)) {
        return {
          handled: true,
          result: {
            ...errorResult(
              `Unknown SAP system "${String(rawSystem)}". Configured systems: ${this.formatAvailableSystemsHint()}.`,
            ),
          },
        };
      }
      return {
        handled: true,
        result: this.buildSystemsListResult(requested || undefined),
      };
    }

    if (rawSystem !== undefined && typeof rawSystem !== 'string') {
      return {
        handled: true,
        result: {
          ...errorResult(`"system" must be a string alias. Configured systems: ${this.formatAvailableSystemsHint()}.`),
        },
      };
    }

    if (this.entries.size === 0) {
      return {
        handled: true,
        result: {
          ...errorResult(
            `No SAP systems are configured yet in "${this.filePath}". Add an entry under "systems" (e.g. {"systems":{"dev":{"label":"S/4HANA Cloud Dev","url":"https://my123456.s4hana.cloud.sap","client":"080","systemType":"btp","allowWrites":true,"allowedPackages":["$TMP"]}}}) — changes hot-reload automatically without restarting the MCP server.`,
          ),
        },
      };
    }

    const resolvedId = requested || this.defaultSystem || (this.entries.size === 1 ? [...this.entries.keys()][0] : '');
    if (!resolvedId) {
      return {
        handled: true,
        result: {
          ...errorResult(
            `Missing required "system" parameter. Configured SAP systems: ${this.formatAvailableSystemsHint()}. Pass system="<alias>".`,
          ),
        },
      };
    }

    const entry = this.entries.get(resolvedId);
    if (!entry) {
      return {
        handled: true,
        result: {
          ...errorResult(
            `Unknown SAP system "${String(rawSystem)}". Configured SAP systems: ${this.formatAvailableSystemsHint()}.`,
          ),
        },
      };
    }

    if (manageAction === 'login') {
      if (!entry.config.cookieFile) {
        return {
          handled: true,
          result: {
            ...errorResult(
              `System "${entry.id}" has no cookieFile configured (and SAP_AUTO_SSO is not enabled for automatic cookie file assignment).`,
            ),
          },
        };
      }
      try {
        await this.ensureSystemAuthenticated(entry, true);
        await this.ensureSystemProbed(entry, true);
        return {
          handled: true,
          result: {
            ...textResult(
              toolJson({
                system: entry.id,
                label: entry.label,
                url: entry.config.url,
                client: entry.config.client,
                authenticated: true,
                hasSavedCookies: this.hasStoredCookies(entry),
              }),
            ),
          },
        };
      } catch (err) {
        return {
          handled: true,
          result: {
            ...errorResult(
              `SSO login failed for system "${entry.id}" (${entry.config.url}): ${err instanceof Error ? err.message : String(err)}`,
            ),
          },
        };
      }
    }

    // When SAP_AUTO_SSO=true, authenticate BEFORE running any probe (including explicit SAPManage action="probe")
    // so missing/expired cookies open the foreground SSO popup immediately instead of failing probe with 401.
    if (this.autoSsoActive() && entry.config.cookieFile) {
      try {
        await this.ensureSystemAuthenticated(entry);
      } catch (err) {
        return {
          handled: true,
          result: {
            ...errorResult(
              `SSO authentication did not complete for system "${entry.id}" (${entry.config.url}): ${err instanceof Error ? err.message : String(err)}. Retry the MCP tool call to open the SSO window again.`,
            ),
          },
        };
      }
    }

    // Skip pre-probe when the caller explicitly requested SAPManage(action="probe"), which runs its own probe.
    if (manageAction !== 'probe') {
      await this.ensureSystemProbed(entry);
    }

    return {
      handled: false,
      entry,
      args: strippedArgs,
    };
  }

  /** Close all per-system caches on server shutdown. */
  close(): void {
    for (const entry of this.entries.values()) {
      entry.cachingLayer?.cache.close();
    }
  }
}
