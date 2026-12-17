import { readFileSync } from "node:fs";
import type { CanonicalPlatform } from "./yaml_contract_registry.js";

// 启动参数「哪个渠道能用哪些 key、每个 key 有哪些字段」的唯一事实源是平台的启动参数接口，
// 由 operator-config 统一取（随包快照或自建网关）。MCP 侧不写死名单。

export type StartConfigField = {
  label?: string;
  type?: string;
  required?: boolean;
  options?: { label?: string; value?: unknown }[];
  placeholder?: string;
};

export type StartConfigItem = {
  label?: string;
  group?: string;
  scenes?: string[];
  channels?: { appId?: string | null; platform?: string | null }[];
  children?: Record<string, StartConfigField>;
};

export type StartConfigSchema = Readonly<Record<string, StartConfigItem>>;

export type StartConfigLoadResult =
  | { ok: true; schema: StartConfigSchema }
  | { ok: false; reason: string };

export type StarterParamField = {
  name: string;
  label?: string;
  type: string;
  required: boolean;
  allowedValues?: string[];
  // 选项框展示 label、写入 value（如 label PROD → value PRD）
  options?: { label: string; value: unknown }[];
  placeholder?: string;
};

export type StarterParam = {
  key: string;
  label?: string;
  group?: string;
  // json：值是单引号包裹的 JSON 字符串；flat：children 只有一个与父级同名的字段，直接平铺原值
  format: "json" | "flat";
  fields: StarterParamField[];
};

// 前端 startParameterScope.BUSINESS_PARAMETER_GROUP：第三方关联参数不随渠道裁剪
const BUSINESS_PARAMETER_GROUP = "第三方关联";
const CACHE_TTL_MS = 5 * 60 * 1000;
const LOAD_TIMEOUT_MS = 8000;
// 本地调试/合约测试用：指向一份 operator/config 返回体，跳过线上请求
export const OPERATOR_FIXTURE_ENV = "WEBUI_OPERATOR_CONFIG_FILE";

// 同一接口同时返回 startConfig（启动参数）与 NEW_OPTIONS（步骤关键字），两边共用一次请求与 5 分钟缓存
export type OperatorConfigLoadResult =
  | { ok: true; body: unknown; source: "fixture" | "live" }
  | { ok: false; reason: string };

let cache: { body: unknown; expiresAt: number } | null = null;
let inflight: Promise<OperatorConfigLoadResult> | null = null;

export function operatorConfigData(raw: unknown): Record<string, unknown> | null {
  const body = asObject(raw);
  return asObject(body?.data) ?? body;
}

export function extractStartConfig(raw: unknown): StartConfigSchema | null {
  const body = asObject(raw);
  const config = asObject(body?.startConfig) ?? asObject(asObject(body?.data)?.startConfig);
  return config as StartConfigSchema | null;
}

// 两块都在才缓存：残缺的返回体不留 5 分钟，下一次调用重新拉
function hasOperatorConfig(raw: unknown): boolean {
  const data = operatorConfigData(raw);
  return Boolean(data && asObject(data.startConfig) && Array.isArray(data.NEW_OPTIONS));
}

