import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../../../src/server/config.js';
import { buildAdtConfig, createServer } from '../../../src/server/server.js';
import { SystemsRegistry } from '../../../src/server/systems-registry.js';
import { DEFAULT_CONFIG } from '../../../src/server/types.js';

describe('SystemsRegistry — multi-system routing & hot-reload', () => {
  let tempDir: string;
  let systemsFile: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'abap-rap-mcp-systems-'));
    systemsFile = join(tempDir, 'systems.json');
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SAP_') || key.startsWith('ARC1_')) {
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeSystemsDoc(doc: unknown, bumpMtimeSec = 0): void {
    writeFileSync(systemsFile, JSON.stringify(doc, null, 2), 'utf-8');
    if (bumpMtimeSec !== 0) {
      const future = new Date(Date.now() + bumpMtimeSec * 1000);
      utimesSync(systemsFile, future, future);
    }
  }

  it('parses SAP_SYSTEMS_FILE and --systems-file via resolveConfig', () => {
    process.env.SAP_SYSTEMS_FILE = systemsFile;
    const fromEnv = resolveConfig([]);
    expect(fromEnv.config.systemsFile).toBe(systemsFile);
    expect(fromEnv.sources.systemsFile).toEqual({ env: 'SAP_SYSTEMS_FILE' });

    const fromFlag = resolveConfig(['--systems-file', '/custom/systems.json']);
    expect(fromFlag.config.systemsFile).toBe('/custom/systems.json');
    expect(fromFlag.sources.systemsFile).toEqual({ flag: '--systems-file' });
  });

  it('loads multiple systems, isolates caches, and fails closed to $TMP when allowedPackages is omitted', async () => {
    writeSystemsDoc({
      defaults: {
        allowWrites: true,
        allowDataPreview: true,
        allowFreeSQL: true,
      },
      systems: {
        DEV: {
          label: 'Cloud Dev',
          url: 'https://dev.example.sap',
          client: '080',
          allowedPackages: ['ZCORE', 'ZAPP_*'],
        },
        tst: {
          label: 'Cloud Test',
          url: 'https://tst.example.sap',
          client: '100',
        },
      },
    });

    const probeSpy = vi.fn().mockResolvedValue(undefined);
    const registry = new SystemsRegistry(
      systemsFile,
      { ...DEFAULT_CONFIG },
      {
        buildAdtConfig: (cfg) => buildAdtConfig(cfg),
        probeClientFeatures: probeSpy,
      },
    );

    const entries = registry.listEntries();
    expect(entries.map((e) => e.id)).toEqual(['dev', 'tst']);
    expect(entries[0].client.safety.allowedPackages).toEqual(['ZCORE', 'ZAPP_*']);
    // Omitted allowedPackages must fall back to ['$TMP'], never [] (unrestricted)
    expect(entries[1].client.safety.allowedPackages).toEqual(['$TMP']);
    expect(entries[0].cachingLayer).not.toBe(entries[1].cachingLayer);

    // Case-insensitive resolution + strips `system` from forwarded args
    const prepared = await registry.prepareToolCall('SAPRead', {
      system: 'DEV',
      type: 'CLAS',
      name: 'ZCL_DEMO',
    });
    expect(prepared.handled).toBe(false);
    if (!prepared.handled) {
      expect(prepared.entry.id).toBe('dev');
      expect(prepared.args).toEqual({ type: 'CLAS', name: 'ZCL_DEMO' });
    }
    expect(probeSpy).toHaveBeenCalledTimes(1);

    registry.close();
  });

  it('hot-reloads allowedPackages and newly added systems without dropping existing HTTP sessions', async () => {
    writeSystemsDoc({
      defaults: { allowWrites: true },
      systems: {
        dev: {
          label: 'Cloud Dev',
          url: 'https://dev.example.sap',
          client: '080',
          allowedPackages: ['ZCORE'],
        },
      },
    });

    const probeSpy = vi.fn().mockResolvedValue(undefined);
    const registry = new SystemsRegistry(
      systemsFile,
      { ...DEFAULT_CONFIG },
      {
        buildAdtConfig: (cfg) => buildAdtConfig(cfg),
        probeClientFeatures: probeSpy,
      },
    );

    const initialDev = registry.listEntries()[0];
    const originalHttp = initialDev.client.http;
    const originalCache = initialDev.cachingLayer;
    expect(initialDev.client.safety.allowedPackages).toEqual(['ZCORE']);

    // Modify systems.json on disk: add ZAI_NEW package to dev AND add a brand-new qa system
    writeSystemsDoc(
      {
        defaults: { allowWrites: true },
        systems: {
          dev: {
            label: 'Cloud Dev',
            url: 'https://dev.example.sap',
            client: '080',
            allowedPackages: ['ZCORE', 'ZAI_NEW'],
          },
          qa: {
            label: 'Cloud QA',
            url: 'https://qa.example.sap',
            client: '100',
            allowedPackages: ['ZQA_*'],
          },
        },
      },
      5,
    );

    const preparedDev = await registry.prepareToolCall('SAPWrite', {
      system: 'dev',
      action: 'create',
      type: 'CLAS',
      name: 'ZCL_AI',
    });
    expect(preparedDev.handled).toBe(false);
    if (!preparedDev.handled) {
      expect(preparedDev.entry.client.safety.allowedPackages).toEqual(['ZCORE', 'ZAI_NEW']);
      // Live HTTP transport and source cache must be preserved across policy hot-reload!
      expect(preparedDev.entry.client.http).toBe(originalHttp);
      expect(preparedDev.entry.cachingLayer).toBe(originalCache);
    }

    const preparedQa = await registry.prepareToolCall('SAPRead', {
      system: 'QA',
      type: 'DEVC',
      name: 'ZQA_MAIN',
    });
    expect(preparedQa.handled).toBe(false);
    if (!preparedQa.handled) {
      expect(preparedQa.entry.id).toBe('qa');
      expect(preparedQa.entry.client.safety.allowedPackages).toEqual(['ZQA_*']);
    }

    registry.close();
  });

  it('exposes system parameter on MCP tools/list and serves SAPManage(action="systems") over MCP', async () => {
    writeSystemsDoc({
      defaults: { allowWrites: true, allowDataPreview: true, allowFreeSQL: true, allowTransportWrites: true },
      systems: {
        alpha: {
          label: 'Alpha Dev',
          url: 'https://alpha.example.sap',
          client: '080',
          allowedPackages: ['ZALPHA_*'],
        },
        beta: {
          label: 'Beta Test',
          url: 'https://beta.example.sap',
          client: '100',
          allowedPackages: ['ZBETA'],
        },
      },
    });

    const registry = new SystemsRegistry(
      systemsFile,
      { ...DEFAULT_CONFIG, serverName: 'abap-rap-mcp' },
      {
        buildAdtConfig: (cfg) => buildAdtConfig(cfg),
        probeClientFeatures: vi.fn().mockResolvedValue(undefined),
      },
    );

    const mcpServer = createServer(
      { ...DEFAULT_CONFIG, serverName: 'abap-rap-mcp', systemsFile },
      { systemsRegistry: registry },
    );
    const mcpClient = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);

    try {
      const { tools } = await mcpClient.listTools();
      const sapRead = tools.find((t) => t.name === 'SAPRead');
      const sapManage = tools.find((t) => t.name === 'SAPManage');
      expect(sapRead).toBeDefined();
      expect(sapManage).toBeDefined();
      expect(sapRead?.inputSchema.properties).toHaveProperty('system');
      expect(sapRead?.inputSchema.required).toContain('system');
      // SAPManage keeps system optional so action="systems" can be called without a system alias
      expect(sapManage?.inputSchema.required).not.toContain('system');

      // 1. Call SAPManage(action="systems")
      const systemsResp = await mcpClient.callTool({
        name: 'SAPManage',
        arguments: { action: 'systems' },
      });
      expect(systemsResp.isError).toBeFalsy();
      const payload = JSON.parse((systemsResp.content as Array<{ text: string }>)[0].text);
      expect(payload.systemCount).toBe(2);
      expect(payload.systems.map((s: { system: string }) => s.system)).toEqual(['alpha', 'beta']);

      // 2. Calling SAPRead without system when >1 systems exist and no defaultSystem returns clear error
      const missingSysResp = await mcpClient.callTool({
        name: 'SAPRead',
        arguments: { type: 'CLAS', name: 'ZCL_TEST' },
      });
      expect(missingSysResp.isError).toBe(true);
      expect((missingSysResp.content as Array<{ text: string }>)[0].text).toContain('Missing required "system"');
    } finally {
      await mcpClient.close();
      await mcpServer.close();
      registry.close();
    }
  });

  it('auto-assigns cookieFile without ENOENT and authenticates via fetchCsrfToken before probe or login when SAP_AUTO_SSO=true', async () => {
    writeSystemsDoc({
      systems: {
        newsys: {
          label: 'New Cloud System',
          url: 'https://newsys.example.sap',
          client: '100',
          allowWrites: false,
          allowedPackages: ['ZSD'],
        },
      },
    });

    const probeOrder: string[] = [];
    const registry = new SystemsRegistry(
      systemsFile,
      { ...DEFAULT_CONFIG },
      {
        buildAdtConfig: (cfg) => buildAdtConfig(cfg),
        probeClientFeatures: vi.fn(async () => {
          probeOrder.push('probe');
        }),
        isAutoSsoEnabled: () => true,
      },
    );

    const entry = registry.listEntries()[0];
    // Auto-assigned cookieFile next to systems.json, and no ENOENT thrown despite file not existing!
    expect(entry.config.cookieFile).toBe(join(tempDir, 'cookies-newsys.txt'));

    const csrfSpy = vi.spyOn(entry.client.http, 'fetchCsrfToken').mockImplementation(async () => {
      probeOrder.push('auth');
      return '/sap/bc/adt/core/discovery';
    });

    // 1. Explicit SAPManage(action="probe") authenticates BEFORE forwarding to probe
    const probeCall = await registry.prepareToolCall('SAPManage', {
      system: 'newsys',
      action: 'probe',
    });
    expect(probeCall.handled).toBe(false);
    expect(csrfSpy).toHaveBeenCalledTimes(1);

    // 2. Explicit SAPManage(action="login") forces auth verification and runs probe after auth
    probeOrder.length = 0;
    const loginCall = await registry.prepareToolCall('SAPManage', {
      system: 'newsys',
      action: 'login',
    });
    expect(loginCall.handled).toBe(true);
    if (loginCall.handled) {
      expect(loginCall.result.isError).toBeFalsy();
      const loginPayload = JSON.parse((loginCall.result.content as Array<{ text: string }>)[0].text);
      expect(loginPayload).toMatchObject({
        system: 'newsys',
        authenticated: true,
      });
    }
    expect(probeOrder).toEqual(['auth', 'probe']);

    registry.close();
  });

  it('starts cleanly with zero configured systems (plugin zero-config boot) and hot-reloads the first system', async () => {
    writeSystemsDoc({
      defaults: { allowWrites: true },
      systems: {},
    });

    const registry = new SystemsRegistry(
      systemsFile,
      { ...DEFAULT_CONFIG },
      {
        buildAdtConfig: (cfg) => buildAdtConfig(cfg),
        probeClientFeatures: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(registry.listEntries()).toHaveLength(0);
    expect(registry.buildToolSurfaceConfig().allowWrites).toBe(true);

    const emptyCall = await registry.prepareToolCall('SAPRead', { type: 'CLAS', name: 'ZCL_TEST' });
    expect(emptyCall.handled).toBe(true);
    if (emptyCall.handled) {
      expect(emptyCall.result.isError).toBe(true);
      expect(emptyCall.result.content[0]?.text).toContain('No SAP systems are configured yet');
    }

    // Hot-add the first system without restarting
    writeSystemsDoc(
      {
        defaults: { allowWrites: true },
        systems: {
          dev: {
            label: 'First Cloud Dev',
            url: 'https://first.example.sap',
            client: '080',
            allowedPackages: ['ZFIRST'],
          },
        },
      },
      5,
    );

    const afterAdd = await registry.prepareToolCall('SAPRead', { type: 'CLAS', name: 'ZCL_TEST' });
    expect(afterAdd.handled).toBe(false);
    if (!afterAdd.handled) {
      expect(afterAdd.entry.id).toBe('dev');
      expect(afterAdd.entry.client.safety.allowedPackages).toEqual(['ZFIRST']);
    }

    registry.close();
  });
});
