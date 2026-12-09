import { stringify as stringifyYaml } from 'yaml';
import type { CanonicalPlatform } from '../lib/yaml_contract_registry.js';
import type { StepKeyword } from '../lib/step_options.js';

/**
 * Web / H5 用例 YAML 生成（离线版）。
 *
 * 与内网版 yaml-emit.mjs 的差异仅一处：删掉 meta.owner 及对应的必填检查。
 * 离线版没有「当前用户」概念，owner 既不生成也不校验；aiModelName 保留。
 *
 * meta 写成 YAML 数组（与平台导出的用例一致），不是对象。
 */

export const WEB_SUPPORTED_STARTER_KEYS = ['config_jump_url', 'viewportWidth', 'viewportHeight', 'userAgent'] as const;

export type StarterFormat = 'json' | 'flat';
export type StarterFormats = Record<string, StarterFormat>;

export type WebStep = {
  /** 平台步骤关键字，如 aiTap / aiInput / aiAssert（必须在该端 NEW_OPTIONS 内） */
  keyword: string;
  /** 关键字主值：动作描述 / 输入文本 / 断言条件 */
  value?: string;
  /** 额外参数，如 locate、timeout */
  params?: Record<string, unknown>;
};

export type EmitWebYamlInput = {
  caseName: string;
  aiModelName: string;
  goal?: string;
  appId?: string | number;
  platform?: CanonicalPlatform | string;
  steps: WebStep[];
  /** 顶层 tripStarter，至少给 config_jump_url 或 url */
  starter?: Record<string, unknown>;
  url?: string;
  mainCaseId?: string | number;
  subCaseId?: string | number;
  /** 启动参数格式表：json 写单引号 JSON 字符串，flat 直接平铺 */
  formats?: StarterFormats;
  /** 平台步骤配置（resolveStepKeywords(schema,'web')），用于校验关键字合法性 */
  stepKeywords?: StepKeyword[];
};

export function normalizeWebPlatform(platform: string | undefined): 'Web' | 'H5' {
  const text = String(platform ?? 'Web').trim().toLowerCase();
  return text === 'h5' ? 'H5' : 'Web';
}

function serializeJumpUrl(value: unknown): string {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) throw new Error('tripStarter.config_jump_url 的 url 不能为空');
    // 已经是 JSON 字符串就原样保留
    if (text.startsWith('{')) {
      JSON.parse(text);
      return text;
    }
    return JSON.stringify({ url: text });
  }
  const object = value as { url?: unknown } | null;
  if (!object || typeof object !== 'object' || typeof object.url !== 'string' || !object.url.trim()) {
    throw new Error('tripStarter.config_jump_url 需要 {"url":"http(s)://..."}');
  }
  return JSON.stringify({ url: object.url.trim() });
}

function serializeStarterValue(key: string, value: unknown, formats: StarterFormats): unknown {
  if (value === null || value === undefined) return value;
  const format = formats[key] ?? 'json';
  if (format === 'flat') return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('{') || text.startsWith('[')) return text; // 已是 JSON 字符串
    return JSON.stringify({ [key]: value });
  }
  return JSON.stringify(value);
}

export function buildWebTripStarter(
  starter: Record<string, unknown>,
  { formats = {}, url }: { formats?: StarterFormats; url?: string } = {},
): Record<string, unknown> {
  const { config_jump_url: jump, url: inlineUrl, url_ext: _ignored, ...rest } = starter;
  if ('package_name' in rest) {
    throw new Error('Web / H5 用例不写 tripStarter.package_name（WEB_NATIVE_FIELD_FORBIDDEN）');
  }
  const result: Record<string, unknown> = { config_jump_url: serializeJumpUrl(jump ?? inlineUrl ?? url) };
  for (const [key, value] of Object.entries(rest)) {
    if (key === 'tripStarter' || value === undefined) continue;
    result[key] = serializeStarterValue(key, value, formats);
  }
  return result;
}

/**
 * 把调用方友好的参数名映射成平台真实参数名。
 *
 * 平台（NEW_OPTIONS）里：
 *   aiInput  参数是 xpath / locate / blur / deepLocate —— 没有 selector
 *   aiTap    参数是 xpath / allowFailed / deepLocate     —— 没有 selector
 *   aiAssert 参数是 xpath / action / errorMessage        —— 断言条件写在主值，定位用 xpath
 * 调用方常写 selector / expected，这里统一翻译；未识别的键原样保留，交给校验报 STEP_PARAM_UNSUPPORTED。
 */
