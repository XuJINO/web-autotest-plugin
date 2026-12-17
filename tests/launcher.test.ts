import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { launchVisibleBrowser, findBrowserExecutable, formatBrowserExit } from '../mcp-server/src/runtime/browser-launcher.ts';

/** 真实浏览器生命周期验证，找不到浏览器时明确跳过。 */
test('启动失败诊断包含退出码与浏览器 stderr', () => {
  const message = formatBrowserExit(1, null, 'DevTools remote debugging requires a non-default data directory');
  assert.match(message, /退出码：1/);
  assert.match(message, /non-default data directory/);
});

test('无界面浏览器能启动、连接并清理临时 profile', async (t) => {
  if (!findBrowserExecutable()) return t.skip('未找到 Chrome/Edge');
  const browser = await launchVisibleBrowser({ ...process.env, WEBUI_BROWSER_HEADLESS: '1' });
  try {
    assert.equal(browser.headless, true);
    const info = await (await fetch(`${browser.endpoint}/json/version`)).json() as { Browser?: string };
    assert.ok(info.Browser);
    assert.ok(existsSync(browser.userDataDir));
  } finally { await browser.close(); }
  assert.equal(existsSync(browser.userDataDir), false);
});

test('可见浏览器能启动并保持调试端点可用', async (t) => {
  if (!findBrowserExecutable()) return t.skip('未找到 Chrome/Edge');
  const browser = await launchVisibleBrowser({ ...process.env, WEBUI_BROWSER_HEADLESS: '0' });
  try {
    assert.equal(browser.headless, false);
    const info = await (await fetch(`${browser.endpoint}/json/version`)).json() as { Browser?: string };
    assert.ok(info.Browser);
  } finally { await browser.close(); }
});
