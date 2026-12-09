import type { CanonicalPlatform } from "./yaml_contract_registry.js";
import { loadOperatorConfig, operatorConfigData, START_CONFIG_FIXTURE_ENV, type OperatorConfigLoadResult } from "./start_config.js";

// 步骤关键字「某端能用哪些、各带哪些参数」的唯一事实源是平台的启动参数接口里的
// NEW_OPTIONS 段，由 operator-config 统一取（随包快照或自建网关）。
// 过滤与合并口径：同一关键字的多条 extra 按 value 去重，mustFill 缺省视为必填。
// MCP 侧不写死关键字名单。

export type StepKind = "app" | "web";

type RawEnumItem = { label?: unknown; value?: unknown };
type RawAttr = { label?: string; value?: string; placeholder?: string; defaultValue?: unknown; enum?: RawEnumItem[] };

export type RawStepExtra = {
  label?: string;
  value?: string;
  platforms?: unknown;
  placeholder?: string;
  defaultValue?: unknown;
  enum?: RawEnumItem[];
  required?: boolean;
  type?: string;
  attrs?: RawAttr[];
  images?: boolean;
  json?: boolean;
};

export type RawStepOption = {
  label?: string;
  value?: string;
  platforms?: unknown;
  placeholder?: string;
  mustFill?: boolean;
  type?: string;
  images?: boolean;
  extra?: RawStepExtra[];
};

type RawInteractField = { label?: string; type?: string; required?: boolean; placeholder?: string };
type RawInteractItem = { label?: string; children?: Record<string, RawInteractField> };

export type StepOptionsSchema = {
  options: readonly RawStepOption[];
  // tripInteract 的子操作（同一接口的 interactConfig），每个键在 YAML 里是 tripInteract 的同级参数、值为 JSON 字符串
  interactConfig: Readonly<Record<string, RawInteractItem>>;
};

export type StepOptionsLoadResult = { ok: true; schema: StepOptionsSchema } | { ok: false; reason: string };

export type StepParamType = "string" | "number" | "boolean" | "object" | "jsonString";

// 为压缩体积（get-case-yaml-contract 要整份返回），取缺省值的字段一律省略：required=false、type="string"、images=false
export type StepParamAttr = { name: string; default?: unknown; enum?: unknown[] };

export type StepParam = {
  name: string;
  label?: string;
  hint?: string;
  required?: boolean;
  type?: StepParamType;
  default?: unknown;
  enum?: unknown[];
  attrs?: StepParamAttr[];
  images?: boolean;
  fields?: { name: string; required?: boolean }[];
};

export type StepKeyword = {
  keyword: string;
  label?: string;
  hint?: string;
  // required：主值必填（参数非空时也算填了，同前端）；strict：主值必须自己非空（网络 / 埋点断言）
  main: { required?: boolean; type?: "number"; images?: boolean; strict?: boolean };
  params: StepParam[];
};

/** 平台导入（auto-test-agents flatStepsToCaseStepV2）取 flow 项第一个「非元数据键」当关键字；这些键既不是关键字也不是参数。 */
export const STEP_META_KEYS: ReadonlySet<string> = new Set(["_env", "stepKey", "templateId", "refStepId"]);

/** 不在 NEW_OPTIONS 里、但平台确有的结构性步骤：巡检锚点（前端 qualityCheck.js）与步骤模板引用（导入产出 stepType=6）。 */
export const STRUCTURAL_STEP_KEYWORDS: readonly { keyword: string; hint: string }[] = [
  { keyword: "aiQualityCheck", hint: "巡检锚点（巡检用例 caseType=3）：值写关注点或规则集引用，分析上一个业务步骤执行后的截图" },
  { keyword: "stepTemplate", hint: "引用项目步骤模板：值写模板 id" },
];

