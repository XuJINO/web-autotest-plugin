import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseCaseYaml, normalizeMeta } from '../lib/yaml_contract_registry.js';
import {
  CdpClient,
  CDP_ENDPOINT_ENV,
  openPage,
  navigate,
  evaluate,
  screenshot,
  click,
  fill,
  assertCondition,
  resolveEndpoint,
} from './cdp.js';
import { launchVisibleBrowser, type LaunchedBrowser } from './browser-launcher.js';
import { buildHtmlReport, renderHtmlReport, type ReportResult } from './html-report.js';
import { writeRunManifest } from './workspace.js';
import { resolveStartupConfig, type StartupConfig } from './startup.js';

/** aiExecuteScript 的命令超时：要覆盖脚本内部自带的轮询等待。 */
const SCRIPT_TIMEOUT_MS = 90_000;

/** aiWaitFor 超时：带 code，便于技能里的错误码表对照。 */
function cdpWaitTimeout(timeoutMs: number, detail: string): Error {
  return Object.assign(new Error(`等待超时（${timeoutMs}ms）：${detail}`), { code: 'page_wait_timeout' });
}

export type StepOutcome = {  index: number;
  keyword: string;
  description: string;
  status: 'passed' | 'failed';
  durationMs: number;
  actual?: string;
  expected?: string;
  screenshot?: string;
  error?: string;
};

export type RunOutcome = {
  status: 'passed' | 'failed' | 'error';
  caseName: string;
  platform: string;
  url: string;
  startedAt: string;
  finishedAt: string;
  steps: StepOutcome[];
  error?: string;
  /** 这次执行用的是哪个浏览器：复用已配端点，还是自己拉起了一个可见窗口 */
  browser?: {
    mode: 'attached' | 'launched';
    endpoint: string;
    executable?: string;
    headless?: boolean;
  };
  /** 落盘的 HTML 报告；有它就能在进程结束后回看截图与结果 */
  report?: ReportResult;
  /** 输出目录（截图 + 报告 + 用例副本都在这里） */
  artifactDir?: string;
  /** 执行时用的用例 YAML 副本路径 */
  caseFilePath?: string;
};

/** 从 flow 项里取 [{keyword, value, params}]。 */
export function readFlow(caseYaml: string, taskIndex = 0): { name: string; platform: string; url: string; steps: { keyword: string; value?: unknown; params: Record<string, unknown> }[] } {
  const root = parseCaseYaml(caseYaml);
  const meta = normalizeMeta(root.meta) ?? {};
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : '未命名用例';
  const platform = typeof meta.platform === 'string' ? meta.platform : 'Web';

  const starter = (root.webStarter ?? {}) as Record<string, unknown>;
  const jump = starter.entry_url;
  let url = '';
  if (typeof jump === 'string') {
    try {
      url = (JSON.parse(jump) as { url?: string }).url ?? '';
    } catch {
      url = jump;
    }
  } else if (jump && typeof jump === 'object') {
    url = String((jump as { url?: unknown }).url ?? '');
  }
  if (!url) throw new Error('用例缺少 webStarter.entry_url，无法确定入口地址');

  const tasks = Array.isArray(root.tasks) ? root.tasks : [];
  const flow = Array.isArray((tasks[taskIndex] as { flow?: unknown[] })?.flow) ? ((tasks[taskIndex] as { flow: unknown[] }).flow) : [];
  const readStep = (raw: unknown, nested = false) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const keyword = nested
      ? Object.keys(item).find((key) => !['_env', 'stepKey', 'templateId', 'refStepId', 'caseAssertList', 'assertContext', 'stepContext'].includes(key) && key.toLowerCase().includes('assert')) ?? 'aiAssert'
      : Object.keys(item).find((key) => !['_env', 'stepKey', 'templateId', 'refStepId', 'caseAssertList'].includes(key)) ?? '';
    const value = nested ? (item.assertContext ?? item.stepContext ?? item[keyword]) : item[keyword];
    const params: Record<string, unknown> = {};
    if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(params, value);
    for (const [key, val] of Object.entries(item)) {
      if (key !== keyword && !['caseAssertList', 'assertContext', 'stepContext'].includes(key)) params[key] = val;
    }
    return { keyword, value: value && typeof value === 'object' ? undefined : value, params };
  };
  const steps = flow.flatMap((raw) => {
    const step = readStep(raw);
    const nested = Array.isArray((raw as { caseAssertList?: unknown[] })?.caseAssertList)
      ? (raw as { caseAssertList: unknown[] }).caseAssertList.map((item) => readStep(item, true))
      : [];
    return [step, ...nested];
  });
  return { name, platform, url, steps };
}

