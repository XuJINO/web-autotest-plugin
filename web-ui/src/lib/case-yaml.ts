import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ParsedCase, ParsedStep } from '../api/types';

/**
 * 用例 YAML 的解析与回写。
 *
 * 关键约束：**保持 flow 的原有平铺顺序**。
 * 断言在源 YAML 里可能是独立步骤（平铺），也可能是挂在动作的 caseAssertList 里（嵌套）。
 * 回写时如果擅自把平铺改成嵌套，用例语义就变了，所以这里只做「读出来、写回去」，
 * 视觉上再通过样式把断言缩进到所属动作下，不改数据结构。
 */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** meta 在 YAML 里是数组形态（平台导出的样子），这里收纳成对象便于取值。 */
function normalizeMeta(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    const merged: Record<string, unknown> = {};
    for (const item of value) {
      if (item && typeof item === 'object') Object.assign(merged, item as Record<string, unknown>);
    }
    return merged;
  }
  return asRecord(value);
}

const META_KEYS = new Set(['_env', 'stepKey', 'templateId', 'refStepId', 'caseAssertList']);

export function isAssertKeyword(keyword: string): boolean {
  return /assert/i.test(keyword);
}

export function parseEntryUrl(starter: Record<string, unknown>): string {
  const raw = starter.entry_url ?? starter.config_jump_url;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('{')) {
      try {
        return String((JSON.parse(text) as { url?: unknown }).url ?? '');
      } catch {
        return text;
      }
    }
    return text;
  }
  if (raw && typeof raw === 'object') return String((raw as { url?: unknown }).url ?? '');
  return '';
}

function splitStep(item: unknown): { keyword: string; value: unknown } | null {
  const record = asRecord(item);
  const keys = Object.keys(record).filter((key) => !META_KEYS.has(key));
  if (keys.length === 0) return null;
  return { keyword: keys[0], value: record[keys[0]] };
}

/** 把一条 flow 项转成可编辑的结构。 */
function toStep(item: unknown): ParsedStep | null {
  const split = splitStep(item);
  if (!split) return null;
  const record = asRecord(item);
  const params: Record<string, unknown> = {};
  if (split.value && typeof split.value === 'object' && !Array.isArray(split.value)) {
    Object.assign(params, split.value as Record<string, unknown>);
  }
  for (const [key, val] of Object.entries(record)) {
    if (key !== split.keyword && !META_KEYS.has(key)) params[key] = val;
  }
  return {
    index: 0,
    keyword: split.keyword,
    value: split.value && typeof split.value === 'object' ? '' : String(split.value ?? ''),
    params,
    raw: record,
    kind: isAssertKeyword(split.keyword) ? 'assert' : 'action',
  };
}

/** 解析用例 YAML。断言保持独立步骤，额外标出它归属哪个动作，仅用于视觉缩进。 */
export function parseCase(content: string): ParsedCase {
  const root = asRecord(parseYaml(content));
  const meta = normalizeMeta(root.meta);
  const starter = asRecord(root.webStarter ?? root.tripStarter);
  const tasks = Array.isArray(root.tasks) ? root.tasks : [];
  const firstTask = asRecord(tasks[0]);
  const flow = Array.isArray(firstTask.flow) ? (firstTask.flow as unknown[]) : [];

  const steps: ParsedStep[] = [];
  let lastActionIndex = -1;

  for (const item of flow) {
    const step = toStep(item);
    if (!step) continue;
    step.index = steps.length;
    if (step.kind === 'assert') {
      step.parentIndex = lastActionIndex >= 0 ? lastActionIndex : null;
    } else {
      lastActionIndex = step.index;
    }
    steps.push(step);
  }

  return {
    name: String(meta.name ?? firstTask.name ?? '未命名用例'),
    platform: String(meta.platform ?? 'Web'),
    aiModelName: String(meta.aiModelName ?? ''),
    goal: String(root.goal ?? ''),
    url: parseEntryUrl(starter),
    appId: meta.appId === undefined ? undefined : String(meta.appId),
    steps,
    meta,
    starter,
    taskName: String(firstTask.name ?? meta.name ?? ''),
    raw: root,
  };
}

export type StepDraft = {
  keyword: string;
  value: string;
  params: Record<string, unknown>;
  kind: 'action' | 'assert';
  /** 断言归属的动作下标，仅用于渲染缩进 */
  parentIndex?: number | null;
};

export function toDrafts(caseData: ParsedCase): StepDraft[] {
  return caseData.steps.map((step) => ({
    keyword: step.keyword,
    value: step.value,
    params: { ...step.params },
    kind: step.kind,
    parentIndex: step.parentIndex ?? null,
  }));
}

export type BasicDraft = {
  name: string;
  url: string;
  goal: string;
  aiModelName: string;
  platform: string;
};

/** 把编辑后的结构写回 YAML；保持平铺顺序，meta 仍用数组形态。 */
export function serializeCase(parsed: ParsedCase, drafts: StepDraft[], basic: BasicDraft): string {
  const metaEntries: Record<string, unknown>[] = [{ name: basic.name }, { platform: basic.platform }];
  if (basic.aiModelName) metaEntries.push({ aiModelName: basic.aiModelName });
  if (parsed.appId) metaEntries.push({ appId: parsed.appId });

  const flow = drafts.map((draft) => {
    const item: Record<string, unknown> = {};
    // 值为空但有参数时，关键字给空对象，避免写出 `aiTap: {}` 之外的空串
    item[draft.keyword] = draft.value === '' && Object.keys(draft.params).length > 0 ? {} : draft.value || '';
    for (const [key, val] of Object.entries(draft.params)) {
      if (val === undefined || val === '') continue;
      item[key] = val;
    }
    return item;
  });

  const doc: Record<string, unknown> = { meta: metaEntries };
  if (basic.goal) doc.goal = basic.goal;

  const starter: Record<string, unknown> = { ...parsed.starter };
  delete starter.config_jump_url;
  starter.entry_url = JSON.stringify({ url: basic.url });
  doc.webStarter = starter;

  doc.tasks = [{ name: parsed.taskName || basic.name, flow }];
  return stringifyYaml(doc, { lineWidth: 0 });
}

/** 从草稿反推基础信息，供 dirty 比较使用。 */
export function basicOf(caseData: ParsedCase): BasicDraft {
  return {
    name: caseData.name,
    url: caseData.url,
    goal: caseData.goal,
    aiModelName: caseData.aiModelName,
    platform: caseData.platform,
  };
}
