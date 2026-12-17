import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ParsedCase, ParsedTask } from '../api/types.js';
import type { StartupDraft } from '../components/StartupConfigEditor.js';

/** 原始 YAML 是唯一保存基准；草稿仅替换用户编辑的字段，不重建未知结构。 */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
}

function normalizeMeta(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) return Object.assign({}, ...value.map(asRecord));
  return asRecord(value);
}

const STEP_META_KEYS = new Set(['_env', 'stepKey', 'templateId', 'refStepId', 'caseAssertList', 'assertContext', 'stepContext']);

export function isAssertKeyword(keyword: string): boolean {
  return !STEP_META_KEYS.has(keyword) && /assert/i.test(keyword);
}

export function parseEntryUrl(starter: Record<string, unknown>): string {
  const raw = starter.entry_url ?? starter.config_jump_url;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('{')) {
      try { return String((JSON.parse(text) as { url?: unknown }).url ?? ''); }
      catch { return text; }
    }
    return text;
  }
  return raw && typeof raw === 'object' ? String(asRecord(raw).url ?? '') : '';
}

function stepKeyword(record: Record<string, unknown>): string {
  return Object.keys(record).find((key) => !STEP_META_KEYS.has(key)) ?? '';
}

type StepLocation =
  | { type: 'flow'; index: number }
  | { type: 'nested-assert'; parentIndex: number; assertIndex: number; parentKeyword: string };

export type StepDraft = {
  index: number;
  keyword: string;
  value: string;
  params: Record<string, unknown>;
  kind: 'action' | 'assert';
  parentIndex?: number | null;
  raw?: Record<string, unknown>;
  location?: StepLocation;
};

function toStep(item: unknown, location?: StepLocation): StepDraft | null {
  const record = asRecord(item);
  const keyword = stepKeyword(record);
  if (!keyword) return null;
  const main = record[keyword];
  const params: Record<string, unknown> = {};
  if (main && typeof main === 'object' && !Array.isArray(main)) Object.assign(params, main);
  for (const [key, value] of Object.entries(record)) {
    if (key !== keyword && key !== 'caseAssertList') params[key] = clone(value);
  }
  return {
    index: 0,
    keyword,
    value: main && typeof main === 'object' ? '' : String(main ?? ''),
    params,
    kind: isAssertKeyword(keyword) ? 'assert' : 'action',
    raw: clone(record),
    location,
  };
}

function parseTask(item: unknown, taskIndex: number): ParsedTask {
  const raw = asRecord(item);
  const steps: StepDraft[] = [];
  let lastActionIndex = -1;
  const flow = Array.isArray(raw.flow) ? raw.flow : [];
  for (const [index, item] of flow.entries()) {
    const step = toStep(item, { type: 'flow', index });
    if (!step) continue;
    step.index = steps.length;
    if (step.kind === 'assert') step.parentIndex = lastActionIndex >= 0 ? lastActionIndex : null;
    else lastActionIndex = step.index;
    steps.push(step);
    // 兼容平台导出格式：断言挂在动作下时，读取 assertContext，而非把关键字误当成操作。
    const parentKeyword = step.keyword;
    const asserts = Array.isArray(step.raw?.caseAssertList) ? step.raw.caseAssertList : [];
    for (const [assertIndex, nested] of asserts.entries()) {
      const record = asRecord(nested);
      const actualKeyword = Object.keys(record).find((key) => !STEP_META_KEYS.has(key) && isAssertKeyword(key)) ?? 'aiAssert';
      const mainValue = record.assertContext ?? record.stepContext ?? record[actualKeyword] ?? '';
      const params: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        if (!['assertContext', 'stepContext', 'caseAssertList', actualKeyword].includes(key)) params[key] = clone(value);
      }
      steps.push({
        index: steps.length,
        keyword: actualKeyword,
        value: String(mainValue ?? ''),
        params,
        kind: 'assert',
        parentIndex: step.index,
        raw: clone(record),
        location: { type: 'nested-assert', parentIndex: index, assertIndex, parentKeyword },
      });
    }
  }
  return { name: String(raw.name ?? `任务 ${taskIndex + 1}`), steps, raw: clone(raw) };
}

