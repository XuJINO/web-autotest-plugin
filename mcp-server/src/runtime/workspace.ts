import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export const CASES_ROOT_ENV = 'WEBUI_CASES_ROOT';

/** 插件默认工作目录：WEBUI_CASES_ROOT > 当前工作目录/cases > 仓库/cases。 */
export function defaultCasesRoot(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  const configured = env[CASES_ROOT_ENV]?.trim();
  if (configured) return resolve(configured);
  if (existsSync(join(cwd, 'package.json'))) return join(cwd, 'cases');
  const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  return join(sourceRoot, 'cases');
}

/** 优先平台用例 ID；没有 ID 的本地草稿以内容哈希关联该版本，避免误归到其他用例。 */
export function caseIdentity(caseYaml: string): string {
  try {
    const root = parseYaml(caseYaml) as { meta?: unknown };
    const meta = Array.isArray(root.meta) ? Object.assign({}, ...root.meta) : root.meta as Record<string, unknown> | undefined;
    const explicit = meta?.caseId ?? meta?.mainCaseId;
    if (typeof explicit === 'string' || typeof explicit === 'number') return `case-${String(explicit)}`;
  } catch { /* 非法 YAML 交由执行器返回明确错误 */ }
  return createHash('sha256').update(caseYaml).digest('hex').slice(0, 16);
}

export function safeFileStem(value: string): string {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 100) || 'case';
}

/** 一次执行写入 <root>/artifacts/<用例名>-<内容标识>/，避免多次运行相互覆盖。 */
export function defaultArtifactDir(caseYaml: string, root: string): string {
  let name = '未命名用例';
  try {
    const match = caseYaml.match(/^\s*-?\s*name:\s*(.+)$/m);
    if (match?.[1]) name = match[1].replace(/^['"]|['"]$/g, '');
  } catch { /* 执行器会报告具体 YAML 错误 */ }
  return join(root, 'artifacts', `${safeFileStem(name)}-${caseIdentity(caseYaml)}`);
}

/** 保存来源路径供工作台返回用例；只保存事实，不执行其中内容。 */
export async function writeRunManifest(dir: string, input: { caseYaml: string; caseFile?: string; root: string }): Promise<void> {
  const sourceCase = input.caseFile && resolve(input.caseFile);
  const relativeSource = sourceCase ? relative(input.root, sourceCase) : '';
  if (sourceCase && (relativeSource.startsWith('..') || isAbsolute(relativeSource))) throw new Error('来源用例不在工作台根目录内');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'run.json'), JSON.stringify({
    schemaVersion: 1,
    caseId: caseIdentity(input.caseYaml),
    sourceCase: sourceCase && relative(input.root, sourceCase).replace(/\\/g, '/'),
  }, null, 2), 'utf8');
}

export function readRunManifest(dir: string): { caseId?: string; sourceCase?: string } {
  try { return JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as { caseId?: string; sourceCase?: string }; }
  catch { return {}; }
}