type RunOptions = {
  caseYaml: string;
  /** 截图输出目录；不传则不落盘（只在返回结果里给 base64 大小） */
  artifactDir?: string;
  viewport?: { width: number; height: number };
  userAgent?: string;
  /** 允许访问的 origin 白名单；给空数组表示不限制（离线自测） */
  allowedOrigins?: string[];
  /** 没配 WEBUI_CDP_ENDPOINT 时是否自动拉起可见浏览器；默认 true */
  autoLaunchBrowser?: boolean;
  /** 用例文件名（写进 artifactDir 的副本名），默认按用例名生成 */
  caseFileName?: string;
  /** 执行哪个任务；MCP 默认首个任务，工作台可指定当前任务 */
  taskIndex?: number;
  /** 原始用例路径及允许读取它的工作台根目录，用于报告与原用例双向关联 */
  sourceCasePath?: string;
  workspaceRoot?: string;
  /** 默认产物目录中的执行 ID；调用方固定目录时仅用于清单标识 */
  runId?: string;
  /** 是否生成 HTML 报告，默认 true（仅在给了 artifactDir 时生效） */
  writeReport?: boolean;
  env?: NodeJS.ProcessEnv;
};

export async function runWebCase(options: RunOptions): Promise<RunOutcome> {
  const { caseYaml, artifactDir, viewport, userAgent, allowedOrigins, env = process.env } = options;
  const startedAt = new Date().toISOString();
  const root = parseCaseYaml(caseYaml);
  const parsed = readFlow(caseYaml, options.taskIndex ?? 0);
  const startup = resolveStartupConfig((root.webStarter ?? {}) as Record<string, unknown>, parsed.url);
  const effectiveStartup: StartupConfig = {
    ...startup,
    viewport: options.viewport ?? startup.viewport,
    userAgent: options.userAgent ?? startup.userAgent,
  };
  const origin = new URL(parsed.url).origin;
  if (allowedOrigins && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
    throw new Error(`入口地址 ${origin} 不在白名单内：${allowedOrigins.join('、')}`);
  }

  // 复用已配端点；没配就拉起一个可见窗口，让用户能看着用例跑。
  let launched: LaunchedBrowser | undefined;
  let endpoint: string;
  const configured = String(env[CDP_ENDPOINT_ENV] ?? '').trim();
  if (configured) {
    endpoint = configured;
  } else if (options.autoLaunchBrowser === false) {
    endpoint = resolveEndpoint(env); // 显式要求不自动启动时，仍按老行为报 cdp_endpoint_missing
  } else {
    launched = await launchVisibleBrowser(env);
    endpoint = launched.endpoint;
  }

  let client: CdpClient;
  try {
    client = await CdpClient.connect(endpoint);
  } catch (error) {
    await launched?.close();
    throw error;
  }
  const runId = options.runId ?? randomUUID();
  const dir = artifactDir ? resolve(artifactDir) : '';
  if (dir) await mkdir(dir, { recursive: true });

  const steps: StepOutcome[] = [];
  let finalStatus: RunOutcome['status'] = 'passed';
  let fatalError: string | undefined;
  let page: { sessionId: string; targetId: string } | null = null;

  try {
    page = await openPage(client, parsed.url, effectiveStartup);

    for (let index = 0; index < parsed.steps.length; index++) {
      const step = parsed.steps[index];
      const begin = Date.now();
      const outcome: StepOutcome = {
        index,
        keyword: step.keyword,
        description: describeStep(step.keyword, step.value, step.params),
        status: 'passed',
        durationMs: 0,
      };
      try {
        await performStep(client, page.sessionId, step, origin, outcome);
      } catch (error) {
        outcome.status = 'failed';
        outcome.error = error instanceof Error ? error.message : String(error);
        if (step.keyword.includes('Assert')) finalStatus = 'failed';
        else finalStatus = 'error';
      }
      outcome.durationMs = Date.now() - begin;
      if (dir) {
        const file = join(dir, `step-${String(index + 1).padStart(2, '0')}.png`);
        await writeFile(file, Buffer.from(await screenshot(client, page.sessionId), 'base64')).catch(() => {});
        outcome.screenshot = file;
      }
      steps.push(outcome);
      if (outcome.status === 'failed') break;
    }
  } catch (error) {
    finalStatus = 'error';
    fatalError = error instanceof Error ? error.message : String(error);
  } finally {
    if (page) await client.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
    client.close();
    await launched?.close().catch((error) => {
      const reason = error instanceof Error ? error.message : String(error);
      fatalError = fatalError ? `${fatalError}\n浏览器清理异常：${reason}` : `浏览器清理异常：${reason}`;
    });
  }

  const outcome: RunOutcome = {
    status: finalStatus,
    caseName: parsed.name,
    platform: parsed.platform,
    url: parsed.url,
    startedAt,
    finishedAt: new Date().toISOString(),
    steps,
    error: fatalError,
    browser: launched
      ? { mode: 'launched', endpoint, executable: launched.executable, headless: launched.headless }
      : { mode: 'attached', endpoint },
  };

  // 落盘：用例副本 + HTML 报告。
  // 进程结束后聊天里只剩文本，报告是回看截图/断言的唯一入口，所以默认生成。
  if (dir) {
    outcome.artifactDir = dir;

    // 用例副本：下次想重跑或改一条，直接打开这个文件，不用回聊天里翻。
    const safeName = (options.caseFileName ?? `${parsed.name}`).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'case';
    const casePath = join(dir, safeName.endsWith('.yaml') || safeName.endsWith('.yml') ? safeName : `${safeName}.yaml`);
    await writeFile(casePath, caseYaml, 'utf8').catch(() => {});
    outcome.caseFilePath = casePath;

    if (options.writeReport !== false) {
      try {
        const report = buildHtmlReport(outcome, { outDir: dir, caseYaml, caseFile: casePath });
        await writeFile(report.path, renderHtmlReport(outcome, { outDir: dir, caseYaml }), 'utf8');
        outcome.report = report;
      } catch (error) {
        console.error('[web-autotest] 生成 HTML 报告失败：', error);
      }
    }
  }

  if (dir && options.workspaceRoot) await writeRunManifest(dir, { caseYaml, caseFile: options.sourceCasePath, root: options.workspaceRoot, outcome, runId });
  return outcome;
}

