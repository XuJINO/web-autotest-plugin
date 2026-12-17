import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitWebYaml } from '../mcp-server/src/lib/yaml_emit.ts';
import { runWebCase } from '../mcp-server/src/runtime/executor.ts';

/**
 * 用一个本地静态页 + 真实 Chrome 验证执行器全链路。
 * 找不到 Chrome 时跳过（不假通过）。
 */
function findChrome() {
  const candidates = [
    `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  ].filter(Boolean);
  return candidates.find((path) => existsSync(path)) ?? null;
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>测试页</title></head>
<body>
  <input id="city" />
  <input id="keyword" />
  <button id="go" onclick="document.getElementById('result').innerText='已搜索';document.getElementById('list').innerHTML='<li class=card>酒店A</li><li class=card>酒店B</li>'">搜索</button>
  <div id="result"></div>
  <div id="startup"></div>
  <script>document.getElementById('startup').innerText = [document.cookie, navigator.userAgent, innerWidth, innerHeight].join('|');</script>
  <ul id="list"></ul>
</body></html>`;

test('执行器能在真实浏览器里跑完 Web 用例并逐步截图', async (t) => {
  const chrome = findChrome();
  if (!chrome) {
    t.skip('未找到 Chrome，跳过真实浏览器执行测试');
    return;
  }

  let requestCookie = '';
  let requestHeader = '';
  const server = createServer((req, res) => {
    requestCookie = String(req.headers.cookie ?? '');
    requestHeader = String(req.headers['x-test-tag'] ?? '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve(); });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('未能获取测试服务器的监听端口');
  }
  const port = address.port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-cdp-'));
  const chromeProc = spawn(chrome, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  // 从 stderr 里读 DevTools 实际端口
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待 Chrome 调试端口超时')), 20000);
    let buffer = '';
    chromeProc.stderr?.on('data', (chunk) => {
      buffer += String(chunk);
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    chromeProc.on('exit', () => {
      clearTimeout(timer);
      reject(new Error('Chrome 提前退出'));
    });
  });

  try {
    const { yaml } = emitWebYaml({
      caseName: '本地页执行验证',
      aiModelName: 'qwen3-vl-plus',
      platform: 'Web',
      url: `${baseUrl}/`,
      starter: {
        cookie: 'session=e2e-cookie',
        headers: { 'X-Test-Tag': 'startup-ok' },
        userAgent: 'WebAutotest-E2E/1.0',
        viewportWidth: 1024,
        viewportHeight: 768,
      },
      steps: [
        { keyword: 'aiInput', value: '上海', params: { locate: '#city' } },
        { keyword: 'aiTap', value: '搜索按钮', params: { selector: '#go' } },
        // 点击后文案才出现，用 aiWaitFor 等它，而不是固定 sleep。
        { keyword: 'aiWaitFor', value: 'text:已搜索', params: { timeout: 5000 } },
        { keyword: 'aiAssert', value: '结果列表至少两个', params: { selector: '.card', expected: 'min:2' } },
        { keyword: 'aiExecuteScript', value: `document.getElementById('startup').innerText` },
      ],
    });

    const artifactDir = mkdtempSync(join(tmpdir(), 'dsh-artifacts-'));
    const outcome = await runWebCase({
      caseYaml: yaml,
      artifactDir,
      env: { ...process.env, WEBUI_CDP_ENDPOINT: endpoint },
      workspaceRoot: artifactDir,
      sourceCasePath: join(artifactDir, 'source.yaml'),
      runId: 'e2e-run-1',
    });

    assert.match(yaml, /cookie:/);
    assert.equal(outcome.status, 'passed', JSON.stringify(outcome, null, 2));
    assert.equal(requestCookie, 'session=e2e-cookie');
    assert.equal(requestHeader, 'startup-ok');
    const reportHtml = readFileSync(outcome.report!.path, 'utf8');
    assert.equal(reportHtml.includes('session=e2e-cookie'), false, `报告不得包含 Cookie 明文：${reportHtml.match(/.{0,80}session=e2e-cookie.{0,80}/g)?.join('\n')}`);
    assert.equal(reportHtml.includes('【已隐藏 Headers】'), true, '报告应明确标注请求头已隐藏');
    assert.equal(outcome.steps.length, 5);
    assert.equal(outcome.steps[4].actual, 'session=e2e-cookie|WebAutotest-E2E/1.0|1024|768');
    assert.ok(outcome.steps.every((step) => step.status === 'passed'));
    const shots = readdirSync(artifactDir).filter((name) => name.endsWith('.png'));
    assert.equal(shots.length, 5, `应生成 5 张截图，实际 ${shots.length}`);
    const manifest = JSON.parse(readFileSync(join(artifactDir, 'run.json'), 'utf8'));
    assert.equal(manifest.runId, 'e2e-run-1');
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.sourceCase, 'source.yaml');
    assert.equal(manifest.caseName, '本地页执行验证');
    assert.equal(manifest.status, 'passed');
    assert.equal(manifest.stepCount, 5);
    assert.equal(manifest.passedCount, 5);
    assert.equal(manifest.reportFile, outcome.report?.relativePath.replace(/\\/g, '/'));
    assert.equal(typeof manifest.caseId, 'string');
  } finally {
    chromeProc.kill();
    await new Promise((resolve) => server.close(resolve));
  }
});
