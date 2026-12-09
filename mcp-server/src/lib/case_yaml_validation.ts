import { stringify as stringifyYaml } from "yaml";
import {
  decodeYamlContent,
  getYamlContract,
  type JsonFieldRule,
  normalizeMeta,
  normalizePlatform,
  parseCaseYaml,
  YamlContractError,
} from "./yaml_contract_registry.js";
import { resolveStarterParams, type StartConfigSchema, type StarterParam, type StarterParamField } from "./start_config.js";
import { resolveStepKeywords, stepKindOf, validateFlowSteps, type StepOptionsSchema } from "./step_options.js";

export const CANONICAL_PLATFORMS = ["Android", "iOS", "HarmonyOS", "Web", "H5"] as const;
export type CanonicalPlatform = (typeof CANONICAL_PLATFORMS)[number];

type JsonObject = Record<string, unknown>;

export type CaseYamlValidationError = {
  path: string;
  code: string;
  message: string;
  fix: string;
  example?: string;
  allowedValues?: readonly string[];
};

export type CaseYamlValidationResult = {
  valid: boolean;
  platform: CanonicalPlatform | null;
  appId: string | null;
  normalizedYaml: string | null;
  errors: CaseYamlValidationError[];
  warnings: CaseYamlValidationError[];
  // 该渠道可写的启动参数，来自线上 get-start-config；registered=false 表示本次没拿到 schema
  profile: {
    key: string | null;
    registered: boolean;
    allowedTripStarterKeys: readonly string[];
  };
  contractId: string | null;
  contractVersion: number | null;
  formatGuide?: CaseYamlFormatGuide;
  nextAction: string;
};

export type CaseYamlFormatGuide = {
  contractId: string | null;
  contractVersion: number | null;
  platform: CanonicalPlatform;
  source: "document-contract" | "basic-platform-boundary";
  template: string;
  rules: readonly string[];
};

export type ValidateCaseYamlOptions = {
  isNewCase?: boolean;
  expectedPlatform?: string;
  expectedAppId?: string;
  // 线上 get-start-config 的 startConfig；缺省视为拿不到，只做 JSON 结构检查并给提示
  startConfig?: StartConfigSchema | null;
  startConfigError?: string;
  // 同一接口的 NEW_OPTIONS（步骤关键字与参数）。传了就按它校验 flow；只传 stepOptionsError 表示没取到，
  // 退回本地登记的 Web 动作规则并给 STEP_OPTIONS_UNAVAILABLE 提示；两者都不传保持旧行为（只查 Web 登记规则）
  stepOptions?: StepOptionsSchema | null;
  stepOptionsError?: string;
};

export type SaveCaseYamlValidation = Pick<
  CaseYamlValidationResult,
  "valid" | "warnings" | "profile" | "contractId" | "contractVersion" | "nextAction"
>;

export function attachSaveValidation(
  upstreamData: unknown,
  validation: CaseYamlValidationResult,
): Record<string, unknown> & { validation: SaveCaseYamlValidation } {
  const data = asObject(upstreamData);
  return {
    ...(data ?? { data: upstreamData }),
    validation: {
      valid: validation.valid,
      warnings: validation.warnings,
      profile: validation.profile,
      contractId: validation.contractId,
      contractVersion: validation.contractVersion,
      nextAction: validation.nextAction,
    },
  };
}

const NATIVE_PLATFORMS = new Set<CanonicalPlatform>(["Android", "iOS", "HarmonyOS"]);
const BROWSER_PLATFORMS = new Set<CanonicalPlatform>(["Web", "H5"]);
const FORBIDDEN_SOURCE_FIELDS = new Set(["mainCaseId", "stepKey"]);

function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

function addError(
  target: CaseYamlValidationError[],
  path: string,
  code: string,
  message: string,
  fix: string,
  extra: Pick<CaseYamlValidationError, "example" | "allowedValues"> = {},
): void {
  target.push({ path, code, message, fix, ...extra });
}

