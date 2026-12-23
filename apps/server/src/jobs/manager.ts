import { randomUUID } from 'node:crypto';
import type {
  Entry, EntryEdit, EntryStatus, JobEvent, JobOptions, JobPhase, JobState, JobStatus, ModProgress, ProviderConfig,
} from '@mct/shared';
import type { AppConfig } from '../config';
import type { Store } from '../db/store';
import { BUILTIN_GLOSSARY } from '../quality/glossary';
import { runPipeline, type PipelineEntry } from '../quality/pipeline';
import { placeholderSignature } from '../quality/placeholders';
import type { LangFileData, ModData } from '../jar/analyze';
import type { ModRegistry } from '../mods/registry';
import type { ProviderRegistry } from '../providers/registry';
import type { TranslationProvider } from '../providers/types';
import { HttpError, isAbort } from '../util/errors';

export interface JobEntry extends PipelineEntry {
  uploadId: string;
  namespace: string;
  file: string;
  fileData: LangFileData;
  version: string;
  counted: EntryStatus;
  order: number;
}

interface ModRun {
  uploadId: string;
  modId: string;
  name: string;
  total: number;
  counts: Record<EntryStatus, number>;
  cancelled: boolean;
}

const STATUSES: EntryStatus[] = ['pending', 'translated', 'memory', 'existing', 'human', 'flagged', 'failed', 'skipped'];
const emptyCounts = (): Record<EntryStatus, number> => Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<EntryStatus, number>;

export const refOf = (uploadId: string, file: string, key: string) => `${uploadId}\u0000${file}\u0000${key}`;

export class Job {
  readonly id = randomUUID();
  status: JobStatus = 'queued';
  phase: JobPhase = 'analyze';
  startedAt = new Date().toISOString();
  finishedAt?: string;
  error?: string;
  entries: JobEntry[] = [];
  byRef = new Map<string, JobEntry>();
  mods: ModRun[] = [];
  overlayFiles = 0;
  logs: JobEvent[] = [];
  listeners = new Set<(ev: JobEvent) => void>();
  controller = new AbortController();
  running?: Promise<void>;

  constructor(
    readonly provider: ProviderConfig, // contains apiKey: memory only, never serialized
    readonly options: JobOptions,
    readonly targetLang: string,
  ) {}

  counts(): Record<EntryStatus, number> {
    const c = emptyCounts();
    for (const m of this.mods) for (const s of STATUSES) c[s] += m.counts[s];
    return c;
  }

  modProgress(m: ModRun): ModProgress {
    const done = m.total - m.counts.pending;
    let status: ModProgress['status'];
    if (m.counts.pending === 0) status = m.total > 0 && m.counts.failed === m.total ? 'failed' : 'done';
    else if (m.cancelled) status = 'cancelled';
    else if (this.status === 'running') status = 'running';
    else status = 'pending';
    return { uploadId: m.uploadId, modId: m.modId, name: m.name, total: m.total, done, failed: m.counts.failed, status };
  }

  state(): JobState {
    return {
      jobId: this.id,
      status: this.status,
      phase: this.phase,
      provider: { id: this.provider.id, ...(this.provider.model ? { model: this.provider.model } : {}) },
      options: this.options,
      mods: this.mods.map((m) => this.modProgress(m)),
      counts: this.counts(),
      overlayFiles: this.overlayFiles,
      startedAt: this.startedAt,
      ...(this.finishedAt ? { finishedAt: this.finishedAt } : {}),
      ...(this.error ? { error: this.error } : {}),
      recentLogs: this.logs.filter((l): l is Extract<JobEvent, { type: 'log' }> => l.type === 'log').slice(-200),
    };
  }