/** 前端保存校验（validateFlatSteps）写死的特判：网络 / 埋点断言的规则组与预期描述都必填。 */
const ASSERT_PRIMARY_PARAMS: Readonly<Record<string, { name: string; hint: string }>> = {
  aiNetworkAssert: { name: "rules", hint: "规则组 JSON 字符串，满足任意一组即匹配（前端保存校验要求必填）" },
  aiTrackingAssert: { name: "keys", hint: "埋点名称列表 JSON 字符串，例如 [\"埋点名1\"]（前端保存校验要求必填）" },
};

/** tripStarter 也在 NEW_OPTIONS 里，但启动参数只写 YAML 顶层 tripStarter，不作为 flow 步骤。 */
const TOP_LEVEL_ONLY_KEYWORDS: ReadonlySet<string> = new Set(["tripStarter"]);

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** 取 NEW_OPTIONS 与 interactConfig；没有 NEW_OPTIONS 或是空列表都返回 null（不拿空列表冒充「什么都不开放」）。 */
export function extractStepOptions(raw: unknown): StepOptionsSchema | null {
  const data = operatorConfigData(raw);
  const options = data?.NEW_OPTIONS;
  if (!Array.isArray(options)) return null;
  const usable = options.filter((option) => asObject(option) !== null) as RawStepOption[];
  if (usable.length === 0) return null;
  return {
    options: usable,
    interactConfig: (asObject(data?.interactConfig) ?? {}) as Record<string, RawInteractItem>,
  };
}

/** 从同一次 operator/config 读取结果里取步骤配置（与 startConfigResult 共用一次请求）。 */
export function stepOptionsResult(loaded: OperatorConfigLoadResult): StepOptionsLoadResult {
  if (!loaded.ok) return loaded;
  const schema = extractStepOptions(loaded.body);
  if (schema) return { ok: true, schema };
  return {
    ok: false,
    reason: loaded.source === "fixture" ? `${START_CONFIG_FIXTURE_ENV} 指向的文件没有 NEW_OPTIONS` : "operator/config 返回体缺少 NEW_OPTIONS（或为空）",
  };
}

export async function loadStepOptions(fetcher: () => Promise<unknown>): Promise<StepOptionsLoadResult> {
  return stepOptionsResult(await loadOperatorConfig(fetcher));
}

/** 同前端 WEB_LIKE_PLATFORMS：Web、H5 取 web 步骤，Android / iOS / HarmonyOS 取 app 步骤。 */
export function stepKindOf(platform: CanonicalPlatform): StepKind {
  return platform === "Web" || platform === "H5" ? "web" : "app";
}

/** 同前端 yamlItemSupportsKind：platforms 空或缺省视为两端都支持。 */
function supportsKind(platforms: unknown, kind: StepKind): boolean {
  if (!Array.isArray(platforms) || platforms.length === 0) return true;
  return platforms.some((platform) => String(platform).trim().toLowerCase() === kind);
}

/** 同前端 dedupeExtraByValue：按首次出现位置合并同名参数，platforms 取并集，其余字段以范围更窄的一条为准（同宽时后者覆盖）。 */
function dedupeExtras(list: readonly RawStepExtra[]): RawStepExtra[] {
  const order: string[] = [];
  const merged = new Map<string, RawStepExtra>();
  const scope = (item: RawStepExtra) => (Array.isArray(item.platforms) && item.platforms.length > 0 ? item.platforms.length : Number.POSITIVE_INFINITY);
  const hasScope = (item: RawStepExtra) => Array.isArray(item.platforms) && item.platforms.length > 0;
  for (const item of list) {
    const key = item?.value;
    if (typeof key !== "string" || key === "") continue;
    const prev = merged.get(key);
    if (!prev) {
      order.push(key);
      merged.set(key, item);
      continue;
    }
    const [base, specific] = scope(item) <= scope(prev) ? [prev, item] : [item, prev];
    const next: RawStepExtra = { ...base, ...specific };
    if (hasScope(prev) && hasScope(item)) next.platforms = [...new Set([...(prev.platforms as unknown[]), ...(item.platforms as unknown[])])];
    else delete next.platforms;
    merged.set(key, next);
  }
  return order.map((key) => merged.get(key) as RawStepExtra);
}