function findForbiddenFields(value: unknown, path: string, errors: CaseYamlValidationError[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findForbiddenFields(item, `${path}[${index}]`, errors));
    return;
  }
  const object = asObject(value);
  if (!object) return;
  for (const [key, child] of Object.entries(object)) {
    const childPath = path ? `${path}.${key}` : key;
    if (FORBIDDEN_SOURCE_FIELDS.has(key)) {
      addError(errors, childPath, "PLATFORM_GENERATED_FIELD", `${key} 是平台生成字段，不能在新建 source YAML 中填写。`, "删除该字段后重新校验。");
    }
    findForbiddenFields(child, childPath, errors);
  }
}

function stripPlatformGeneratedFields(
  value: unknown,
  path = "",
  removedPaths: string[] = [],
  becameEmptyAfterStrip = new WeakSet<object>(),
): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) => stripPlatformGeneratedFields(item, `${path}[${index}]`, removedPaths, becameEmptyAfterStrip));
    for (let index = value.length - 1; index >= 0; index -= 1) {
      const item = value[index];
      if (item && typeof item === "object" && !Array.isArray(item) && becameEmptyAfterStrip.has(item)) value.splice(index, 1);
    }
    return removedPaths;
  }
  const object = asObject(value);
  if (!object) return removedPaths;
  const keysBeforeStrip = Object.keys(object).length;
  for (const [key, child] of Object.entries(object)) {
    const childPath = path ? `${path}.${key}` : key;
    if (FORBIDDEN_SOURCE_FIELDS.has(key)) {
      delete object[key];
      removedPaths.push(childPath);
      continue;
    }
    stripPlatformGeneratedFields(child, childPath, removedPaths, becameEmptyAfterStrip);
  }
  if (keysBeforeStrip > 0 && Object.keys(object).length === 0) becameEmptyAfterStrip.add(object);
  return removedPaths;
}

function tripStarterStep(flow: unknown[]): { index: number; step: JsonObject } | null {
  for (let index = 0; index < flow.length; index += 1) {
    const step = asObject(flow[index]);
    if (step && Object.hasOwn(step, "tripStarter")) return { index, step };
  }
  return null;
}

type TaskFlow = { taskIndex: number; flow: unknown[] };
// step 只含启动参数键（及 _env），不含 tripStarter 标记；path 是这些键所在节点的路径前缀。
type StarterSource = { step: JsonObject; path: string };

/**
 * 启动参数全端统一写在顶层 tripStarter（与 meta、tasks 平级），flow 只放动作与断言。
 * 平台导入优先读顶层；顶层为空时才回落 flow 里的老写法，并把 flow 中所有 tripStarter 节点丢掉——
 * 所以两处同时写时 flow 里的参数会被静默丢弃，必须拦住。
 */
function resolveTripStarter(
  root: JsonObject,
  taskFlows: readonly TaskFlow[],
  isNative: boolean,
  errors: CaseYamlValidationError[],
  warnings: CaseYamlValidationError[],
): StarterSource | null {
  const raw = root.tripStarter;
  const top = asObject(raw);
  if (raw !== undefined && raw !== null && !top) {
    addError(errors, "tripStarter", "TRIP_STARTER_TYPE_INVALID", "顶层 tripStarter 必须是启动参数映射。", "在 tripStarter 下逐键平铺启动参数，例如 config_init_network: '{\"env\":\"FAT\"}'。");
  }
  if (top && Object.hasOwn(top, "tripStarter")) {
    addError(errors, "tripStarter.tripStarter", "TRIP_STARTER_MARKER_REDUNDANT", "顶层 tripStarter 内不需要再写 tripStarter 标记，平台会把它当成一个启动参数保存。", "删除 tripStarter.tripStarter，只保留启动参数键。");
  }
  const topSource: StarterSource | null = top ? { step: top, path: "tripStarter" } : null;
  // 平台只在顶层非空时忽略 flow 里的启动参数；顶层写成空映射仍会回落 flow。
  const topHasParams = top !== null && Object.keys(top).length > 0;

  let flowSource: StarterSource | null = null;
  for (const { taskIndex, flow } of taskFlows) {
    const found = tripStarterStep(flow);
    if (!found) continue;
    const path = `tasks[${taskIndex}].flow[${found.index}]`;
    if (!isNative) {
      addError(errors, path, "TRIP_STARTER_IN_FLOW", "Web/H5 启动参数不写在 flow 里。", "删除该 flow 节点，把启动参数移到顶层 tripStarter（如 config_jump_url）。");
    } else if (topHasParams) {
      addError(errors, path, "TRIP_STARTER_DUPLICATED", "顶层与 flow 同时写了 tripStarter，平台只读顶层，flow 中的启动参数会被丢弃。", "把 flow 中的启动参数合并进顶层 tripStarter，并删除该 flow 节点。");
    } else if (!flowSource) {
      const { tripStarter: _marker, ...params } = found.step;
      flowSource = { step: params, path };
      addError(warnings, path, "TRIP_STARTER_IN_FLOW_LEGACY", "启动参数写在 flow 里是旧写法；平台仍兼容导入，但新格式要求放在顶层 tripStarter。", "把该节点除 tripStarter 标记外的参数移到顶层 tripStarter，flow 只保留动作与断言。");
    }
  }
  return topHasParams ? topSource : flowSource ?? topSource;
}

