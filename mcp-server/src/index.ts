import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerWebCaseTools } from './tools/web-case.js';
import { registerBrowserTools } from './tools/browser.js';

export const SERVER_NAME = 'web-autotest-mcp';

export function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: '0.1.0' });
  registerWebCaseTools(server);
  registerBrowserTools(server);
  return server;
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout 是 MCP 协议通道，日志只能走 stderr
  console.error(`[${SERVER_NAME}] 已启动（stdio）`);
}

main().catch((error) => {
  console.error(`[${SERVER_NAME}] 启动失败：`, error);
  process.exit(1);
});
