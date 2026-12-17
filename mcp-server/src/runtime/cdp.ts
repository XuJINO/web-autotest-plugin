/**
 * dsh 内置浏览器执行通道（标准 CDP）。
 *
 * dsh 自带 browser_* 工具族，底层是 Playwright / CDP。本模块不走内网云手机，
 * 也不绑定任何宿主私有接口：只要给一个 CDP 端点（dsh 的浏览器调试端口），
 * 就能把 Web/H5 用例的 flow 逐步执行下来并逐步截图。
 *
 * 端点来源（按优先级）：
 *   WEBUI_CDP_ENDPOINT  ws://127.0.0.1:9222/devtools/browser/<id>
 *   或 http://127.0.0.1:9222  （自动读 /json/version 拿 webSocketDebuggerUrl）
 *
 * 未配置时明确报错，不静默失败。
 */

const COMMAND_TIMEOUT_MS = 20_000;

export const CDP_ENDPOINT_ENV = 'WEBUI_CDP_ENDPOINT';

export type CdpTarget = { id: string; type: string; url: string; title: string; webSocketDebuggerUrl?: string };

function cdpError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

export function resolveEndpoint(env: NodeJS.ProcessEnv = process.env): string {
  const endpoint = String(env[CDP_ENDPOINT_ENV] ?? '').trim();
  if (!endpoint) {
    throw cdpError(
      'cdp_endpoint_missing',
      `未配置浏览器调试端点。请设置 ${CDP_ENDPOINT_ENV}（例如 dsh 内置浏览器的 CDP 地址，如 http://127.0.0.1:9222）。`,
    );
  }
  return endpoint;
}

