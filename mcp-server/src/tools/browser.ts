import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { runWebCase } from '../runtime/executor.js';
import { CDP_ENDPOINT_ENV, resolveEndpoint } from '../runtime/cdp.js';
import { reportFileUrl } from '../runtime/html-report.js';
import {
  BROWSER_EXECUTABLE_ENV,
  findBrowserExecutable,
} from '../runtime/browser-launcher.js';
import { defaultArtifactDir, defaultCasesRoot, ensureLocalCaseId } from '../runtime/workspace.js';

const TEXT = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

export function registerBrowserTools(server: McpServer): void {
  server.registerTool(
    'check_browser_endpoint',
    {
      title: '检查执行用例用的浏览器',
      description:
        '报告执行用例时会用哪个浏览器：已配置 WEBUI_CDP_ENDPOINT 就复用它并探测连通性；' +
        '没配置则报告能自动拉起的本机 Chrome/Edge。执行 run_web_case 前先调用它确认环境。',
      inputSchema: {},
    },
    async () => {
      let endpoint: string;
      try {
        endpoint = resolveEndpoint();
      } catch {
        const executable = findBrowserExecutable();
        if (executable) {
          return TEXT({
            ok: true,
            mode: 'auto-launch',
            executable,
            note: `未配置 ${CDP_ENDPOINT_ENV}；执行用例时会自动打开这个浏览器窗口，用户能看到执行过程。`,
          });
        }
        return TEXT({
          ok: false,
          code: 'browser_not_found',
          error: '既没有配置调试端点，也没有找到本机 Chrome/Edge。',
          hint: `设置 ${BROWSER_EXECUTABLE_ENV} 指向 Chrome/Edge 可执行文件，或配置 ${CDP_ENDPOINT_ENV}。`,
        });
      }

      const base = endpoint.replace(/\/+$/, '').replace(/^ws.*/, '');
      const versionUrl = /^https?:/i.test(endpoint) ? `${base}/json/version` : null;
      if (!versionUrl) {
        return TEXT({ ok: true, mode: 'attached', endpoint, note: '已配置 ws 端点，未做连通性探测' });
      }
      try {
        const response = await fetch(versionUrl);
        if (!response.ok) return TEXT({ ok: false, mode: 'attached', endpoint, error: `HTTP ${response.status}` });
        const info = (await response.json()) as Record<string, unknown>;
        return TEXT({
          ok: true,
          mode: 'attached',
          endpoint,
          browser: info.Browser,
          protocolVersion: info['Protocol-Version'],
        });
      } catch (error) {
        const err = error as Error & { code?: string };
        return TEXT({
          ok: false,
          mode: 'attached',
          code: err.code,
          error: err.message,
          hint: `检查 ${CDP_ENDPOINT_ENV} 是否可访问，或去掉它改用自动拉起的浏览器。`,
        });
      }
    },
  );

  server.registerTool(
    'run_web_case',
    {
      title: '执行 Web/H5 用例并显示过程',
      description:
        '把一份 Web/H5 用例 YAML 逐步在浏览器里执行：navigate / click / aiTap / aiInput / aiAssert / ' +
        'aiWaitFor / aiExecuteScript / aiScroll / aiQuery / sleep，逐步截图并返回每步的实际结果。' +
        '默认会打开一个可见的浏览器窗口，用户能看着用例跑；把 showBrowser 设为 false 则不显示窗口。' +
        '执行前应先用 validate_web_yaml 通过校验。' +
        '首个失败步骤后立即停止，不再执行后续步骤。' +
        'navigate 只能停留在入口地址所在 origin，跨域跳转一律拒绝。' +
        'aiAssert 支持 min:N（元素数量）、text:xxx（正文包含）和默认的元素存在性三种判定；' +
        'aiExecuteScript 按表达式求值，顶层不能写 return，多语句请包成 IIFE。' +
        '本工具只操作浏览器，不写任何平台数据。',
      inputSchema: {
        yaml: z.string().describe('完整用例 YAML 文本'),
        showBrowser: z
          .boolean()
          .default(true)
          .describe('是否打开可见浏览器窗口（默认 true；设 false 则无界面执行）'),
        artifactDir: z
          .string()
          .optional()
          .describe(
            '输出目录：截图、HTML 报告和用例副本都会写到这里。不传则默认写入 WEBUI_CASES_ROOT/artifacts/' +
              '（未配置时为仓库 cases/artifacts），可用相同目录启动工作台直接回看。',
          ),
        viewportWidth: z.number().int().optional(),
        viewportHeight: z.number().int().optional(),
        userAgent: z.string().optional(),
        allowedOrigins: z
          .array(z.string())
          .optional()
          .describe('入口地址的 origin 白名单；只校验用例入口，不能放行 navigate 的跨域跳转'),
      },
    },
    async (input) => {
      try {
        const normalized = ensureLocalCaseId(input.yaml);
        const runId = randomUUID();
        const artifactDir = input.artifactDir ?? defaultArtifactDir(normalized.yaml, defaultCasesRoot(), runId);
        const result = await runWebCase({
          runId,
          caseYaml: normalized.yaml,
          artifactDir,
          viewport:
            input.viewportWidth && input.viewportHeight
              ? { width: input.viewportWidth, height: input.viewportHeight }
              : undefined,
          userAgent: input.userAgent,
          allowedOrigins: input.allowedOrigins,
          autoLaunchBrowser: input.showBrowser,
          workspaceRoot: defaultCasesRoot(),
        });

        // 结果里显式给出报告与用例路径：MCP 返回的是文本，用户需要一个能点开的位置。
        const summary: Record<string, unknown> = {
          status: result.status,
          caseName: result.caseName,
          platform: result.platform,
          url: result.url,
          stepCount: result.steps.length,
          passed: result.steps.filter((step) => step.status === 'passed').length,
          failed: result.steps.filter((step) => step.status !== 'passed').length,
          reportPath: result.report?.path,
          reportUrl: result.report?.fileUrl,
          caseFilePath: result.caseFilePath,
          artifactDir: result.artifactDir,
          browser: result.browser,
          steps: result.steps,
          error: result.error,
        };
        if (result.report) {
          summary.note = `执行报告已生成，直接用浏览器打开：${result.report.path}`;
        }
        return TEXT(summary);
      } catch (error) {
        const err = error as Error & { code?: string };
        return TEXT({ status: 'error', code: err.code, error: err.message });
      }
    },
  );

  // 进程结束后仍能找回结果：列出并打开已生成的报告 / 用例文件。
  server.registerTool(
    'list_run_artifacts',
    {
      title: '列出已生成的执行报告与用例',
      description:
        '扫描一个输出目录，列出历次执行生成的 HTML 报告、用例 YAML 和截图数量，按时间倒序。' +
        '用于在会话结束、进程退出后找回上次跑过什么、结果在哪。',
      inputSchema: {
        artifactDir: z.string().describe('run_web_case 用过的输出目录'),
      },
    },
    async ({ artifactDir }) => {
      const dir = resolve(artifactDir);
      if (!existsSync(dir)) {
        return TEXT({ ok: false, error: `目录不存在：${dir}` });
      }
      const entries = await readdir(dir, { withFileTypes: true });
      const reports = entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.html'))
        .map((entry) => {
          const full = join(dir, entry.name);
          const stat = statSync(full);
          return { name: entry.name, path: full, fileUrl: reportFileUrl(full), modifiedAt: stat.mtime.toISOString(), size: stat.size };
        })
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      const cases = entries
        .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
        .map((entry) => join(dir, entry.name));
      const shots = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.png')).length;
      return TEXT({
        ok: true,
        artifactDir: dir,
        reportCount: reports.length,
        reports,
        caseFiles: cases,
        screenshotCount: shots,
      });
    },
  );

  server.registerTool(
    'show_last_report',
    {
      title: '查看最近一次执行报告',
      description:
        '读取输出目录里最新的 HTML 报告并返回其路径与可打开链接，同时给出概览（通过/失败步数）。' +
        '用于「刚才那次测试结果在哪」这类追问。',
      inputSchema: {
        artifactDir: z.string().describe('run_web_case 用过的输出目录'),
      },
    },
    async ({ artifactDir }) => {
      const dir = resolve(artifactDir);
      if (!existsSync(dir)) return TEXT({ ok: false, error: `目录不存在：${dir}` });
      const entries = await readdir(dir, { withFileTypes: true });
      const latest = entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.html'))
        .map((entry) => ({ name: entry.name, path: join(dir, entry.name), mtime: statSync(join(dir, entry.name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)[0];
      if (!latest) return TEXT({ ok: false, error: '该目录下还没有 HTML 报告' });
      const html = readFileSync(latest.path, 'utf8');
      const passed = (html.match(/class="badge ok"/g) ?? []).length;
      const failed = (html.match(/class="badge (bad|err)"/g) ?? []).length;
      return TEXT({
        ok: true,
        reportPath: latest.path,
        reportUrl: reportFileUrl(latest.path),
        stepPassed: passed,
        stepFailed: failed,
        modifiedAt: new Date(latest.mtime).toISOString(),
        hint: '直接双击该 HTML 或用浏览器打开 reportUrl 即可看到逐步截图与断言结果。',
      });
    },
  );
}