function enumValues(list: unknown): unknown[] | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  return list.map((item) => asObject(item)?.value);
}

function toParam(extra: RawStepExtra): StepParam {
  const values = enumValues(extra.enum);
  const attrs = Array.isArray(extra.attrs) ? extra.attrs.filter((attr) => typeof attr?.value === "string" && attr.value !== "") : [];
  let type: StepParamType = "string";
  if (extra.type === "number") type = "number";
  else if (extra.type === "object" && attrs.length > 0) type = "object";
  else if (extra.json === true) type = "jsonString";
  else if (values && values.every((value) => typeof value === "boolean")) type = "boolean";
  const param: StepParam = { name: extra.value as string };
  if (extra.required === true) param.required = true;
  if (type !== "string") param.type = type;
  if (extra.label && extra.label !== extra.value) param.label = extra.label;
  if (extra.placeholder) param.hint = extra.placeholder;
  if (Object.prototype.hasOwnProperty.call(extra, "defaultValue")) param.default = extra.defaultValue;
  if (values) param.enum = values;
  if (type === "object") {
    param.attrs = attrs.map((attr) => ({
      name: attr.value as string,
      ...(Object.prototype.hasOwnProperty.call(attr, "defaultValue") ? { default: attr.defaultValue } : {}),
      ...(enumValues(attr.enum) ? { enum: enumValues(attr.enum) } : {}),
    }));
  }
  if (extra.images === true) param.images = true;
  return param;
}

function interactParams(interactConfig: Readonly<Record<string, RawInteractItem>>): StepParam[] {
  return Object.entries(interactConfig).map(([name, item]) => ({
    name,
    type: "jsonString" as const,
    ...(item?.label ? { hint: item.label } : {}),
    fields: Object.entries(asObject(item?.children) ?? {}).map(([field, def]) => ({
      name: field,
      ...((def as RawInteractField)?.required === true ? { required: true } : {}),
    })),
  }));
}

/** 按端（app / web）筛出可写的步骤关键字与参数，口径同前端 filterMidsceneOptionsByYamlScope。 */
export function resolveStepKeywords(schema: StepOptionsSchema, kind: StepKind): StepKeyword[] {
  const keywords: StepKeyword[] = [];
  const seen = new Set<string>();
  for (const option of schema.options) {
    const keyword = option?.value;
    if (typeof keyword !== "string" || keyword === "" || seen.has(keyword)) continue;
    if (TOP_LEVEL_ONLY_KEYWORDS.has(keyword) || !supportsKind(option.platforms, kind)) continue;
    seen.add(keyword);
    const extras = dedupeExtras((Array.isArray(option.extra) ? option.extra : []).filter((extra) => supportsKind(extra?.platforms, kind)));
    const params = extras.map(toParam);
    const main: StepKeyword["main"] = {};
    if (option.mustFill !== false) main.required = true;
    if (option.type === "number") main.type = "number";
    if (option.images === true) main.images = true;
    const entry: StepKeyword = { keyword, main, params };
    if (option.label && option.label !== keyword) entry.label = option.label;
    if (option.placeholder) entry.hint = option.placeholder;
    const primary = ASSERT_PRIMARY_PARAMS[keyword];
    if (primary) {
      entry.main.strict = true;
      const existing = params.find((param) => param.name === primary.name);
      if (existing) existing.required = true;
      else params.push({ name: primary.name, hint: primary.hint, required: true, type: "jsonString" });
    }
    if (keyword === "tripInteract") params.push(...interactParams(schema.interactConfig));
    keywords.push(entry);
  }
  return keywords;
}

