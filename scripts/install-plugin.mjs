#!/usr/bin/env node

/**
 * Local 1-command plugin installer for Antigravity (and local plugin directories).
 *
 * Usage:
 *   npm run install:plugin
 *   node scripts/install-plugin.mjs [--target antigravity] [--dest <custom-dir>]
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let target = 'antigravity';
  let dest = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target' && argv[i + 1]) {
      target = argv[i + 1].toLowerCase();
      i += 1;
    } else if (arg === '--dest' && argv[i + 1]) {
      dest = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { target, dest };
}

function runNpm(cwd, args) {
  const isWin = process.platform === 'win32';
  const res = isWin
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], {
        cwd,
        stdio: 'inherit',
      })
    : spawnSync('npm', args, { cwd, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`Command failed: npm ${args.join(' ')} (in ${cwd})`);
  }
}

const { target, dest } = parseArgs(process.argv.slice(2));
const installDir =
  dest ||
  (target === 'antigravity'
    ? path.join(os.homedir(), '.gemini', 'config', 'plugins', 'abap-rap-mcp')
    : path.resolve(target));

console.log(`[abap-rap-mcp] Preparing plugin build from ${repoRoot}...`);
if (!fs.existsSync(path.join(repoRoot, 'node_modules'))) {
  runNpm(repoRoot, ['ci', '--no-audit', '--no-fund']);
}
runNpm(repoRoot, ['run', 'build']);

fs.mkdirSync(installDir, { recursive: true });

const itemsToCopy = [
  'dist',
  'bin',
  'skills',
  'rules',
  'assets',
  'plugin.json',
  'mcp_config.json',
  'gemini-extension.json',
  'manifest.json',
  '.mcp.json',
  '.claude-plugin',
  '.codex-plugin',
  '.cursor-plugin',
  '.agents',
  'package.json',
  'package-lock.json',
  'README.md',
  'LICENSE',
];

for (const item of itemsToCopy) {
  const src = path.join(repoRoot, item);
  if (!fs.existsSync(src)) continue;
  const dst = path.join(installDir, item);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

console.log(`[abap-rap-mcp] Installing production dependencies into ${installDir}...`);
runNpm(installDir, ['ci', '--omit=dev', '--no-audit', '--no-fund']);

const pkgVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version ?? '0.0.0';
fs.writeFileSync(path.join(installDir, '.plugin-build-stamp'), pkgVersion, 'utf8');

// Ensure ~/.abap-rap-mcp/systems.json exists
const systemsDir = path.join(os.homedir(), '.abap-rap-mcp');
const systemsFile = path.join(systemsDir, 'systems.json');
if (!fs.existsSync(systemsFile)) {
  fs.mkdirSync(systemsDir, { recursive: true });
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
  console.log(`[abap-rap-mcp] Initialized ${systemsFile}`);
}

// Warn if Antigravity global mcp_config.json already defines an entry named "abap-rap-mcp"
const globalMcpConfig = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
if (target === 'antigravity' && fs.existsSync(globalMcpConfig)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(globalMcpConfig, 'utf8'));
    if (parsed?.mcpServers?.['abap-rap-mcp']) {
      console.warn(
        `\n[WARN] ${globalMcpConfig} already defines "abap-rap-mcp".\n` +
          '       Remove the standalone entry from global mcp_config.json so the plugin owns the MCP server lifecycle without name collision.',
      );
    }
  } catch {
    // Ignore parse errors in user's custom JSONC
  }
}

console.log(`\n[abap-rap-mcp] Plugin installed successfully to: ${installDir}`);
console.log(`[abap-rap-mcp] Configure SAP systems anytime in: ${systemsFile} (hot-reloads automatically).`);