function normalizeStepParams(keyword: string, params: Record<string, unknown>, stepKeywords?: StepKeyword[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...params };

  if (typeof out.selector === 'string') {
    out.xpath = out.selector;
    delete out.selector;
  }
  // 断言：expected 不是平台参数，拼进主值语义
  if (typeof out.expected === 'string') {
    const expectation = out.expected.trim();
    out.errorMessage = out.errorMessage ?? expectation;
    delete out.expected;
    if (!out.__expected) out.__expected = expectation;
  }

  // 只保留该关键字声明过的参数（元数据键除外），避免把不存在的参数写进 YAML。
  const declared = stepKeywords?.find((item) => item.keyword === keyword)?.params.map((param) => param.name);
  if (declared && declared.length > 0) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(out)) {
      if (key === '__expected') continue;
      if (declared.includes(key)) filtered[key] = value;
    }
    return filtered;
  }
  delete out.__expected;
  return out;
}

function toFlowItem(step: WebStep, stepKeywords: StepKeyword[] | undefined): Record<string, unknown> {
  if (!step.keyword) throw new Error('步骤缺少 keyword');
  if (stepKeywords && stepKeywords.length > 0) {
    const known = stepKeywords.some((item) => item.keyword === step.keyword);
    if (!known) {
      const allowed = stepKeywords.map((item) => item.keyword).join('、');
      throw new Error(`步骤关键字 ${step.keyword} 不在当前端可用关键字内。可用：${allowed}`);
    }
  }
  const item: Record<string, unknown> = {};
  if (step.value === undefined || step.value === '') item[step.keyword] = {};
  else item[step.keyword] = step.value;

  const params = normalizeStepParams(step.keyword, step.params ?? {}, stepKeywords);
  // 断言：把 expected 拼进主值，避免出现平台不认识的 expected 参数
  const expectation = (step.params ?? {}).expected;
  if (typeof expectation === 'string' && step.keyword.includes('Assert')) {
    const base = typeof item[step.keyword] === 'string' ? item[step.keyword] : '';
    const merged = base ? `${base}：${expectation}` : expectation;
    item[step.keyword] = merged;
  }

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    item[key] = value;
  }
  return item;
}

export type EmitWebYamlResult = { yaml: string; meta: Record<string, unknown> };

/**
 * 生成 Web / H5 用例 YAML。meta.owner 不再生成。
 */
export function emitWebYaml(input: EmitWebYamlInput): EmitWebYamlResult {
  const {
    caseName, aiModelName, goal, appId, platform, steps = [],
    starter = {}, url, mainCaseId, subCaseId, formats = {}, stepKeywords,
  } = input;

  if (!caseName) throw new Error('caseName 必填');
  if (!aiModelName) throw new Error('aiModelName 必填');
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('steps 不能为空');

  const yamlPlatform = normalizeWebPlatform(platform);

  // meta 写成数组，与平台导出一致；owner 已移除。
  const metaEntries: Record<string, unknown>[] = [
    { name: caseName },
    { platform: yamlPlatform },
    { aiModelName },
  ];
  if (appId !== undefined && appId !== null && String(appId).trim() !== '') {
    metaEntries.push({ appId: String(appId) });
  }
  if (mainCaseId !== undefined) metaEntries.push({ mainCaseId });
  if (subCaseId !== undefined) metaEntries.push({ subCaseId });

  const doc: Record<string, unknown> = { meta: metaEntries };
  if (goal) doc.goal = goal;
  doc.tripStarter = buildWebTripStarter(starter, { formats, url });
  doc.tasks = [
    {
      name: caseName,
      flow: steps.map((step) => toFlowItem(step, stepKeywords)),
    },
  ];

  return { yaml: stringifyYaml(doc, { lineWidth: 0 }), meta: Object.assign({}, ...metaEntries) };
}

export type PrecheckProblem = { code: string; message: string };

/** 本地预检：只查结构性硬伤，最终门禁仍是 validate-case-yaml。 */
export function precheckWebYaml(yamlText: string): PrecheckProblem[] {
  const problems: PrecheckProblem[] = [];
  if (!/^\s*meta:/m.test(yamlText)) problems.push({ code: 'META_MISSING', message: '缺少 meta' });
  if (!/^\s*-?\s*aiModelName:/m.test(yamlText)) {
    problems.push({ code: 'AI_MODEL_NAME_MISSING', message: 'aiModelName 缺失' });
  }
  if (!/^\s*tripStarter:/m.test(yamlText)) problems.push({ code: 'TRIP_STARTER_MISSING', message: '缺少 tripStarter' });
  if (!/config_jump_url/.test(yamlText)) {
    problems.push({ code: 'JUMP_URL_MISSING', message: 'Web/H5 用例缺少 tripStarter.config_jump_url' });
  }
  if (/^\s*package_name:/m.test(yamlText)) {
    problems.push({ code: 'WEB_NATIVE_FIELD_FORBIDDEN', message: 'Web/H5 用例不应出现 tripStarter.package_name' });
  }
  if (!/^\s*tasks:/m.test(yamlText)) problems.push({ code: 'TASKS_MISSING', message: '缺少 tasks' });
  return problems;
}
