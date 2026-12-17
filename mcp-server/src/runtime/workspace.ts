import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export const CASES_ROOT_ENV = 'WEBUI_CASES_ROOT';
export const CASE_ID_KEY = 'caseId';

export type RunManifest = {
  schemaVersion: 2;
  caseId: string;
  caseName: string;
  sourceCase: string | null;
  contentId: string;
  status?: 'passed' | 'failed' | 'error';
  startedAt?: string;
  finishedAt?: string;
  stepCount?: number;
  passedCount?: number;
  reportFile?: string;
  runId: string;
};

export function defaultCasesRoot(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  const configured = env[CASES_ROOT_ENV]?.trim();
  if (configured) return resolve(configured);
  if (existsSync(join(cwd, 'package.json'))) return join(cwd, 'cases');
  return join(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), 'cases');
}

function normalizeMeta(value: unknown): Record<string, unknown> {
  return Array.isArray(value) ? Object.assign({}, ...value) : value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

/** caseId 是用例身份，不是版本哈希；contentId 仅用于定位本次执行的内容快照。 */
export function caseIdentity(caseYaml: string): string {
  const root = parseYaml(caseYaml) as { meta?: unknown };
  const meta = normalizeMeta(root.meta);
  const explicit = meta.caseId ?? meta.mainCaseId;
  if (typeof explicit === 'string' || typeof explicit === 'number') return `case-${String(explicit)}`;
  return `draft-${createHash('sha256').update(caseYaml).digest('hex').slice(0, 16)}`;
}

export function contentIdentity(caseYaml: string): string {
  return createHash('sha256').update(caseYaml).digest('hex').slice(0, 16);
}

/** 首次保存本地用例时分配稳定 ID；有平台 ID 或旧内容哈希的存量用例不被改写。 */
export function ensureLocalCaseId(caseYaml: string): { yaml: string; caseId: string; changed: boolean } {
  const doc = parseYaml(caseYaml) as Record<string, unknown>;
  const meta = normalizeMeta(doc?.meta);
  const existing = meta[CASE_ID_KEY] ?? meta.mainCaseId;
  if (typeof existing === 'string' || typeof existing === 'number') return { yaml: caseYaml, caseId: `case-${existing}`, changed: false };
  const caseId = `case-${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  if (Array.isArray(doc.meta)) doc.meta = [...doc.meta, { caseId: caseId.slice(5) }];
  else doc.meta = { ...meta, caseId: caseId.slice(5) };
  return { yaml: stringifyYaml(doc, { lineWidth: 0 }), caseId, changed: true };
}

export function safeFileStem(value: string): string {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 100) || 'case';
}

export function caseName(caseYaml: string): string {
  const doc = parseYaml(caseYaml) as Record<string, unknown>;
  const name = normalizeMeta(doc.meta).name;
  return typeof name === 'string' && name.trim() ? name.trim() : '未命名用例';
}

export function defaultArtifactDir(caseYaml: string, root: string, runId: string = randomUUID()): string {
  return join(root, 'artifacts', `${safeFileStem(caseName(caseYaml))}-${caseIdentity(caseYaml)}`, runId);
}

export function runManifest(input: {
  caseYaml: string;
  caseFile?: string;
  root: string;
  outcome?: { status: 'passed' | 'failed' | 'error'; startedAt: string; finishedAt: string; steps: { status: string }[]; report?: { path: string } };
  runId: string;
}): RunManifest {
  const sourceCase = input.caseFile && resolve(input.caseFile);
  const relativeSource = sourceCase ? relative(input.root, sourceCase) : '';
  if (sourceCase && (relativeSource.startsWith('..') || isAbsolute(relativeSource))) throw new Error('来源用例不在工作台根目录内');
  const outcome = input.outcome;
  return {
    schemaVersion: 2,
    caseId: caseIdentity(input.caseYaml),
    caseName: caseName(input.caseYaml),
    sourceCase: sourceCase ? relative(input.root, sourceCase).replace(/\\/g, '/') : null,
    contentId: contentIdentity(input.caseYaml),
    runId: input.runId,
    ...(outcome ? {
      status: outcome.status,
      startedAt: outcome.startedAt,
      finishedAt: outcome.finishedAt,
      stepCount: outcome.steps.length,
      passedCount: outcome.steps.filter((step) => step.status === 'passed').length,
      reportFile: outcome.report ? relative(input.root, outcome.report.path).replace(/\\/g, '/') : undefined,
    } : {}),
  };
}

export async function writeRunManifest(dir: string, input: Parameters<typeof runManifest>[0]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'run.json'), JSON.stringify(runManifest(input), null, 2), 'utf8');
}

export function readRunManifest(dir: string): Partial<RunManifest> {
  try { return JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as Partial<RunManifest>; }
  catch { return {}; }
}
