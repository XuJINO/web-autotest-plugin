import type { ArtifactList, CaseDetail, CaseListResponse, RunResult } from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const data = await response.json() as { error?: string; validationErrors?: { path: string; message: string; fix?: string }[] };
  if (!response.ok || (data && data.error)) {
    const validation = Array.isArray(data?.validationErrors)
      ? '\n' + data.validationErrors.map((item: { path: string; message: string; fix?: string }) => `${item.path}：${item.message}${item.fix ? `\n修复：${item.fix}` : ''}`).join('\n')
      : '';
    throw new Error(`${data?.error ?? `请求失败（${response.status}）`}${validation}`);
  }
  return data as T;
}

export const api = {
  listCases: (dir = '') => request<CaseListResponse>(`/api/cases?dir=${encodeURIComponent(dir)}`),
  getCase: (file: string) => request<CaseDetail>(`/api/case?file=${encodeURIComponent(file)}`),
  saveCase: (file: string, content: string) =>
    request<{ ok: boolean; file: string; content: string; caseId: string; assignedCaseId: boolean }>('/api/case', {
      method: 'PUT',
      body: JSON.stringify({ file, content }),
    }),
  runCase: (file: string, taskIndex = 0) => request<RunResult>('/api/run', { method: 'POST', body: JSON.stringify({ file, taskIndex }) }),
  listArtifacts: (dir = 'artifacts', caseId?: string) => request<ArtifactList>(`/api/artifacts?dir=${encodeURIComponent(dir)}${caseId ? `&caseId=${encodeURIComponent(caseId)}` : ''}`),
  /** 图片走同源直链，浏览器可直接 <img src> */
  imageUrl: (file: string) => `/api/image?file=${encodeURIComponent(file)}`,
  htmlUrl: (file: string) => `/api/raw?file=${encodeURIComponent(file)}`,
};