function describeStep(keyword: string, value: unknown, params: Record<string, unknown>): string {
  const selector = typeof params.selector === 'string' ? params.selector : undefined;
  const text = typeof value === 'string' ? value : '';
  if (keyword === 'navigate' || keyword === 'aiNavigate') return `访问 ${text}`;
  if (keyword === 'aiInput' || keyword === 'input') return `在 ${selector ?? '输入框'} 输入 ${text}`;
  if (keyword === 'click' || keyword === 'aiTap') return selector ? `点击 ${selector}` : `点击「${text}」`;
  if (keyword.includes('Assert')) return `验证 ${text || selector || ''}`;
  if (keyword === 'sleep') return `等待 ${text}ms`;
  if (keyword === 'aiWaitFor' || keyword === 'waitFor') {
    return `等待 ${selector ? `元素 ${selector}` : text || '条件成立'}`;
  }
  return `${keyword}${text ? `：${text}` : ''}`;
}

/**
 * 取定位器。平台参数名是 xpath / locate（没有 selector），
 * 但手写用例常写 selector，这里统一接受，避免生成端与执行端约定不一致。
 */
function pickLocator(params: Record<string, unknown>): string | undefined {
  for (const key of ['selector', 'xpath', 'locate']) {
    const value = params[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

async function performStep(
  client: CdpClient,
  sessionId: string,
  step: { keyword: string; value?: unknown; params: Record<string, unknown> },
  origin: string,
  outcome: StepOutcome,
): Promise<void> {
  const selector = pickLocator(step.params);

  if (step.keyword === 'navigate' || step.keyword === 'aiNavigate') {
    const raw = String(step.value ?? '');
    const target = new URL(raw, origin);
    if (target.origin !== origin) throw new Error(`禁止访问白名单外地址：${target.origin}`);
    await navigate(client, sessionId, target.href);
    outcome.actual = String(await evaluate(client, sessionId, 'location.href'));
    return;
  }
  if (step.keyword === 'sleep') {
    const ms = Number(step.value ?? 1000);
    await new Promise((done) => setTimeout(done, Number.isFinite(ms) ? ms : 1000));
    return;
  }
  if (step.keyword === 'aiWaitFor' || step.keyword === 'waitFor') {
    // 契约里的 aiWaitFor：xpath/selector 等元素出现，或 text:/min: 条件成立。
    // 没给定位器时，主值按「正文包含」等待；给了定位器则以元素出现为准。
    const rawTimeout = Number(step.params.timeout ?? 30_000);
    const timeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 30_000;
    const expected = typeof step.value === 'string' && step.value.trim() !== '' ? step.value.trim() : undefined;
    let condition: string | undefined;
    if (expected !== undefined && (expected.startsWith('text:') || expected.startsWith('min:'))) {
      condition = expected;
    } else if (selector === undefined && expected !== undefined) {
      condition = `text:${expected}`;
    }
    outcome.expected = condition ?? expected ?? (selector ? `元素出现：${selector}` : undefined);
    const deadline = Date.now() + timeout;
    let last = '尚未求值';
    while (Date.now() < deadline) {
      try {
        const result = await assertCondition(client, sessionId, selector, condition);
        last = result.actual;
        if (result.passed) {
          outcome.actual = result.actual;
          return;
        }
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      await new Promise((done) => setTimeout(done, 200));
    }
    throw cdpWaitTimeout(timeout, last);
  }
  if (step.keyword === 'click' || step.keyword === 'aiTap') {
    outcome.actual = await click(client, sessionId, selector, selector ? undefined : String(step.value ?? ''));
    return;
  }
  if (step.keyword === 'aiInput' || step.keyword === 'input') {
    if (!selector) throw new Error(`${step.keyword} 需要 selector 参数`);
    outcome.actual = await fill(client, sessionId, selector, String(step.value ?? ''));
    return;
  }
  if (step.keyword === 'aiScroll' || step.keyword === 'scroll') {
    await evaluate(client, sessionId, 'window.scrollBy(0, 500)');
    return;
  }
  if (step.keyword === 'aiExecuteScript') {
    // 脚本里常自带轮询等待，给足命令超时，避免脚本还没到点就被 CDP 掐断。
    const result = await evaluate(client, sessionId, String(step.value ?? ''), SCRIPT_TIMEOUT_MS);
    outcome.actual = typeof result === 'string' ? result : JSON.stringify(result);
    return;
  }
  if (step.keyword.includes('Assert')) {
    // 生成端会把 expected 合进主值（形如「条件：min:2」），也兼容手写 expected 参数。
    const fromParam = typeof step.params.expected === 'string' ? step.params.expected : undefined;
    const mainValue = typeof step.value === 'string' ? step.value : '';
    const fromMain = mainValue.includes('：') ? mainValue.split('：').pop()?.trim() : undefined;
    const expected = fromParam ?? fromMain;
    outcome.expected = expected ?? mainValue;
    const { passed, actual } = await assertCondition(client, sessionId, selector, expected);
    outcome.actual = actual;
    if (!passed) throw new Error(`断言未通过：${actual}`);
    return;
  }
  if (step.keyword === 'aiQuery') {
    outcome.actual = String(await evaluate(client, sessionId, `document.body.innerText.slice(0, 500)`));
    return;
  }
  throw new Error(
    `离线执行暂不支持步骤关键字 ${step.keyword}。可用：navigate / click / aiTap / aiInput / aiAssert / ` +
      `aiWaitFor / aiExecuteScript / aiScroll / aiQuery / sleep。`,
  );
}
