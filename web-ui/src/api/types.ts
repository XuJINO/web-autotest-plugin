export type CaseSummary = {
  id: string;
  name: string;
  file: string;
  size: number;
  modifiedAt: string;
  platform?: string;
  stepCount?: number;
  taskCount?: number;
};

export type CaseListResponse = {
  root: string;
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
  size?: number;
  caseId?: string;
  caseName?: string;
  sourceCase?: string | null;
  bound: boolean;
  status?: 'passed' | 'failed' | 'error';
  startedAt?: string;
  finishedAt?: string;
  stepCount?: number;
  passedCount?: number;
};

export type ArtifactShot = {
  name: string;
  file: string;
  modifiedAt: string;
};

export type ArtifactList = {
  dir: string;
  reports: ArtifactReport[];
  shots: ArtifactShot[];
  dirs: string[];
};

export type ParsedStep = {
  index: number;
  keyword: string;
  value: string;
  params: Record<string, unknown>;
  kind: 'action' | 'assert';
  parentIndex?: number | null;
  location?:
    | { type: 'flow'; index: number }
    | { type: 'nested-assert'; parentIndex: number; assertIndex: number; parentKeyword: string };
  raw?: Record<string, unknown>;
};

export type ParsedTask = {
  name: string;
  steps: ParsedStep[];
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
  tasks: ParsedTask[];
  meta: Record<string, unknown>;
  metaEntries: Record<string, unknown>[];
  metaIsArray: boolean;
  starter: Record<string, unknown>;
  starterKey: string;
  entryKey: string;
  taskName: string;
  raw: Record<string, unknown>;
};

export type RunStep = {
  index: number;
  keyword: string;
  description: string;
  status: 'passed' | 'failed';
  durationMs: number;
  actual?: string;
  expected?: string;
  screenshot?: string;
  error?: string;
};

export type RunResult = {
  status: 'passed' | 'failed' | 'error';
  caseName: string;
  platform: string;
  url: string;
  startedAt: string;
  finishedAt: string;
  steps: RunStep[];
  error?: string;
  report?: { path: string; fileUrl: string; relativePath: string };
  artifactDir?: string;
};
