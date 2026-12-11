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
import { dirname, join, relative, resolve, isAbsolute, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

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

export async function startCaseServer(options: Options): Promise<{ close: () => Promise<void>; port: number }> {
  const root = resolve(options.root);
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
        const entries = await readdir(dir, { withFileTypes: true });
        const cases = entries
          .filter((entry) => entry.isFile() && CASE_EXT.has(extname(entry.name).toLowerCase()))
          .map((entry) => {
            const full = join(dir, entry.name);
            const stat = statSync(full);
            return {
              name: entry.name.replace(/\.ya?ml$/i, ''),
              file: relative(root, full).replace(/\\/g, '/'),
              size: stat.size,
              modifiedAt: stat.mtime.toISOString(),
            };
          })
          .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));

        // 顺带列出子目录，便于切换到产物目录
        const dirs = entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => relative(root, join(dir, entry.name)).replace(/\\/g, '/'));
        return json(res, 200, { dir: relative(root, dir).replace(/\\/g, '/') || '', cases, dirs });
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
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, body.content, 'utf8');
        return json(res, 200, { ok: true, file: relative(root, file).replace(/\\/g, '/'), size: Buffer.byteLength(body.content) });
      }

      // ---------- 产物：报告与截图 ----------
      if (path === '/api/artifacts' && req.method === 'GET') {
        const dir = safeResolve(root, url.searchParams.get('dir') ?? '');
        if (!dir) return json(res, 400, { error: '目录越界' });
        if (!existsSync(dir)) return json(res, 200, { reports: [], shots: [] });
        const entries = await readdir(dir, { withFileTypes: true });
        const reports = entries
          .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.html'))
          .map((entry) => {
            const stat = statSync(join(dir, entry.name));
            return { name: entry.name, file: relative(root, join(dir, entry.name)).replace(/\\/g, '/'), modifiedAt: stat.mtime.toISOString() };
          })
          .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
        const shots = entries
          .filter((entry) => entry.isFile() && IMG_EXT[extname(entry.name).toLowerCase()])
          .map((entry) => relative(root, join(dir, entry.name)).replace(/\\/g, '/'))
          .sort();
        return json(res, 200, { reports, shots });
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
  return {
    port: options.port,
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
  const root = rootArg ? rootArg.split('=')[1] : process.cwd();
  const webRoot = webArg ? webArg.split('=')[1] : join(HERE, '..', 'web-ui', 'dist');
  const started = await startCaseServer({ port, root, webRoot: existsSync(webRoot) ? webRoot : undefined });
  console.log(`用例服务已启动：http://127.0.0.1:${started.port}`);
  console.log(`用例根目录：${resolve(root)}`);
  if (existsSync(webRoot)) console.log(`前端页面：http://127.0.0.1:${started.port}/`);
  else console.log('未找到前端构建产物，仅提供 /api 接口');
}
