/**
 * 本地用例服务（前端侧车）。
 *
 * 前端只和这个进程打交道，不直接读文件系统：
 *   - 用例目录：浏览、读取、保存（写回 YAML）
 *   - 产物目录：列出执行报告与截图
 *
 * 安全边界：只允许访问启动时通过 --root 指定的目录，路径越界一律拒绝。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, isAbsolute, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { runWebCase } from '../runtime/executor.js';
import { validateCaseYaml } from '../lib/case_yaml_validation.js';
import { loadOperatorConfigForTools } from '../runtime/operator-config.js';
import { normalizePlatform } from '../lib/yaml_contract_registry.js';
import { caseIdentity, defaultCasesRoot, ensureLocalCaseId, readRunManifest } from '../runtime/workspace.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 5320;

type Options = {
  port: number;
  /** 允许访问的根目录（用例与产物都必须落在其下） */
  root: string;
  /** 前端构建产物目录；存在时同时提供静态页面 */
  webRoot?: string;
};

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function text(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

/** 把 URL 里的相对路径安全地解析到 root 下；越界返回 null。 */
function safeResolve(root: string, relPath: string): string | null {
  const cleaned = relPath.replace(/^[/\\]+/, '');
  const full = resolve(root, cleaned);
  const rel = relative(root, full);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return full;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    // 用例 YAML 一般几十 KB；给 8MB 上限避免误传大文件把内存打满
    if (size > 8 * 1024 * 1024) throw new Error('请求体过大');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const CASE_EXT = new Set(['.yaml', '.yml']);
const IMG_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

function countFlowSteps(flow: unknown[]): number {
  return flow.reduce<number>((sum, raw) => {
    const nested = (raw as { caseAssertList?: unknown[] })?.caseAssertList;
    return sum + 1 + (Array.isArray(nested) ? nested.length : 0);
  }, 0);
}

function normalizeMeta(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value)) return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.assign({}, ...value.map((item) => item && typeof item === 'object' ? item : {})) as Record<string, unknown>;
}

/** 仅提取列表摘要；结构不完整时回退文件名，不能让一条坏用例拖垮整个目录。 */
async function caseSummary(full: string, root: string): Promise<Record<string, unknown> | null> {
  const stat = statSync(full);
  let name = basename(full).replace(/\.ya?ml$/i, '');
  let platform = '';
  let stepCount = 0;
  let taskCount = 0;
  let id: string | undefined;
  try {
    const content = await readFile(full, 'utf8');
    const doc = parseYaml(content) as Record<string, unknown>;
    const meta = normalizeMeta(doc?.meta);
    const tasks = Array.isArray(doc?.tasks) ? doc.tasks : [];
    if (!doc || !Array.isArray(doc.tasks) || !normalizePlatform(meta.platform)) return null;
    name = typeof meta.name === 'string' && meta.name ? meta.name : name;
    platform = typeof meta.platform === 'string' ? meta.platform : '';
    taskCount = tasks.length;
    stepCount = tasks.reduce((sum, task) => sum + (Array.isArray((task as { flow?: unknown[] })?.flow) ? countFlowSteps((task as { flow: unknown[] }).flow) : 0), 0);
    id = caseIdentity(content);
  } catch { /* 非用例 YAML 或格式错误的文件不进入列表 */ }
  return { id, name, file: relative(root, full).replace(/\\/g, '/'), size: stat.size, modifiedAt: stat.mtime.toISOString(), platform, stepCount, taskCount };
}

const SKIP_SCAN_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'artifacts', 'coverage']);
async function walkFiles(root: string, current = root, limit = 2000): Promise<string[]> {
  const found: string[] = [];
  if (!existsSync(current)) return found;
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (found.length >= limit) break;
    const full = join(current, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!SKIP_SCAN_DIRS.has(entry.name) && !entry.name.startsWith('.')) found.push(...await walkFiles(root, full, limit - found.length));
    } else if (entry.isFile()) found.push(full);
  }
  return found;
}