const WEB_ENV_LEGACY_MAPPING = "web.url → config_jump_url: '{\"url\":\"…\"}'；headers/abtest → config_set_headers / config_set_abtest（KV 对象）；loginName/password/loginType → config_uid_login_info: '{\"uid\":…,\"pwd\":…,\"loginType\":…}'；mockTime → config_set_time: '{\"time\":…}'；meta.mockId → config_traffic_playback: '{\"token\":…}'；viewportWidth/viewportHeight/cookie/userAgent/location 直接平铺在 tripStarter 下。";

function webStarterUrl(starter: StarterSource | null): unknown {
  const value = starter?.step.config_jump_url;
  if (typeof value !== "string") return undefined;
  try {
    return asObject(JSON.parse(value))?.url;
  } catch {
    return undefined;
  }
}

function validateBrowserEntry(
  root: JsonObject,
  meta: JsonObject | null,
  platform: "Web" | "H5",
  starter: StarterSource | null,
  errors: CaseYamlValidationError[],
): void {
  if (asObject(root.web)) {
    addError(errors, "web", "WEB_ENV_OBJECT_RETIRED", `顶层 web 对象已退役：平台导入不再识别 web.*，URL、登录等参数会丢失。`, `改写到顶层 tripStarter：${WEB_ENV_LEGACY_MAPPING}`);
  }
  if (meta && typeof meta.mockId === "string" && meta.mockId.trim() !== "") {
    addError(errors, "meta.mockId", "WEB_META_MOCK_ID_RETIRED", "meta.mockId 已退役，流量回放改由启动参数承载。", "删除 meta.mockId，改写 tripStarter.config_traffic_playback: '{\"token\":\"…\"}'。");
  }
  if (!isValidWebUrl(webStarterUrl(starter))) {
    addError(errors, "tripStarter.config_jump_url", "WEB_URL_REQUIRED", `${platform} 用例必须在顶层 tripStarter.config_jump_url 提供合法 http/https url 作为浏览器启动入口。`, "在 YAML 顶层增加 tripStarter.config_jump_url（单引号包裹的 JSON 字符串）。", { example: "tripStarter:\n  config_jump_url: '{\"url\":\"https://example.com/page\"}'" });
  }
  if (starter && Object.hasOwn(starter.step, "package_name")) {
    addError(errors, `${starter.path}.package_name`, "WEB_NATIVE_FIELD_FORBIDDEN", `${platform} 不使用 Native 启动包 package_name。`, "删除 tripStarter.package_name，浏览器入口由 config_jump_url 决定。");
  }
}

function isValidWebUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function valueMatchesRule(value: unknown, rule: JsonFieldRule): boolean {
  if (rule.type === "array") return Array.isArray(value);
  if (rule.type === "object") return asObject(value) !== null;
  return typeof value === rule.type;
}

type StarterContext = {
  params: Map<string, StarterParam> | null;
  channel: string;
  isNewCase: boolean;
  isBrowser: boolean;
};

function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value === "");
}

