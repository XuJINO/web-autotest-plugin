import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 执行用例时给用户看的浏览器。
 *
 * dsh 的侧边栏浏览器是 iframe / Electron webview：它不对外暴露 CDP，也不注册工具，
 * 外部 MCP 进程既驱动不了、也开不了它的标签页。所以这里自己拉起一个**可见**的
 * Chrome/Edge 窗口，用标准 CDP 接上去执行，用户就能全程看到页面在动。
 *
 * 优先级：
 *   1. WEBUI_CDP_ENDPOINT 已配置 → 复用（例如 dsh 自己的浏览器，或你手动开的 9222）
 *   2. 否则自动拉起可见窗口（WEBUI_BROWSER_HEADLESS=1 可改成无界面）
 */

export const BROWSER_EXECUTABLE_ENV = 'WEBUI_BROWSER_EXECUTABLE';
export const BROWSER_HEADLESS_ENV = 'WEBUI_BROWSER_HEADLESS';

async function closeViaCdp(endpoint: string, timeoutMs = 3000): Promise<void> {
  const version = await fetch(`${endpoint}/json/version`);
  if (!version.ok) return;
  const info = await version.json() as { webSocketDebuggerUrl?: string };
  if (!info.webSocketDebuggerUrl || typeof WebSocket !== 'function') return;
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => reject(new Error('关闭浏览器超时')), timeoutMs);
      const done = () => { clearTimeout(timer); resolve(); };
      ws.addEventListener('open', () => {
        opened = true;
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
      });
      ws.addEventListener('message', done);
      ws.addEventListener('error', () => { clearTimeout(timer); if (!opened) reject(new Error('关闭浏览器连接失败')); else resolve(); });
      ws.addEventListener('close', done);
    });
  } finally { ws.close(); }
}

export type LaunchedBrowser = {
  endpoint: string;
  executable: string;
  userDataDir: string;
  headless: boolean;
  pid: number | undefined;
  close: () => Promise<void>;
  readonly exitCode: number | null;
  diagnostics: () => string;
};

export function formatBrowserExit(code: number | null, signal: NodeJS.Signals | null, output: string): string {
  const reason = output.trim().split(/\r?\n/).filter(Boolean).slice(-8).join('\n');
  return `浏览器启动后立即退出（退出码：${code ?? '未知'}${signal ? `，信号：${signal}` : ''}）${reason ? `\n浏览器输出：\n${reason}` : ''}\n请检查浏览器进程是否被关闭、调试端口是否被安全软件拦截。`;
}

function windowsBrowserCandidates(env: NodeJS.ProcessEnv): string[] {
  const programFiles = env.PROGRAMFILES ?? 'C:\\Program Files';
  const programFilesX86 = env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
  const localAppData = env.LOCALAPPDATA ?? '';
  return [
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter((item) => item !== '');
}

function posixBrowserCandidates(): string[] {
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
}

/** 找可用的浏览器可执行文件；找不到返回 null（不猜、不假装）。 */
export function findBrowserExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = String(env[BROWSER_EXECUTABLE_ENV] ?? '').trim();
  if (override) return existsSync(override) ? override : null;
  const candidates = process.platform === 'win32' ? windowsBrowserCandidates(env) : posixBrowserCandidates();
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('无法分配调试端口'))));
    });
  });
}

async function waitForDevtools(endpoint: string, child: ChildProcess, timeoutMs: number, diagnostics: () => string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null || (child as ChildProcess & { spawnError?: Error }).spawnError) throw Object.assign(new Error(diagnostics()), { code: 'browser_launch_failed' });
    try {
      const response = await fetch(`${endpoint}/json/version`);
      if (response.ok) return;
    } catch {
      /* 还没起来，继续等 */
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw Object.assign(new Error(`浏览器在 ${timeoutMs}ms 内没有开放调试端口 ${endpoint}`), {
    code: 'browser_launch_timeout',
  });
}

/** 删临时 profile：Chrome 退出后句柄可能还占用几百毫秒，必须重试。 */
async function removeProfile(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }).catch(() => {});
}

/** 拉起一个可见浏览器并等它的调试端口就绪。 */
export async function launchVisibleBrowser(
  env: NodeJS.ProcessEnv = process.env,
  options: { timeoutMs?: number } = {},
): Promise<LaunchedBrowser> {
  const executable = findBrowserExecutable(env);
  if (!executable) {
    throw Object.assign(
      new Error(
        `没有找到可用的 Chrome/Edge。可以设置 ${BROWSER_EXECUTABLE_ENV} 指向浏览器可执行文件，` +
          `或直接配 WEBUI_CDP_ENDPOINT 复用已有浏览器。`,
      ),
      { code: 'browser_not_found' },
    );
  }
  const headless = String(env[BROWSER_HEADLESS_ENV] ?? '').trim() === '1';
  const port = await freePort();
  const userDataDir = await mkdtemp(join(tmpdir(), 'dsh-web-autotest-'));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    'about:blank',
  ];
  if (headless) args.unshift('--headless=new');
  else args.unshift('--start-maximized');

  const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  let spawnError: Error | undefined;
  child.once('error', (error) => { spawnError = error; });
  let browserOutput = '';
  const capture = (chunk: unknown) => { browserOutput = `${browserOutput}${String(chunk)}`.slice(-8000); };
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  const diagnostics = () => spawnError ? `浏览器进程启动失败：${spawnError.message}` : formatBrowserExit(child.exitCode, child.signalCode, browserOutput);
  const endpoint = `http://127.0.0.1:${port}`;
  try {
    await waitForDevtools(endpoint, child, options.timeoutMs ?? 20_000, diagnostics);
  } catch (error) {
    await closeViaCdp(endpoint).catch(() => {});
    await killTree(child);
    await removeProfile(userDataDir);
    throw error;
  }
  return {
    endpoint,
    executable,
    userDataDir,
    headless,
    pid: child.pid,
    get exitCode() { return child.exitCode; },
    diagnostics,
    close: async () => {
      if (child.exitCode === null && child.signalCode === null) await closeViaCdp(endpoint).catch(() => {});
      if (child.exitCode === null && child.signalCode === null) await killTree(child);
      await removeProfile(userDataDir);
    },
  };
}

/** 连带子进程一起收掉，避免留下渲染进程。 */
async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
      killer.once('exit', () => resolve());
      killer.once('error', () => resolve());
    });
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    /* 已退出 */
  }
}