export async function startCaseServer(options: Options): Promise<{ close: () => Promise<void>; port: number }> {
  const root = resolve(options.root);
  let running = false;
  await mkdir(root, { recursive: true });
  const webRoot = options.webRoot ? resolve(options.webRoot) : null;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${options.port}`);
    const path = decodeURIComponent(url.pathname);

    try {
      // ---------- 健康检查 ----------
      if (path === '/api/health') {
        return json(res, 200, { ok: true, root, webRoot });
      }

      // ---------- 用例列表 ----------
      if (path === '/api/cases' && req.method === 'GET') {
        const dir = safeResolve(root, url.searchParams.get('dir') ?? '');
        if (!dir) return json(res, 400, { error: '目录越界' });
        if (!existsSync(dir)) return json(res, 200, { dir, cases: [] });
        const files = (await walkFiles(root, dir)).filter((file) => CASE_EXT.has(extname(file).toLowerCase()));
        const cases = (await Promise.all(files.map((file) => caseSummary(file, root))))
          .filter((item): item is Record<string, unknown> => item !== null)
          .sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)));
        const parent = relative(root, dir).replace(/\\/g, '/');
        return json(res, 200, { dir: parent, root, cases, dirs: [] });
      }

      // ---------- 读取单个用例 ----------
      if (path === '/api/case' && req.method === 'GET') {
        const file = safeResolve(root, url.searchParams.get('file') ?? '');
        if (!file) return json(res, 400, { error: '路径越界' });
        if (!existsSync(file)) return json(res, 404, { error: '用例不存在' });
        const content = await readFile(file, 'utf8');
        return json(res, 200, { file: relative(root, file).replace(/\\/g, '/'), content });
      }

      // ---------- 保存用例 ----------
      if (path === '/api/case' && req.method === 'PUT') {
        const body = JSON.parse(await readBody(req)) as { file?: string; content?: string };
        const file = safeResolve(root, body.file ?? '');
        if (!file) return json(res, 400, { error: '路径越界' });
        if (!CASE_EXT.has(extname(file).toLowerCase())) return json(res, 400, { error: '只允许保存 .yaml / .yml' });
        if (typeof body.content !== 'string') return json(res, 400, { error: '缺少 content' });
        try {
          const doc = parseYaml(body.content) as Record<string, unknown>;
          const meta = normalizeMeta(doc?.meta);
          const platform = normalizePlatform(meta.platform);
          if (platform !== 'Web' && platform !== 'H5') return json(res, 400, { error: '仅支持保存 Web/H5 用例' });
          const bundle = await loadOperatorConfigForTools();
          const validation = validateCaseYaml(body.content, {
            isNewCase: false,
            expectedPlatform: platform,
            startConfig: bundle.startConfig.ok ? bundle.startConfig.schema : null,
            startConfigError: bundle.startConfig.ok ? undefined : bundle.startConfig.reason,
            stepOptions: bundle.stepOptions.ok ? bundle.stepOptions.schema : null,
            stepOptionsError: bundle.stepOptions.ok ? undefined : bundle.stepOptions.reason,
          });
          if (!validation.valid) return json(res, 400, { error: '用例校验未通过，文件未修改', validation, validationErrors: validation.errors });
        } catch (error) {
          return json(res, 400, { error: `YAML 无法解析，文件未修改：${error instanceof Error ? error.message : String(error)}` });
        }
        const assigned = ensureLocalCaseId(body.content);
        if (assigned.changed) {
          const assignedDoc = parseYaml(assigned.yaml) as Record<string, unknown>;
          const meta = normalizeMeta(assignedDoc.meta);
          const platform = normalizePlatform(meta.platform)!;
          const bundle = await loadOperatorConfigForTools();
          const validation = validateCaseYaml(assigned.yaml, {
            isNewCase: false,
            expectedPlatform: platform,
            startConfig: bundle.startConfig.ok ? bundle.startConfig.schema : null,
            startConfigError: bundle.startConfig.ok ? undefined : bundle.startConfig.reason,
            stepOptions: bundle.stepOptions.ok ? bundle.stepOptions.schema : null,
            stepOptionsError: bundle.stepOptions.ok ? undefined : bundle.stepOptions.reason,
          });
          if (!validation.valid) return json(res, 400, { error: '分配用例标识后校验未通过，文件未修改', validation, validationErrors: validation.errors });
        }
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, assigned.yaml, 'utf8');
        return json(res, 200, { ok: true, file: relative(root, file).replace(/\\/g, '/'), content: assigned.yaml, caseId: assigned.caseId, assignedCaseId: assigned.changed, size: Buffer.byteLength(assigned.yaml) });
      }

      // ---------- 在本地浏览器执行已保存的用例 ----------
      if (path === '/api/run' && req.method === 'POST') {
        if (running) return json(res, 409, { error: '已有一条用例正在执行，请等待完成后再运行' });
        const body = JSON.parse(await readBody(req)) as { file?: string; taskIndex?: number };
        const file = safeResolve(root, body.file ?? '');
        if (!file || !CASE_EXT.has(extname(file).toLowerCase())) return json(res, 400, { error: '用例路径无效' });
        if (!existsSync(file)) return json(res, 404, { error: '用例不存在' });
        const taskIndex = body.taskIndex ?? 0;
        if (!Number.isInteger(taskIndex) || taskIndex < 0) return json(res, 400, { error: '任务序号无效' });
        const content = await readFile(file, 'utf8');
        const doc = parseYaml(content) as Record<string, unknown>;
        const tasks = Array.isArray(doc?.tasks) ? doc.tasks : [];
        if (!tasks[taskIndex]) return json(res, 400, { error: '选择的任务不存在' });
        const meta = normalizeMeta(doc?.meta);
        const platform = normalizePlatform(meta.platform);
        if (platform !== 'Web' && platform !== 'H5') return json(res, 400, { error: '仅支持 Web/H5 用例' });
        const bundle = await loadOperatorConfigForTools();
        // 工作台按当前选中的任务执行。投影仅用于校验/执行，不改写原多任务文件。
        const runnableContent = stringifyYaml({ ...doc, tasks: [tasks[taskIndex]] }, { lineWidth: 0 });
        const validation = validateCaseYaml(runnableContent, {
          isNewCase: false,
          expectedPlatform: platform,
          startConfig: bundle.startConfig.ok ? bundle.startConfig.schema : null,
          startConfigError: bundle.startConfig.ok ? undefined : bundle.startConfig.reason,
          stepOptions: bundle.stepOptions.ok ? bundle.stepOptions.schema : null,
          stepOptionsError: bundle.stepOptions.ok ? undefined : bundle.stepOptions.reason,
        });
        if (!validation.valid) return json(res, 400, { error: '当前任务校验未通过', validation, validationErrors: validation.errors });
        const taskName = typeof (tasks[taskIndex] as { name?: unknown })?.name === 'string' ? String((tasks[taskIndex] as { name: string }).name) : `task-${taskIndex + 1}`;
        const runDir = safeResolve(root, join('artifacts', `${new Date().toISOString().replace(/[:.]/g, '-')}-${taskName.replace(/[<>:"/\\|?*]/g, '_')}`));
        if (!runDir) return json(res, 400, { error: '产物路径无效' });
        running = true;
        try {
          const result = await runWebCase({ caseYaml: runnableContent, artifactDir: runDir, allowedOrigins: [], taskIndex: 0, caseFileName: `${taskName}.yaml`, sourceCasePath: file, workspaceRoot: root });
          return json(res, 200, {
            ...result,
            artifactDir: relative(root, runDir).replace(/\\/g, '/'),
            report: result.report ? { ...result.report, relativePath: relative(root, result.report.path).replace(/\\/g, '/') } : undefined,
          });
        } finally {
          running = false;
        }
      }

      // ---------- 产物：报告与截图（按当前目录分组） ----------
      if (path === '/api/artifacts' && req.method === 'GET') {
        const dir = safeResolve(root, url.searchParams.get('dir') ?? '');
        if (!dir) return json(res, 400, { error: '目录越界' });
        if (!existsSync(dir)) return json(res, 200, { dir: '', reports: [], shots: [], dirs: [] });
        const entries = await readdir(dir, { withFileTypes: true });
        const allFiles = await walkFiles(root, dir);
        const caseId = url.searchParams.get('caseId') ?? '';
        const reports = (await Promise.all(allFiles
          .filter((file) => extname(file).toLowerCase() === '.html')
          .map(async (full) => {
            const stat = statSync(full);
            const manifest = readRunManifest(dirname(full));
            if (caseId && manifest.caseId !== caseId) return null;
            return {
              name: basename(full),
              file: relative(root, full).replace(/\\/g, '/'),
              modifiedAt: stat.mtime.toISOString(),
              size: stat.size,
              caseId: manifest.caseId,
              caseName: manifest.caseName,
              sourceCase: manifest.sourceCase,
              bound: Boolean(manifest.caseId && manifest.caseName),
              status: manifest.status,
              startedAt: manifest.startedAt,
              finishedAt: manifest.finishedAt,
              stepCount: manifest.stepCount,
              passedCount: manifest.passedCount,
            };
          })))
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
        const shots = entries
          .filter((entry) => entry.isFile() && IMG_EXT[extname(entry.name).toLowerCase()])
          .map((entry) => {
            const full = join(dir, entry.name);
            return { name: entry.name, file: relative(root, full).replace(/\\/g, '/'), modifiedAt: statSync(full).mtime.toISOString() };
          })
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        return json(res, 200, { dir: relative(root, dir).replace(/\\/g, '/'), reports, shots, dirs: [] });
      }

      // ---------- 原始文件（截图 / 报告） ----------
      if (path.startsWith('/api/raw')) {
        const file = safeResolve(root, url.searchParams.get('file') ?? '');
        if (!file) return json(res, 400, { error: '路径越界' });
        if (!existsSync(file)) return json(res, 404, { error: '文件不存在' });
        const ext = extname(file).toLowerCase();
        if (IMG_EXT[ext]) return text(res, 200, await readFile(file).then((b) => b.toString('base64')), 'application/octet-stream');
        if (ext === '.html') return text(res, 200, await readFile(file, 'utf8'), 'text/html; charset=utf-8');
        return text(res, 200, await readFile(file, 'utf8'));
      }

      // ---------- 通过查询参数返回图片二进制 ----------
      if (path === '/api/image') {
        const file = safeResolve(root, url.searchParams.get('file') ?? '');
        if (!file) return json(res, 400, { error: '路径越界' });
        if (!existsSync(file)) return json(res, 404, { error: '文件不存在' });
        const ext = extname(file).toLowerCase();
        const type = IMG_EXT[ext];
        if (!type) return json(res, 400, { error: '不是图片' });
        const data = await readFile(file);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        return res.end(data);
      }

      // ---------- 公开演示站：只读服务，不参与用例列表 ----------
      if (path === '/demo/' || path === '/demo/index.html') {
        const demo = resolve(HERE, '..', '..', 'web-ui', '.demo', 'site', 'index.html');
        if (existsSync(demo)) return text(res, 200, await readFile(demo, 'utf8'), 'text/html; charset=utf-8');
        return json(res, 404, { error: '未配置演示页面' });
      }

      // ---------- 静态前端 ----------
      if (webRoot && existsSync(webRoot)) {
        const target = path === '/' ? join(webRoot, 'index.html') : safeResolve(webRoot, path);
        if (target && existsSync(target) && statSync(target).isFile()) {
          const ext = extname(target).toLowerCase();
          const type =
            ext === '.html' ? 'text/html; charset=utf-8'
            : ext === '.js' ? 'text/javascript; charset=utf-8'
            : ext === '.css' ? 'text/css; charset=utf-8'
            : ext === '.svg' ? 'image/svg+xml'
            : 'application/octet-stream';
          return text(res, 200, await readFile(target, 'utf8').catch(() => ''), type);
        }
        // SPA 兜底
        const index = join(webRoot, 'index.html');
        if (existsSync(index)) return text(res, 200, await readFile(index, 'utf8'), 'text/html; charset=utf-8');
      }

      return json(res, 404, { error: '未知接口', path });
    } catch (error) {
      return json(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise<void>((done) => server.listen(options.port, '127.0.0.1', done));
  const address = server.address();
  return {
    port: address && typeof address === 'object' ? address.port : options.port,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

// 直接运行时启动（默认根目录为当前工作目录）
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const portArg = process.argv.find((arg) => arg.startsWith('--port='));
  const rootArg = process.argv.find((arg) => arg.startsWith('--root='));
  const webArg = process.argv.find((arg) => arg.startsWith('--web='));
  const port = portArg ? Number(portArg.split('=')[1]) : DEFAULT_PORT;
  const root = rootArg ? rootArg.split('=')[1] : defaultCasesRoot();
  const webRoot = webArg ? webArg.split('=')[1] : join(HERE, '..', 'web-ui', 'dist');
  const started = await startCaseServer({ port, root, webRoot: existsSync(webRoot) ? webRoot : undefined });
  console.log(`用例服务已启动：http://127.0.0.1:${started.port}`);
  console.log(`用例根目录：${resolve(root)}`);
  if (existsSync(webRoot)) console.log(`前端页面：http://127.0.0.1:${started.port}/`);
  else console.log('未找到前端构建产物，仅提供 /api 接口');
}
