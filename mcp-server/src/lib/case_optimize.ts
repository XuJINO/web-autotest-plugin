import { nestCaseDetailSteps } from "./case_detail_shape.js";

/**
 * 「已有用例步骤润色优化」的请求装配与响应映射。
 *
 * 与 parse-nl-steps 的分工（两者都叫「润色」，但不是一件事）：
 * - parse-nl-steps：**从无到有**。输入一段自然语言，不读平台，产出一组步骤。
 * - 本模块：**存量优化**。输入已有用例的步骤树，产出改写后的规范步骤 + 可直接落库的 YAML + 改进摘要。
 *
 * 线上实测（2026-09-23，用例 695492）返回的 data 字段：caseStep（优化后步骤树）、mockConfig、
 * content（润色后的完整 YAML）、summary（AI 写的改进摘要）、suggestion（可能为空）。
 * summary 就是「改了什么」的权威说明 —— 所以 MCP 侧**不自己算 diff**：优化会插入/合并步骤，
 * 按下标对齐的对比会整体错位（实测 6 条进去 7 条出来），算出来的是假的改动清单。
 */

type AnyRecord = Record<string, any>;

const isPlainObject = (value: unknown): value is AnyRecord =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** 用例现状里的 appId/platform 是数组（一个用例可挂多端），取第一个非空值 */
function firstScalar(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value.find((item) => item !== undefined && item !== null && item !== "") : value;
  if (raw === undefined || raw === null || raw === "") return undefined;
  return String(raw);
}

export interface OptimizeCaseInput {
  caseId?: number;
  caseStep?: unknown;
  caseName?: string;
  caseAiModelName?: string;
  mockConfig?: unknown;
  caseAiContext?: string;
  sn?: string;
}

export interface OptimizeCaseRequest {
  /** 请求体：后端把它当 caseDetail 读 */
  body: AnyRecord;
  /** 步骤来源：平台现状 / 调用方直接给的步骤树 */
  origin: "case-detail" | "case-step";
  /** 进润色前的步骤树，仅平台读取路径回填，供调用方对照 */
  originalCaseStep?: unknown[];
  caseName: string;
  /** 用例现状里的 appId / platform，仅平台读取路径有；落库前补 YAML meta.appId 要用它 */
  caseAppId?: string;
  casePlatform?: string;
}

/**
 * caseId 与 caseStep 二选一，且给定时必填一样。
 * 报错文案直接说清两条路各自怎么用，避免调用方猜。
 */
export function assertOptimizeInput(input: OptimizeCaseInput): void {
  const hasCaseId = input.caseId !== undefined && input.caseId !== null;
  const hasCaseStep = Array.isArray(input.caseStep) && input.caseStep.length > 0;
  if (hasCaseId && hasCaseStep) {
    throw new Error("caseId 与 caseStep 只能给一个：给了 caseId 就以平台现状为准，不要同时再塞一棵步骤树");
  }
  if (!hasCaseId && !hasCaseStep) {
    throw new Error("必须给 caseId（读平台已有用例）或 caseStep（直接给平台步骤树，非空数组），二者给一个");
  }
  if (input.caseStep !== undefined && !hasCaseStep) {
    throw new Error("caseStep 必须是非空数组：空步骤树没有可润色的内容");
  }
}

/**
 * 从 `/project/case/detail/v2` 响应里取出主用例，并把 v2 平铺步骤折回 v1 嵌套形态
 * （caseAssertList），与前端用例编辑器送进 optimize 的形态一致。
 */
export function pickMainCaseFromDetail(detailResponse: unknown): AnyRecord | null {
  const nested = nestCaseDetailSteps(detailResponse);
  const data = isPlainObject(nested) ? nested.data : null;
  return isPlainObject(data) ? data : null;
}