export type StepFinding = { path: string; code: string; message: string; fix: string; allowedValues?: readonly string[] };

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as object).length === 0;
  return false;
}

function isNumberLike(value: unknown): boolean {
  return (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()));
}

function isPromptObject(value: unknown): boolean {
  const object = asObject(value);
  return Boolean(object && (typeof object.prompt === "string" || Array.isArray(object.images)));
}

function enumIncludes(values: readonly unknown[], value: unknown): boolean {
  return values.some((candidate) => String(candidate) === String(value));
}

/** 单个参数值是否符合 NEW_OPTIONS 的定义；返回问题列表（code + message）。 */
function checkParamValue(param: StepParam, value: unknown): { code: string; message: string }[] {
  // '' 与没写同等对待（同前端：空值不参与取值校验，必填另算）
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return [];
  if (param.enum && !enumIncludes(param.enum, value)) {
    return [{ code: "STEP_PARAM_ENUM", message: `${param.name} 只能取 ${param.enum.map(String).join(" / ")}，收到 ${String(value)}` }];
  }
  switch (param.type) {
    case "number":
      return isNumberLike(value) ? [] : [{ code: "STEP_PARAM_TYPE", message: `${param.name} 必须是数字` }];
    case "jsonString": {
      if (typeof value !== "string") return [{ code: "STEP_PARAM_JSON_STRING_REQUIRED", message: `${param.name} 必须写成单引号包裹的 JSON 字符串，不能是 YAML 对象 / 数组` }];
      try {
        JSON.parse(value);
        return [];
      } catch {
        return [{ code: "STEP_PARAM_JSON_INVALID", message: `${param.name} 不是合法 JSON` }];
      }
    }
    case "object": {
      const object = asObject(value);
      if (!object) return [{ code: "STEP_PARAM_TYPE", message: `${param.name} 必须是对象（子属性：${(param.attrs ?? []).map((attr) => attr.name).join(" / ")}）` }];
      const attrs = new Map((param.attrs ?? []).map((attr) => [attr.name, attr]));
      const keys = Object.keys(object);
      if (keys.length === 0) return [{ code: "STEP_PARAM_ATTR_REQUIRED", message: `${param.name} 至少要有一个子属性` }];
      const problems: { code: string; message: string }[] = [];
      for (const key of keys) {
        const attr = attrs.get(key);
        if (!attr) problems.push({ code: "STEP_PARAM_ATTR_UNSUPPORTED", message: `${param.name}.${key} 不是平台步骤配置里的子属性（可用：${[...attrs.keys()].join(" / ")}）` });
        else if (isEmptyValue(object[key])) problems.push({ code: "STEP_PARAM_ATTR_REQUIRED", message: `${param.name}.${key} 不能为空` });
        else if (attr.enum && !enumIncludes(attr.enum, object[key])) problems.push({ code: "STEP_PARAM_ENUM", message: `${param.name}.${key} 只能取 ${attr.enum.map(String).join(" / ")}` });
      }
      return problems;
    }
    default:
      if (typeof value === "object" && !(param.images && isPromptObject(value))) {
        return [{ code: "STEP_PARAM_TYPE", message: `${param.name} 必须是标量值（字符串 / 数字 / 布尔）` }];
      }
      return [];
  }
}

export type ValidateFlowStepsInput = {
  taskFlows: readonly { taskIndex: number; flow: readonly unknown[] }[];
  keywords: readonly StepKeyword[];
  kind: StepKind;
  isNewCase: boolean;
};

/**
 * 按 NEW_OPTIONS 校验 flow：关键字必须在该端可用列表里且写在第一个键，主值与参数符合配置。
 * 新建用例的问题进 errors；更新存量用例只进 warnings（平台导出的老步骤不阻断更新），
 * 只有「关键字不在第一个键」始终是错误——平台导入会把别的键当成关键字，步骤直接错乱。
 */
