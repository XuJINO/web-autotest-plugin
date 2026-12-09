import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { runWebCase } from '../runtime/executor.js';
import { CDP_ENDPOINT_ENV, resolveEndpoint } from '../runtime/cdp.js';
import {
  BROWSER_EXECUTABLE_ENV,
  findBrowserExecutable,
} from '../runtime/browser-launcher.js';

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
          .describe('截图输出目录；不传则不截图、不落盘，返回结果里也没有截图路径'),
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
        const result = await runWebCase({
          caseYaml: input.yaml,
          artifactDir: input.artifactDir,
          viewport:
            input.viewportWidth && input.viewportHeight
              ? { width: input.viewportWidth, height: input.viewportHeight }
              : undefined,
          userAgent: input.userAgent,
          allowedOrigins: input.allowedOrigins,
          autoLaunchBrowser: input.showBrowser,
        });
        return TEXT(result);
      } catch (error) {
        const err = error as Error & { code?: string };
        return TEXT({ status: 'error', code: err.code, error: err.message });
      }
    },
  );
}