/** ws:// 直接用；http://host:port 先读 /json/version 换成浏览器级 ws 地址。 */
export async function resolveBrowserWs(endpoint: string): Promise<string> {
  if (/^wss?:\/\//i.test(endpoint)) return endpoint;
  const base = endpoint.replace(/\/+$/, '');
  const response = await fetch(`${base}/json/version`);
  if (!response.ok) throw cdpError('cdp_unreachable', `读取 ${base}/json/version 失败：HTTP ${response.status}`);
  const info = (await response.json()) as { webSocketDebuggerUrl?: string };
  if (!info.webSocketDebuggerUrl) throw cdpError('cdp_unreachable', `${base} 未返回 webSocketDebuggerUrl`);
  return info.webSocketDebuggerUrl;
}

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** 极简 CDP 客户端：一条连接、顺序发命令、按 id 对回包。 */
export class CdpClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private events: { method: string; params: any }[] = [];

  static async connect(endpoint: string): Promise<CdpClient> {
    const wsUrl = await resolveBrowserWs(endpoint);
    const client = new CdpClient();
    await client.open(wsUrl);
    return client;
  }

  private async open(wsUrl: string): Promise<void> {
    if (typeof WebSocket !== 'function') {
      throw cdpError('cdp_unavailable', '当前 Node 没有内置 WebSocket（需要 Node 22+）');
    }
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => reject(cdpError('cdp_timeout', `连接 ${wsUrl} 超时`)), COMMAND_TIMEOUT_MS);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(cdpError('cdp_unreachable', `连接 ${wsUrl} 失败`));
      });
      ws.addEventListener('message', (event) => this.onMessage(event.data));
    });
  }

  private onMessage(data: unknown): void {
    let message: any;
    try {
      message = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(cdpError('cdp_command_failed', `${message.error.message ?? 'CDP 命令失败'}`));
      else pending.resolve(message.result);
      return;
    }
    if (typeof message.method === 'string') this.events.push({ method: message.method, params: message.params });
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = COMMAND_TIMEOUT_MS): Promise<T> {
    if (!this.ws) return Promise.reject(cdpError('cdp_closed', 'CDP 连接未建立'));
    const id = ++this.seq;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(cdpError('cdp_timeout', `CDP ${method} 超时 ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws!.send(JSON.stringify(payload));
    });
  }

  takeEvents(): { method: string; params: any }[] {
    const taken = this.events;
    this.events = [];
    return taken;
  }

  close(): void {
    for (const [, pending] of this.pending) clearTimeout(pending.timer);
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      /* 已关闭 */
    }
    this.ws = null;
  }
}

import { applyStartupConfig, resolveStartupConfig, type StartupConfig } from './startup.js';

export type PageSession = { sessionId: string; targetId: string };

/** 新开一个标签页并 attach，返回可用的 page session。 */
export async function openPage(client: CdpClient, url: string, startup?: StartupConfig): Promise<PageSession> {
  const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  await client.send('Page.enable', {}, sessionId);
  await client.send('Runtime.enable', {}, sessionId);
  if (startup) await applyStartupConfig(client, sessionId, startup);
  await navigate(client, sessionId, url);
  return { sessionId, targetId };
}

export async function navigate(client: CdpClient, sessionId: string, url: string): Promise<void> {
  await client.send('Page.navigate', { url }, sessionId, 45_000);
  await waitForLoad(client, sessionId);
}

/** 等 load 事件；拿不到事件时兜底轮询 readyState。 */
async function waitForLoad(client: CdpClient, sessionId: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await client
      .send<{ result: { value?: string } }>(
        'Runtime.evaluate',
        { expression: 'document.readyState', returnByValue: true },
        sessionId,
      )
      .catch(() => null);
    if (state?.result?.value === 'complete') return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw cdpError('page_load_timeout', `页面在 ${timeoutMs}ms 内未加载完成`);
}

/**
 * 在页面里求值。
 * timeoutMs 要覆盖脚本自身的等待：aiExecuteScript 里的轮询可能跑几十秒，
 * 用默认的 20s 会先被 CDP 掐断。
 */
export async function evaluate(
  client: CdpClient,
  sessionId: string,
  expression: string,
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<unknown> {
  const result = await client.send<{ result: { value?: unknown }; exceptionDetails?: { text?: string } }>(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
    timeoutMs,
  );
  if (result.exceptionDetails) {
    throw cdpError('page_script_error', result.exceptionDetails.text ?? '页面脚本执行异常');
  }
  return result.result.value;
}

export async function screenshot(client: CdpClient, sessionId: string): Promise<string> {
  const { data } = await client.send<{ data: string }>('Page.captureScreenshot', { format: 'png' }, sessionId);
  return data;
}

export async function setViewport(client: CdpClient, sessionId: string, width: number, height: number, mobile = false): Promise<void> {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  }, sessionId);
}

export async function setUserAgent(client: CdpClient, sessionId: string, userAgent: string): Promise<void> {
  await client.send('Emulation.setUserAgentOverride', { userAgent }, sessionId);
}

/** 点击：先用 selector，找不到再按文本匹配。返回实际命中的元素描述。 */
export async function click(client: CdpClient, sessionId: string, selector?: string, text?: string): Promise<string> {
  const expr = selector
    ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2, tag: el.tagName}; })()`
    : `(() => { const t = ${JSON.stringify(text ?? '')}; const all = [...document.querySelectorAll('a,button,[role=button],input,div,span')]; const el = all.find(e => (e.innerText||'').trim().includes(t)); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2, tag: el.tagName}; })()`;
  const hit = (await evaluate(client, sessionId, expr)) as { x: number; y: number; tag: string } | null;
  if (!hit) throw cdpError('element_not_found', selector ? `未找到元素 ${selector}` : `未找到包含文本「${text}」的元素`);
  for (const type of ['mousePressed', 'mouseReleased'] as const) {
    await client.send('Input.dispatchMouseEvent', {
      type, x: hit.x, y: hit.y, button: 'left', clickCount: 1,
    }, sessionId);
  }
  return `已点击 <${hit.tag.toLowerCase()}>`;
}

/** 输入：聚焦后清空，再按字符插入（兼容 React 受控组件）。 */
export async function fill(client: CdpClient, sessionId: string, selector: string, value: string): Promise<string> {
  const focus = await evaluate(
    client,
    sessionId,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); if ('value' in el) { el.value = ''; el.dispatchEvent(new Event('input',{bubbles:true})); } return true; })()`,
  );
  if (!focus) throw cdpError('element_not_found', `未找到输入框 ${selector}`);
  await client.send('Input.insertText', { text: value }, sessionId);
  await evaluate(
    client,
    sessionId,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) { el.dispatchEvent(new Event('change',{bubbles:true})); } return true; })()`,
  );
  return `已输入 ${value}`;
}

/** 断言：min:N 表示元素数量下限；text:xxx 表示页面包含文本；其余按选择器存在性判断。 */
export async function assertCondition(client: CdpClient, sessionId: string, selector: string | undefined, expected: string | undefined): Promise<{ passed: boolean; actual: string }> {
  const expectation = String(expected ?? '').trim();
  if (expectation.startsWith('min:')) {
    const min = Number(expectation.slice(4));
    const count = Number(await evaluate(client, sessionId, `document.querySelectorAll(${JSON.stringify(selector ?? 'body')}).length`));
    return { passed: count >= min, actual: `${count} 个元素，${count >= min ? '满足' : '不满足'}至少 ${min} 个` };
  }
  if (expectation.startsWith('text:')) {
    const need = expectation.slice(5);
    const body = String(await evaluate(client, sessionId, 'document.body.innerText'));
    const passed = body.includes(need);
    return { passed, actual: passed ? `页面包含「${need}」` : `页面未包含「${need}」` };
  }
  const exists = Boolean(await evaluate(client, sessionId, `Boolean(document.querySelector(${JSON.stringify(selector ?? 'body')}))`));
  return { passed: exists, actual: exists ? '元素存在' : '元素不存在' };
}