  emit(ev: JobEvent): void {
    if (ev.type === 'log') {
      this.logs.push(ev);
      if (this.logs.length > 200) this.logs.shift();
    }
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch {
        /* a broken listener must not break the job */
      }
    }
  }

  /** Re-count changed entries into per-mod counters and publish progress. */
  touch(changed: JobEntry[]): void {
    const byId = new Map(this.mods.map((m) => [m.uploadId, m]));
    const mods = new Set<ModRun>();
    for (const e of changed) {
      const m = byId.get(e.uploadId);
      if (!m || e.counted === e.status) continue;
      m.counts[e.counted]--;
      m.counts[e.status]++;
      e.counted = e.status;
      mods.add(m);
    }
    for (const m of mods) {
      const p = this.modProgress(m);
      this.emit({ type: 'progress', uploadId: m.uploadId, done: p.done, total: p.total, failed: p.failed });
    }
  }

  log(level: 'info' | 'warn' | 'error', message: string): void {
    this.emit({ type: 'log', level, message, at: new Date().toISOString() });
  }

  setPhase(phase: JobPhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.emit({ type: 'state', state: this.state() });
  }

  toEntry(e: JobEntry): Entry {
    return {
      uploadId: e.uploadId, namespace: e.namespace, file: e.file, key: e.key,
      source: e.source, target: e.target, status: e.status, issues: e.issues,
    };
  }
}

/** Translations found in the uploaded mods, for the keys a modpack redefines. */
function modTranslations(uploads: ModData[], wanted: Map<string, Set<string>>): Map<string, { source: string; target: string }> {
  const out = new Map<string, { source: string; target: string }>();
  for (const m of uploads) {
    if (m.packExisting) continue;
    for (const f of m.files) {
      const keys = f.kind === 'lang' ? wanted.get(f.namespace) : undefined;
      if (!keys) continue;
      for (const [k, source] of f.entries) {
        const target = f.existing.get(k);
        if (target !== undefined && keys.has(k)) out.set(`${f.namespace}\u0000${k}`, { source, target });
      }
    }
  }
  return out;
}

const MAX_JOBS = 20;

export interface CreateJobInput {
  uploadIds: string[];
  provider: ProviderConfig;
  options: JobOptions;
}

export class JobManager {
  private jobs = new Map<string, Job>();

  constructor(
    private cfg: AppConfig,
    private store: Store,
    private providers: ProviderRegistry,
    private mods: ModRegistry,
  ) {}

  get(id: string): Job {
    const j = this.jobs.get(id);
    if (!j) throw new HttpError(404, 'job_not_found', '작업을 찾을 수 없습니다.');
    return j;
  }

  async create(input: CreateJobInput): Promise<Job> {
    const provider = await this.providers.assertUsable(input.provider);
    const target = input.options.targetLang.toLowerCase();
    const job = new Job(input.provider, { ...input.options, targetLang: target }, target);

    const uploads = [...new Set(input.uploadIds)].map((id) => {
      const mod = this.mods.get(id, target);
      if (!mod) throw new HttpError(404, 'mod_not_found', `업로드를 찾을 수 없습니다: ${id}`);
      return mod;
    });
    // Modpacks first: what a pack says about a mod wins over the mod's own files, as it does in the game.
    uploads.sort((a, b) => Number(!!b.packExisting) - Number(!!a.packExisting));
    const packKeys = new Map<string, Set<string>>();
    const packExisting = new Map<string, Map<string, string>>();
    for (const m of uploads) {
      if (!m.packExisting) continue;
      for (const f of m.files) if (f.kind === 'lang') packKeys.set(f.namespace, new Set([...(packKeys.get(f.namespace) ?? []), ...f.entries.keys()]));
      for (const [ns, map] of m.packExisting) packExisting.set(ns, new Map([...map, ...(packExisting.get(ns) ?? [])]));
    }
    const fromMods = packKeys.size ? modTranslations(uploads, packKeys) : undefined;

    for (const mod of uploads) {
      const { uploadId } = mod;
      const run: ModRun = { uploadId, modId: mod.modId, name: mod.name, total: 0, counts: emptyCounts(), cancelled: false };
      for (const f of mod.files) {
        if (f.overlay) job.overlayFiles++;
        for (const [key, source] of f.entries) {
          let existing = f.existing.get(key);
          if (f.kind === 'lang' && mod.packExisting) {
            // the pack repeats a mod's text unchanged: the mod's own translation still fits
            const own = fromMods?.get(`${f.namespace}\u0000${key}`);
            if (existing === undefined && own?.source === source) existing = own.target;
          } else if (f.kind === 'lang') {
            if (packKeys.get(f.namespace)?.has(key)) continue;
            existing = packExisting.get(f.namespace)?.get(key) ?? existing;
          }
          const e: JobEntry = {
            id: refOf(uploadId, f.path, key),
            groupId: `${uploadId}\u0000${f.path}`,
            modKey: uploadId,
            modName: mod.name,
            modId: mod.modId,
            sourceLang: f.sourceLang,
            key,
            source,
            existing,
            target: null,
            status: 'pending',
            issues: [],
            uploadId,
            namespace: f.namespace,
            file: f.path,
            fileData: f,
            version: mod.version,
            counted: 'pending',
            order: job.entries.length,
          };
          job.entries.push(e);
          job.byRef.set(e.id, e);
          run.total++;
          run.counts.pending++;
        }
      }
      job.mods.push(run);
    }
    this.jobs.set(job.id, job);
    this.evict();
    job.running = this.start(job, provider, job.options);
    return job;
  }

