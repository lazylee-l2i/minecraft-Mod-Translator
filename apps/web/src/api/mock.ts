/**
 * In-app fake backend. Only installed when VITE_MOCK=1 (dev) or explicitly from tests.
 * It patches `fetch` and `EventSource` so the app code path stays identical to production.
 */
import type {
  Entry,
  EntryStatus,
  GlossaryTerm,
  JobEvent,
  JobOptions,
  JobState,
  ModSummary,
  ProviderStatus,
  CreateJobRequest,
} from '@mct/shared';

interface MockJob {
  state: JobState;
  entries: Entry[];
  listeners: Set<(e: JobEvent) => void>;
  timer?: ReturnType<typeof setInterval>;
}

interface MockDb {
  mods: ModSummary[];
  jobs: Map<string, MockJob>;
  glossary: GlossaryTerm[];
  styleGuide: string;
  seq: number;
}

export const MOCK_DEFAULT_STYLE =
  '마인크래프트 한국어판의 공식 표기를 따릅니다.\n아이템과 블록 이름은 명사형으로 짧게 씁니다.\n화면에 나오는 문구는 간결한 해요체 대신 평서체로 씁니다.';

export const mockConfig = { tickMs: 120, step: 40 };

let db: MockDb = freshDb();

function freshDb(): MockDb {
  return { mods: [], jobs: new Map(), glossary: [], styleGuide: MOCK_DEFAULT_STYLE, seq: 1 };
}

export function resetMock(): void {
  for (const job of db.jobs.values()) clearInterval(job.timer);
  db = freshDb();
}

const PROVIDERS: ProviderStatus[] = [
  {
    id: 'claude-cli', kind: 'cli', label: 'Claude Code', available: true, version: '2.1.0 (Claude Code)',
    needsApiKey: false, hasEnvApiKey: false, supportsBaseUrl: false, defaultModel: undefined, defaultConcurrency: 1,
  },
  {
    id: 'codex-cli', kind: 'cli', label: 'Codex CLI', available: false,
    detail: '설치되어 있지 않아요. 터미널에서 `npm i -g @openai/codex` 를 실행한 뒤 이 화면에서 다시 확인해 주세요.',
    needsApiKey: false, hasEnvApiKey: false, supportsBaseUrl: false, defaultConcurrency: 1,
  },
  {
    id: 'gemini-cli', kind: 'cli', label: 'Gemini CLI', available: false,
    detail: '설치되어 있지 않아요. 터미널에서 `npm i -g @google/gemini-cli` 를 실행한 뒤 다시 확인해 주세요.',
    needsApiKey: false, hasEnvApiKey: false, supportsBaseUrl: false, defaultConcurrency: 1,
  },
  { id: 'anthropic', kind: 'api', label: 'Anthropic (Claude API)', available: true, needsApiKey: true, hasEnvApiKey: false, supportsBaseUrl: false, defaultModel: 'claude-sonnet-4-5', defaultConcurrency: 3 },
  { id: 'openai', kind: 'api', label: 'OpenAI', available: true, needsApiKey: true, hasEnvApiKey: true, supportsBaseUrl: false, defaultModel: 'gpt-5-mini', defaultConcurrency: 3 },
  { id: 'openrouter', kind: 'api', label: 'OpenRouter', available: true, needsApiKey: true, hasEnvApiKey: false, supportsBaseUrl: true, defaultConcurrency: 3 },
  { id: 'gemini', kind: 'api', label: 'Google Gemini (API)', available: true, needsApiKey: true, hasEnvApiKey: false, supportsBaseUrl: false, defaultModel: 'gemini-2.5-flash', defaultConcurrency: 3 },
  { id: 'ollama', kind: 'api', label: 'Ollama (내 컴퓨터)', available: true, needsApiKey: false, hasEnvApiKey: false, supportsBaseUrl: true, defaultConcurrency: 1 },
];

