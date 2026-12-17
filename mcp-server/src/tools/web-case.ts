import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getYamlContract, normalizeMeta, normalizePlatform, parseCaseYaml, type CanonicalPlatform } from '../lib/yaml_contract_registry.js';
import { validateCaseYaml } from '../lib/case_yaml_validation.js';
import { resolveStepKeywords, stepKindOf } from '../lib/step_options.js';
import { resolveStarterParams } from '../lib/start_config.js';
import { emitWebYaml, precheckWebYaml, type WebStep } from '../lib/yaml_emit.js';
import { loadOperatorConfigForTools } from '../runtime/operator-config.js';
import { ensureLocalCaseId } from '../runtime/workspace.js';

const TEXT = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

const WEB_PLATFORMS = ['Web', 'H5'] as const;

function assertWebPlatform(platform: string): 'Web' | 'H5' {
  const text = String(platform ?? '').trim();
  const match = WEB_PLATFORMS.find((item) => item.toLowerCase() === text.toLowerCase());
  if (!match) {
    throw new Error(`本插件只处理 Web/H5 用例，收到 platform=${platform}。Android / iOS / HarmonyOS 不在本插件范围内。`);
  }
  return match;
}

function asPlatform(value: string): CanonicalPlatform {
  const platform = normalizePlatform(value);
  if (!platform) throw new Error(`未知平台：${value}`);
  return platform;
}

const stepSchema = z.object({
  keyword: z.string().describe('平台步骤关键字，如 aiTap / aiInput / aiAssert / click'),
  value: z.string().optional().describe('关键字主值：动作描述、输入文本或断言条件'),
  params: z.record(z.string(), z.unknown()).optional().describe('额外参数，如 { locate: {...} } 或 { timeout: 5000 }'),
});