// schema 里 children 的 type 是表单控件：config=KV 对象、list=数组、select=枚举、input=标量
function validateStarterField(value: unknown, field: StarterParamField, path: string, label: string, errors: CaseYamlValidationError[]): void {
  if (field.required && isEmptyValue(value)) {
    addError(errors, path, "CONFIG_REQUIRED_FIELD", `${label} 缺少平台启动参数配置要求的 ${field.name}。`, `按 get-start-config 补充 ${field.name}。`);
    return;
  }
  if (value === undefined || value === null) return;
  const typeOk = field.type === "config" ? asObject(value) !== null
    : field.type === "list" ? Array.isArray(value)
      : typeof value !== "object";
  if (!typeOk) {
    const expected = field.type === "config" ? "KV 对象" : field.type === "list" ? "数组" : "标量值（字符串/数字/布尔）";
    addError(errors, path, "CONFIG_FIELD_TYPE", `${label}.${field.name} 类型不符合平台启动参数配置。`, `将 ${field.name} 改为${expected}。`);
    return;
  }
  if (field.allowedValues && !field.allowedValues.includes(String(value))) {
    addError(errors, path, "CONFIG_FIELD_ENUM", `${label}.${field.name} 不在平台启动参数配置的可选值内。`, `改用 get-start-config 中 ${field.name} 的 options 值。`, { allowedValues: field.allowedValues });
  }
}

function parseConfigJson(value: string, path: string, errors: CaseYamlValidationError[]): JsonObject | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    addError(errors, path, "STARTER_CONFIG_JSON_INVALID", `${path.split(".").at(-1)} 必须是合法 JSON 字符串。`, "将值改为单引号包裹的 JSON 字符串，例如 '{\"key\":\"value\"}'。");
    return null;
  }
  const object = asObject(parsed);
  if (!object) {
    addError(errors, path, "CONFIG_JSON_OBJECT_REQUIRED", `${path.split(".").at(-1)} 必须解析为 JSON object。`, "按平台启动参数配置使用 JSON 对象。");
  }
  return object;
}

// schema 只给控件类型，这几项的值格式取自控件 placeholder 与执行端约定
function validateStarterValueFormat(key: string, value: unknown, path: string, errors: CaseYamlValidationError[]): void {
  if ((key === "viewportWidth" || key === "viewportHeight") && value !== null && value !== "" && !(typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value.trim())))) {
    addError(errors, path, "WEB_FIELD_TYPE", `tripStarter.${key} 必须是数字（可写成 '375' 这类数字字符串）。`, `将 tripStarter.${key} 改为像素数字。`);
  }
  if (key === "config_set_time" && typeof value === "string") {
    try {
      const time = asObject(JSON.parse(value))?.time;
      if (typeof time === "string" && time !== "" && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)) {
        addError(errors, `${path}.time`, "WEB_MOCK_TIME_FORMAT", "config_set_time.time 必须使用 YYYY-MM-DD HH:mm:ss 格式。", "按平台启动参数配置修正模拟时间格式。");
      }
    } catch {
      // JSON 非法已由 parseConfigJson 报出。
    }
  }
}

/**
 * 启动参数按线上 get-start-config 校验：key 是否对该渠道开放、值是 JSON 字符串还是平铺、字段必填/类型/枚举。
 * 拿不到 schema 时只做 config_* 的 JSON 结构检查，不回退到任何写死名单。
 */
function validateStarterParams(
  starter: StarterSource,
  context: StarterContext,
  errors: CaseYamlValidationError[],
  warnings: CaseYamlValidationError[],
): void {
  const { params } = context;
  const allowedKeys = params ? [...params.keys()] : [];
  for (const [key, value] of Object.entries(starter.step)) {
    if (key === "_env" || key === "tripStarter") continue;
    // 浏览器端 package_name 已由 WEB_NATIVE_FIELD_FORBIDDEN 拦截；Native 包名规则单独校验
    if (key === "package_name") continue;
    const path = `${starter.path}.${key}`;
    const param = params?.get(key);
    if (params && !param) {
      // 存量用例按平台导出原样回写，平台已下线的 key 不阻断更新
      addError(context.isNewCase ? errors : warnings, path, "STARTER_KEY_UNSUPPORTED", `${key} 不在平台启动参数配置里对 ${context.channel} 开放的参数中。`, context.isNewCase ? "删除该参数，或由平台维护者在启动参数配置中为该渠道开放。" : "平台当前未对该渠道开放该参数，执行时可能不生效；确认后再保留。", { allowedValues: allowedKeys });
    }
    if (param?.format === "flat") {
      const field = param.fields[0];
      if (field) validateStarterField(value, field, path, `tripStarter.${key}`, errors);
      validateStarterValueFormat(key, value, path, errors);
      continue;
    }
    if (!param && !key.startsWith("config_")) continue;
    if (typeof value !== "string") {
      addError(errors, path, "STARTER_CONFIG_JSON_STRING_REQUIRED", `${key} 必须是 JSON 字符串，不能写成嵌套 YAML 对象。`, "将值改为单引号包裹的 JSON 字符串。");
      continue;
    }
    const object = parseConfigJson(value, path, errors);
    if (!object) continue;
    // 浏览器入口 url 缺失/非法已由 WEB_URL_REQUIRED 统一报出
    if (param && !(context.isBrowser && key === "config_jump_url")) {
      for (const field of param.fields) {
        validateStarterField(object[field.name], field, `${path}.${field.name}`, key, errors);
      }
    }
    validateStarterValueFormat(key, value, path, errors);
  }
}

