import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 前端独立开发：/api 代理到本地用例服务（MCP 的 HTTP 侧车）。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5180,
    proxy: {
      '/api': 'http://127.0.0.1:5320',
    },
  },
  build: { outDir: 'dist' },
});
