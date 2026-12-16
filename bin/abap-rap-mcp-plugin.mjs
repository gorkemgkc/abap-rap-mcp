#!/usr/bin/env node

/**
 * Universal self-bootstrapping plugin entrypoint for Antigravity, Claude Code / Claude Desktop,
 * OpenAI ChatGPT / Codex, Gemini CLI, and Cursor.
 *
 * Why this exists:
 * - Plugin managers clone the Git repository without `node_modules/` or `dist/`.
 * - On first launch, this script installs dependencies and compiles TypeScript silently on `stderr`
 *   (keeping `stdout` 100% clean for MCP JSON-RPC stdio framing).
 * - When neither `SAP_SYSTEMS_FILE` nor `SAP_URL` is set, it auto-initializes
 *   `~/.abap-rap-mcp/systems.json` with hot-reload + browser SSO enabled out of the box.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..');
const pkgJsonPath = path.join(pluginRoot, 'package.json');
const distCliPath = path.join(pluginRoot, 'dist', 'cli.js');
const distIndexPath = path.join(pluginRoot, 'dist', 'index.js');
const mcpSdkPkgPath = path.join(pluginRoot, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json');
const stampPath = path.join(pluginRoot, '.plugin-build-stamp');
const lockPath = path.join(pluginRoot, '.plugin-build.lock');

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function runNpm(args) {
  const isWin = process.platform === 'win32';
  const result = isWin
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], {
        cwd: pluginRoot,
        stdio: ['ignore', process.stderr, process.stderr],
        env: { ...process.env, npm_config_loglevel: 'warn' },
      })
    : spawnSync('npm', args, {
        cwd: pluginRoot,
        stdio: ['ignore', process.stderr, process.stderr],
        env: { ...process.env, npm_config_loglevel: 'warn' },
      });

  return result.status === 0;
}

function ensureBootstrapped() {
  const version = readPackageVersion();
  const hasDeps = fs.existsSync(mcpSdkPkgPath);
  const hasDist = fs.existsSync(distCliPath);
  const stamp = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, 'utf8').trim() : '';

  if (hasDeps && hasDist && (!stamp || stamp === version)) {
    return;
  }

  // Wait if another concurrent MCP process is already bootstrapping this plugin folder
  let waitedMs = 0;
  while (fs.existsSync(lockPath) && waitedMs < 180_000) {
    try {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs > 180_000) {
        fs.rmSync(lockPath, { force: true });
        break;
      }
    } catch {
      break;
    }
    sleepSync(1_000);
    waitedMs += 1_000;
  }

  if (fs.existsSync(mcpSdkPkgPath) && fs.existsSync(distCliPath)) {
    return;
  }

  try {
    fs.writeFileSync(lockPath, String(process.pid), 'utf8');
    process.stderr.write(`[abap-rap-mcp] First-run plugin setup in ${pluginRoot}...\n`);

    if (!fs.existsSync(mcpSdkPkgPath)) {
      const hasLock = fs.existsSync(path.join(pluginRoot, 'package-lock.json'));
      const installed =
        (hasLock && runNpm(['ci', '--no-audit', '--no-fund'])) || runNpm(['install', '--no-audit', '--no-fund']);
      if (!installed) {
        throw new Error('Failed to install npm dependencies for abap-rap-mcp plugin.');
      }
    }

    if (!fs.existsSync(distCliPath) || (stamp && stamp !== version)) {
      if (!runNpm(['run', 'build'])) {
        throw new Error('Failed to build TypeScript dist/ for abap-rap-mcp plugin.');
      }
    }

    fs.writeFileSync(stampPath, version, 'utf8');
    process.stderr.write('[abap-rap-mcp] Plugin setup complete.\n');
  } finally {
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      // Ignore cleanup errors on read-only filesystems
    }
  }
}

function ensureDefaultSystemsConfig() {
  if (typeof process.env.SAP_SYSTEMS_FILE === 'string' && !process.env.SAP_SYSTEMS_FILE.trim()) {
    delete process.env.SAP_SYSTEMS_FILE;
  }
  if (typeof process.env.SAP_URL === 'string' && !process.env.SAP_URL.trim()) {
    delete process.env.SAP_URL;
  }
  const args = process.argv.slice(2);
  const hasExplicitTarget =
    Boolean(process.env.SAP_SYSTEMS_FILE) ||
    Boolean(process.env.SAP_URL) ||
    args.includes('--systems-file') ||
    args.includes('--url');

  if (hasExplicitTarget) return;

  const homeDir = process.env.ABAP_RAP_MCP_HOME || path.join(os.homedir(), '.abap-rap-mcp');
  const systemsFile = path.join(homeDir, 'systems.json');
  const exampleFile = path.join(homeDir, 'systems.example.json');

  if (!fs.existsSync(systemsFile)) {
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(
      systemsFile,
      `${JSON.stringify(
        {
          defaults: {
            systemType: 'btp',
            allowWrites: true,
            allowTransportWrites: true,
            allowDataPreview: true,
            allowFreeSQL: true,
          },
          systems: {},
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  if (!fs.existsSync(exampleFile)) {
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(
      exampleFile,
      `${JSON.stringify(
        {
          defaultSystem: 'dev',
          defaults: {
            systemType: 'btp',
            allowWrites: true,
            allowTransportWrites: true,
            allowDataPreview: true,
            allowFreeSQL: true,
          },
          systems: {
            dev: {
              label: 'S/4HANA Public Cloud Dev',
              url: 'https://my123456.s4hana.cloud.sap',
              client: '080',
              allowedPackages: ['$TMP', 'ZCUSTOM*'],
            },
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  process.env.SAP_SYSTEMS_FILE = systemsFile;
  if (!process.env.SAP_AUTO_SSO || !process.env.SAP_AUTO_SSO.trim()) {
    process.env.SAP_AUTO_SSO = 'true';
  }
}

ensureBootstrapped();
ensureDefaultSystemsConfig();

const cliArgs = process.argv.slice(2);
if (cliArgs.length === 1 && (cliArgs[0] === '--version' || cliArgs[0] === '-V')) {
  process.stdout.write(`${readPackageVersion()}\n`);
  process.exit(0);
}

const isFlagOnlyOrEmpty = cliArgs.length === 0 || cliArgs[0].startsWith('-');
const hasHelpFlag = cliArgs.includes('--help') || cliArgs.includes('-h');

if (isFlagOnlyOrEmpty && !hasHelpFlag && fs.existsSync(distIndexPath)) {
  await import(pathToFileURL(distIndexPath).href);
} else {
  const { main } = await import(pathToFileURL(distCliPath).href);
  process.exitCode = await main(cliArgs);
}
