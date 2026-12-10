import type { AudioAsset, CreateMatchedJobInput, Job, JobListItem, MatchPlan } from './types';
import { BACKEND_URL } from './config';

const BASE = `${BACKEND_URL}/api`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: isFormData ? init?.headers : { 'Content-Type': 'application/json', ...init?.headers },
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      (payload as { error?: { message?: string } }).error?.message ?? `Request failed (${response.status})`;
    throw new Error(message);
  }

  return payload as T;
}

export const api = {
  health: () => request<{ status: string; gemini: string }>('/health'),
  audioPreviewUrl: (assetId: string) => `${BASE}/media/source/${encodeURIComponent(assetId)}/preview`,

  uploadSource: (file: File) => {
    const body = new FormData();
    body.append('source', file);
    return request<{ audio: AudioAsset }>('/media/source', { method: 'POST', body });
  },

  uploadFromYouTube: (youtubeUrl: string) =>
    request<{ audio: AudioAsset }>('/media/source', {
      method: 'POST',
      body: JSON.stringify({ youtubeUrl }),
    }),

  planMatch: (url: string, audioAssetId: string) =>
    request<MatchPlan>('/match/plan', {
      method: 'POST',
      body: JSON.stringify({ url, audioAssetId }),
    }),

  createJob: (input: CreateMatchedJobInput) =>
    request<{ jobId: string; status: Job['status']; progress: Job['progress'] }>('/jobs', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getJob: (jobId: string) => request<Job>(`/jobs/${jobId}`),

  listJobs: () => request<{ jobs: JobListItem[] }>('/jobs?limit=24'),

  deleteJob: (jobId: string) => request<{ deleted: boolean }>(`/jobs/${jobId}`, { method: 'DELETE' }),

  videoUrl: (jobId: string) => `${BASE}/jobs/${jobId}/download`,
  thumbnailUrl: (jobId: string) => `${BASE}/jobs/${jobId}/thumbnail`,
};
