import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { basicOf, parseCase, serializeCase, toDrafts } from '../web-ui/src/lib/case-yaml.ts';
import { readFlow } from '../mcp-server/src/runtime/executor.ts';
import { startCaseServer } from '../mcp-server/src/server/case-server.ts';

const YAML = `meta:\n  - name: 完整展示\n  - platform: Web\n  - aiModelName: local\n  - custom: keep\ngoal: 保留目标\nwebStarter:\n  entry_url: '{"url":"https://example.com/","keep":true}'\n  viewportWidth: 1280\ntasks:\n  - name: 主任务\n    description: 原字段\n    flow:\n      - aiTap: 点击\n        xpath: "#go"\n        _env: prod\n        caseAssertList:\n          - assertContext: 结果存在\n            xpath: ".result"\n            action:\n              verify: contains\n              key: text\n              value: 成功\n  - name: 第二任务\n    flow:\n      - aiInput: 文本\n        locate: "#input"\n`;

test('多任务与嵌套断言全部可读，保存后结构及未知字段不丢失', () => {
  const parsed = parseCase(YAML);
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].steps.length, 2);
  assert.equal(parsed.tasks[0].steps[1].kind, 'assert');
  assert.deepEqual(parsed.tasks[0].steps[1].params.action, { verify: 'contains', key: 'text', value: '成功' });
  const drafts = parsed.tasks.map((_, index) => toDrafts(parsed, index));
  drafts[0][0].value = '修改动作';
  drafts[0][1].value = '修改断言';
  const basic = { ...basicOf(parsed), name: '修改名称' };
  const next = parseYaml(serializeCase(parsed, drafts, basic)) as {
    meta: Record<string, unknown>[];
    webStarter: { entry_url: string; viewportWidth: number };
    tasks: Record<string, any>[];
  };
  assert.equal(next.meta.find((item) => item.name)?.name, '修改名称');
  assert.equal(next.meta.find((item) => item.custom)?.custom, 'keep');
  assert.equal(next.webStarter.viewportWidth, 1280);
  assert.equal(JSON.parse(next.webStarter.entry_url).keep, true);
  assert.equal(next.tasks[0].description, '原字段');
  assert.equal(next.tasks[0].flow.length, 1);
  assert.equal(next.tasks[0].flow[0].aiTap, '修改动作');
  assert.equal(next.tasks[0].flow[0]._env, 'prod');
  assert.equal(next.tasks[0].flow[0].caseAssertList[0].assertContext, '修改断言', JSON.stringify({ nestedDraft: drafts[0][1], saved: next.tasks[0].flow }, null, 2));
  assert.equal(next.tasks[1].flow[0].aiInput, '文本');
});

test('平铺断言仍平铺；编辑对象参数与删除参数不会回带旧值', () => {
  const yaml = YAML.replace(/        caseAssertList:[\s\S]*?(?=  - name: 第二任务)/, '      - aiAssert: 独立断言\n        xpath: ".result"\n');
  const parsed = parseCase(yaml);
  const drafts = parsed.tasks.map((_, index) => toDrafts(parsed, index));
  assert.equal(parsed.tasks[0].steps.length, 2);
  drafts[0][0].params = { options: { retries: 2, flags: ['a', 'b'] } };
  const next = parseYaml(serializeCase(parsed, drafts, basicOf(parsed)));
  assert.deepEqual(next.tasks[0].flow[0].options, { retries: 2, flags: ['a', 'b'] });
  assert.equal(next.tasks[0].flow[0].xpath, undefined);
  assert.equal(next.tasks[0].flow[1].aiAssert, '独立断言');
});

test('切换任务后保存不误写第一段任务名，对象主值保留', () => {
  const objectYaml = YAML.replace('      - aiTap: 点击\n        xpath: "#go"', '      - aiTap:\n          xpath: "#kept"');
  const parsed = parseCase(objectYaml);
  const drafts = parsed.tasks.map((_, index) => toDrafts(parsed, index));
  assert.equal(drafts[0][0].value, '');
  const basic = { ...basicOf(parsed), taskName: parsed.tasks[1].name };
  const next = parseYaml(serializeCase(parsed, drafts, basic));
  assert.equal(next.tasks[0].name, '主任务');
  assert.deepEqual(next.tasks[0].flow[0].aiTap, { xpath: '#kept' });
});

test('执行器按任务读取并展开嵌套断言', () => {
  assert.equal(readFlow(YAML, 0).steps.length, 2);
  assert.equal(readFlow(YAML, 0).steps[1].value, '结果存在');
  assert.equal(readFlow(YAML, 1).steps.length, 1);
  assert.equal(readFlow(YAML, 1).steps[0].keyword, 'aiInput');
});

test('目录接口展示用例摘要并支持子目录，拒绝越界读取', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'case-ui-api-'));
  await writeFile(join(root, 'case.yaml'), YAML, 'utf8');
  const server = await startCaseServer({ port: 0, root });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.port}`;
  const list = await (await fetch(`${base}/api/cases`)).json();
  assert.equal(list.cases[0].name, '完整展示');
  assert.equal(list.cases[0].taskCount, 2);
  assert.equal(list.cases[0].stepCount, 3);
  const artifacts = await (await fetch(`${base}/api/artifacts?dir=artifacts`)).json();
  assert.deepEqual(artifacts, { dir: '', reports: [], shots: [], dirs: [] });
  assert.equal((await fetch(`${base}/api/case?file=..%2Foutside.yaml`)).status, 400);
});
