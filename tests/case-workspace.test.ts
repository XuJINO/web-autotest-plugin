import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { basicOf, parseCase, serializeCase, toDrafts } from '../web-ui/src/lib/case-yaml.ts';
import { readFlow, runWebCase } from '../mcp-server/src/runtime/executor.ts';
import { startCaseServer } from '../mcp-server/src/server/case-server.ts';
import { caseIdentity, defaultArtifactDir, defaultCasesRoot, ensureLocalCaseId, writeRunManifest } from '../mcp-server/src/runtime/workspace.ts';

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

test('目录接口递归发现用例，排除配置/产物并关联历史报告', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'case-ui-api-'));
  await mkdir(join(root, 'nested', 'deep'), { recursive: true });
  await writeFile(join(root, 'nested', 'deep', 'case.yaml'), YAML, 'utf8');
  await writeFile(join(root, 'cordis.yaml'), 'plugins: []', 'utf8');
  await mkdir(join(root, 'artifacts', 'ignored'), { recursive: true });
  await writeFile(join(root, 'artifacts', 'ignored', 'copy.yaml'), YAML, 'utf8');
  const artifactDir = defaultArtifactDir(YAML, root);
  await writeRunManifest(artifactDir, { caseYaml: YAML, caseFile: join(root, 'nested', 'deep', 'case.yaml'), root, outcome: {
    status: 'passed', startedAt: '2026-12-17T01:00:00.000Z', finishedAt: '2026-12-17T01:00:01.000Z',
    steps: [{ status: 'passed' }, { status: 'passed' }],
  }, runId: 'run-1' });
  await writeFile(join(artifactDir, 'report.html'), '<title>完整展示</title>', 'utf8');
  const server = await startCaseServer({ port: 0, root });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.port}`;
  const list = await (await fetch(`${base}/api/cases`)).json();
  assert.equal(list.cases[0].name, '完整展示');
  assert.equal(list.cases[0].taskCount, 2);
  assert.equal(list.cases[0].stepCount, 3);
  assert.equal(list.cases[0].file, 'nested/deep/case.yaml');
  const artifacts = await (await fetch(`${base}/api/artifacts?dir=artifacts&caseId=${list.cases[0].id}`)).json();
  assert.equal(artifacts.reports.length, 1);
  assert.equal(artifacts.reports[0].sourceCase, 'nested/deep/case.yaml');
  assert.equal(artifacts.reports[0].bound, true);
  assert.equal(artifacts.reports[0].caseName, '完整展示');
  assert.equal(artifacts.reports[0].status, 'passed');
  assert.equal(artifacts.reports[0].passedCount, 2);
  assert.equal((await fetch(`${base}${'/api/raw?file='}${encodeURIComponent(artifacts.reports[0].file)}`)).status, 200);
  assert.deepEqual(artifacts.dirs, []);
  assert.equal((await fetch(`${base}/api/case?file=..%2Foutside.yaml`)).status, 400);
});

test('本地用例分配稳定 ID，编辑后报告仍绑定原用例', () => {
  const assigned = ensureLocalCaseId(YAML);
  assert.equal(assigned.changed, true);
  assert.equal(caseIdentity(assigned.yaml), assigned.caseId);
  assert.equal(caseIdentity(assigned.yaml.replace('完整展示', '重命名')), assigned.caseId);
  assert.equal(caseIdentity(assigned.yaml.replace('点击', '修改步骤')), assigned.caseId);
  assert.equal(ensureLocalCaseId(assigned.yaml).changed, false);
});

test('MCP 与工作台共用用例根目录，默认报告目录稳定', () => {
  const configured = defaultCasesRoot({ WEBUI_CASES_ROOT: 'D:/shared-cases' });
  assert.equal(defaultArtifactDir(YAML, configured, 'run-1'), join(configured, 'artifacts', `完整展示-${caseIdentity(YAML)}`, 'run-1'));
  assert.notEqual(defaultArtifactDir(YAML, configured, 'run-1'), defaultArtifactDir(YAML, configured, 'run-2'));
  const withId = YAML.replace('  - custom: keep', '  - custom: keep\n  - mainCaseId: 123');
  assert.equal(caseIdentity(withId), 'case-123');
  assert.equal(caseIdentity(withId.replace('点击', '修改')), 'case-123');
});
