import { readFileSync } from 'node:fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { resolveStartupConfig } from './startup.js';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { RunOutcome, StepOutcome } from './executor.js';

/**
 * 自包含 HTML 报告（单文件，无外链、无 CDN）。
 *
 * 为什么不是「只返回 JSON」：MCP 调用结束后进程退出，聊天里只剩下文本，
 * 想回看截图和断言结果就没有入口了。这里把结果落成一个可以直接双击打开的
 * HTML：概览、逐步截图（点缩略图看大图）、耗时、预期与实际值都在里面。
 *
 * 报告里内嵌截图（base64），所以整个目录可以整体搬走/发人，不依赖相对路径。
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function redactStartupForReport(caseYaml: string): string {
  try {
    const doc = parseYaml(caseYaml) as Record<string, unknown>;
    const starter = doc.webStarter;
    if (starter && typeof starter === 'object' && !Array.isArray(starter)) {
      const config = starter as Record<string, unknown>;
      for (const key of ['cookie', 'cookies', 'param_37']) if (Object.hasOwn(config, key)) config[key] = '【已隐藏 Cookie】';
      for (const key of ['headers', 'starter_headers', 'param_25']) {
        const value = config[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const record = value as Record<string, unknown>;
          const headers = record.headers;
          if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
            record.headers = Object.fromEntries(Object.entries(headers as Record<string, unknown>).map(([name, value]) => [name, /authorization|token|cookie|secret|password|api[-_]?key/i.test(name) ? '【已隐藏】' : value]));
          } else config[key] = '【已隐藏 Headers】';
        } else if (value !== undefined) config[key] = '【已隐藏 Headers】';
      }
    }
    return stringifyYaml(doc, { lineWidth: 0 });
  } catch { return caseYaml; }
}

function redactRuntimeValue(value: unknown, caseYaml: string): string {
  const text = String(value ?? '');
  try {
    const doc = parseYaml(caseYaml) as Record<string, unknown>;
    const starter = doc.webStarter;
    if (!starter || typeof starter !== 'object' || Array.isArray(starter)) return text;
    const config = starter as Record<string, unknown>;
    const rawEntry = config.entry_url;
    const entryUrl = typeof rawEntry === 'string' ? String((() => { try { return JSON.parse(rawEntry); } catch { return { url: rawEntry }; } })().url ?? '') : '';
    const names = resolveStartupConfig(config, entryUrl).cookies.map((cookie) => cookie.name);
    if (!names.length) return text;
    // 页面验证需要能证明 Cookie 已生效，但 HTML 只显示键名，不回显其值。
    return names.length ? `${text.replace(/[^\s|]*=[^\s|]*/g, (part) => names.some((name) => part.startsWith(`${name}=`)) ? `${part.split('=')[0]}=【已隐藏】` : part)}` : text;
  } catch { return text; }
}

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function statusText(status: string): string {
  return status === 'passed' ? '通过' : status === 'failed' ? '断言失败' : status === 'error' ? '执行异常' : status;
}

function statusClass(status: string): string {
  return status === 'passed' ? 'ok' : status === 'failed' ? 'bad' : 'err';
}

function fmtDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function fmtTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/** 内嵌截图；文件读不到就退化为占位说明，不让整份报告报错。 */
function inlineImage(filePath?: string, caseDir?: string): string {
  if (!filePath) return '';
  const candidates = [filePath];
  if (caseDir) candidates.push(resolve(caseDir, filePath));
  for (const candidate of candidates) {
    try {
      const data = readFileSync(candidate);
      return `data:image/png;base64,${data.toString('base64')}`;
    } catch {
      /* 换下一个候选 */
    }
  }
  return '';
}

function stepCard(step: StepOutcome, caseDir?: string, caseYaml = ''): string {
  const img = inlineImage(step.screenshot, caseDir);
  const shot = img
    ? `<a class="shot" href="${img}" target="_blank" rel="noreferrer"><img src="${img}" alt="步骤 ${step.index + 1} 截图" loading="lazy" /></a>`
    : '<div class="shot empty">该步骤没有截图</div>';
  const expected = step.expected ? `<div class="kv"><span>预期</span><code>${esc(step.expected)}</code></div>` : '';
  const actual = step.actual ? `<div class="kv"><span>实际</span><code>${esc(redactRuntimeValue(step.actual, caseYaml))}</code></div>` : '';
  const error = step.error ? `<div class="err-box">${esc(step.error)}</div>` : '';

  return `
    <section class="step ${statusClass(step.status)}">
      <header>
        <span class="badge ${statusClass(step.status)}">${step.status === 'passed' ? '✓' : '×'}</span>
        <div class="title">
          <strong>${step.index + 1}. ${esc(step.description)}</strong>
          <small><code>${esc(step.keyword)}</code> · ${fmtDuration(step.durationMs)}</small>
        </div>
      </header>
      ${expected}${actual}${error}
      ${shot}
    </section>`;
}

export type ReportOptions = {
  /** 报告输出目录（通常与截图同目录） */
  outDir: string;
  /** 用例 YAML 原文，写进报告便于回看这次到底跑了什么 */
  caseYaml?: string;
  /** 用例文件名，用于标题 */
  caseFile?: string;
};

export type ReportResult = {
  /** 报告 HTML 绝对路径 */
  path: string;
  /** 可直接双击/在浏览器打开的 file:// 链接 */
  fileUrl: string;
  /** 相对 outDir 的链接，便于在目录里定位 */
  relativePath: string;
};

export function buildHtmlReport(outcome: RunOutcome, options: ReportOptions): ReportResult {
  const dir = resolve(options.outDir);
  const fileName = `report-${outcome.startedAt.replace(/[:.]/g, '-')}.html`;
  const path = join(dir, fileName);
  return {
    path,
    fileUrl: `file:///${path.replace(/\\/g, '/')}`,
    relativePath: relative(dir, path) || basename(path),
  };
}

