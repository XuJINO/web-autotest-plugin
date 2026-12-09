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
        '把一份 Web/H5 用例 YAML 逐步在 dsh 内置浏览器（标准 CDP）里执行：navigate / click / aiTap / aiInput / aiAssert / aiExecuteScript / sleep，' +
        '逐步截图并返回每步的实际结果。执行前应先用 validate_web_yaml 通过校验。' +
        '本工具只操作浏览器，不写任何平台数据。',
      inputSchema: {
        yaml: z.string().describe('完整用例 YAML 文本'),
        artifactDir: z.string().optional().describe('截图输出目录；省略则不落盘'),
        viewportWidth: z.number().int().optional(),
        viewportHeight: z.number().int().optional(),
        userAgent: z.string().optional(),
        allowedOrigins: z.array(z.string()).optional().describe('允许访问的 origin 白名单；省略表示不限制'),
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