export function parseCase(content: string): ParsedCase {
  const root = asRecord(parseYaml(content));
  const metaEntries = Array.isArray(root.meta) ? root.meta.map(asRecord) : [];
  const meta = normalizeMeta(root.meta);
  const starterKey = Object.hasOwn(root, 'webStarter') ? 'webStarter' : 'tripStarter';
  const starter = asRecord(root[starterKey]);
  const tasks = (Array.isArray(root.tasks) ? root.tasks : []).map(parseTask);
  const first = tasks[0] ?? { name: String(meta.name ?? ''), steps: [], raw: {} };
  return {
    name: String(meta.name ?? first.name ?? '未命名用例'),
    platform: String(meta.platform ?? 'Web'),
    aiModelName: String(meta.aiModelName ?? ''),
    goal: String(root.goal ?? ''),
    url: parseEntryUrl(starter),
    appId: meta.appId === undefined ? undefined : String(meta.appId),
    steps: first.steps,
    tasks,
    meta,
    metaEntries: clone(metaEntries),
    metaIsArray: Array.isArray(root.meta) || metaEntries.length === 0,
    starter: clone(starter),
    starterKey,
    entryKey: Object.hasOwn(starter, 'entry_url') ? 'entry_url' : 'config_jump_url',
    taskName: first.name,
    raw: clone(root),
  };
}

export function toDrafts(caseData: ParsedCase, taskIndex = 0): StepDraft[] {
  return (caseData.tasks[taskIndex]?.steps ?? caseData.steps).map((step) => ({
    index: step.index,
    keyword: step.keyword,
    value: step.value,
    params: clone(step.params),
    kind: step.kind,
    parentIndex: step.parentIndex ?? null,
    raw: clone(step.raw),
    location: step.location ? clone(step.location) : undefined,
  }));
}

export type BasicDraft = { name: string; url: string; goal: string; aiModelName: string; platform: string; taskName: string; taskNameEdited?: boolean; startup?: StartupDraft };

function buildFlowItem(draft: StepDraft, previous: unknown): Record<string, unknown> {
  const original = asRecord(previous);
  // 从原始节点保留扩展字段，但明确删除所有旧参数（包括 _env、caseAssertList）。
  // 已解析草稿包含这些字段时由后续逻辑写回；删除参数则不会被原文带回。
  const item: Record<string, unknown> = {};
  const oldKeyword = stepKeyword(original);
  // 未被编辑器接管的扩展字段原样保留；普通参数以草稿为准，可真正删除。
  for (const [key, value] of Object.entries(original)) {
    if (STEP_META_KEYS.has(key) && key !== 'caseAssertList' && !Object.hasOwn(draft.params, key)) item[key] = clone(value);
  }
  const originalValue = original[draft.keyword];
  item[draft.keyword] = draft.value === ''
    ? (originalValue && typeof originalValue === 'object' && !Array.isArray(originalValue)
      ? clone(originalValue)
      : '')
    : draft.value;
  for (const [key, value] of Object.entries(draft.params)) item[key] = clone(value);
  return item;
}