  private evict(): void {
    if (this.jobs.size <= MAX_JOBS) return;
    for (const [id, j] of this.jobs) {
      if (this.jobs.size <= MAX_JOBS) break;
      if (j.status !== 'running' && j.status !== 'queued') this.jobs.delete(id);
    }
  }

  private start(job: Job, provider: TranslationProvider, options: JobOptions): Promise<void> {
    job.controller = new AbortController();
    job.status = 'running';
    job.error = undefined;
    job.finishedAt = undefined;
    for (const m of job.mods) m.cancelled = false;
    job.emit({ type: 'state', state: job.state() });
    const signal = job.controller.signal;
    const changedAll = (list: PipelineEntry[]) => job.touch(list as JobEntry[]);

    return (async () => {
      try {
        await runPipeline(job.entries, options, {
          llm: (prompt, sig) => provider.translate(prompt, job.provider, sig),
          memoryLookup: (s, t, src) => this.store.lookup(s, t, src),
          builtinGlossary: BUILTIN_GLOSSARY,
          userGlossary: this.store.listGlossary(),
          styleGuide: this.store.getStyleGuide(),
          signal,
          onPhase: (p) => job.setPhase(p),
          onLog: (l, m) => job.log(l, m),
          onEntries: changedAll,
          onSettled: (list) => this.saveToMemory(job, list as JobEntry[]),
        });
        job.status = 'completed';
        job.phase = 'done';
      } catch (e) {
        if (isAbort(e) || signal.aborted) {
          job.status = 'cancelled';
          for (const m of job.mods) m.cancelled = m.counts.pending > 0;
          job.log('warn', '작업이 취소되었습니다.');
        } else {
          job.status = 'failed';
          job.error = (e as Error).message;
          job.log('error', `작업 실패: ${job.error}`);
        }
      } finally {
        job.finishedAt = new Date().toISOString();
        const state = job.state();
        job.emit({ type: 'state', state });
        job.emit({ type: 'done', state });
      }
    })();
  }

  private saveToMemory(job: Job, list: JobEntry[]): void {
    try {
      this.store.upsertMany(
        list
          .filter((e) => e.target && (e.status === 'translated' || e.status === 'existing'))
          .map((e) => ({
            sourceLang: e.sourceLang,
            targetLang: job.targetLang,
            source: e.source,
            target: e.target!,
            origin: e.status === 'existing' ? ('existing' as const) : ('ai' as const),
            modId: e.modId,
            key: e.key,
            version: e.version,
            provider: job.provider.id,
            model: job.provider.model,
          })),
      );
    } catch (err) {
      job.log('error', `번역 메모리 저장 실패: ${(err as Error).message}`);
    }
  }

