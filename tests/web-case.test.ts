import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emitWebYaml, precheckWebYaml, normalizeWebPlatform } from '../mcp-server/src/lib/yaml_emit.ts';
import { validateCaseYaml } from '../mcp-server/src/lib/case_yaml_validation.ts';
import { loadOperatorConfigForTools } from '../mcp-server/src/runtime/operator-config.ts';
import { resolveStepKeywords } from '../mcp-server/src/lib/step_options.ts';
import { getYamlContract } from '../mcp-server/src/lib/yaml_contract_registry.ts';

const bundle = await loadOperatorConfigForTools();

test('随包快照可离线加载启动参数与步骤关键字', () => {
  assert.equal(bundle.source, 'fixture');
  assert.equal(bundle.startConfig.ok, true);
  assert.equal(bundle.stepOptions.ok, true);
  if (!bundle.stepOptions.ok) return;
  const keywords = resolveStepKeywords(bundle.stepOptions.schema, 'web');
  assert.ok(keywords.length >= 15, `Web 关键字应不少于 15 个，实际 ${keywords.length}`);
  assert.ok(keywords.some((item) => item.keyword === 'aiTap'));
  assert.ok(keywords.some((item) => item.keyword === 'aiAssert'));
});

test('生成的 Web 用例不含 owner，保留 aiModelName', () => {
  const { yaml } = emitWebYaml({
    caseName: '搜索用例',
    aiModelName: 'qwen3-vl-plus',
    platform: 'Web',
    url: 'https://example.com/search',
    steps: [{ keyword: 'aiTap', value: '搜索按钮', params: { selector: '#go' } }],
  });
  assert.equal(/owner/.test(yaml), false, '不应出现 owner');
  assert.equal(/aiModelName/.test(yaml), true, '应保留 aiModelName');
  assert.match(yaml, /entry_url/);
});

test('selector 被翻译成平台参数 xpath', () => {
  const { yaml } = emitWebYaml({
    caseName: '定位用例',
    aiModelName: 'm',
    url: 'https://example.com',
    steps: [{ keyword: 'aiTap', value: '按钮', params: { selector: '#go' } }],
  });
  assert.match(yaml, /xpath: "#go"|xpath: '#go'/);
  assert.equal(/selector:/.test(yaml), false);
});

test('生成的用例能通过三层校验', () => {
  const { yaml } = emitWebYaml({
    caseName: '校验用例',
    aiModelName: 'qwen3-vl-plus',
    platform: 'Web',
    url: 'https://example.com/search',
    steps: [
      { keyword: 'aiInput', value: '上海', params: { locate: '#city' } },
      { keyword: 'aiTap', value: '搜索', params: { selector: '#search' } },
      { keyword: 'aiAssert', value: '结果至少一条', params: { selector: '.card', expected: 'min:1' } },
    ],
  });
  const result = validateCaseYaml(yaml, { isNewCase: true, expectedPlatform: 'Web' });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.deepEqual(result.errors, []);
});

test('缺 entry_url 的 Web 用例被拒绝', () => {
  const yaml = `meta:\n  - platform: Web\n  - aiModelName: m\ntasks:\n  - name: bad\n    flow:\n      - aiTap: x\n`;
  const result = validateCaseYaml(yaml, { isNewCase: true, expectedPlatform: 'Web' });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((item) => item.code === 'WEB_URL_REQUIRED'), JSON.stringify(result.errors.map((e) => e.code)));
});

test('非法的步骤参数被拒绝（不静默放过）', () => {
  const yaml = `meta:\n  - platform: Web\n  - aiModelName: m\nwebStarter:\n  entry_url: '{"url":"https://example.com"}'\ntasks:\n  - name: bad\n    flow:\n      - aiTap: x\n        selector: "#go"\n`;
  // 必须把 stepOptions 传进去才会按平台参数表校验；不传只做 Web 登记规则检查。
  const result = validateCaseYaml(yaml, {
    isNewCase: true,
    expectedPlatform: 'Web',
    stepOptions: bundle.stepOptions.ok ? bundle.stepOptions.schema : null,
  });
  assert.equal(result.valid, false);
  assert.ok(
    result.errors.some((item) => item.code === 'STEP_PARAM_UNSUPPORTED'),
    JSON.stringify(result.errors.map((item) => item.code)),
  );
});

test('H5 与 Web 各有契约且都能取到', () => {
  const web = getYamlContract(null, 'Web');
  const h5 = getYamlContract(null, 'H5');
  assert.equal(web?.id, 'web-v1');
  assert.equal(h5?.id, 'h5-v1');
  assert.equal(h5?.entry, 'web-url');
});

test('normalizeWebPlatform 归一', () => {
  assert.equal(normalizeWebPlatform('h5'), 'H5');
  assert.equal(normalizeWebPlatform('WEB'), 'Web');
  assert.equal(normalizeWebPlatform(undefined), 'Web');
});

test('预检能发现结构性问题', () => {
  const problems = precheckWebYaml('meta:\n  - platform: Web\n');
  const codes = problems.map((item) => item.code);
  assert.ok(codes.includes('AI_MODEL_NAME_MISSING'));
  assert.ok(codes.includes('STARTER_MISSING'));
  assert.ok(codes.includes('TASKS_MISSING'));
});

test('入口地址字段不依赖快照内容，始终可写', () => {
  // 快照可能不含入口键（随包快照已中性化），但浏览器入口是契约必需项，
  // 必须始终被视为合法启动参数，否则生成的用例会被自己判为 STARTER_KEY_UNSUPPORTED。
  const { yaml } = emitWebYaml({
    caseName: '入口校验',
    aiModelName: 'm',
    url: 'https://example.com/',
    steps: [{ keyword: 'aiTap', value: '按钮', params: { selector: '#go' } }],
  });
  const result = validateCaseYaml(yaml, {
    isNewCase: true,
    expectedPlatform: 'Web',
    startConfig: bundle.startConfig.ok ? bundle.startConfig.schema : null,
    stepOptions: bundle.stepOptions.ok ? bundle.stepOptions.schema : null,
  });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
});
