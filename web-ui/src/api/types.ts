export type CaseSummary = {
  name: string;
  file: string;
  size: number;
  modifiedAt: string;
};

export type CaseListResponse = {
  dir: string;
  cases: CaseSummary[];
  dirs: string[];
};

export type CaseDetail = {
  file: string;
  content: string;
};

export type ArtifactReport = {
  name: string;
  file: string;
  modifiedAt: string;
};

export type ArtifactList = {
  reports: ArtifactReport[];
  shots: string[];
};

/** 一条 flow 项：动作或断言。断言保持独立步骤，通过 parentIndex 关联到上方动作。 */
export type ParsedStep = {
  index: number;
  keyword: string;
  value: string;
  params: Record<string, unknown>;
  kind: 'action' | 'assert';
  /** 断言所属动作的下标（仅用于视觉缩进） */
  parentIndex?: number | null;
  raw: Record<string, unknown>;
};

export type ParsedCase = {
  name: string;
  platform: string;
  aiModelName: string;
  goal: string;
  url: string;
  appId?: string;
  steps: ParsedStep[];
  meta: Record<string, unknown>;
  starter: Record<string, unknown>;
  taskName: string;
  raw: Record<string, unknown>;
};