  /** true while any translation is queued or running */
  hasActive(): boolean {
    return [...this.jobs.values()].some((j) => j.status === 'running' || j.status === 'queued');
  }

  /** Stop everything (used on shutdown so that no CLI child process is left behind). */
  async cancelAll(): Promise<void> {
    await Promise.all([...this.jobs.keys()].map((id) => this.cancel(id)));
  }

  async cancel(id: string): Promise<JobState> {
    const job = this.get(id);
    if (job.status === 'running' || job.status === 'queued') {
      job.controller.abort();
      await job.running?.catch(() => {});
    }
    return job.state();
  }

  async retranslate(
    id: string,
    req: { items?: { uploadId: string; file: string; key: string }[]; filter?: { uploadId?: string; status?: EntryStatus[]; q?: string } },
  ): Promise<JobState> {
    const job = this.get(id);
    const items = req.items ?? [];
    if (job.status === 'running' || job.status === 'queued') throw new HttpError(409, 'job_busy', '작업이 아직 진행 중입니다.');
    const entries: JobEntry[] = [];
    if (items.length === 0) {
      if (!req.filter) throw new HttpError(400, 'invalid_request', 'items 또는 filter가 필요합니다.');
      entries.push(...this.filtered(job, req.filter));
      if (entries.length === 0) throw new HttpError(400, 'no_entries', '조건에 맞는 항목이 없습니다.');
    }
    for (const it of items) {
      const e = job.byRef.get(refOf(it.uploadId, it.file, it.key));
      if (!e) throw new HttpError(404, 'entry_not_found', `항목을 찾을 수 없습니다: ${it.key}`);
      entries.push(e);
    }
    const provider = await this.providers.assertUsable(job.provider);
    for (const e of entries) {
      e.status = 'pending';
      e.target = null;
      e.issues = [];
    }
    job.touch(entries);
    const options: JobOptions = { ...job.options, mode: 'all', useMemory: false };
    job.running = this.start(job, provider, options);
    return job.state();
  }

  patchEntry(id: string, edit: EntryEdit): Entry {
    const job = this.get(id);
    const e = job.byRef.get(refOf(edit.uploadId, edit.file, edit.key));
    if (!e) throw new HttpError(404, 'entry_not_found', '항목을 찾을 수 없습니다.');
    e.target = edit.target;
    e.status = 'human';
    e.issues =
      placeholderSignature(e.source) === placeholderSignature(edit.target)
        ? []
        : ['원문의 서식/플레이스홀더(%s, §a, {0} 등)와 수정본이 다릅니다. 확인하세요.'];
    job.touch([e]);
    this.store.upsertMany([
      {
        sourceLang: e.sourceLang, targetLang: job.targetLang, source: e.source, target: edit.target, origin: 'human',
        modId: e.modId, key: e.key, version: e.version,
      },
    ]);
    return job.toEntry(e);
  }

  private filtered(job: Job, q: { uploadId?: string; status?: EntryStatus[]; q?: string }): JobEntry[] {
    const needle = q.q?.toLowerCase();
    return job.entries.filter(
      (e) =>
        (!q.uploadId || e.uploadId === q.uploadId) &&
        (!q.status || q.status.includes(e.status)) &&
        (!needle ||
          e.key.toLowerCase().includes(needle) ||
          e.source.toLowerCase().includes(needle) ||
          (e.target ?? '').toLowerCase().includes(needle)),
    );
  }

  listEntries(
    id: string,
    q: { uploadId?: string; status?: EntryStatus[]; q?: string; offset: number; limit: number },
  ): { total: number; items: Entry[] } {
    const job = this.get(id);
    const rank = (s: EntryStatus) => (s === 'failed' ? 0 : s === 'flagged' ? 1 : 2);
    let list = this.filtered(job, q);
    // failed/flagged first, otherwise stable original order
    list = list.sort((a, b) => rank(a.status) - rank(b.status) || a.order - b.order);
    return { total: list.length, items: list.slice(q.offset, q.offset + q.limit).map((e) => job.toEntry(e)) };
  }
}
