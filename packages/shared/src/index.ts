/**
 * API contract between apps/server and apps/web. Owned by PM (see docs/PLAN.md).
 * All endpoints are under `/api`. Errors: HTTP 4xx/5xx with body `ApiError`.
 */

export interface ApiError {
  error: string; // machine code, e.g. "provider_unavailable"
  message: string; // human readable (Korean preferred)
}

// ---------- Providers ----------
export type ProviderId =
  | 'claude-cli'
  | 'codex-cli'
  | 'gemini-cli'
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'gemini'
  | 'ollama'
  | 'mock'; // only when MCT_ENABLE_MOCK=1

export interface ProviderStatus {
  id: ProviderId;
  kind: 'api' | 'cli';
  label: string;
  available: boolean; // cli: binary found; api: always true
  version?: string; // cli version string
  detail?: string; // install hint / reason unavailable (Korean)
  needsApiKey: boolean;
  hasEnvApiKey: boolean; // key found in environment variable
  supportsBaseUrl: boolean; // ollama/openrouter custom endpoints
  defaultModel?: string;
  defaultConcurrency: number;
}

/** Credentials/config sent with model listing, testing, and job creation. Never persisted. */
export interface ProviderConfig {
  id: ProviderId;
  model?: string; // CLI: optional (uses CLI default when absent)
  apiKey?: string;
  baseUrl?: string;
}

// GET  /api/providers                 -> ProviderStatus[]
// POST /api/providers/models  body ProviderConfig -> { models: string[] }
// POST /api/providers/test    body ProviderConfig -> ProviderTestResult
export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  sample?: { source: string; target: string };
  message?: string;
}

// ---------- Mods ----------
export type ModLoader = 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'unknown';

export interface LangFileSummary {
  namespace: string; // assets/<namespace>/...
  kind: 'lang' | 'patchouli' | 'quest' | 'script'; // quest/script: text written directly in FTB Quests / KubeJS files
  format: 'json' | 'lang' | 'snbt' | 'js'; // .lang = legacy key=value (<=1.12)
  sourceLang: string; // e.g. "en_us"
  entries: number;
  existingTargetEntries: number; // entries already present in target lang (ko_kr)
}

/** Present when the upload is a modpack (or resource pack) instead of a single mod. */
export interface PackInfo {
  format: 'curseforge' | 'modrinth' | 'folder'; // folder: an instance folder or any zip with its files
  mcVersion?: string;
  listedMods: number; // mods the pack file only references (they are downloaded by the launcher)
  bundledMods: number; // mod jars found inside; each one is returned as its own ModSummary
}

export interface ModSummary {
  uploadId: string;
  fileName: string;
  modId: string;
  name: string;
  version: string;
  loader: ModLoader;
  langFiles: LangFileSummary[];
  totalEntries: number;
  existingCoverage: number; // 0..1 share of source keys already in target lang
  warnings?: string[]; // e.g. unparsable lang files that were skipped (added by backend; optional)
  pack?: PackInfo;
}

// POST   /api/mods (multipart, field "files", multiple .jar/.zip/.mrpack) -> { mods: ModSummary[]; rejected: { fileName: string; reason: string }[] }
// GET    /api/mods                  -> ModSummary[]
// DELETE /api/mods/:uploadId        -> 204
// DELETE /api/mods                  -> 204 (removes every upload)

// ---------- Jobs ----------
export interface JobOptions {
  targetLang: string; // "ko_kr"
  mode: 'missing-only' | 'all';
  useMemory: boolean;
  twoPhase: boolean; // names first -> glossary -> rest
  reviewPass: boolean; // LLM QA pass flags suspicious entries
  batchSize: number; // entries per request, default 40
  concurrency: number; // parallel requests
}

export interface CreateJobRequest {
  uploadIds: string[];
  provider: ProviderConfig;
  options: JobOptions;
}
// POST /api/jobs body CreateJobRequest -> { jobId: string }

export type JobStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
export type JobPhase = 'analyze' | 'names' | 'texts' | 'review' | 'done';

export interface ModProgress {
  uploadId: string;
  modId: string;
  name: string;
  total: number;
  done: number; // translated + memory + existing + skipped + failed
  failed: number;
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
}

export interface JobState {
  jobId: string;
  status: JobStatus;
  phase: JobPhase;
  provider: { id: ProviderId; model?: string };
  options: JobOptions;
  mods: ModProgress[];
  counts: Record<EntryStatus, number>;
  overlayFiles: number; // files a resource pack cannot carry (quests, scripts); see /api/export/overlay
  startedAt: string; // ISO
  finishedAt?: string;
  error?: string;
  /** Last <=200 log events, oldest first, so reconnecting clients can restore the log. */
  recentLogs: Extract<JobEvent, { type: 'log' }>[];
}

