import type {
  ApiError,
  Entry,
  EntryEdit,
  ExportRequest,
  GlossaryTerm,
  JobState,
  McVersion,
  MemoryStats,
  ModSummary,
  ProviderConfig,
  ProviderStatus,
  ProviderTestResult,
  CreateJobRequest,
  RetranslateRequest,
  Settings,
} from '@mct/shared';
import { chunkFiles } from '../lib/pickFiles';

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '알 수 없는 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.';
}

async function toError(res: Response): Promise<ApiRequestError> {
  try {
    const body = (await res.json()) as Partial<ApiError>;
    return new ApiRequestError(body.error ?? 'http_error', body.message ?? `서버가 오류를 돌려줬어요 (${res.status}).`, res.status);
  } catch {
    return new ApiRequestError('http_error', `서버가 오류를 돌려줬어요 (${res.status}).`, res.status);
  }
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiRequestError('network', '번역기에 연결할 수 없어요. 번역기가 켜져 있는지 확인해 주세요.', 0);
  }
  if (!res.ok) throw await toError(res);
  return res;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await send(path, init);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export interface EntryQuery {
  uploadId?: string;
  status?: string;
  q?: string;
  offset: number;
  limit: number;
}

export interface UploadResult {
  mods: ModSummary[];
  rejected: { fileName: string; reason: string }[];
}

export interface DownloadResult {
  blob: Blob;
  fileName: string;
}

async function download(path: string, init: RequestInit, fallbackName: string): Promise<DownloadResult> {
  const res = await send(path, init);
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  let fileName = fallbackName;
  try {
    fileName = encoded ? decodeURIComponent(encoded) : (plain ?? fallbackName);
  } catch {
    fileName = plain ?? fallbackName;
  }
  return { blob: await res.blob(), fileName };
}

export const api = {
  health: () => json<{ ok: true; version: string }>('/api/health'),
  providers: () => json<ProviderStatus[]>('/api/providers'),
  models: (cfg: ProviderConfig) => json<{ models: string[] }>('/api/providers/models', jsonBody('POST', cfg)),
  testProvider: (cfg: ProviderConfig) => json<ProviderTestResult>('/api/providers/test', jsonBody('POST', cfg)),

  mods: () => json<ModSummary[]>('/api/mods'),
  /** Uploads in several requests; `onProgress` receives the number of files sent so far. */
  uploadMods: async (files: File[], onProgress?: (done: number) => void): Promise<UploadResult> => {
    const all: UploadResult = { mods: [], rejected: [] };
    let done = 0;
    for (const chunk of chunkFiles(files)) {
      const form = new FormData();
      for (const f of chunk) form.append('files', f);
      const r = await json<UploadResult>('/api/mods', { method: 'POST', body: form });
      all.mods.push(...r.mods);
      all.rejected.push(...r.rejected);
      done += chunk.length;
      onProgress?.(done);
    }
    return all;
  },
  clearMods: () => json<void>('/api/mods', { method: 'DELETE' }),
  removeMod: (uploadId: string) => json<void>(`/api/mods/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }),

  createJob: (req: CreateJobRequest) => json<{ jobId: string }>('/api/jobs', jsonBody('POST', req)),
  job: (jobId: string) => json<JobState>(`/api/jobs/${encodeURIComponent(jobId)}`),
  cancelJob: (jobId: string) => json<JobState>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
  entries: (jobId: string, query: EntryQuery) => {
    const p = new URLSearchParams();
    if (query.uploadId) p.set('uploadId', query.uploadId);
    if (query.status) p.set('status', query.status);
    if (query.q) p.set('q', query.q);
    p.set('offset', String(query.offset));
    p.set('limit', String(query.limit));
    return json<{ total: number; items: Entry[] }>(`/api/jobs/${encodeURIComponent(jobId)}/entries?${p}`);
  },
  editEntry: (jobId: string, edit: EntryEdit) =>
    json<Entry>(`/api/jobs/${encodeURIComponent(jobId)}/entries`, jsonBody('PATCH', edit)),
  retranslate: (jobId: string, req: RetranslateRequest) =>
    json<JobState>(`/api/jobs/${encodeURIComponent(jobId)}/retranslate`, jsonBody('POST', req)),

  versions: () => json<McVersion[]>('/api/versions'),
  exportPack: (req: ExportRequest) =>
    download('/api/export/resource-pack', jsonBody('POST', req), `${req.packName || 'MCT_Korean_Pack'}.zip`),

  exportOverlay: (jobId: string, packName?: string) =>
    download('/api/export/overlay', jsonBody('POST', { jobId, packName }), 'modpack_files.zip'),

  glossary: () => json<GlossaryTerm[]>('/api/glossary'),
  saveGlossary: (terms: GlossaryTerm[]) => json<GlossaryTerm[]>('/api/glossary', jsonBody('PUT', terms)),
  builtinGlossary: () => json<GlossaryTerm[]>('/api/glossary/builtin'),
  settings: () => json<Settings & { defaultStyleGuide: string }>('/api/settings'),
  saveSettings: (s: Settings) => json<Settings>('/api/settings', jsonBody('PUT', s)),
  memoryStats: () => json<MemoryStats>('/api/memory/stats'),
  exportMemory: () => download('/api/memory/export', { method: 'GET' }, 'mct-ark.json'),
  importMemory: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return json<{ imported: number; skipped: number }>('/api/memory/import', { method: 'POST', body: form });
  },
};

/** Saves a blob through a temporary link. */
export function saveBlob({ blob, fileName }: DownloadResult): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
