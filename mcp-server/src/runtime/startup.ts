import type { CdpClient } from './cdp.js';

export type BrowserCookie = {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  expires?: number;
};

export type StartupConfig = {
  cookies: BrowserCookie[];
  headers: Record<string, string>;
  userAgent?: string;
  viewport?: { width: number; height: number };
  geolocation?: { latitude: number; longitude: number; accuracy: number };
  timezoneId?: string;
};

function error(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: 'STARTUP_CONFIG_INVALID' });
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readValue(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return raw;
  try { return JSON.parse(text) as unknown; }
  catch { return raw; }
}

function readCookieValue(raw: unknown): unknown {
  const value = readValue(raw);
  const wrapped = object(value);
  return wrapped && Object.hasOwn(wrapped, 'cookie') ? wrapped.cookie
    : wrapped && typeof wrapped.cookie === 'undefined' && Object.hasOwn(wrapped, 'userAgent') ? undefined
    : value;
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim()) throw error(`${path} 必须是非空字符串`);
  return value.trim();
}

function cookieEntries(raw: unknown): unknown[] {
  if (raw === undefined || raw === null || raw === '') return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    // 标准 Cookie 请求头：name=value; name2=value2。值中的 = 保留。
    return raw.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
      const separator = part.indexOf('=');
      if (separator < 1) throw error(`Cookie「${part.slice(0, 60)}」缺少 name=value 格式`);
      return { name: part.slice(0, separator), value: part.slice(separator + 1) };
    });
  }
  const map = object(raw);
  if (map && typeof map.name === 'string') return [map];
  if (map) return Object.entries(map).map(([name, value]) => ({ name, value }));
  throw error('Cookie 必须是 name=value 字符串、键值对象或 Cookie 对象数组');
}

function hostMatches(hostname: string, domain: string): boolean {
  const target = domain.replace(/^\./, '').toLowerCase();
  const host = hostname.toLowerCase();
  return host === target || host.endsWith(`.${target}`);
}

function parseCookies(raw: unknown, entry: URL): BrowserCookie[] {
  return cookieEntries(readCookieValue(raw)).map((item, index) => {
    const cookie = object(item);
    if (!cookie) throw error(`Cookie[${index}] 必须是对象`);
    const name = text(cookie.name, `Cookie[${index}].name`);
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) throw error(`Cookie 名称 ${name} 含非法字符`);
    const value = String(cookie.value ?? '');
    if (/[;\r\n]/.test(value)) throw error(`Cookie ${name} 的值不能包含分号或换行`);
    const domain = cookie.domain === undefined ? undefined : text(cookie.domain, `Cookie ${name}.domain`);
    if (domain && !hostMatches(entry.hostname, domain)) throw error(`Cookie ${name} 的 domain=${domain} 与入口 ${entry.hostname} 不匹配`);
    const result: BrowserCookie = { name, value, ...(domain ? { domain } : { url: entry.origin }) };
    if (cookie.path !== undefined) result.path = text(cookie.path, `Cookie ${name}.path`);
    if (cookie.secure !== undefined) {
      if (typeof cookie.secure !== 'boolean') throw error(`Cookie ${name}.secure 必须是布尔值`);
      result.secure = cookie.secure;
    }
    if (cookie.httpOnly !== undefined) {
      if (typeof cookie.httpOnly !== 'boolean') throw error(`Cookie ${name}.httpOnly 必须是布尔值`);
      result.httpOnly = cookie.httpOnly;
    }
    if (cookie.sameSite !== undefined) {
      if (!['Strict', 'Lax', 'None'].includes(String(cookie.sameSite))) throw error(`Cookie ${name}.sameSite 必须是 Strict / Lax / None`);
      result.sameSite = cookie.sameSite as BrowserCookie['sameSite'];
    }
    if (cookie.expires !== undefined) {
      if (typeof cookie.expires !== 'number' || !Number.isFinite(cookie.expires)) throw error(`Cookie ${name}.expires 必须是时间戳`);
      result.expires = cookie.expires;
    }
    if (result.sameSite === 'None') result.secure = true;
    return result;
  });
}

