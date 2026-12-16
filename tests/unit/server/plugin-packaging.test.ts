import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const readJson = (relPath: string) => JSON.parse(readFileSync(join(rootDir, relPath), 'utf8'));

describe('Multi-platform AI plugin packaging manifests', () => {
  const pkg = readJson('package.json');

  it('validates Antigravity plugin.json allowed fields, version sync, and referenced assets', () => {
    const agyPlugin = readJson('plugin.json');
    const allowedKeys = new Set([
      'name',
      'displayName',
      'version',
      'description',
      'logo',
      'suggestedPrompts',
      'author',
      'homepage',
      'repository',
      'disabled',
    ]);
    for (const key of Object.keys(agyPlugin)) {
      expect(allowedKeys.has(key), `Unexpected top-level field in plugin.json: ${key}`).toBe(true);
    }
    expect(agyPlugin.name).toBe('abap-rap-mcp');
    expect(agyPlugin.version).toBe(pkg.version);
    expect(existsSync(join(rootDir, agyPlugin.logo))).toBe(true);
    expect(existsSync(join(rootDir, 'rules/AGENTS.md'))).toBe(true);
    expect(existsSync(join(rootDir, 'mcp_config.json'))).toBe(true);
    expect(readJson('mcp_config.json').mcpServers).toHaveProperty('abap-rap-mcp');
  });

  it('validates Claude Code (.claude-plugin + .mcp.json) and Claude Desktop (.mcpb manifest.json)', () => {
    const claudePlugin = readJson('.claude-plugin/plugin.json');
    const claudeMarket = readJson('.claude-plugin/marketplace.json');
    const mcpJson = readJson('.mcp.json');
    const mcpbManifest = readJson('manifest.json');

    expect(claudePlugin.name).toBe('abap-rap-mcp');
    expect(claudePlugin.version).toBe(pkg.version);
    expect(claudeMarket.plugins[0]).toMatchObject({
      name: 'abap-rap-mcp',
      version: pkg.version,
      source: '.',
    });
    expect(mcpJson.mcpServers['abap-rap-mcp'].args[0]).toBe('${CLAUDE_PLUGIN_ROOT}/bin/abap-rap-mcp-plugin.mjs');
    expect(mcpbManifest.manifest_version).toBe('0.3');
    expect(mcpbManifest.version).toBe(pkg.version);
    expect(existsSync(join(rootDir, mcpbManifest.server.entry_point))).toBe(true);
  });

  it('validates OpenAI ChatGPT / Codex (.codex-plugin + .agents/plugins/marketplace.json) without ${CLAUDE_PLUGIN_ROOT}', () => {
    const codexRaw = readFileSync(join(rootDir, '.codex-plugin/plugin.json'), 'utf8');
    expect(codexRaw).not.toContain('CLAUDE_PLUGIN_ROOT');
    const codexPlugin = JSON.parse(codexRaw);
    const agentMarket = readJson('.agents/plugins/marketplace.json');

    expect(codexPlugin.name).toBe('abap-rap-mcp');
    expect(codexPlugin.version).toBe(pkg.version);
    expect(codexPlugin.mcpServers['abap-rap-mcp']).toMatchObject({
      command: 'node',
      args: ['./bin/abap-rap-mcp-plugin.mjs'],
      cwd: '.',
    });
    expect(agentMarket.plugins[0]).toMatchObject({
      name: 'abap-rap-mcp',
      source: './',
    });
  });

  it('validates Gemini CLI and Cursor manifests and runs plugin bootstrap --version cleanly', () => {
    const geminiExt = readJson('gemini-extension.json');
    const cursorPlugin = readJson('.cursor-plugin/plugin.json');
    expect(geminiExt.version).toBe(pkg.version);
    expect(cursorPlugin.version).toBe(pkg.version);

    const tempHome = mkdtempSync(join(tmpdir(), 'abap-rap-mcp-plugin-home-'));
    try {
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env, ABAP_RAP_MCP_HOME: tempHome };
      delete cleanEnv.SAP_SYSTEMS_FILE;
      delete cleanEnv.SAP_URL;

      const res = spawnSync(process.execPath, [join(rootDir, 'bin/abap-rap-mcp-plugin.mjs'), '--version'], {
        cwd: rootDir,
        env: cleanEnv,
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
      expect(res.stdout.trim()).toBe(pkg.version);
      expect(existsSync(join(tempHome, 'systems.json'))).toBe(true);
      expect(existsSync(join(tempHome, 'systems.example.json'))).toBe(true);
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});