async function fetchOperatorConfig(fetcher: () => Promise<unknown>): Promise<OperatorConfigLoadResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      fetcher(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`超时 ${LOAD_TIMEOUT_MS}ms`)), LOAD_TIMEOUT_MS);
      }),
    ]);
    if (hasOperatorConfig(raw)) cache = { body: raw, expiresAt: Date.now() + CACHE_TTL_MS };
    return { ok: true, body: raw, source: "live" };
  } catch (error) {
    return { ok: false, reason: `operator/config 请求失败：${error instanceof Error ? error.message : String(error)}` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 读线上 operator/config 返回体（fixture 环境变量优先，其次 5 分钟缓存，并发调用共用同一个请求）。 */
/** Windows 上 URL.pathname（/D:/...）经 readFileSync 会变成 D:\D:\...；去掉盘符前多余斜杠。 */
export function resolveStartConfigFixturePath(fixture: string): string {
  return process.platform === "win32" && /^\/[A-Za-z]:[\\/]/.test(fixture) ? fixture.slice(1) : fixture;
}

export async function loadOperatorConfig(fetcher: () => Promise<unknown>): Promise<OperatorConfigLoadResult> {
  const fixture = process.env[OPERATOR_FIXTURE_ENV];
  if (fixture) {
    const resolved = resolveStartConfigFixturePath(fixture);
    return { ok: true, body: JSON.parse(readFileSync(resolved, "utf8")), source: "fixture" };
  }
  if (cache && cache.expiresAt > Date.now()) return { ok: true, body: cache.body, source: "live" };
  if (!inflight) inflight = fetchOperatorConfig(fetcher).finally(() => { inflight = null; });
  return inflight;
}

/** 从同一次 operator/config 读取结果里取启动参数配置（与 stepOptionsResult 共用一次请求）。 */
export function startConfigResult(loaded: OperatorConfigLoadResult): StartConfigLoadResult {
  if (!loaded.ok) return loaded;
  const schema = extractStartConfig(loaded.body);
  if (schema) return { ok: true, schema };
  return {
    ok: false,
    reason: loaded.source === "fixture" ? `${OPERATOR_FIXTURE_ENV} 指向的文件没有 startConfig` : "operator/config 返回体缺少 startConfig",
  };
}

export async function loadStartConfig(fetcher: () => Promise<unknown>): Promise<StartConfigLoadResult> {
  return startConfigResult(await loadOperatorConfig(fetcher));
}

// 本插件只登记 Web / H5；原生端的渠道映射已随原生契约一并移除。
const CHANNEL_PLATFORMS: Readonly<Record<CanonicalPlatform, string>> = {
  Web: "web",
  H5: "h5",
};

function normalizeChannelPlatform(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

// 同前端 channelMatchesSelection：小程序只认 appId，web/h5 等只写 platform 的整端开放，原生 appId + platform 都要命中
function channelMatches(channel: { appId?: unknown; platform?: unknown }, appId: string | null, platform: string): boolean {
  const hasAppId = isPresent(channel.appId);
  const hasPlatform = isPresent(channel.platform);
  if (hasAppId && !hasPlatform) return appId !== null && String(channel.appId) === appId;
  if (!hasAppId && hasPlatform) return normalizeChannelPlatform(channel.platform) === platform;
  if (hasAppId && hasPlatform) {
    return appId !== null && String(channel.appId) === appId && normalizeChannelPlatform(channel.platform) === platform;
  }
  return false;
}

function supportsStartupScene(item: StartConfigItem): boolean {
  return !Array.isArray(item.scenes) || item.scenes.includes("startup");
}

function toParam(key: string, item: StartConfigItem): StarterParam {
  const children = Object.entries(asObject(item.children) ?? {}) as [string, StartConfigField][];
  return {
    key,
    label: item.label,
    group: item.group,
    format: children.length === 1 && children[0][0] === key ? "flat" : "json",
    fields: children.map(([name, field]) => ({
      name,
      label: field.label,
      type: field.type ?? "input",
      required: field.required === true,
      ...(Array.isArray(field.options) && field.options.length > 0
        ? {
          allowedValues: field.options.map((option) => String(option?.value ?? "")),
          options: field.options.map((option) => ({ label: String(option?.label ?? option?.value ?? ""), value: option?.value ?? "" })),
        }
        : {}),
      ...(field.placeholder ? { placeholder: field.placeholder } : {}),
    })),
  };
}

/**
 * Web/H5 用例的入口地址字段。它属于 YAML 契约本身（浏览器入口由它决定），
 * 不依赖平台快照是否列出该键，因此这里显式登记为恒定可写参数。
 */
export const ENTRY_URL_KEY = "entry_url";

/** 按渠道筛出 YAML webStarter 可写的启动参数。 */
export function resolveStarterParams(
  schema: StartConfigSchema,
  appId: string | null,
  platform: CanonicalPlatform,
): Map<string, StarterParam> {
  const channelPlatform = CHANNEL_PLATFORMS[platform];
  const params = new Map<string, StarterParam>();
  for (const [key, item] of Object.entries(schema)) {
    const config = asObject(item) as StartConfigItem | null;
    if (!config || !supportsStartupScene(config)) continue;
    // package_name 是原生启动包概念，Web/H5 一律不写。
    if (key === "package_name") continue;
    const channels = Array.isArray(config.channels) ? config.channels : [];
    const matched = config.group === BUSINESS_PARAMETER_GROUP
      || channels.some((channel) => channel && channelMatches(channel, appId, channelPlatform));
    if (matched) params.set(key, toParam(key, config));
  }
  if (!params.has(ENTRY_URL_KEY)) {
    params.set(ENTRY_URL_KEY, {
      key: ENTRY_URL_KEY,
      label: "入口地址",
      format: "json",
      fields: [
        { name: "url", label: "URL", type: "input", required: true },
      ],
    });
  }
  // 本地通用别名：显式登记，执行器按同一规则读取；平台 param_* 仍由快照约束。
  for (const [key, name, type] of [['cookie', 'cookie', 'input'], ['headers', 'headers', 'config'], ['location', 'location', 'input']] as const) {
    if (!params.has(key)) params.set(key, { key, label: name, format: 'flat', fields: [{ name, type, required: false }] });
  }
  return params;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