/** 生成报告 HTML 源码（截图已内嵌）。 */
export function renderHtmlReport(outcome: RunOutcome, options: ReportOptions): string {
  const dir = resolve(options.outDir);
  const passed = outcome.steps.filter((step) => step.status === 'passed').length;
  const failed = outcome.steps.length - passed;
  const total = outcome.steps.reduce((sum, step) => sum + step.durationMs, 0);
  const startedMs = new Date(outcome.startedAt).getTime();
  const finishedMs = new Date(outcome.finishedAt).getTime();
  const wall = Number.isFinite(startedMs) && Number.isFinite(finishedMs) ? Math.max(0, finishedMs - startedMs) : total;

  const stepsHtml = outcome.steps.length
    ? outcome.steps.map((step) => stepCard(step, dir, options.caseYaml ?? '')).join('\n')
    : '<p class="empty-steps">没有执行任何步骤。请检查用例 flow 是否为空。</p>';

  const yamlBlock = options.caseYaml
    ? `<details class="yaml"><summary>本次执行的用例 YAML（敏感配置已脱敏）</summary><pre>${esc(redactStartupForReport(options.caseYaml))}</pre></details>`
    : '';

  const browserLine = outcome.browser
    ? `浏览器：${esc(outcome.browser.mode === 'launched' ? '本次自动启动' : '复用已有实例')} · ${esc(outcome.browser.endpoint)}`
    : '';

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(outcome.caseName)} · 执行报告</title>
<style>
  :root {
    --ok: #16a34a; --bad: #dc2626; --err: #d97706;
    --ink: #0f172a; --muted: #64748b; --line: #e2e8f0;
    --bg: #f1f5f9; --card: #ffffff;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 20px 60px;
    font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    color: var(--ink); background: var(--bg);
  }
  .wrap { max-width: 1000px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .sub { color: var(--muted); font-size: 13px; margin-bottom: 22px; word-break: break-all; }
  .overview {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px; margin-bottom: 24px;
  }
  .stat {
    background: var(--card); border: 1px solid var(--line); border-radius: 10px;
    padding: 14px 16px;
  }
  .stat span { display: block; color: var(--muted); font-size: 12px; margin-bottom: 4px; }
  .stat strong { font-size: 20px; font-variant-numeric: tabular-nums; }
  .stat.ok strong { color: var(--ok); }
  .stat.bad strong { color: var(--bad); }
  .banner {
    border-radius: 10px; padding: 14px 16px; margin-bottom: 22px;
    font-weight: 600; border: 1px solid;
  }
  .banner.ok { background: #f0fdf4; border-color: #bbf7d0; color: #15803d; }
  .banner.bad { background: #fef2f2; border-color: #fecaca; color: #b91c1c; }
  .banner.err { background: #fffbeb; border-color: #fde68a; color: #b45309; }
  .step {
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    padding: 16px 18px; margin-bottom: 14px;
  }
  .step.ok { border-left: 4px solid var(--ok); }
  .step.bad { border-left: 4px solid var(--bad); }
  .step.err { border-left: 4px solid var(--err); }
  .step header { display: flex; gap: 12px; align-items: flex-start; margin-bottom: 10px; }
  .badge {
    flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%;
    display: grid; place-items: center; color: #fff; font-size: 13px; font-weight: 700;
  }
  .badge.ok { background: var(--ok); } .badge.bad { background: var(--bad); } .badge.err { background: var(--err); }
  .title strong { display: block; font-size: 15px; }
  .title small { color: var(--muted); }
  code {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    background: #f8fafc; border: 1px solid var(--line);
    border-radius: 4px; padding: 1px 5px; font-size: 12px;
  }
  .kv { display: flex; gap: 10px; margin: 6px 0; align-items: baseline; }
  .kv span { flex: 0 0 34px; color: var(--muted); font-size: 12px; }
  .kv code { flex: 1; word-break: break-all; }
  .err-box {
    margin: 10px 0; padding: 10px 12px; border-radius: 8px;
    background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c;
    font-size: 13px; white-space: pre-wrap;
  }
  .shot { display: block; margin-top: 12px; }
  .shot img {
    display: block; width: 100%; height: auto; border-radius: 8px;
    border: 1px solid var(--line); background: #fff; cursor: zoom-in;
  }
  .shot.empty {
    padding: 18px; text-align: center; color: var(--muted);
    background: #f8fafc; border: 1px dashed var(--line); border-radius: 8px; font-size: 13px;
  }
  details.yaml {
    margin-top: 26px; background: var(--card);
    border: 1px solid var(--line); border-radius: 10px; padding: 6px 16px;
  }
  details.yaml summary { cursor: pointer; padding: 10px 0; font-weight: 600; }
  details.yaml pre {
    margin: 0 0 14px; padding: 14px; overflow-x: auto;
    background: #0f172a; color: #e2e8f0; border-radius: 8px;
    font-size: 12.5px; line-height: 1.6;
  }
  .empty-steps { color: var(--muted); }
  footer { margin-top: 30px; color: var(--muted); font-size: 12px; text-align: center; }
</style>
</head>
<body>
<div class="wrap">
  <h1>${esc(outcome.caseName)}</h1>
  <div class="sub">
    ${esc(outcome.platform)} · ${esc(outcome.url)}<br />
    开始 ${fmtTime(outcome.startedAt)} · 结束 ${fmtTime(outcome.finishedAt)}${browserLine ? `<br />${browserLine}` : ''}
  </div>

  <div class="banner ${statusClass(outcome.status)}">
    ${outcome.status === 'passed' ? '执行完成，全部步骤通过' : outcome.status === 'failed' ? '执行完成，存在断言失败' : '执行异常，未能跑完全部步骤'}
  </div>

  <div class="overview">
    <div class="stat"><span>步骤</span><strong>${outcome.steps.length}</strong></div>
    <div class="stat ok"><span>通过</span><strong>${passed}</strong></div>
    <div class="stat ${failed ? 'bad' : ''}"><span>失败</span><strong>${failed}</strong></div>
    <div class="stat"><span>总耗时</span><strong>${fmtDuration(wall)}</strong></div>
  </div>

  ${outcome.error ? `<div class="banner err">${esc(outcome.error)}</div>` : ''}

  ${stepsHtml}

  ${yamlBlock}

  <footer>由 web-autotest-plugin 生成 · 截图已内嵌，可直接分发本文件</footer>
</div>
</body>
</html>`;

  return html;
}

export function reportFileUrl(path: string): string {
  return `file:///${resolve(path).replace(/\\/g, '/')}`;
}

export { esc as escapeHtml, statusText };
