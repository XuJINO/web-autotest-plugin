import { createHash } from "node:crypto";

// This version is the public scoring contract and must exactly match the released Skill frontmatter version.
export const STRUCTURAL_SCORING_VERSION = "1.3.0";

export type CaseStep = {
  id?: number;
  stepType?: number;
  stepContext?: string;
  stepMidsceneKey?: string | null;
  caseAssertList?: Array<{ assertContext?: string }>;
  children?: CaseStep[];
};

type DetailPayload = {
  status?: number;
  data?: {
    id?: number;
    caseName?: string;
    projectId?: number;
    datachangeLasttime?: string;
    caseStep?: CaseStep[];
    subCaseList?: unknown[];
  };
};

type Fact = {
  step_number: number;
  step_type: string;
  step_description: string;
  action: boolean;
  direct_interaction: boolean;
  fixed_wait: boolean;
  own_evidence: boolean;
};

type DeductionEvidence = {
  rule: "fixed_wait" | "unverified_interaction_chain" | "missing_assertion" | "hard_gate";
  deduction: number;
  reason: string;
  steps: Array<{
    step_number: number;
    step_type: string;
    step_description: string;
  }>;
};

type ScoreBasisStep = {
  step_number: number;
  step_type: string;
  role: "业务动作" | "有效断言" | "固定等待" | "业务动作（含有效断言）" | "其他步骤";
  step_description: string;
};

type ScoreConstraint = {
  type: "upper_bound" | "hard_gate";
  value: number;
  reason: string;
  steps: ScoreBasisStep[];
};

type ScoreBasis = {
  summary: string;
  constraints: ScoreConstraint[];
  scoring_steps: ScoreBasisStep[];
};

type UnverifiedInteractionChain = {
  step_numbers: number[];
  deduction: number;
};

const GENERIC_ASSERTION = /页面正常|跳转成功|领取成功|页面加载成功|加载成功|执行成功|验证成功|校验成功|没有失败/;
const INLINE_EVIDENCE = /出现|可见|展示|露出|显示|已选中|已保存/;
const ACTION_WORDS = /点击|输入|选择|滑动|滚动|打开|关闭|查找|返回|保存|下载|上传|启动|进入|跳转|分享|确认|校验|验证|拍摄|搜索|am\s+start/;
const FIXED_WAIT = /\bsleep\b|^\s*\d{3,6}\s*$|等待\s*\d+\s*(毫秒|秒)/i;
const ASSERTION_KEYS = new Set(["aiassert", "aitrackingassert"]);
const DIRECT_INTERACTION_KEYS = new Set(["aitap", "aiinput", "aiscroll", "aiact"]);

function flattenSteps(nodes: CaseStep[] | undefined): CaseStep[] {
  const flat: CaseStep[] = [];
  const visit = (node: CaseStep): void => {
    if (node.stepType === 1) flat.push(node);
    for (const child of node.children || []) visit(child);
  };
  for (const node of nodes || []) visit(node);
  return flat;
}

function isValidCaseAssert(text: string): boolean {
  return Boolean(text.trim()) && !GENERIC_ASSERTION.test(text);
}

function isInlineEvidence(text: string): boolean {
  return INLINE_EVIDENCE.test(text) && !GENERIC_ASSERTION.test(text);
}

function formatBeijingTime(value: string | undefined): string {
  const date = new Date(String(value || ""));
  if (Number.isNaN(date.getTime())) return "未知（原始时间不可解析）";
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const valueOf = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || "00";
  return `${valueOf("year")}-${valueOf("month")}-${valueOf("day")} ${valueOf("hour")}:${valueOf("minute")}:${valueOf("second")}（北京时间）`;
}