// GET  /api/jobs/:jobId          -> JobState
// GET  /api/jobs/:jobId/events   -> text/event-stream of JobEvent (each `data:` line is JSON)
// POST /api/jobs/:jobId/cancel   -> JobState
export type JobEvent =
  | { type: 'state'; state: JobState } // sent first on connect and on every status/phase change
  | { type: 'progress'; uploadId: string; done: number; total: number; failed: number }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string; at: string }
  | { type: 'done'; state: JobState };

// ---------- Entries / review ----------
export type EntryStatus =
  | 'pending'
  | 'translated' // by AI in this job
  | 'memory' // reused from translation memory
  | 'existing' // already in mod's own target lang file
  | 'human' // edited by user
  | 'flagged' // translated but review pass / validator raised concerns
  | 'failed' // could not produce a valid translation
  | 'skipped'; // nothing to translate (empty / placeholders only)

export interface Entry {
  uploadId: string;
  namespace: string;
  file: string; // path inside jar, identifies the lang file
  key: string;
  source: string;
  target: string | null;
  status: EntryStatus;
  issues: string[]; // validator / reviewer messages (Korean)
}

// GET   /api/jobs/:jobId/entries?uploadId=&status=a,b&q=&offset=0&limit=200 -> { total: number; items: Entry[] }
// PATCH /api/jobs/:jobId/entries body EntryEdit -> Entry   (status becomes 'human', saved to memory)
export interface EntryEdit {
  uploadId: string;
  file: string;
  key: string;
  target: string;
}
// POST /api/jobs/:jobId/retranslate body RetranslateRequest -> JobState (job resumes running)
// Entries being retranslated are returned by /entries with status 'pending'.
// POST /api/jobs returns 201 { jobId }.
// SSE stream stays open after 'done' (retranslate continues on it); clients may close on 'done'.
export interface RetranslateRequest {
  /** Explicit entries. */
  items?: { uploadId: string; file: string; key: string }[];
  /** Or: every entry matching the same filter as GET /entries (status/uploadId/q). Ignored when items is non-empty. */
  filter?: { uploadId?: string; status?: EntryStatus[]; q?: string };
}

// ---------- Export ----------
export interface McVersion {
  version: string;
  packFormat: number;
  legacyLang: boolean; // <=1.12 uses .lang files
}
// GET  /api/versions -> McVersion[] (newest first)
export interface ExportRequest {
  jobId: string;
  mcVersion?: string;
  packFormat?: number; // manual override when version unknown
  packName?: string; // default "MCT_Korean_Pack"
  includeFailed: boolean; // false: failed entries omitted (game falls back to English)
}
// POST /api/export/resource-pack body ExportRequest -> application/zip (Content-Disposition attachment)
// POST /api/export/overlay body { jobId, packName? } -> application/zip with translated quest/script/book files,
//   laid out relative to the modpack folder. 404 no_overlay when the job has none.

// ---------- Glossary / settings / memory (ark) ----------
export interface GlossaryTerm {
  id: string;
  source: string;
  target: string;
  note?: string;
  caseSensitive: boolean;
}
// GET /api/glossary -> GlossaryTerm[]
// PUT /api/glossary body GlossaryTerm[] (full replace; id may be "" for new) -> GlossaryTerm[]
// GET /api/glossary/builtin -> GlossaryTerm[] (read-only vanilla terms)

export interface Settings {
  styleGuide: string; // user-editable part of the prompt
}
// GET /api/settings -> Settings & { defaultStyleGuide: string }
// PUT /api/settings body Settings -> Settings

export interface MemoryStats {
  total: number;
  byOrigin: { ai: number; human: number; existing: number };
  mods: number;
  dbPath: string;
}
// GET  /api/memory/stats  -> MemoryStats
// GET  /api/memory/export -> application/json download ("mct-ark" v1)
// POST /api/memory/import (multipart field "file") -> { imported: number; skipped: number }

export interface ArkFileV1 {
  format: 'mct-ark';
  version: 1;
  exportedAt: string;
  entries: {
    sourceLang: string;
    targetLang: string;
    source: string;
    target: string;
    origin: 'ai' | 'human' | 'existing';
    modId?: string;
    key?: string;
    updatedAt: string;
  }[];
}

// GET /api/health -> { ok: true; version: string }
