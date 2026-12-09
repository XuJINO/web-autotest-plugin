import { parse as parseYaml } from "yaml";

// 本插件只处理 Web / H5。原生平台（Android / iOS / HarmonyOS）的契约、内部包名、
// 内部 appId 与内部任务 id 已整体移除，本仓库不登记任何内部应用信息。
export const CANONICAL_PLATFORMS = ["Web", "H5"] as const;
export type CanonicalPlatform = (typeof CANONICAL_PLATFORMS)[number];
export type JsonObject = Record<string, unknown>;

export type JsonFieldRule = {
  type: "string" | "number" | "boolean" | "object" | "array";
  required?: boolean;
  allowedValues?: readonly string[];
};

export type WebActionRule = {
  requiredFields?: readonly string[];
  fields?: Readonly<Record<string, JsonFieldRule>>;
};

// Web/H5 只登记 flow 动作；启动参数写在顶层 tripStarter，可写项由 operator/config 决定。
export type WebRule = {
  actionKeys: readonly string[];
  actionRules: Readonly<Record<string, WebActionRule>>;
};

export type YamlContract = {
  id: string;
  version: 1;
  documentRevision?: number;
  platform: CanonicalPlatform;
  entry: "web-url";
  // 仅供提示的建议字段（不阻断保存）。离线版没有「当前用户」概念，已无 owner。
  meta: { requiredWarnings: readonly "aiModelName"[] };
  web?: WebRule;
  generatedFields: readonly string[];
};

const WEB_ACTION_KEYS = ["aiAct", "aiTap", "click", "aiInput", "aiScroll", "aiExecuteScript", "aiAssert", "aiDataAssert", "aiNetworkAssert", "aiUrlAssert", "sleep", "aiQuery", "aiWaitFor", "aiHover", "aiCreateOrder", "recordToReport"] as const;

const WEB_ACTION_RULES: Readonly<Record<string, WebActionRule>> = {
  aiInput: { requiredFields: ["locate"] },
  aiScroll: {
    fields: {
      direction: { type: "string", allowedValues: ["up", "down", "left", "right"] },
      scrollType: { type: "string", allowedValues: ["singleAction", "scrollToBottom", "scrollToTop", "scrollToRight", "scrollToLeft"] },
    },
  },
  aiWaitFor: { fields: { timeout: { type: "number" } } },
};

const webLike = (id: string, platform: CanonicalPlatform): YamlContract => ({
  id,
  version: 1,
  documentRevision: 13,
  platform,
  entry: "web-url",
  meta: { requiredWarnings: ["aiModelName"] },
  web: { actionKeys: WEB_ACTION_KEYS, actionRules: WEB_ACTION_RULES },
  generatedFields: ["mainCaseId", "stepKey"],
});

export const YAML_CONTRACTS: readonly YamlContract[] = [webLike("web-v1", "Web"), webLike("h5-v1", "H5")];

export class YamlContractError extends Error {
  constructor(public readonly code: "YAML_PARSE_ERROR" | "YAML_ROOT_INVALID" | "PLATFORM_UNSUPPORTED", message: string) {
    super(message);
  }
}

export function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

export function normalizeMeta(value: unknown): JsonObject | null {
  const object = asObject(value);
  if (object) return object;
  if (!Array.isArray(value)) return null;
  const normalized: JsonObject = {};
  for (const item of value) {
    const entry = asObject(item);
    if (!entry) return null;
    Object.assign(normalized, entry);
  }
  return Object.keys(normalized).length > 0 ? normalized : null;
}

export function normalizePlatform(value: unknown): CanonicalPlatform | null {
  if (typeof value !== "string") return null;
  return CANONICAL_PLATFORMS.find((platform) => platform.toLowerCase() === value.trim().toLowerCase()) ?? null;
}

// 整段 URL 编码会把换行编成 %0A，编码内容必然是单行；含换行的就是原始 YAML，
// 正文里的 %xx（如 URL 参数）属于业务内容，不能解码。
export function decodeYamlContent(value: string): string {
  if (value.includes("\n") || value.includes("\r")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// run 接口要求 aiCaseContent 为 URL 编码内容。先解码再编码保证幂等。
export function encodeRunYamlContent(value: string): string {
  return encodeURIComponent(decodeYamlContent(value));
}

export function parseCaseYaml(yamlContent: string): JsonObject {
  try {
    const parsed = parseYaml(decodeYamlContent(yamlContent));
    const root = asObject(parsed);
    if (!root) throw new YamlContractError("YAML_ROOT_INVALID", "YAML 根节点必须是对象。");
    return root;
  } catch (error) {
    if (error instanceof YamlContractError) throw error;
    throw new YamlContractError("YAML_PARSE_ERROR", `YAML 无法解析：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

export type CaseIdentity = {
  appId: string | null;
  platform: CanonicalPlatform | null;
  packageNames: string[];
};

export function extractCaseIdentity(yamlContent: string): CaseIdentity {
  const root = parseCaseYaml(yamlContent);
  const meta = normalizeMeta(root.meta);
  const appId = meta?.appId === undefined || meta.appId === null ? null : String(meta.appId);
  const platform = normalizePlatform(meta?.platform);
  return { appId, platform, packageNames: [] };
}

export function getYamlContract(appId: string | null | undefined, platform: CanonicalPlatform | null | undefined): YamlContract | null {
  if (!platform) return null;
  return YAML_CONTRACTS.find((contract) => contract.platform === platform) ?? null;
}

export type CaseExecutionIds = { mainCaseId: number | null; subCaseId: number | null };

function metaIdNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

export function extractCaseExecutionIds(yamlContent: string): CaseExecutionIds {
  const root = parseCaseYaml(yamlContent);
  const meta = normalizeMeta(root.meta);
  return {
    mainCaseId: meta ? metaIdNumber(meta.mainCaseId) : null,
    subCaseId: meta ? metaIdNumber(meta.subCaseId) : null,
  };
}