function validateWebAction(
  action: JsonObject,
  actionName: string,
  path: string,
  rules: { requiredFields?: readonly string[]; fields?: Readonly<Record<string, JsonFieldRule>> },
  errors: CaseYamlValidationError[],
): void {
  for (const field of rules.requiredFields ?? []) {
    const value = action[field];
    if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
      addError(errors, `${path}.${field}`, "WEB_ACTION_REQUIRED_PARAM", `${actionName} 缺少 Web YAML 文档要求的 ${field}。`, `按 Web YAML 文档补充 ${actionName}.${field}。`);
    }
  }
  for (const [field, rule] of Object.entries(rules.fields ?? {})) {
    const value = action[field];
    if (value === undefined || value === null) continue;
    const fieldPath = `${path}.${field}`;
    if (!valueMatchesRule(value, rule)) {
      addError(errors, fieldPath, "WEB_ACTION_PARAM_TYPE", `${actionName}.${field} 类型不符合 Web YAML 文档。`, `将 ${actionName}.${field} 改为 ${rule.type} 类型。`);
      continue;
    }
    if (rule.allowedValues && typeof value === "string" && !rule.allowedValues.includes(value)) {
      addError(errors, fieldPath, "WEB_ACTION_PARAM_ENUM", `${actionName}.${field} 不在 Web YAML 文档允许值内。`, `改用已确认的 ${actionName}.${field} 值。`, { allowedValues: rule.allowedValues });
    }
  }
}

function buildFormatGuide(
  contract: ReturnType<typeof getYamlContract>,
  appId: string | null,
  platform: CanonicalPlatform | null,
): CaseYamlFormatGuide | undefined {
  if (!platform) return undefined;
  const taskName = "<任务名称>";

  if (platform === "H5") {
    return {
      contractId: null,
      contractVersion: null,
      platform,
      source: "basic-platform-boundary",
      template: `meta:\n  - platform: H5\n  - aiModelName: qwen3-vl-plus\ntripStarter:\n  config_jump_url: '{"url":"https://example.com/page"}'\ntasks:\n  - name: '${taskName}'\n    flow:\n      - aiTap: <动作描述>`,
      rules: [
        "这是 H5 的基础保存边界，不是 H5 完整端侧文档契约。",
        "启动参数写在顶层 tripStarter；tripStarter.config_jump_url 的 url 必须是合法 http/https 地址。",
        "H5 不使用 package_name、顶层 web 对象或 flow 内 tripStarter；步骤关键字与 Web 同为 web 端，只用 get-case-yaml-contract 的 stepKeywords（线上 NEW_OPTIONS）。",
        "敏感 Cookie、账号和密码不会在模板中提供。",
      ],
    };
  }

  if (!contract) return undefined;

  if (contract.entry === "web-url") {
    return {
      contractId: contract.id,
      contractVersion: contract.version,
      platform,
      source: "document-contract",
      template: `meta:\n  - platform: Web\n  - aiModelName: qwen3-vl-plus\ntripStarter:\n  config_jump_url: '{"url":"https://example.com/page"}'\ntasks:\n  - name: '${taskName}'\n    flow:\n      - aiTap: <动作描述>`,
      rules: [
        "启动参数写在顶层 tripStarter；tripStarter.config_jump_url 的 url 必须是合法 http/https 地址。",
        "可写的启动参数以 get-case-yaml-contract 的 startupParams 为准：format=json 写单引号 JSON 字符串，format=flat（viewportWidth / cookie / location 等）直接平铺。",
        "Web 不使用 package_name、meta.packageNames、顶层 web 对象或 flow 内 tripStarter。",
        "步骤关键字与参数只用 get-case-yaml-contract 的 stepKeywords（线上 NEW_OPTIONS 的 web 端），关键字写在每个步骤的第一个键；敏感 headers/cookie/password 不会在模板中提供。",
      ],
    };
  }

  // 本插件只登记 Web/H5 契约，不会有其它平台；保留兜底避免静默返回 undefined。
  return undefined;
}