/** 装配 optimize 请求体；caseId 路径需要调用方先取好 detail 响应。 */
export function buildOptimizeRequest(input: OptimizeCaseInput, detailResponse?: unknown): OptimizeCaseRequest {
  assertOptimizeInput(input);

  if (input.caseId === undefined || input.caseId === null) {
    const body: AnyRecord = { caseStep: input.caseStep };
    if (input.caseName !== undefined) body.caseName = input.caseName;
    if (input.caseAiModelName !== undefined) body.caseAiModelName = input.caseAiModelName;
    if (input.sn !== undefined) body.sn = input.sn;
    if (input.mockConfig !== undefined) body.mockConfig = input.mockConfig;
    if (input.caseAiContext !== undefined) body.caseAiContext = input.caseAiContext;
    return {
      body,
      origin: "case-step",
      caseName: input.caseName ?? "",
    };
  }

  const detail = pickMainCaseFromDetail(detailResponse);
  if (!detail) {
    throw new Error(`读不到用例 ${input.caseId} 的步骤详情，无法润色：先确认用例可见、或用 get-case-detail 核对`);
  }
  const caseStep = detail.caseStep;
  if (!Array.isArray(caseStep) || caseStep.length === 0) {
    throw new Error(`用例 ${input.caseId} 主用例下没有步骤，没有可润色的内容`);
  }

  // 与前端一致：把用例现状整份送进去（含 mockConfig，后端会把它编进 YAML 的 tripStarter 段）
  const body: AnyRecord = { id: detail.id ?? input.caseId, caseStep };
  const caseName = detail.caseName ?? input.caseName ?? "";
  if (caseName) body.caseName = caseName;
  if (detail.caseAiModelName || input.caseAiModelName) {
    body.caseAiModelName = detail.caseAiModelName || input.caseAiModelName;
  }
  if (detail.sn) body.sn = detail.sn;
  if (isPlainObject(detail.mockConfig)) body.mockConfig = detail.mockConfig;
  else if (input.mockConfig !== undefined) body.mockConfig = input.mockConfig;
  // 上下文只取独立字段；详情中的显式空字符串是权威值，不能回退到 Mock 或调用方旧值。
  if (typeof detail.caseAiContext === "string") body.caseAiContext = detail.caseAiContext;
  else if (input.caseAiContext !== undefined) body.caseAiContext = input.caseAiContext;
  if (detail.projectId !== undefined) body.projectId = detail.projectId;

  return {
    body,
    origin: "case-detail",
    originalCaseStep: caseStep as unknown[],
    caseName,
    ...(firstScalar(detail.appId) ? { caseAppId: firstScalar(detail.appId) } : {}),
    ...(firstScalar(detail.platform) ? { casePlatform: firstScalar(detail.platform) } : {}),
  };
}

export interface OptimizeCaseResult {
  caseId: number | null;
  origin: "case-detail" | "case-step";
  caseName: string;
  /** 用例现状的 appId / platform（仅 caseId 路径），补 YAML meta.appId 时用 */
  caseAppId: string | null;
  casePlatform: string | null;
  /** 润色前后步骤数（优化会插入/合并步骤，两个数不等是正常的） */
  stepCount: { before: number; after: number };
  /** AI 写的改进摘要 —— 告诉用户「改了哪些」，直接引用它，不要自己重算 diff */
  aiSummary: string;
  aiSuggestion: string;
  /** 优化后的步骤树（v1 嵌套形态，与 get-case-detail 的 caseStep 同构） */
  optimizedCaseStep: unknown[];
  optimizedMockConfig: unknown;
  /** 仅后端显式返回 caseAiContext 时提供；空字符串表示清空，缺字段不补空值。 */
  optimizedCaseAiContext?: string;
  /**
   * 润色后的完整业务 YAML。注意：后端编 YAML 时没传 appId，所以 meta 里**没有 appId**，
   * 直接拿去 validate-case-yaml 会报 APP_ID_REQUIRED —— 落库前先用 caseAppId 补上。
   */
  optimizedYaml: string | null;
  originalCaseStep?: unknown[];
  message: string;
}

/**
 * 后端错误也是 HTTP 200 + body.status=500 的信封（`error(message)`），若原样返回，
 * 调用方会看到「0 条优化步骤」而以为优化成功。这里直接抛错，让 MCP 报出后端 message。
 */
export function mapOptimizeResult(response: unknown, request: OptimizeCaseRequest, caseId: number | null): OptimizeCaseResult {
  const env = isPlainObject(response) ? response : {};
  const status = Number(env.status);
  if (Number.isFinite(status) && status !== 200) {
    throw new Error(`用例润色失败：${env.message || `后端 status=${status}`}`);
  }

  const data = isPlainObject(env.data) ? env.data : {};
  const optimizedCaseStep = Array.isArray(data.caseStep) ? data.caseStep : [];
  if (optimizedCaseStep.length === 0) {
    throw new Error(`用例润色未返回步骤：${env.message || "后端返回空 caseStep"}`);
  }

  return {
    caseId,
    origin: request.origin,
    caseName: request.caseName,
    caseAppId: request.caseAppId ?? null,
    casePlatform: request.casePlatform ?? null,
    stepCount: {
      before: Array.isArray(request.originalCaseStep) ? request.originalCaseStep.length : 0,
      after: optimizedCaseStep.length,
    },
    aiSummary: typeof data.summary === "string" ? data.summary : "",
    aiSuggestion: typeof data.suggestion === "string" ? data.suggestion : "",
    optimizedCaseStep,
    optimizedMockConfig: data.mockConfig ?? null,
    ...(typeof data.caseAiContext === "string" ? { optimizedCaseAiContext: data.caseAiContext } : {}),
    optimizedYaml: typeof data.content === "string" ? data.content : null,
    ...(request.originalCaseStep ? { originalCaseStep: request.originalCaseStep } : {}),
    message: typeof env.message === "string" ? env.message : "",
  };
}
