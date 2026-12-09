import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { runWebCase } from '../runtime/executor.js';
import { CDP_ENDPOINT_ENV, resolveEndpoint } from '../runtime/cdp.js';

const TEXT = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

export function registerBrowserTools(server: McpServer): void {
  server.registerTool(
    'check_browser_endpoint',
    {
      title: '检查 dsh 浏览器调试端点',
      description:
        '检查能否连上 dsh 内置浏览器（标准 CDP）。返回是否可用、浏览器版本与已打开的标签页。执行用例前先调用它确认环境。',
      inputSchema: {},
    },
    async () => {
      try {
        const endpoint = resolveEndpoint();
        const base = endpoint.replace(/\/+$/, '').replace(/^ws.*/, '');
        const versionUrl = /^https?:/i.test(endpoint) ? `${base}/json/version` : null;
        if (!versionUrl) {
          return TEXT({ ok: true, endpoint, note: '已配置 ws 端点，未做连通性探测' });
        }
        const response = await fetch(versionUrl);
        if (!response.ok) return TEXT({ ok: false, endpoint, error: `HTTP ${response.status}` });
        const info = (await response.json()) as Record<string, unknown>;
        return TEXT({ ok: true, endpoint, browser: info.Browser, protocolVersion: info['Protocol-Version'] });
      } catch (error) {
        const err = error as Error & { code?: string };
        return TEXT({ ok: false, code: err.code, error: err.message, hint: `请设置 ${CDP_ENDPOINT_ENV}` });
      }
    },
  );

  server.registerTool(
    'run_web_case',
    {
      title: '在 dsh 内置浏览器中执行 Web/H5 用例',
      description:
        '把一份 Web/H5 用例 YAML 逐步在标准 CDP 浏览器（dsh 内置浏览器，或任何开了调试端口的 Chrome）里执行：' +
        'navigate / click / aiTap / aiInput / aiAssert / aiWaitFor / aiExecuteScript / aiScroll / aiQuery / sleep，' +
        '逐步截图并返回每步的实际结果。执行前应先用 validate_web_yaml 通过校验。' +
        '首个失败步骤后立即停止，不再执行后续步骤。' +
        'navigate 只能停留在入口地址所在 origin，跨域跳转一律拒绝。' +
        'aiAssert 支持 min:N（元素数量）、text:xxx（正文包含）和默认的元素存在性三种判定；' +
        'aiExecuteScript 按表达式求值，顶层不能写 return，多语句请包成 IIFE。' +
        '本工具只操作浏览器，不写任何平台数据。',
      inputSchema: {
        yaml: z.string().describe('完整用例 YAML 文本'),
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
        });
        return TEXT(result);
      } catch (error) {
        const err = error as Error & { code?: string };
        return TEXT({ status: 'error', code: err.code, error: err.message });
      }
    },
  );
}