function validateNativeLoginExclusivity(starter: JsonObject, path: string, errors: CaseYamlValidationError[]): void {
  const loginKeys = ["config_uid_login_info", "config_email_login_info", "config_ticket_login_info"];
  const configured = loginKeys.filter((key) => starter[key] !== undefined);
  if (configured.length > 1) {
    addError(errors, path, "STARTER_LOGIN_CONFIG_CONFLICT", "多个登录 config 不能同时使用。", "仅保留当前场景需要的一种登录 config。", { allowedValues: loginKeys });
  }
}

export function validateCaseYaml(yamlContent: string, options: ValidateCaseYamlOptions = {}): CaseYamlValidationResult {
  const errors: CaseYamlValidationError[] = [];
  const warnings: CaseYamlValidationError[] = [];
  const source = decodeYamlContent(yamlContent);
  let root: JsonObject;
  try {
    root = parseCaseYaml(source);
  } catch (error) {
    const code = error instanceof YamlContractError ? error.code : "YAML_PARSE_ERROR";
    const fix = code === "YAML_ROOT_INVALID"
      ? "使用 meta、tasks 等顶层字段组织 YAML。"
      : "修复 YAML 缩进、引号或列表结构后重新校验。";
    addError(errors, "$", code, error instanceof Error ? error.message : "YAML 无法解析。", fix);
    return {
      valid: false, platform: null, appId: null, normalizedYaml: null, errors, warnings,
      profile: { key: null, registered: false, allowedTripStarterKeys: [] },
      contractId: null,
      contractVersion: null,
      nextAction: "修复 YAML 语法后重新调用 validate-case-yaml。",
    };
  }

  let normalizedYaml = source;
  const agent = asObject(root.agent);
  if (agent && Object.prototype.hasOwnProperty.call(agent, "aiActContext") && typeof agent.aiActContext !== "string") {
    addError(errors, "agent.aiActContext", "AI_CONTEXT_TYPE_INVALID", "agent.aiActContext 必须是字符串。",
      "填写字符串；显式清空使用 ''，更新时保留已有上下文则省略该字段。");
  }
  if (!options.isNewCase) {
    const removedPaths = stripPlatformGeneratedFields(root);
    for (const path of removedPaths) {
      addError(
        warnings,
        path,
        "PLATFORM_GENERATED_FIELD_STRIPPED",
        `${path.split(".").at(-1)} 是平台生成字段，已在更新保存前自动移除。`,
        "无需手动删除；MCP 会保留业务 YAML 并让平台重新维护该字段。",
      );
    }
    if (removedPaths.length > 0) normalizedYaml = stringifyYaml(root);
  }

  const meta = normalizeMeta(root.meta);
  if (!meta) addError(errors, "meta", "META_REQUIRED", "YAML 必须提供 metadata 对象，或由 metadata 对象组成的列表。", "增加 meta.platform，并按端补齐所需字段。");
  const rawPlatform = meta?.platform;
  const platform = normalizePlatform(rawPlatform);
  if (!platform) {
    addError(errors, "meta.platform", "PLATFORM_INVALID", "meta.platform 必须是 Android、iOS、HarmonyOS、Web 或 H5。", "将平台改为规范值。", { allowedValues: CANONICAL_PLATFORMS });
  } else if (rawPlatform !== platform) {
    addError(errors, "meta.platform", "PLATFORM_NOT_CANONICAL", `平台值 ${String(rawPlatform)} 不规范。`, `改为 ${platform}。`, { allowedValues: CANONICAL_PLATFORMS });
  }

  if (options.expectedPlatform !== undefined && platform) {
    const expected = normalizePlatform(options.expectedPlatform);
    if (!expected || expected !== platform) {
      addError(errors, "platform", "PLATFORM_MISMATCH", "MCP 入参 platform 与 meta.platform 不一致。", `将入参和 YAML 统一为 ${platform}。`);
    }
  }

  const appId = meta?.appId === undefined || meta.appId === null ? null : String(meta.appId);
  const contract = getYamlContract(appId, platform);
  if (platform && NATIVE_PLATFORMS.has(platform) && !appId) {
    addError(errors, "meta.appId", "APP_ID_REQUIRED", `${platform} Native 用例必须提供 meta.appId。`, "在 meta 中增加对应应用 appId。");
  }
  if (options.expectedAppId !== undefined && appId && options.expectedAppId !== appId) {
    addError(errors, "appId", "APP_ID_MISMATCH", "MCP 入参 appId 与 meta.appId 不一致。", `将入参和 YAML 统一为 ${appId}。`);
  }

  const tasks = root?.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0) {
    addError(errors, "tasks", "TASKS_REQUIRED", "YAML 必须提供至少一个 task。", "增加 tasks 列表，每个 task 包含 name 和非空 flow。");
  }
  // 平台 /case/import 只读 tasks[0].flow，多出来的 task 不会报错也不会落库。
  if (Array.isArray(tasks) && tasks.length > 1) {
    addError(
      errors,
      "tasks",
      "MULTI_TASK_NOT_IMPORTABLE",
      `平台保存只导入 tasks[0]，当前 YAML 有 ${tasks.length} 个 task，其余会被静默丢弃。`,
      "只保留一个 task：把步骤并进第一个 task 的 flow，或拆成多条用例分别保存。",
    );
  }

  const taskFlows: TaskFlow[] = [];
  if (Array.isArray(tasks)) {
    tasks.forEach((task, taskIndex) => {
      const taskObject = asObject(task);
      if (!taskObject || typeof taskObject.name !== "string" || taskObject.name.trim() === "") {
        addError(errors, `tasks[${taskIndex}].name`, "TASK_NAME_REQUIRED", "每个 task 必须有非空 name。", "为 task 增加清晰的用例名称。");
      }
      const flow = taskObject?.flow;
      if (!Array.isArray(flow) || flow.length === 0) {
        addError(errors, `tasks[${taskIndex}].flow`, "FLOW_REQUIRED", "每个 task 必须有非空 flow。", "在 flow 中增加业务动作与断言步骤（启动参数写在顶层 tripStarter）。");
        return;
      }
      taskFlows.push({ taskIndex, flow });
      flow.forEach((step, stepIndex) => {
        const action = asObject(step);
        if (!action || Object.keys(action).length === 0) {
          addError(errors, `tasks[${taskIndex}].flow[${stepIndex}]`, "FLOW_ACTION_INVALID", "flow 每一步必须是非空动作对象。", "使用 aiTap、aiInput、aiAssert 等动作对象。");
        }
      });
    });
  }

  const isNative = platform !== null && NATIVE_PLATFORMS.has(platform);
  const starter = platform ? resolveTripStarter(root, taskFlows, isNative, errors, warnings) : null;

  const isBrowser = platform !== null && BROWSER_PLATFORMS.has(platform);
  // 浏览器端渠道只按 platform 开放（前端 channelIsWeb），不拿 meta.appId 去匹配小程序渠道
  const channelAppId = isNative ? appId : null;
  const starterContext: StarterContext = {
    params: platform && options.startConfig ? resolveStarterParams(options.startConfig, channelAppId, platform) : null,
    channel: platform ? (channelAppId ? `${channelAppId}/${platform}` : platform) : "unknown",
    isNewCase: options.isNewCase === true,
    isBrowser,
  };
  if (starter && platform && !options.startConfig) {
    addError(warnings, starter.path, "START_CONFIG_UNAVAILABLE", `未取到平台启动参数配置（${options.startConfigError ?? "get-start-config 未返回"}），本次未校验启动参数是否对 ${starterContext.channel} 开放及字段规则。`, "稍后重新校验；或先用 get-start-config 核对参数与字段后再保存。");
  }

  if (platform === "Web" || platform === "H5") {
    validateBrowserEntry(root, meta, platform, starter, errors);
    if (starter) validateStarterParams(starter, starterContext, errors, warnings);
  }
  const stepCheckRequested = options.stepOptions !== undefined || options.stepOptionsError !== undefined;
  if (platform && options.stepOptions) {
    const stepKind = stepKindOf(platform);
    const stepResult = validateFlowSteps({
      taskFlows,
      keywords: resolveStepKeywords(options.stepOptions, stepKind),
      kind: stepKind,
      isNewCase: options.isNewCase === true,
    });
    errors.push(...stepResult.errors);
    warnings.push(...stepResult.warnings);
  } else if (platform && stepCheckRequested && taskFlows.length > 0) {
    addError(
      warnings,
      "tasks",
      "STEP_OPTIONS_UNAVAILABLE",
      `未取到平台步骤配置（${options.stepOptionsError ?? "operator/config 未返回 NEW_OPTIONS"}），本次没按平台开放的步骤关键字与参数校验 flow${platform === "Web" ? "，只按本地登记的 Web 动作规则检查" : ""}。`,
      "稍后重新校验；或先用 get-case-yaml-contract 的 stepKeywords 核对步骤关键字与参数。",
    );
  }
  if (platform === "Web" && contract?.web && !options.stepOptions) {
    const webRule = contract.web;
    taskFlows.forEach(({ taskIndex, flow }) => {
      flow.forEach((step, stepIndex) => {
        const action = asObject(step);
        if (!action || Object.hasOwn(action, "tripStarter")) return;
        const actionName = webRule.actionKeys.find((key) => Object.hasOwn(action, key));
        const actionPath = `tasks[${taskIndex}].flow[${stepIndex}]`;
        if (!actionName) {
          addError(errors, actionPath, "WEB_ACTION_UNSUPPORTED", "该 Web flow 动作未列入当前 Web YAML 文档，不能保存。", "改用 Web YAML 文档已列出的动作；需要新增动作时先更新文档与契约。", { allowedValues: webRule.actionKeys });
          return;
        }
        const actionRule = webRule.actionRules[actionName];
        if (actionRule) validateWebAction(action, actionName, actionPath, actionRule, errors);
      });
    });
  }

  if (options.isNewCase && meta && contract) {
    for (const field of contract.meta.requiredWarnings) {
      const value = meta[field];
      if (typeof value !== "string" || value.trim() === "") {
        addError(
          warnings,
          `meta.${field}`,
          "META_FIELD_RECOMMENDED",
          `新建 ${contract.id} YAML 建议提供 meta.${field}，当前仅提示不会阻断保存。`,
          `在 meta 中补充可追溯的 ${field}；不确定时先保留为空并按团队约定补齐。`,
        );
      }
    }

    if (contract.entry === "web-url" && meta.packageNames !== undefined) {
      addError(errors, "meta.packageNames", "WEB_NATIVE_FIELD_FORBIDDEN", "Web/H5 YAML 不允许 meta.packageNames 包模型。", "删除 meta.packageNames，浏览器入口由 tripStarter.config_jump_url 决定。");
    }
  }

  // 本插件只处理 Web/H5：不校验原生启动包，也不处理原生登录互斥。
  if (starter) validateStarterParams(starter, starterContext, errors, warnings);

  if (options.isNewCase) findForbiddenFields(root, "", errors);

  return {
    valid: errors.length === 0,
    platform,
    appId,
    normalizedYaml: errors.some((error) => error.code === "YAML_PARSE_ERROR") ? null : normalizedYaml,
    errors,
    warnings,
    profile: {
      key: platform ? starterContext.channel : null,
      registered: starterContext.params !== null,
      allowedTripStarterKeys: starterContext.params ? [...starterContext.params.keys()] : [],
    },
    contractId: contract?.id ?? null,
    contractVersion: contract?.version ?? null,
    formatGuide: errors.length > 0 ? buildFormatGuide(contract, appId, platform) : undefined,
    nextAction: errors.length > 0
      ? "修正 errors 后参考 formatGuide.template 重新调用 validate-case-yaml；通过后再调用 save-case-yaml。"
      : "YAML 校验通过，可调用 save-case-yaml 保存。",
  };
}