export function validateFlowSteps(input: ValidateFlowStepsInput): { errors: StepFinding[]; warnings: StepFinding[] } {
  const errors: StepFinding[] = [];
  const warnings: StepFinding[] = [];
  const report = input.isNewCase ? errors : warnings;
  const byKeyword = new Map(input.keywords.map((keyword) => [keyword.keyword, keyword]));
  const structural = new Set(STRUCTURAL_STEP_KEYWORDS.map((item) => item.keyword));
  const allowedKeywords = [...byKeyword.keys(), ...structural];
  const kindLabel = input.kind === "web" ? "Web/H5" : "App（Android/iOS/HarmonyOS）";
  const severityFix = input.isNewCase ? "" : "（存量用例只提示，不阻断更新）";

  for (const { taskIndex, flow } of input.taskFlows) {
    // 巡检锚点的位置规则同前端 validateFlatSteps：锚点分析的是上一个操作步骤执行后的画面（断言不算操作步骤）
    let seenAction = false;
    let lastWasAnchor = false;
    flow.forEach((rawStep, stepIndex) => {
      const step = asObject(rawStep);
      if (!step || Object.keys(step).length === 0 || Object.prototype.hasOwnProperty.call(step, "tripStarter")) return;
      const path = `tasks[${taskIndex}].flow[${stepIndex}]`;
      const keys = Object.keys(step).filter((key) => !STEP_META_KEYS.has(key));
      if (keys.length === 0) {
        report.push({ path, code: "STEP_KEYWORD_MISSING", message: "该步骤只有元数据键，没有动作关键字。", fix: "补上步骤关键字（见 get-case-yaml-contract 的 stepKeywords）或删除该步骤。" });
        return;
      }
      const keyword = keys[0];
      const definition = byKeyword.get(keyword);

      if (keyword === "aiQualityCheck") {
        if (!seenAction) {
          report.push({ path, code: "STEP_QUALITY_ANCHOR_POSITION", message: "巡检锚点前必须有操作步骤（锚点分析的是上一步执行后的画面）。", fix: `把巡检锚点放到要分析的操作步骤之后${severityFix}。` });
        } else if (lastWasAnchor) {
          report.push({ path, code: "STEP_QUALITY_ANCHOR_POSITION", message: "两个巡检锚点相邻，会对同一张截图重复分析。", fix: `合并这两个锚点，或在中间加操作步骤${severityFix}。` });
        }
        lastWasAnchor = true;
      } else if (keyword !== "aiAssert") {
        seenAction = true;
        lastWasAnchor = false;
      }

      if (!definition && !structural.has(keyword)) {
        const later = keys.slice(1).find((key) => byKeyword.has(key) || structural.has(key));
        if (later) {
          errors.push({
            path,
            code: "STEP_KEYWORD_NOT_FIRST",
            message: `平台导入把 flow 项第一个键当步骤关键字，这里第一个键是 ${keyword}，关键字 ${later} 写在了后面。`,
            fix: `把 ${later} 移到该步骤的第一个键，参数写在它后面。`,
          });
          return;
        }
        report.push({
          path,
          code: "STEP_KEYWORD_UNSUPPORTED",
          message: `${keyword} 不在平台步骤配置（NEW_OPTIONS）对 ${kindLabel} 开放的关键字里，平台不支持使用${severityFix}。`,
          fix: "改用 stepKeywords 里的关键字；需要新增关键字须由平台在步骤配置中开放。",
          allowedValues: allowedKeywords,
        });
        return;
      }

      const main = step[keyword];
      if (!definition) {
        if (isEmptyValue(main)) {
          report.push({ path: `${path}.${keyword}`, code: "STEP_MAIN_REQUIRED", message: `${keyword} 的值不能为空。`, fix: keyword === "stepTemplate" ? "写上要引用的步骤模板 id。" : "写上巡检关注点或规则集引用。" });
        }
        return;
      }

      const paramNames = keys.slice(1);
      const params = new Map(definition.params.map((param) => [param.name, param]));
      // 带参考图的写法同前端 formatImageInfo / Node formatAiAssert：aiAssert 主值本身是 {prompt, images} 对象，
      // 其余关键字主值置空、prompt 挪进同级 locate 对象。写反了平台导入会丢同级参数或丢断言内容，按不支持处理
      const isAssert = keyword === "aiAssert";
      const imageLocate = !isAssert && definition.main.images === true && isPromptObject(step.locate);
      const mainIsImageObject = isAssert && definition.main.images === true && isPromptObject(main);
      const mainEmpty = !mainIsImageObject && isEmptyValue(main);
      const hasParamValue = paramNames.some((name) => !isEmptyValue(step[name]));

      if (definition.main.required === true && mainEmpty && !imageLocate && (definition.main.strict || !hasParamValue)) {
        report.push({
          path: `${path}.${keyword}`,
          code: "STEP_MAIN_REQUIRED",
          message: `${keyword} 的主值在平台步骤配置里是必填${definition.hint ? `（${definition.hint}）` : ""}。`,
          fix: `给 ${keyword} 写上主值${severityFix}。`,
        });
      } else if (!mainEmpty && !mainIsImageObject) {
        if (definition.main.type === "number" && !isNumberLike(main)) {
          report.push({ path: `${path}.${keyword}`, code: "STEP_MAIN_TYPE", message: `${keyword} 的值必须是数字。`, fix: `把 ${keyword} 改成数字。` });
        } else if (typeof main === "object") {
          const imageHint = definition.main.images === true && isPromptObject(main);
          report.push({
            path: `${path}.${keyword}`,
            code: "STEP_MAIN_TYPE",
            message: imageHint
              ? `${keyword} 的参考图要写在同级 locate 对象里、主值置空；主值写成对象会让平台导入丢掉同级参数。`
              : `${keyword} 的值必须是标量（文本或数字），参数写在同级键里。`,
            fix: imageHint ? `改成 ${keyword}: null + locate: {prompt, images}。` : `把 ${keyword} 的对象拆成同级参数。`,
          });
        }
      }

      for (const name of paramNames) {
        const paramPath = `${path}.${name}`;
        if (name === "locate" && imageLocate && !params.has("locate")) continue;
        const param = params.get(name);
        if (!param) {
          const assertImage = isAssert && name === "locate" && isPromptObject(step.locate);
          report.push({
            path: paramPath,
            code: "STEP_PARAM_UNSUPPORTED",
            message: assertImage
              ? `aiAssert 的参考图要写在主值对象里（aiAssert: {prompt, images}），写在 locate 里平台导入后断言内容会丢${severityFix}。`
              : `${name} 不在平台步骤配置里 ${keyword} 对 ${kindLabel} 开放的参数中${severityFix}。`,
            fix: assertImage ? "改成 aiAssert: {prompt, images, convertHttpImage2Base64: true}。" : "删除该参数，或改用 stepKeywords 里该关键字的参数。",
            allowedValues: definition.params.map((item) => item.name),
          });
          continue;
        }
        for (const problem of checkParamValue(param, step[name])) {
          report.push({ path: paramPath, code: problem.code, message: `${keyword}.${problem.message}`, fix: `按 stepKeywords 中 ${keyword}.${param.name} 的定义修正。` });
        }
      }

      for (const param of definition.params) {
        if (param.required !== true || Object.prototype.hasOwnProperty.call(param, "default")) continue;
        if (!isEmptyValue(step[param.name])) continue;
        report.push({
          path: `${path}.${param.name}`,
          code: "STEP_PARAM_REQUIRED",
          message: `${keyword} 缺少平台步骤配置要求的 ${param.name}${param.hint ? `（${param.hint}）` : ""}。`,
          fix: `补上 ${keyword}.${param.name}${severityFix}。`,
        });
      }
    });
  }
  return { errors, warnings };
}