export function registerWebCaseTools(server: McpServer): void {
  server.registerTool(
    'get_web_yaml_contract',
    {
      title: '查询 Web/H5 用例 YAML 契约',
      description:
        '返回 Web 或 H5 用例的 YAML 契约：可用的步骤关键字及其参数、按渠道可写的启动参数（webStarter）、以及一份可直接照抄的模板。' +
        '离线版数据来自随包接口快照或你配置的网关。新建 Web 用例前先调用本工具。',
      inputSchema: {
        platform: z.enum(WEB_PLATFORMS).default('Web').describe('Web 或 H5'),
        appId: z.string().optional().describe('应用 id（可选；离线版不校验具体取值，仅用于筛选启动参数）；Web 可省略'),
      },
    },
    async ({ platform, appId }) => {
      const target = assertWebPlatform(platform);
      const contract = getYamlContract(appId ?? null, target);
      if (!contract) throw new Error(`未找到 ${target} 的 YAML 契约`);
      const bundle = await loadOperatorConfigForTools();
      const kind = stepKindOf(target);
      const stepKeywords = bundle.stepOptions.ok ? resolveStepKeywords(bundle.stepOptions.schema, kind) : [];
      const startupParams = bundle.startConfig.ok ? resolveStarterParams(bundle.startConfig.schema, appId ?? null, target) : null;
      return TEXT({
        contractId: contract.id,
        platform: target,
        entry: contract.entry,
        source: bundle.source,
        stepKeywords,
        stepOptionsError: bundle.stepOptions.ok ? undefined : bundle.stepOptions.reason,
        startupParams: startupParams ? [...startupParams.values()] : null,
        startConfigError: bundle.startConfig.ok ? undefined : bundle.startConfig.reason,
        requiredWarnings: contract.meta.requiredWarnings,
      });
    },
  );

  server.registerTool(
    'validate_web_yaml',
    {
      title: '校验 Web/H5 用例 YAML',
      description:
        '对 Web 或 H5 用例 YAML 做三层校验（YAML 语法、meta/webStarter/tasks 结构、flow 步骤关键字与参数），返回 errors 与 warnings。' +
        'errors 非空表示不能保存；warnings 仅提示。保存前必须调用并通过。',
      inputSchema: {
        yaml: z.string().describe('完整用例 YAML 文本'),
        isNewCase: z.boolean().default(true).describe('新建用例传 true；更新已有用例传 false'),
      },
    },
    async ({ yaml, isNewCase }) => {
      const root = parseCaseYaml(yaml);
      const meta = normalizeMeta(root.meta);
      const platformRaw = typeof meta?.platform === 'string' ? meta.platform : '';
      const target = assertWebPlatform(platformRaw);
      const bundle = await loadOperatorConfigForTools();
      const result = validateCaseYaml(yaml, {
        isNewCase,
        expectedPlatform: target,
        startConfig: bundle.startConfig.ok ? bundle.startConfig.schema : null,
        startConfigError: bundle.startConfig.ok ? undefined : bundle.startConfig.reason,
        stepOptions: bundle.stepOptions.ok ? bundle.stepOptions.schema : null,
        stepOptionsError: bundle.stepOptions.ok ? undefined : bundle.stepOptions.reason,
      });
      return TEXT(result);
    },
  );

  server.registerTool(
    'emit_web_yaml',
    {
      title: '生成 Web/H5 用例 YAML',
      description:
        '按给定任务名、步骤与入口 URL 生成一份 Web 或 H5 用例 YAML。meta 不包含 owner（离线版无当前用户概念），保留 aiModelName。' +
        '生成后务必再调用 validate_web_yaml 校验。',
      inputSchema: {
        caseName: z.string().describe('用例名称'),
        aiModelName: z.string().default('qwen3-vl-plus').describe('执行用视觉模型名，写入 meta.aiModelName'),
        platform: z.enum(WEB_PLATFORMS).default('Web'),
        url: z.string().describe('入口地址，写入 webStarter.entry_url'),
        goal: z.string().optional().describe('用例目标，写入顶层 goal'),
        appId: z.string().optional(),
        steps: z.array(stepSchema).min(1).describe('步骤列表'),
        starter: z.record(z.string(), z.unknown()).optional().describe('其余启动参数，如 viewportWidth / userAgent'),
        mainCaseId: z.union([z.string(), z.number()]).optional(),
        subCaseId: z.union([z.string(), z.number()]).optional(),
      },
    },
    async (input) => {
      const target = assertWebPlatform(input.platform);
      const bundle = await loadOperatorConfigForTools();
      const stepKeywords = bundle.stepOptions.ok
        ? resolveStepKeywords(bundle.stepOptions.schema, stepKindOf(target))
        : undefined;
      const formats = bundle.startConfig.ok
        ? Object.fromEntries(
            [...resolveStarterParams(bundle.startConfig.schema, input.appId ?? null, target).entries()]
              .map(([key, param]) => [key, param.format]),
          )
        : {};
      const { yaml } = emitWebYaml({
        caseName: input.caseName,
        aiModelName: input.aiModelName,
        platform: target,
        url: input.url,
        goal: input.goal,
        appId: input.appId,
        steps: input.steps as WebStep[],
        starter: input.starter,
        mainCaseId: input.mainCaseId,
        subCaseId: input.subCaseId,
        formats,
        stepKeywords,
      });
      const assigned = ensureLocalCaseId(yaml);
      return TEXT({ yaml: assigned.yaml, caseId: assigned.caseId, precheck: precheckWebYaml(assigned.yaml) });
    },
  );

  server.registerTool(
    'list_web_step_keywords',
    {
      title: '列出 Web/H5 可用步骤关键字',
      description: '列出当前端（web/h5）可用的步骤关键字及其参数、必填规则。用于确认某个动作能不能写进 flow。',
      inputSchema: { platform: z.enum(WEB_PLATFORMS).default('Web') },
    },
    async ({ platform }) => {
      const target = assertWebPlatform(platform);
      const bundle = await loadOperatorConfigForTools();
      if (!bundle.stepOptions.ok) {
        return TEXT({ ok: false, reason: bundle.stepOptions.reason });
      }
      const keywords = resolveStepKeywords(bundle.stepOptions.schema, stepKindOf(target));
      return TEXT({ ok: true, platform: target, source: bundle.source, count: keywords.length, keywords });
    },
  );
}
