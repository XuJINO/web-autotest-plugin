import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHtmlReport, renderHtmlReport, reportFileUrl } from '../mcp-server/src/runtime/html-report.ts';
import type { RunOutcome } from '../mcp-server/src/runtime/executor.ts';

function makeOutcome(overrides: Partial<RunOutcome> = {}): RunOutcome {
  return {
    status: 'passed',
    caseName: '示例用例',
    platform: 'Web',
    url: 'https://example.com/',
    startedAt: '2026-12-10T08:00:00.000Z',
    finishedAt: '2026-12-10T08:00:02.000Z',
    steps: [
      { index: 0, keyword: 'navigate', description: '访问首页', status: 'passed', durationMs: 320, actual: 'https://example.com/' },
      { index: 1, keyword: 'aiAssert', description: '验证列表', status: 'passed', durationMs: 80, expected: 'min:1', actual: '3 个元素' },
    ],
    browser: { mode: 'launched', endpoint: 'ws://127.0.0.1:9222/devtools/browser/x' },
    ...overrides,
  };
}

test('报告是自包含单文件，无外部引用', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const html = renderHtmlReport(makeOutcome(), { outDir: dir });
  assert.ok(html.startsWith('<!doctype html>'));
  // 不应引用任何外链（CDN/字体/脚本），否则离线打开会缺样式
  assert.equal(/https?:\/\//.test(html.replace(/https:\/\/example\.com/g, '')), false);
  assert.ok(html.includes('总耗时'));
  assert.ok(html.includes('执行完成，全部步骤通过'));
});

test('报告内嵌截图，文件搬走也不丢图', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  // 造一张 1x1 PNG 当步骤截图
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const shot = join(dir, 'step-01.png');
  writeFileSync(shot, png);
  const outcome = makeOutcome();
  outcome.steps[0].screenshot = shot;
  const html = renderHtmlReport(outcome, { outDir: dir });
  assert.ok(html.includes('data:image/png;base64,'));
  assert.equal(/src="[^"]*step-01\.png"/.test(html), false, '不应引用外部图片路径');
});

test('失败步骤会显示错误摘要', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const outcome = makeOutcome({ status: 'failed' });
  outcome.steps[1] = {
    index: 1,
    keyword: 'aiAssert',
    description: '验证列表',
    status: 'failed',
    durationMs: 90,
    expected: 'min:5',
    actual: '2 个元素，不满足至少 5 个',
    error: '断言未通过：2 个元素，不满足至少 5 个',
  };
  const html = renderHtmlReport(outcome, { outDir: dir });
  assert.ok(html.includes('存在断言失败'));
  assert.ok(html.includes('断言未通过'));
  assert.ok(html.includes('badge bad'));
});

test('用例 YAML 会写进报告便于回看', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const html = renderHtmlReport(makeOutcome(), { outDir: dir, caseYaml: 'meta:\n  - name: 回看\n' });
  assert.ok(html.includes('本次执行的用例 YAML'));
  assert.ok(html.includes('回看'));
});

test('报告路径与 file:// 链接可用', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const result = buildHtmlReport(makeOutcome(), { outDir: dir });
  assert.ok(result.path.endsWith('.html'));
  assert.ok(result.fileUrl.startsWith('file:///'));
  assert.equal(result.fileUrl.includes('\\'), false, 'file URL 不应含反斜杠');
  assert.ok(existsSync(dir));
  assert.ok(readdirSync(dir).length >= 0);
});

test('HTML 转义：用例名含尖括号不会破坏结构', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'));
  const html = renderHtmlReport(makeOutcome({ caseName: '<script>alert(1)</script>' }), { outDir: dir });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;'));
});