export function serializeCase(parsed: ParsedCase, draftsByTask: StepDraft[][], basic: BasicDraft): string {
  const doc = clone(parsed.raw);
  const setMeta = (target: Record<string, unknown>, key: string, value: unknown) => {
    if (value) target[key] = value;
    else delete target[key];
  };
  if (parsed.metaIsArray) {
    const entries = clone(parsed.metaEntries);
    for (const [key, value] of [['name', basic.name], ['platform', basic.platform], ['aiModelName', basic.aiModelName]] as const) {
      const index = entries.findIndex((entry) => Object.hasOwn(entry, key));
      if (index >= 0) setMeta(entries[index], key, value);
      else if (value) entries.push({ [key]: value });
    }
    doc.meta = entries;
  } else {
    const meta = clone(parsed.meta);
    setMeta(meta, 'name', basic.name);
    setMeta(meta, 'platform', basic.platform);
    setMeta(meta, 'aiModelName', basic.aiModelName);
    doc.meta = meta;
  }
  setMeta(doc, 'goal', basic.goal);

  const starter = clone(parsed.starter);
  const rawEntry = starter[parsed.entryKey];
  let entry: Record<string, unknown> = {};
  if (rawEntry && typeof rawEntry === 'object') entry = asRecord(rawEntry);
  else if (typeof rawEntry === 'string' && rawEntry.trim().startsWith('{')) {
    try { entry = asRecord(JSON.parse(rawEntry)); } catch { /* 非法原文只替换可编辑的 URL */ }
  }
  starter[parsed.entryKey] = JSON.stringify({ ...entry, url: basic.url });
  if (basic.startup) {
    const draft = basic.startup;
    const setOrDelete = (key: string, value: unknown) => {
      if (value === undefined || value === null || value === '') delete starter[key];
      else starter[key] = value;
    };
    // 以平台键名持久化，通用别名只作为执行器读旧 YAML 的兼容入口。
    setOrDelete('param_37', draft.cookie ? JSON.stringify({ cookie: draft.cookie }) : '');
    delete starter.cookie;
    delete starter.cookies;
    const headers = Object.fromEntries(draft.headers.filter((item: { key: string; value: string }) => item.key.trim()).map((item: { key: string; value: string }) => [item.key.trim(), item.value]));
    const rawHeaders = starter.param_25;
    const existingHeaders = rawHeaders && typeof rawHeaders === 'object' && Object.hasOwn(asRecord(rawHeaders), 'headers') ? asRecord(rawHeaders) : {};
    setOrDelete('param_25', Object.keys(headers).length ? JSON.stringify({ ...existingHeaders, headers }) : '');
    delete starter.headers;
    delete starter.starter_headers;
    setOrDelete('userAgent', draft.userAgent);
    setOrDelete('viewportWidth', draft.viewportWidth);
    setOrDelete('viewportHeight', draft.viewportHeight);
    setOrDelete('location', draft.location);
    setOrDelete('param_38', draft.location);
    delete starter.location;
  }
  doc[parsed.starterKey] = starter;

  doc.tasks = draftsByTask.map((drafts, taskIndex) => {
    const original = clone(parsed.tasks[taskIndex]?.raw ?? {});
    if (taskIndex === 0 && basic.taskNameEdited) original.name = basic.taskName || basic.name;
    const oldFlow = Array.isArray(original.flow) ? original.flow : [];
    const nextFlow: Record<string, unknown>[] = [];
    let currentParent: Record<string, unknown> | null = null;
    for (const draft of drafts) {
      const location = draft.location;
      const oldIndex = location?.type === 'flow' ? location.index : location?.type === 'nested-assert' ? location.parentIndex : -1;
      const item = buildFlowItem(draft, oldFlow[oldIndex]);
      if (draft.kind === 'assert' && currentParent && location?.type === 'nested-assert') {
        const list = Array.isArray(currentParent.caseAssertList) ? currentParent.caseAssertList as unknown[] : [];
        const raw: Record<string, unknown> = { ...item };
        delete raw[draft.keyword];
        delete raw.assertContext;
        raw.assertContext = draft.value;
        delete raw.stepContext;
        list.push(raw);
        currentParent.caseAssertList = list;
        continue;
      }
      nextFlow.push(item);
      currentParent = draft.kind === 'action' ? item : null;
    }
    original.flow = nextFlow;
    return original;
  });
  return stringifyYaml(doc, { lineWidth: 0 });
}

export function basicOf(caseData: ParsedCase, taskIndex = 0): BasicDraft {
  return { name: caseData.name, url: caseData.url, goal: caseData.goal, aiModelName: caseData.aiModelName, platform: caseData.platform || 'Web', taskName: caseData.tasks[taskIndex]?.name ?? caseData.taskName };
}

export function countSteps(drafts: StepDraft[]): { actions: number; asserts: number } {
  return { actions: drafts.filter((draft) => draft.kind === 'action').length, asserts: drafts.filter((draft) => draft.kind === 'assert').length };
}