export function scoreCaseStructure(caseStep: CaseStep[] | undefined): Record<string, unknown> {
  const steps = flattenSteps(caseStep);
  if (!steps.length) {
    return {
      actions: 0,
      fixed_waits: 0,
      visible_assertions: 0,
      unverified_interaction_chains: [],
      score_basis: {
        summary: "识别到 0 个业务动作、0 条有效断言、0 个固定等待",
        constraints: [{ type: "hard_gate", value: 0, reason: "Case没有可评分步骤", steps: [] }],
        scoring_steps: [],
      } satisfies ScoreBasis,
      deduction_evidence: [{ rule: "hard_gate", deduction: 100, reason: "Case没有可评分步骤", steps: [] }],
      deductions: { hard_gate: 100 },
      upper_bound: 0,
      score: 0,
    };
  }

  const facts: Fact[] = steps.map((step, index) => {
    const rawText = String(step.stepContext ?? "");
    const text = rawText.trim();
    const rawStepType = String(step.stepMidsceneKey ?? "");
    const key = rawStepType.toLowerCase();
    const validCaseAssert = (step.caseAssertList || []).some((item) => isValidCaseAssert(String(item.assertContext || "").trim()));
    const fixedWait = FIXED_WAIT.test(text) || key === "sleep" || key === "wait";
    const action = !ASSERTION_KEYS.has(key) && (
      DIRECT_INTERACTION_KEYS.has(key) || (ACTION_WORDS.test(text) && !fixedWait && !["aiwaitfor", "sleep", "wait"].includes(key))
    );
    const directInteraction = DIRECT_INTERACTION_KEYS.has(key);
    const inline = !action && isInlineEvidence(text);
    return {
      step_number: index + 1,
      step_type: rawStepType || "unknown",
      step_description: rawText,
      action,
      direct_interaction: directInteraction,
      fixed_wait: fixedWait,
      own_evidence: validCaseAssert || inline || key === "aitrackingassert",
    };
  });

  const actions = facts.filter((item) => item.action).length;
  const fixedWaits = facts.filter((item) => item.fixed_wait).length;
  const visibleAssertions = facts.reduce((sum, item) => {
    if (item.own_evidence) {
      const step = steps[item.step_number - 1];
      const validCount = (step?.caseAssertList || []).filter((a) => isValidCaseAssert(String(a.assertContext || "").trim())).length;
      return sum + (validCount > 0 ? validCount : 1);
    }
    return sum;
  }, 0);
  const toEvidenceStep = (item: Fact) => ({
    step_number: item.step_number,
    step_type: item.step_type,
    step_description: item.step_description,
  });
  const toScoreBasisStep = (item: Fact): ScoreBasisStep => ({
    ...toEvidenceStep(item),
    role: item.fixed_wait
      ? "固定等待"
      : item.action && item.own_evidence
        ? "业务动作（含有效断言）"
        : item.action
          ? "业务动作"
          : item.own_evidence
            ? "有效断言"
            : "其他步骤",
  });
  const scoringSteps = facts.map(toScoreBasisStep);

  const unverifiedInteractionChains: UnverifiedInteractionChain[] = [];
  let directInteractionChain: number[] = [];
  const flushDirectInteractionChain = (): void => {
    if (directInteractionChain.length >= 3) {
      const deduction = Math.min(10 + (directInteractionChain.length - 3) * 5, 20);
      unverifiedInteractionChains.push({ step_numbers: directInteractionChain, deduction });
    }
    directInteractionChain = [];
  };
  for (const item of facts) {
    if (item.own_evidence || !item.direct_interaction) {
      flushDirectInteractionChain();
      continue;
    }
    directInteractionChain.push(item.step_number);
  }
  flushDirectInteractionChain();

  const factByStepNumber = new Map(facts.map((item) => [item.step_number, item]));

  if (actions === 0 && fixedWaits > 0 && visibleAssertions === 0) {
    return {
      actions,
      fixed_waits: fixedWaits,
      visible_assertions: visibleAssertions,
      unverified_interaction_chains: unverifiedInteractionChains,
      score_basis: {
        summary: `识别到 ${actions} 个业务动作、${visibleAssertions} 条有效断言、${fixedWaits} 个固定等待`,
        constraints: [{
          type: "hard_gate",
          value: 0,
          reason: "只有固定等待，缺少动作和有效断言",
          steps: scoringSteps.filter((item) => item.role === "固定等待"),
        }],
        scoring_steps: scoringSteps,
      } satisfies ScoreBasis,
      deduction_evidence: [{
        rule: "hard_gate",
        deduction: 100,
        reason: "只有固定等待，缺少动作和有效断言",
        steps: facts.filter((item) => item.fixed_wait).map(toEvidenceStep),
      }],
      deductions: { hard_gate: 100 },
      upper_bound: 0,
      score: 0,
    };
  }

  const rawDeductions: Record<string, number> = {
    fixed_wait: Math.min(fixedWaits * 10, 20),
    unverified_interaction_chain: unverifiedInteractionChains.reduce((total, chain) => total + chain.deduction, 0),
    missing_assertion: visibleAssertions === 0 ? 18 : 0,
  };
  const deductions = Object.fromEntries(Object.entries(rawDeductions).filter(([, value]) => value));
  const deductionEvidence: DeductionEvidence[] = [];
  if (rawDeductions.fixed_wait > 0) {
    deductionEvidence.push({
      rule: "fixed_wait",
      deduction: rawDeductions.fixed_wait,
      reason: "步骤描述包含固定等待时长",
      steps: facts.filter((item) => item.fixed_wait).map(toEvidenceStep),
    });
  }
  for (const chain of unverifiedInteractionChains) {
    deductionEvidence.push({
      rule: "unverified_interaction_chain",
      deduction: chain.deduction,
      reason: "连续直接交互步骤之间没有有效证据",
      steps: chain.step_numbers.map((stepNumber) => toEvidenceStep(factByStepNumber.get(stepNumber)!)),
    });
  }
  if (rawDeductions.missing_assertion > 0) {
    deductionEvidence.push({ rule: "missing_assertion", deduction: rawDeductions.missing_assertion, reason: "未发现有效断言", steps: [] });
  }
  const upperBound = actions && visibleAssertions ? 100 : actions ? 65 : visibleAssertions ? 30 : 0;
  const scoreConstraints: ScoreConstraint[] = [];
  if (upperBound < 100) {
    const reason = actions
      ? "有业务动作，但未发现有效断言"
      : visibleAssertions
        ? "只有有效断言，没有业务动作"
        : "未识别到业务动作或有效断言";
    const relevantSteps = actions
      ? scoringSteps.filter((item) => item.role === "业务动作" || item.role === "业务动作（含有效断言）")
      : visibleAssertions
        ? scoringSteps.filter((item) => item.role === "有效断言" || item.role === "业务动作（含有效断言）")
        : scoringSteps;
    scoreConstraints.push({ type: "upper_bound", value: upperBound, reason, steps: relevantSteps });
  }
  const scoreBasis: ScoreBasis = {
    summary: `识别到 ${actions} 个业务动作、${visibleAssertions} 条有效断言、${fixedWaits} 个固定等待`,
    constraints: scoreConstraints,
    scoring_steps: scoringSteps,
  };
  const score = Math.min(Math.max(0, 100 - Object.values(rawDeductions).reduce((total, value) => total + value, 0)), upperBound);
  return {
    actions,
    fixed_waits: fixedWaits,
    visible_assertions: visibleAssertions,
    unverified_interaction_chains: unverifiedInteractionChains,
    score_basis: scoreBasis,
    deduction_evidence: deductionEvidence,
    deductions,
    upper_bound: upperBound,
    score,
  };
}