const VERSIONS = [
  { version: '1.21.4', packFormat: 46, legacyLang: false },
  { version: '1.20.1', packFormat: 15, legacyLang: false },
  { version: '1.16.5', packFormat: 6, legacyLang: false },
  { version: '1.12.2', packFormat: 3, legacyLang: true },
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function makeMod(file: { name: string }, seq: number): ModSummary {
  const h = hash(file.name);
  const base = file.name.replace(/\.(jar|zip|mrpack)$/i, '');
  const entries = 120 + (h % 2400);
  const existing = h % 3 === 0 ? Math.floor(entries * 0.4) : 0;
  const loaders = ['fabric', 'forge', 'neoforge', 'quilt'] as const;
  const modId = base.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'mod';
  return {
    uploadId: `up-${seq}-${h.toString(16)}`,
    fileName: file.name,
    modId,
    name: base.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    version: `1.${h % 9}.${h % 5}`,
    loader: loaders[h % loaders.length] ?? 'fabric',
    langFiles: [{ namespace: modId, kind: 'lang', format: 'json', sourceLang: 'en_us', entries, existingTargetEntries: existing }],
    totalEntries: entries,
    existingCoverage: existing / entries,
    ...(/\.(zip|mrpack)$/i.test(file.name) ? { pack: { format: 'curseforge' as const, mcVersion: '1.20.1', listedMods: 40, bundledMods: 0 } } : {}),
  };
}

const NOUNS = ['Copper Pickaxe', 'Ruby Ore', 'Storage Crate', 'Mana Crystal', 'Iron Golem', 'Void Essence'];
const SENTENCES = [
  'Right-click to open the %s menu.',
  'Deals %d damage to nearby mobs.',
  '§aRestores §c%1$s§a hearts over %2$s seconds.',
  'Press <b>Shift</b> to see more details.',
  'Requires {0} experience levels.',
  'Place the block next to a furnace.',
];
const KOREAN = ['구리 곡괭이', '루비 광석', '보관 상자', '마나 수정', '철 골렘', '공허의 정수'];
const KOREAN_SENTENCES = [
  '우클릭하면 %s 메뉴가 열립니다.',
  '주변 몹에게 %d의 피해를 줍니다.',
  '§c%1$s§a 만큼 %2$s초 동안 체력을 회복합니다.',
  '<b>Shift</b>를 누르면 자세한 정보를 볼 수 있습니다.',
  '경험치 {0} 레벨이 필요합니다.',
  '화로 옆에 놓아 주세요.',
];

function buildEntries(mod: ModSummary): Entry[] {
  const file = `assets/${mod.modId}/lang/en_us.json`;
  const out: Entry[] = [];
  for (let i = 0; i < mod.totalEntries; i++) {
    const isName = i % 3 === 0;
    const n = i % NOUNS.length;
    const source = isName ? `${NOUNS[n]} ${i}` : (SENTENCES[n] ?? '');
    const key = isName ? `item.${mod.modId}.thing_${i}` : `${mod.modId}.tooltip.line_${i}`;
    let status: EntryStatus = 'translated';
    let target: string | null = isName ? `${KOREAN[n]} ${i}` : (KOREAN_SENTENCES[n] ?? '');
    let issues: string[] = [];
    if (i % 53 === 0) {
      status = 'failed';
      target = null;
      issues = ['번역 결과에서 서식 기호가 사라져 여러 번 다시 시도했지만 실패했어요.'];
    } else if (i % 37 === 0 && !isName) {
      status = 'flagged';
      target = (KOREAN_SENTENCES[n] ?? '').replace(/%[sd]|%\d\$s/g, '');
      issues = ['원문의 서식 기호가 번역에 모두 들어 있지 않아요.'];
    } else if (i % 11 === 0) status = 'memory';
    else if (i < (mod.langFiles[0]?.existingTargetEntries ?? 0)) status = 'existing';
    out.push({ uploadId: mod.uploadId, namespace: mod.modId, file, key, source, target, status, issues });
  }
  return out;
}

function countStatuses(entries: Entry[], done: boolean): Record<EntryStatus, number> {
  const counts: Record<EntryStatus, number> = { pending: 0, translated: 0, memory: 0, existing: 0, human: 0, flagged: 0, failed: 0, skipped: 0 };
  for (const e of entries) counts[done ? e.status : 'pending']++;
  return counts;
}

function emit(job: MockJob, event: JobEvent) {
  for (const l of job.listeners) l(event);
}

function log(job: MockJob, level: 'info' | 'warn' | 'error', message: string) {
  const ev = { type: 'log' as const, level, message, at: new Date().toISOString() };
  job.state = { ...job.state, recentLogs: [...job.state.recentLogs, ev].slice(-200) };
  emit(job, ev);
}

function startTicking(job: MockJob) {
  clearInterval(job.timer);
  job.state = { ...job.state, status: 'running', phase: 'names', finishedAt: undefined };
  emit(job, { type: 'state', state: job.state });
  log(job, 'info', '번역을 시작했어요.');
  job.timer = setInterval(() => {
    const s = job.state;
    if (s.status !== 'running') return clearInterval(job.timer);
    const target = s.mods.find((m) => m.status !== 'done' && m.status !== 'cancelled');
    if (!target) return finish(job);
    const total = job.entries.filter((e) => e.uploadId === target.uploadId).length;
    const done = Math.min(total, target.done + mockConfig.step);
    const failed = job.entries.filter((e) => e.uploadId === target.uploadId && e.status === 'failed').slice(0, Math.floor((done / total) * 1000)).length;
    const nextMods = s.mods.map((m) =>
      m.uploadId === target.uploadId ? { ...m, total, done, failed: Math.min(failed, done), status: done >= total ? ('done' as const) : ('running' as const) } : m,
    );
    const phase = done / total > 0.4 ? 'texts' : 'names';
    if (phase !== s.phase) log(job, 'info', phase === 'texts' ? '이름 번역이 끝나 용어집을 만들었어요. 이제 설명을 번역해요.' : '');
    job.state = { ...s, phase, mods: nextMods };
    emit(job, { type: 'progress', uploadId: target.uploadId, done, total, failed: Math.min(failed, done) });
    if (phase !== s.phase) emit(job, { type: 'state', state: job.state });
    if (nextMods.every((m) => m.status === 'done')) finish(job);
  }, mockConfig.tickMs);
}

function finish(job: MockJob) {
  clearInterval(job.timer);
  job.state = { ...job.state, status: 'completed', phase: 'done', finishedAt: new Date().toISOString(), counts: countStatuses(job.entries, true) };
  log(job, 'info', '모든 번역이 끝났어요.');
  emit(job, { type: 'done', state: job.state });
}

function createJob(req: CreateJobRequest): string {
  const id = `job-${db.seq++}`;
  const mods = req.uploadIds.map((u) => db.mods.find((m) => m.uploadId === u)).filter((m): m is ModSummary => !!m);
  const entries = mods.flatMap(buildEntries);
  const job: MockJob = {
    entries,
    listeners: new Set(),
    state: {
      jobId: id,
      status: 'queued',
      phase: 'analyze',
      provider: { id: req.provider.id, model: req.provider.model },
      options: req.options as JobOptions,
      mods: mods.map((m) => ({ uploadId: m.uploadId, modId: m.modId, name: m.name, total: m.totalEntries, done: 0, failed: 0, status: 'pending' })),
      counts: countStatuses(entries, false),
      overlayFiles: mods.some((m) => m.pack) ? 2 : 0,
      recentLogs: [],
      startedAt: new Date().toISOString(),
    },
  };
  db.jobs.set(id, job);
  setTimeout(() => startTicking(job), 0);
  return id;
}

function view(job: MockJob): Entry[] {
  return job.state.status === 'completed' ? job.entries : job.entries.map((e) => ({ ...e, status: 'pending' as const, target: null, issues: [] }));
}

// ---------- fetch ----------
const jsonRes = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const errRes = (status: number, error: string, message: string) => jsonRes({ error, message }, status);

async function route(url: URL, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const path = url.pathname;
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  await new Promise((r) => setTimeout(r, 15));

  if (path === '/api/health') return jsonRes({ ok: true, version: 'mock' });
  if (path === '/api/providers') return jsonRes(PROVIDERS);
  if (path === '/api/providers/models') return jsonRes({ models: ['model-large', 'model-medium', 'model-small'] });
  if (path === '/api/providers/test') {
    const cfg = body as { id: string; apiKey?: string };
    const needsKey = PROVIDERS.find((p) => p.id === cfg.id)?.needsApiKey && !cfg.apiKey && cfg.id !== 'openai';
    if (needsKey) return jsonRes({ ok: false, latencyMs: 40, message: 'API 키가 올바르지 않아요.' });
    return jsonRes({ ok: true, latencyMs: 820, sample: { source: 'Iron Sword', target: '철 검' } });
  }
  if (path === '/api/mods' && method === 'GET') return jsonRes(db.mods);
  if (path === '/api/mods' && method === 'POST') {
    const files = (init.body as FormData).getAll('files') as File[];
    const mods: ModSummary[] = [];
    const rejected: { fileName: string; reason: string }[] = [];
    for (const f of files) {
      if (!/\.(jar|zip|mrpack)$/i.test(f.name)) rejected.push({ fileName: f.name, reason: '모드나 모드팩 파일이 아니에요.' });
      else if (f.name.startsWith('broken')) rejected.push({ fileName: f.name, reason: '모드 정보를 읽을 수 없는 파일이에요.' });
      else mods.push(makeMod(f, db.seq++));
    }
    db.mods.push(...mods);
    return jsonRes({ mods, rejected });
  }
  if (path === '/api/mods' && method === 'DELETE') {
    db.mods = [];
    return new Response(null, { status: 204 });
  }
  const modDel = /^\/api\/mods\/([^/]+)$/.exec(path);
  if (modDel && method === 'DELETE') {
    db.mods = db.mods.filter((m) => m.uploadId !== decodeURIComponent(modDel[1] ?? ''));
    return new Response(null, { status: 204 });
  }
  if (path === '/api/jobs' && method === 'POST') {
    const req = body as CreateJobRequest;
    if (!req.uploadIds.length) return errRes(400, 'no_mods', '번역할 모드를 먼저 올려 주세요.');
    return jsonRes({ jobId: createJob(req) }, 201);
  }
  const jobMatch = /^\/api\/jobs\/([^/]+)(?:\/(entries|cancel|retranslate))?$/.exec(path);
  if (jobMatch) {
    const job = db.jobs.get(decodeURIComponent(jobMatch[1] ?? ''));
    if (!job) return errRes(404, 'job_not_found', '작업을 찾을 수 없어요. 서버가 다시 시작되었을 수 있어요.');
    const sub = jobMatch[2];
    if (!sub) return jsonRes(job.state);
    if (sub === 'cancel') {
      clearInterval(job.timer);
      job.state = { ...job.state, status: 'cancelled', finishedAt: new Date().toISOString(), mods: job.state.mods.map((m) => (m.status === 'done' ? m : { ...m, status: 'cancelled' as const })) };
      emit(job, { type: 'done', state: job.state });
      return jsonRes(job.state);
    }
    if (sub === 'entries' && method === 'GET') {
      const status = url.searchParams.get('status')?.split(',').filter(Boolean);
      const q = url.searchParams.get('q')?.toLowerCase();
      const uploadId = url.searchParams.get('uploadId');
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 200);
      let items = view(job);
      if (uploadId) items = items.filter((e) => e.uploadId === uploadId);
      if (status?.length) items = items.filter((e) => status.includes(e.status));
      if (q) items = items.filter((e) => e.key.toLowerCase().includes(q) || e.source.toLowerCase().includes(q) || (e.target ?? '').toLowerCase().includes(q));
      return jsonRes({ total: items.length, items: items.slice(offset, offset + limit) });
    }
    if (sub === 'entries' && method === 'PATCH') {
      const edit = body as { uploadId: string; file: string; key: string; target: string };
      const entry = job.entries.find((e) => e.uploadId === edit.uploadId && e.file === edit.file && e.key === edit.key);
      if (!entry) return errRes(404, 'entry_not_found', '항목을 찾을 수 없어요.');
      entry.target = edit.target;
      entry.status = 'human';
      entry.issues = [];
      job.state = { ...job.state, counts: countStatuses(job.entries, true) };
      return jsonRes(entry);
    }
    if (sub === 'retranslate') {
      const rq = body as { items?: { uploadId: string; file: string; key: string }[]; filter?: { uploadId?: string; status?: string[]; q?: string } };
      const f = rq.filter;
      const items = rq.items?.length ? rq.items : job.entries.filter((e) => (!f?.uploadId || e.uploadId === f.uploadId) && (!f?.status?.length || f.status.includes(e.status)) && (!f?.q || e.source.toLowerCase().includes(f.q.toLowerCase()) || e.key.toLowerCase().includes(f.q.toLowerCase())));
      for (const it of items) {
        const e = job.entries.find((x) => x.uploadId === it.uploadId && x.file === it.file && x.key === it.key);
        if (e) { e.status = 'translated'; e.issues = []; e.target = e.target ?? '(다시 번역한 문장)'; }
      }
      job.state = { ...job.state, mods: job.state.mods.map((m) => ({ ...m, done: Math.max(0, m.total - items.length), status: 'running' as const })) };
      startTicking(job);
      return jsonRes(job.state);
    }
  }
  if (path === '/api/versions') return jsonRes(VERSIONS);
  if (path === '/api/export/resource-pack') {
    const req = body as { packName?: string };
    return new Response(new Blob(['PK mock zip']), {
      status: 200,
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${req.packName || 'MCT_Korean_Pack'}.zip"` },
    });
  }
  if (path === '/api/export/overlay') {
    return new Response(new Blob(['PK mock zip']), {
      status: 200,
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="MCT_Korean_Pack_modpack_files.zip"' },
    });
  }
  if (path === '/api/glossary/builtin') return jsonRes([
    { id: 'b1', source: 'Creeper', target: '크리퍼', caseSensitive: false },
    { id: 'b2', source: 'Netherite Ingot', target: '네더라이트 주괴', caseSensitive: false },
    { id: 'b3', source: 'Redstone', target: '레드스톤', caseSensitive: false },
  ]);
  if (path === '/api/glossary' && method === 'GET') return jsonRes(db.glossary);
  if (path === '/api/glossary' && method === 'PUT') {
    db.glossary = (body as GlossaryTerm[]).map((t) => ({ ...t, id: t.id || `g${db.seq++}` }));
    return jsonRes(db.glossary);
  }
  if (path === '/api/settings' && method === 'GET') return jsonRes({ styleGuide: db.styleGuide, defaultStyleGuide: MOCK_DEFAULT_STYLE });
  if (path === '/api/settings' && method === 'PUT') {
    db.styleGuide = (body as { styleGuide: string }).styleGuide;
    return jsonRes({ styleGuide: db.styleGuide });
  }
  if (path === '/api/memory/stats') return jsonRes({ total: 1284, byOrigin: { ai: 1100, human: 96, existing: 88 }, mods: 14, dbPath: 'C:\\Users\\me\\.mc-translator\\data.db' });
  if (path === '/api/memory/export') return new Response(new Blob(['{"format":"mct-ark","version":1,"entries":[]}']), { status: 200, headers: { 'Content-Disposition': 'attachment; filename="mct-ark.json"' } });
  if (path === '/api/memory/import') return jsonRes({ imported: 12, skipped: 3 });
  return errRes(404, 'not_found', `알 수 없는 요청이에요: ${path}`);
}

export const mockFetch: typeof fetch = async (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, 'http://localhost');
  if (!url.pathname.startsWith('/api/')) throw new TypeError('not a mock route');
  return route(url, init);
};

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private off?: () => void;
  private closed = false;
  constructor(public url: string) {
    setTimeout(() => {
      if (this.closed) return;
      const id = /\/api\/jobs\/([^/]+)\/events/.exec(url)?.[1];
      const job = id ? db.jobs.get(decodeURIComponent(id)) : undefined;
      if (!job) return void this.onerror?.(new Event('error'));
      this.readyState = 1;
      this.onopen?.(new Event('open'));
      const push = (e: JobEvent) => !this.closed && this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(e) }));
      push({ type: 'state', state: job.state });
      job.listeners.add(push);
      this.off = () => job.listeners.delete(push);
    }, 5);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
    this.off?.();
  }
  addEventListener() {}
  removeEventListener() {}
}

export function installMock(): void {
  globalThis.fetch = mockFetch;
  (globalThis as unknown as { EventSource: unknown }).EventSource = MockEventSource;
}
