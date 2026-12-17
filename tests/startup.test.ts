import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse as parseYaml } from 'yaml';
import { resolveStartupConfig } from '../mcp-server/src/runtime/startup.ts';
import { basicOf, parseCase, serializeCase, toDrafts } from '../web-ui/src/lib/case-yaml.ts';
import { startupOf } from '../web-ui/src/components/StartupConfigEditor.tsx';
import { validateCaseYaml } from '../mcp-server/src/lib/case_yaml_validation.ts';

const YAML = `meta:\n  - name: 启动配置\n  - platform: Web\n  - aiModelName: local\nwebStarter:\n  entry_url: '{"url":"http://localhost:8000/path"}'\n  cookie: session=abc; theme=light\n  param_25:\n    headers:\n      X-Test-Tag: smoke\n  userAgent: TestAgent/1.0\n  viewportWidth: 1024\n  viewportHeight: 768\n  location: SHANGHAI\ntasks:\n  - name: 配置验证\n    flow:\n      - aiWaitFor: body\n        timeout: 1000\n`;

test('Cookie、Headers、UA、视口和位置解析为实际浏览器配置', () => {
  const starter = parseYaml(YAML).webStarter;
  const config = resolveStartupConfig(starter, 'http://localhost:8000/path');
  assert.deepEqual(config.cookies.map((cookie) => [cookie.name, cookie.value, cookie.url]), [['session', 'abc', 'http://localhost:8000'], ['theme', 'light', 'http://localhost:8000']]);
  assert.deepEqual(config.headers, { 'X-Test-Tag': 'smoke' });
  assert.equal(config.userAgent, 'TestAgent/1.0');
  assert.deepEqual(config.viewport, { width: 1024, height: 768 });
  assert.equal(config.geolocation?.latitude, 31.2304);
  assert.equal(config.timezoneId, 'Asia/Shanghai');
});

test('Cookie 支持对象数组、域限制与安全属性，拒绝不匹配 domain', () => {
  const config = resolveStartupConfig({ param_37: JSON.stringify([{ name: 'token', value: 'abc', domain: '.example.com', path: '/', httpOnly: true, sameSite: 'None' }]) }, 'https://www.example.com/');
  assert.deepEqual(config.cookies, [{ name: 'token', value: 'abc', domain: '.example.com', path: '/', httpOnly: true, sameSite: 'None', secure: true }]);
  assert.throws(() => resolveStartupConfig({ cookie: [{ name: 'bad', value: 'x', domain: 'other.com' }] }, 'https://www.example.com/'), /domain=other.com/);
  assert.throws(() => resolveStartupConfig({ headers: { Cookie: 'x=1' } }, 'https://www.example.com/'), /Cookie 启动项/);
});

test('启动配置可编辑保存为平台参数且原结构不丢', () => {
  const parsed = parseCase(YAML);
  const basic = { ...basicOf(parsed), startup: startupOf(parsed) };
  assert.deepEqual(basic.startup!.headers, [{ key: 'X-Test-Tag', value: 'smoke' }]);
  basic.startup!.cookie = 'session=new';
  basic.startup!.headers.push({ key: 'X-Env', value: 'local' });
  basic.startup!.viewportWidth = 1366;
  const output = serializeCase(parsed, [toDrafts(parsed)], basic);
  const saved = parseYaml(output);
  assert.equal(JSON.parse(saved.webStarter.param_37).cookie, 'session=new', output);
  assert.equal(JSON.parse(saved.webStarter.param_25).headers['X-Test-Tag'], 'smoke', output);
  assert.equal(JSON.parse(saved.webStarter.param_25).headers['X-Env'], 'local');
  assert.deepEqual(startupOf({ starter: saved.webStarter }).headers, [{ key: 'X-Test-Tag', value: 'smoke' }, { key: 'X-Env', value: 'local' }]);
  assert.equal(startupOf({ starter: saved.webStarter }).cookie, 'session=new');
  assert.equal(saved.webStarter.viewportWidth, 1366);
  assert.equal(saved.webStarter.userAgent, 'TestAgent/1.0');
  const validation = validateCaseYaml(YAML, { expectedPlatform: 'Web' });
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
});
