/**
 * Automatic popup-window SSO login for S/4HANA Cloud / SSO-protected ABAP systems.
 *
 * Opens a standard visible browser window at `about:blank`, brings it to the foreground
 * via CDP `Page.bringToFront`, disables XML file download prompts (`Browser.setDownloadBehavior`),
 * clears stale SAP session cookies for the host, and navigates to `/sap/bc/adt/core/discovery`.
 * Polls CDP `Network.getAllCookies` automatically and closes the window as soon as a fresh
 * `MYSAPSSO2` or `SAP_SESSIONID*` cookie appears.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { logger } from '../server/logger.js';

interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  secure?: boolean;
  expires?: number;
}

interface CdpTargetInfo {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

const SESSION_COOKIE_RE = /MYSAPSSO2|SAP_SESSIONID/i;
const inFlightLogins = new Map<string, Promise<Record<string, string>>>();

export function isAutoSsoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SAP_AUTO_SSO === 'true' && env.SAP_PP_ENABLED !== 'true';
}

export function candidateSsoBrowsers(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((r): r is string => Boolean(r));
    const exes = [
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
    ];
    return exes.flatMap((exe) => roots.map((root) => win32.join(root, ...exe)));
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

function detectBrowserBinary(): string {
  if (process.env.SAP_BROWSER_PATH && existsSync(process.env.SAP_BROWSER_PATH)) {
    return process.env.SAP_BROWSER_PATH;
  }
  for (const candidate of candidateSsoBrowsers()) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'No Chrome/Edge/Brave browser found for automatic SAP SSO popup. Install Chrome/Edge or set SAP_BROWSER_PATH.',
  );
}

export function ssoProfileDirName(host: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? host.replace(/[<>:"/\\|?*]/g, '_') : host;
}

export function cookieBelongsToHost(cookieDomain: string, hostname: string): boolean {
  const normalized = cookieDomain.replace(/^\./, '').toLowerCase();
  const target = hostname.toLowerCase();
  return target === normalized || target.endsWith(`.${normalized}`);
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        rejectPort(new Error('Failed to allocate loopback port for SSO browser CDP.'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForPageWsUrl(
  port: number,
  exited: () => boolean,
  timeoutMs = 20_000,
): Promise<{ browserWsUrl: string; pageWsUrl: string }> {
  const deadline = Date.now() + timeoutMs;
  let browserWsUrl = '';
  while (Date.now() < deadline) {
    if (exited()) {
      throw new Error('SSO popup browser closed before DevTools connection was established.');
    }
    try {
      if (!browserWsUrl) {
        const verRes = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
        if (verRes.ok) {
          const ver = (await verRes.json()) as { webSocketDebuggerUrl?: string };
          browserWsUrl = ver.webSocketDebuggerUrl ?? '';
        }
      }
      if (browserWsUrl) {
        const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
        if (listRes.ok) {
          const targets = (await listRes.json()) as CdpTargetInfo[];
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (page?.webSocketDebuggerUrl) {
            return { browserWsUrl, pageWsUrl: page.webSocketDebuggerUrl };
          }
        }
      }
    } catch {
      // Browser still starting up.
    }
    await delay(250);
  }
  throw new Error('Timed out waiting for SSO popup browser DevTools endpoint.');
}

function formatNetscapeCookies(cookies: CdpCookie[]): string {
  const header = ['# Netscape HTTP Cookie File', '# Automatically refreshed by ARC-1 auto-browser-sso'];
  const lines = cookies.map((c) => {
    const domain = c.domain || '';
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const path = c.path || '/';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expires = c.expires && c.expires > 0 ? String(Math.floor(c.expires)) : '0';
    return `${domain}\t${includeSub}\t${path}\t${secure}\t${expires}\t${c.name}\t${c.value}`;
  });
  return `${[...header, ...lines].join('\n')}\n`;
}

function terminateBrowserProcess(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGTERM');
    }
  } catch {
    // Already exited.
  }
}

class SimpleCdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString('utf-8');
      const msg = JSON.parse(raw) as { id?: number; result?: unknown; error?: { message?: string } };
      if (!msg.id) return;
      const req = this.pending.get(msg.id);
      if (!req) return;
      this.pending.delete(msg.id);
      if (msg.error) req.reject(new Error(msg.error.message ?? 'CDP error'));
      else req.resolve(msg.result);
    };
    ws.onclose = () => {
      this.closed = true;
      for (const req of this.pending.values()) {
        req.reject(new Error('SSO browser window was closed before login completed.'));
      }
      this.pending.clear();
    };
    ws.onerror = () => {
      this.closed = true;
    };
  }

  static connect(wsUrl: string, timeoutMs = 10_000): Promise<SimpleCdpClient> {
    return new Promise((resolveConn, rejectConn) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        rejectConn(new Error('Timed out connecting to SSO browser WebSocket.'));
      }, timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        resolveConn(new SimpleCdpClient(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        rejectConn(new Error('Failed to open SSO browser WebSocket.'));
      };
    });
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('SSO browser window was closed before login completed.'));
    return new Promise<T>((resolveSend, rejectSend) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve: resolveSend as (v: unknown) => void, reject: rejectSend });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // Ignore.
    }
  }
}

async function performPopupLogin(
  baseUrl: string,
  client: string | undefined,
  cookieFile: string | undefined,
  timeoutMs: number,
): Promise<Record<string, string>> {
  const parsed = new URL(baseUrl);
  const hostname = parsed.hostname;
  const binary = detectBrowserBinary();
  const port = await allocateLoopbackPort();
  const baseDir = process.env.ABAP_RAP_MCP_HOME?.trim() || join(homedir(), '.abap-rap-mcp');
  const profileDir = join(baseDir, 'sso', ssoProfileDirName(parsed.host));
  mkdirSync(profileDir, { recursive: true });

  const loginUrl = `${baseUrl.replace(/\/$/, '')}/sap/bc/adt/core/discovery${client ? `?sap-client=${encodeURIComponent(client)}` : ''}`;
  logger.info('Opening SAP SSO login window', { host: parsed.host, client });

  // Launch at about:blank with --new-window (NOT --app=discoveryUrl, which hides the window on download responses)
  const child = spawn(
    binary,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=620,760',
      '--new-window',
      'about:blank',
    ],
    {
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      windowsHide: false,
    },
  );

  let childExited = false;
  child.once('exit', () => {
    childExited = true;
  });

  let browserCdp: SimpleCdpClient | undefined;
  let pageCdp: SimpleCdpClient | undefined;
  try {
    const { browserWsUrl, pageWsUrl } = await waitForPageWsUrl(port, () => childExited);
    browserCdp = await SimpleCdpClient.connect(browserWsUrl);
    pageCdp = await SimpleCdpClient.connect(pageWsUrl);

    await pageCdp.send('Page.enable').catch(() => {});
    await pageCdp.send('Network.enable').catch(() => {});
    await pageCdp.send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});

    // Clear stale SAP session cookies in the browser profile before navigating so we only capture a fresh session
    const initial = await pageCdp.send<{ cookies?: CdpCookie[] }>('Network.getAllCookies').catch(() => ({ cookies: [] }));
    for (const c of initial.cookies ?? []) {
      if (cookieBelongsToHost(c.domain, hostname) && SESSION_COOKIE_RE.test(c.name)) {
        await pageCdp
          .send('Network.deleteCookies', { name: c.name, domain: c.domain.replace(/^\./, ''), path: c.path || '/' })
          .catch(() => {});
      }
    }

    await pageCdp.send('Page.bringToFront').catch(() => {});
    await pageCdp.send('Page.navigate', { url: loginUrl }).catch(() => {});

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (childExited || browserCdp.closed || pageCdp.closed) {
        throw new Error(`SAP SSO login window for ${parsed.host} was closed before sign-in completed.`);
      }
      const { cookies } = await pageCdp.send<{ cookies?: CdpCookie[] }>('Network.getAllCookies');
      const hostCookies = (cookies ?? []).filter((c) => cookieBelongsToHost(c.domain, hostname));
      if (hostCookies.some((c) => SESSION_COOKIE_RE.test(c.name))) {
        if (cookieFile) {
          mkdirSync(dirname(cookieFile), { recursive: true });
          writeFileSync(cookieFile, formatNetscapeCookies(hostCookies), 'utf-8');
        }
        await browserCdp.send('Browser.close').catch(() => {});
        logger.info('SAP SSO login succeeded; captured fresh session cookies', {
          host: parsed.host,
          cookieCount: hostCookies.length,
        });
        const map: Record<string, string> = {};
        for (const c of hostCookies) {
          map[c.name] = c.value;
        }
        return map;
      }
      await delay(1200);
    }
    throw new Error(`SAP SSO popup login timed out after ${Math.round(timeoutMs / 1000)}s for ${parsed.host}.`);
  } finally {
    pageCdp?.close();
    browserCdp?.close();
    await delay(300);
    if (!childExited) {
      terminateBrowserProcess(child.pid);
    }
  }
}

export function autoBrowserSsoLogin(
  baseUrl: string,
  client?: string,
  cookieFile?: string,
  timeoutMs = 170_000,
): Promise<Record<string, string>> {
  const key = `${new URL(baseUrl).origin}|${client ?? ''}`;
  const existing = inFlightLogins.get(key);
  if (existing) return existing;

  const run = performPopupLogin(baseUrl, client, cookieFile, timeoutMs).finally(() => {
    inFlightLogins.delete(key);
  });
  inFlightLogins.set(key, run);
  return run;
}
