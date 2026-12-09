import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { launchVisibleBrowser, findBrowserExecutable } from '../mcp-server/src/runtime/browser-launcher.ts';

/**
 * 拉真实浏览器验证「开得起来、连得上、关得干净」。
 * 找不到浏览器时跳过（不假通过）；测试里强制无界面，避免弹窗打扰。
 */
test('能拉起本机浏览器，关闭后不留下进程与临时 profile', async (t) => {
  const executable = findBrowserExecutable();
  if (!executable) {
    t.skip('未找到 Chrome/Edge，跳过浏览器启动测试');
    return;
  }

  const browser = await launchVisibleBrowser({ ...process.env, WEBUI_BROWSER_HEADLESS: '1' });
  try {
    assert.equal(browser.headless, true, '测试里应强制无界面');
    const info = (await (await fetch(`${browser.endpoint}/json/version`)).json()) as { Browser?: string };
    assert.ok(info.Browser, '调试端口应返回浏览器版本');
    assert.ok(existsSync(browser.userDataDir), '临时 profile 应存在');
  } finally {
    await browser.close();
  }
  assert.equal(existsSync(browser.userDataDir), false, `临时 profile 没被删掉：${browser.userDataDir}`);
});
