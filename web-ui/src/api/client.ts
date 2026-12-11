import type { ArtifactList, CaseDetail, CaseListResponse } from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const data = await response.json();
  if (!response.ok || (data && data.error)) {
    throw new Error(data?.error ?? `请求失败（${response.status}）`);
  }
  return data as T;
}

export const api = {
  listCases: (dir = '') => request<CaseListResponse>(`/api/cases?dir=${encodeURIComponent(dir)}`),
  getCase: (file: string) => request<CaseDetail>(`/api/case?file=${encodeURIComponent(file)}`),
  saveCase: (file: string, content: string) =>
    request<{ ok: boolean; file: string }>('/api/case', {
      method: 'PUT',
      body: JSON.stringify({ file, content }),
    }),
  listArtifacts: (dir = '') => request<ArtifactList>(`/api/artifacts?dir=${encodeURIComponent(dir)}`),
  /** 图片走同源直链，浏览器可直接 <img src> */
  imageUrl: (file: string) => `/api/image?file=${encodeURIComponent(file)}`,
  htmlUrl: (file: string) => `/api/raw?file=${encodeURIComponent(file)}`,
};