function parseHeaders(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null || raw === '') return {};
  const value = readValue(raw);
  const wrapped = object(value);
  const data = wrapped && object(wrapped.headers) ? wrapped.headers : wrapped;
  if (!data) throw error('headers 必须是键值对象或 JSON 对象字符串');
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    const name = text(key, '请求头名称');
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) throw error(`请求头名称 ${name} 不合法`);
    if (['cookie', 'host', 'content-length', 'origin'].includes(name.toLowerCase())) throw error(`请使用 Cookie 启动项或页面地址设置 ${name}，不要在自定义请求头中覆盖`);
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw error(`请求头 ${name} 必须是字符串、数字或布尔值`);
    const content = String(value);
    if (/[\r\n]/.test(content)) throw error(`请求头 ${name} 不能包含换行`);
    headers[name] = content;
  }
  return headers;
}

function numberInRange(raw: unknown, key: string, min: number, max: number): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw error(`${key} 必须是 ${min}～${max} 的整数`);
  return value;
}

const LOCATIONS: Record<string, { latitude: number; longitude: number; timezoneId: string }> = {
  SHANGHAI: { latitude: 31.2304, longitude: 121.4737, timezoneId: 'Asia/Shanghai' },
  BEIJING: { latitude: 39.9042, longitude: 116.4074, timezoneId: 'Asia/Shanghai' },
  GUANGZHOU: { latitude: 23.1291, longitude: 113.2644, timezoneId: 'Asia/Shanghai' },
  SHENZHEN: { latitude: 22.5431, longitude: 114.0579, timezoneId: 'Asia/Shanghai' },
  CHENGDU: { latitude: 30.5728, longitude: 104.0668, timezoneId: 'Asia/Shanghai' },
};

export function resolveStartupConfig(starter: Record<string, unknown>, entryUrl: string): StartupConfig {
  const entry = new URL(entryUrl);
  const width = numberInRange(starter.viewportWidth, 'viewportWidth', 320, 3840);
  const height = numberInRange(starter.viewportHeight, 'viewportHeight', 320, 2160);
  const rawLocation = starter.location ?? starter.param_38;
  let geolocation: StartupConfig['geolocation'];
  let timezoneId: string | undefined;
  if (rawLocation !== undefined && rawLocation !== null && rawLocation !== '') {
    const location = LOCATIONS[String(readValue(rawLocation)).toUpperCase()];
    if (!location) throw error(`location 不支持 ${String(rawLocation)}；可用 ${Object.keys(LOCATIONS).join('、')}`);
    geolocation = { latitude: location.latitude, longitude: location.longitude, accuracy: 100 };
    timezoneId = location.timezoneId;
  }
  const rawUserAgent = readValue(starter.userAgent);
  const wrappedUserAgent = object(rawUserAgent);
  const userAgent = wrappedUserAgent && typeof wrappedUserAgent.userAgent === 'string' ? wrappedUserAgent.userAgent : rawUserAgent;
  if (userAgent !== undefined && typeof userAgent !== 'string') throw error('userAgent 必须是字符串');
  return {
    cookies: parseCookies(starter.cookie ?? starter.cookies ?? starter.param_37, entry),
    headers: parseHeaders(starter.headers ?? starter.starter_headers ?? starter.param_25),
    ...(userAgent ? { userAgent } : {}),
    ...(width && height ? { viewport: { width, height } } : {}),
    ...(geolocation ? { geolocation, timezoneId } : {}),
  };
}

export async function applyStartupConfig(client: CdpClient, sessionId: string, config: StartupConfig): Promise<void> {
  // Cookie 先通过 CDP 设置，首次导航即可携带；浏览器安全策略负责实际发送范围。
  if (config.cookies.length) await client.send('Network.setCookies', { cookies: config.cookies }, sessionId);
  if (Object.keys(config.headers).length) {
    await client.send('Network.enable', {}, sessionId);
    await client.send('Network.setExtraHTTPHeaders', { headers: config.headers }, sessionId);
  }
  if (config.userAgent) await client.send('Emulation.setUserAgentOverride', { userAgent: config.userAgent }, sessionId);
  if (config.viewport) await client.send('Emulation.setDeviceMetricsOverride', { ...config.viewport, deviceScaleFactor: 1, mobile: false }, sessionId);
  if (config.geolocation) {
    await client.send('Emulation.setGeolocationOverride', config.geolocation, sessionId);
    if (config.timezoneId) await client.send('Emulation.setTimezoneOverride', { timezoneId: config.timezoneId }, sessionId);
  }
}
