import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Entry, JobEvent, JobState, ModSummary } from '@mct/shared';
import { buildApp } from '../src/app';
import { makeJar, multipart, tmpDir } from './helpers';

let app: Awaited<ReturnType<typeof buildApp>>['app'];
let base = '';
let dataDir: string;
let origDelay: string | undefined;

beforeAll(async () => {
  dataDir = tmpDir('mct-api-');
  const built = await buildApp({ dataDir, enableMock: true, port: 0, maxUploadBytes: 2 * 1024 * 1024 });
  app = built.app;
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  origDelay = process.env.MCT_MOCK_DELAY_MS;
});
afterAll(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const j = (path: string, init: RequestInit & { json?: unknown } = {}) =>
  fetch(base + path, {
    ...init,
    headers: { ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.headers as object) },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });

async function upload(files: { name: string; data: Buffer }[]) {
  const m = multipart(files.map((f) => ({ name: 'files', filename: f.name, data: f.data })));
  const res = await fetch(base + '/api/mods', { method: 'POST', headers: { 'content-type': m.contentType }, body: new Uint8Array(m.body) });
  return { res, body: (await res.json()) as { mods: ModSummary[]; rejected: { fileName: string; reason: string }[] } };
}

const fabricJar = (extra: Record<string, string> = {}) =>
  makeJar({
    'fabric.mod.json': JSON.stringify({ id: 'testmod', version: '1.0.0', name: 'Test Mod' }),
    'assets/testmod/lang/en_us.json': JSON.stringify({
      'item.testmod.zap_staff': 'Zap Staff',
      'item.testmod.zap_staff.tooltip': '§aFires a bolt for %d damage',
      'gui.testmod.title': 'Settings',
      'gui.testmod.num': '123',
      'gui.testmod.have': 'Already',
      'gui.testmod.broken': 'FAILME %s here',
    }),
    'assets/testmod/lang/ko_kr.json': JSON.stringify({ 'gui.testmod.have': '이미 있음' }),
    ...extra,
  });

async function runJob(uploadIds: string[], options: Record<string, unknown> = {}): Promise<{ jobId: string; state: JobState }> {
  const res = await j('/api/jobs', {
    method: 'POST',
    json: {
      uploadIds, provider: { id: 'mock' },
      options: { targetLang: 'ko_kr', mode: 'missing-only', useMemory: true, twoPhase: true, reviewPass: false, batchSize: 40, concurrency: 2, ...options },
    },
  });
  expect(res.status).toBe(201);
  const { jobId } = (await res.json()) as { jobId: string };
  const state = await waitDone(jobId);
  return { jobId, state };
}
async function waitDone(jobId: string): Promise<JobState> {
  for (let i = 0; i < 200; i++) {
    const s = (await (await j(`/api/jobs/${jobId}`)).json()) as JobState;
    if (['completed', 'failed', 'cancelled'].includes(s.status)) return s;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('job did not finish');
}
const entries = async (jobId: string, qs = '') => (await (await j(`/api/jobs/${jobId}/entries?${qs}`)).json()) as { total: number; items: Entry[] };

describe('basics and security', () => {
  it('health, providers (mock exposed only when enabled)', async () => {
    expect(await (await j('/api/health')).json()).toEqual({ ok: true, version: '3.0.0' });
    const list = (await (await j('/api/providers')).json()) as { id: string; kind: string }[];
    expect(list.map((p) => p.id)).toEqual(expect.arrayContaining(['claude-cli', 'codex-cli', 'gemini-cli', 'anthropic', 'openai', 'openrouter', 'gemini', 'ollama', 'mock']));
    const nomock = await buildApp({ dataDir: tmpDir(), enableMock: false });
    const l2 = (await nomock.app.inject({ url: '/api/providers', headers: { host: '127.0.0.1:4317' } })).json() as { id: string }[];
    expect(l2.some((p) => p.id === 'mock')).toBe(false);
    await nomock.app.close();
  });

  it('rejects forged Host headers (DNS rebinding)', async () => {
    for (const host of ['evil.example.com', 'evil.example.com:4317', '127.0.0.1.evil.com', '192.168.0.5:4317']) {
      const r = await app.inject({ url: '/api/health', headers: { host } });
      expect(r.statusCode, host).toBe(403);
      expect(r.json().error).toBe('forbidden_host');
    }
    expect((await app.inject({ url: '/api/health', headers: { host: 'localhost:5173' } })).statusCode).toBe(200);
  });

  it('rejects state-changing requests from foreign origins, allows self and Vite dev', async () => {
    const host = base.replace('http://', '');
    const post = (origin: string | undefined, extra: Record<string, string> = {}) =>
      app.inject({ method: 'POST', url: '/api/glossary-nope', headers: { host, ...(origin ? { origin } : {}), ...extra } });
    expect((await post('https://evil.example.com')).statusCode).toBe(403);
    expect((await post('null')).statusCode).toBe(403);
    expect((await post(undefined, { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await post(base)).statusCode).toBe(404); // passes security, route unknown
    expect((await post('http://localhost:5173')).statusCode).toBe(404);
    expect((await post(undefined)).statusCode).toBe(404);
    const put = await app.inject({ method: 'PUT', url: '/api/glossary', headers: { host, origin: 'https://evil.example.com', 'content-type': 'application/json' }, payload: '[]' });
    expect(put.statusCode).toBe(403);
    // GETs with foreign Origin are not state changing
    expect((await app.inject({ url: '/api/health', headers: { host, origin: 'https://evil.example.com' } })).statusCode).toBe(200);
  });

  it('validates input and returns ApiError bodies', async () => {
    const r = await j('/api/jobs', { method: 'POST', json: { uploadIds: [] } });
    expect(r.status).toBe(400);
    const body = (await r.json()) as { error: string; message: string };
    expect(body.error).toBe('invalid_request');
    const m = await j('/api/providers/models', { method: 'POST', json: { id: 'claude-cli', model: '--bad flag' } });
    expect(m.status).toBe(400);
    expect(((await m.json()) as { error: string }).error).toBe('invalid_model');
    expect((await j('/api/jobs/nope')).status).toBe(404);
    expect((await j('/api/unknown')).status).toBe(404);
    expect((await j('/api/jobs', { method: 'POST', body: '{bad', headers: { 'content-type': 'application/json' } })).status).toBe(400);
  });

  it('versions: newest first, 1.12 is legacy lang, pack formats from the wiki table', async () => {
    const v = (await (await j('/api/versions')).json()) as { version: string; packFormat: number; legacyLang: boolean }[];
    expect(v[0]!.version).toBe('26.3');
    expect(v.find((x) => x.version === '1.21.4')).toMatchObject({ packFormat: 46, legacyLang: false });
    expect(v.find((x) => x.version === '1.12.2')).toMatchObject({ packFormat: 3, legacyLang: true });
    expect(v.find((x) => x.version === '1.13')!.legacyLang).toBe(false);
  });
});

describe('mods upload', () => {
  it('accepts jars, rejects non-jars, corrupt jars, zip-slip jars; lists and deletes', async () => {
    const { res, body } = await upload([
      { name: 'good.jar', data: fabricJar() },
      { name: 'notes.txt', data: Buffer.from('hi') },
      { name: 'broken.jar', data: Buffer.from('PK nothing here, definitely not a zip file') },
      { name: 'slip.jar', data: makeJar({ '../../evil.txt': 'x', 'fabric.mod.json': '{}' }) },
    ]);
    expect(res.status).toBe(200);
    expect(body.mods.length).toBe(1);
    expect(body.mods[0]).toMatchObject({ modId: 'testmod', loader: 'fabric', totalEntries: 6 });
    expect(body.mods[0]!.existingCoverage).toBeCloseTo(1 / 6);
    expect(body.rejected.map((r) => r.fileName).sort()).toEqual(['broken.jar', 'notes.txt', 'slip.jar']);
    expect(body.rejected.find((r) => r.fileName === 'slip.jar')!.reason).toContain('안전하지 않은 경로');
    const list = (await (await j('/api/mods')).json()) as ModSummary[];
    expect(list.some((m) => m.uploadId === body.mods[0]!.uploadId)).toBe(true);
    expect((await j(`/api/mods/${body.mods[0]!.uploadId}`, { method: 'DELETE' })).status).toBe(204);
    expect((await j(`/api/mods/${body.mods[0]!.uploadId}`, { method: 'DELETE' })).status).toBe(404);
    expect(fs.readdirSync(`${dataDir}/uploads`).filter((f) => f.endsWith('.jar')).length).toBe(list.length - 1);
  });

  it('enforces the upload size limit', async () => {
    const big = makeJar({ 'fabric.mod.json': '{}', 'blob.bin': randomBytes(3 * 1024 * 1024) });
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
    const { body } = await upload([{ name: 'big.jar', data: big }]);
    expect(body.mods).toEqual([]);
    expect(body.rejected[0]!.reason).toContain('너무 큽니다');
    expect(fs.readdirSync(`${dataDir}/uploads`).some((f) => f.endsWith('.jar') && fs.statSync(`${dataDir}/uploads/${f}`).size > 2 * 1024 * 1024)).toBe(false);
  });
});

describe('job end-to-end with the mock provider', () => {
  it('translates, tracks failures, saves to TM, supports edit/retranslate/export', async () => {
    const { body } = await upload([{ name: 'good.jar', data: fabricJar() }]);
    const uploadId = body.mods[0]!.uploadId;
    const { jobId, state } = await runJob([uploadId]);

    expect(state.status).toBe('completed');
    expect(state.phase).toBe('done');
    expect(state.counts).toMatchObject({ translated: 3, existing: 1, skipped: 1, failed: 1, pending: 0 });
    expect(state.mods[0]).toMatchObject({ total: 6, done: 6, failed: 1, status: 'done' });
    expect(JSON.stringify(state)).not.toContain('apiKey');

    const all = await entries(jobId);
    expect(all.total).toBe(6);
    expect(all.items[0]!.status).toBe('failed'); // failed first
    const by = Object.fromEntries(all.items.map((e) => [e.key, e]));
    expect(by['item.testmod.zap_staff']).toMatchObject({ status: 'translated', target: '[KO] Zap Staff' });
    expect(by['item.testmod.zap_staff.tooltip']!.target).toBe('[KO] §aFires a bolt for %d damage');
    expect(by['gui.testmod.have']).toMatchObject({ status: 'existing', target: '이미 있음' });
    expect(by['gui.testmod.num']).toMatchObject({ status: 'skipped', target: '123' });
    expect(by['gui.testmod.broken']).toMatchObject({ status: 'failed', target: null });
    expect(by['gui.testmod.broken']!.issues.length).toBeGreaterThan(0);

    expect((await entries(jobId, 'status=failed,flagged')).total).toBe(1);
    expect((await entries(jobId, 'q=zap')).total).toBe(2);
    expect((await entries(jobId, 'limit=2&offset=1')).items.length).toBe(2);
    expect((await j(`/api/jobs/${jobId}/entries?status=bogus`)).status).toBe(400);

    // edit -> human, saved to the TM
    const failed = by['gui.testmod.broken']!;
    const patched = await j(`/api/jobs/${jobId}/entries`, { method: 'PATCH', json: { uploadId, file: failed.file, key: failed.key, target: '고친 %s 번역' } });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ status: 'human', target: '고친 %s 번역', issues: [] });
    const stats = (await (await j('/api/memory/stats')).json()) as { total: number; byOrigin: { ai: number; human: number; existing: number } };
    expect(stats.byOrigin.human).toBeGreaterThanOrEqual(1);
    expect(stats.byOrigin.ai).toBeGreaterThanOrEqual(3);
    expect(stats.byOrigin.existing).toBeGreaterThanOrEqual(1);
    expect((await j(`/api/jobs/${jobId}/entries`, { method: 'PATCH', json: { uploadId, file: 'x', key: 'y', target: 'z' } })).status).toBe(404);

    // a new job reuses the TM: only the human-edited and previous AI results come from memory, nothing hits the engine
    const second = await runJob([uploadId]);
    expect(second.state.counts).toMatchObject({ memory: 4, existing: 1, skipped: 1, translated: 0, failed: 0 });
    const reused = await entries(second.jobId, 'q=broken');
    expect(reused.items[0]).toMatchObject({ status: 'memory', target: '고친 %s 번역' });

    // retranslate resumes the job
    const rt = await j(`/api/jobs/${jobId}/retranslate`, { method: 'POST', json: { items: [{ uploadId, file: by['item.testmod.zap_staff']!.file, key: 'item.testmod.zap_staff' }] } });
    expect(rt.status).toBe(200);
    expect(((await rt.json()) as JobState).status).toBe('running');
    const after = await waitDone(jobId);
    expect(after.status).toBe('completed');
    expect((await entries(jobId, 'q=zap_staff')).items.find((e) => e.key === 'item.testmod.zap_staff')!.status).toBe('translated');

    // recentLogs in state; retranslate by filter / validation
    const st = (await (await j(`/api/jobs/${jobId}`)).json()) as JobState;
    expect(st.recentLogs.length).toBeGreaterThan(0);
    expect(st.recentLogs.length).toBeLessThanOrEqual(200);
    expect(st.recentLogs[0]).toMatchObject({ type: 'log' });
    expect((await j(`/api/jobs/${jobId}/retranslate`, { method: 'POST', json: {} })).status).toBe(400);
    expect((await j(`/api/jobs/${jobId}/retranslate`, { method: 'POST', json: { items: [] } })).status).toBe(400);
    const byFilter = await j(`/api/jobs/${jobId}/retranslate`, { method: 'POST', json: { items: [], filter: { uploadId, q: 'tooltip' } } });
    expect(byFilter.status).toBe(200);
    expect(((await byFilter.json()) as JobState).status).toBe('running');
    expect((await waitDone(jobId)).status).toBe('completed');

    // export
    const exp = await j('/api/export/resource-pack', { method: 'POST', json: { jobId, mcVersion: '1.21.4', packName: 'My Pack!', includeFailed: false } });
    expect(exp.status).toBe(200);
    expect(exp.headers.get('content-type')).toBe('application/zip');
    expect(exp.headers.get('content-disposition')).toContain('My_Pack_.zip');
    const files = unzipSync(new Uint8Array(await exp.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(['assets/testmod/lang/ko_kr.json', 'pack.mcmeta', 'pack.png']);
    expect(JSON.parse(strFromU8(files['pack.mcmeta']!)).pack).toMatchObject({ pack_format: 46 });
    expect(Buffer.from(files['pack.png']!.subarray(0, 4)).toString('hex')).toBe('89504e47');
    const ko = JSON.parse(strFromU8(files['assets/testmod/lang/ko_kr.json']!));
    expect(ko['gui.testmod.have']).toBe('이미 있음'); // existing kept (merge)
    expect(ko['gui.testmod.broken']).toBe('고친 %s 번역'); // human edit
    expect(ko['item.testmod.zap_staff']).toBe('[KO] Zap Staff');
    expect(ko['gui.testmod.num']).toBe('123');

    // unknown version needs manual pack_format; 1.21.9+ uses min/max format
    expect((await j('/api/export/resource-pack', { method: 'POST', json: { jobId, mcVersion: '9.9', includeFailed: false } })).status).toBe(400);
    const manual = await j('/api/export/resource-pack', { method: 'POST', json: { jobId, packFormat: 69, includeFailed: false } });
    expect(JSON.parse(strFromU8(unzipSync(new Uint8Array(await manual.arrayBuffer()))['pack.mcmeta']!)).pack).toMatchObject({ min_format: 69, max_format: 69 });
  });

  it('failed entries are omitted from exports unless includeFailed', async () => {
    const { body } = await upload([{ name: 'good.jar', data: fabricJar() }]);
    const { jobId } = await runJob([body.mods[0]!.uploadId], { useMemory: false });
    const get = async (includeFailed: boolean) => {
      const r = await j('/api/export/resource-pack', { method: 'POST', json: { jobId, mcVersion: '1.20.1', includeFailed } });
      return JSON.parse(strFromU8(unzipSync(new Uint8Array(await r.arrayBuffer()))['assets/testmod/lang/ko_kr.json']!));
    };
    expect(await get(false)).not.toHaveProperty('gui.testmod.broken');
    expect((await get(true))['gui.testmod.broken']).toBe('FAILME %s here');
  });

  it('SSE streams state, progress and done; a finished job replays state+done', async () => {
    const { body } = await upload([{ name: 'good.jar', data: fabricJar() }]);
    process.env.MCT_MOCK_DELAY_MS = '60';
    try {
      const res = await j('/api/jobs', {
        method: 'POST',
        json: { uploadIds: [body.mods[0]!.uploadId], provider: { id: 'mock' }, options: { targetLang: 'ko_kr', mode: 'all', useMemory: false, twoPhase: true, reviewPass: true, batchSize: 1, concurrency: 1 } },
      });
      const { jobId } = (await res.json()) as { jobId: string };
      const events = await readSse(`/api/jobs/${jobId}/events`, (e) => e.type === 'done');
      expect(events[0]!.type).toBe('state');
      expect(events.some((e) => e.type === 'progress')).toBe(true);
      expect(events.some((e) => e.type === 'log')).toBe(true);
      const phases = events.filter((e) => e.type === 'state').map((e) => (e as { state: JobState }).state.phase);
      expect(phases).toEqual(expect.arrayContaining(['names', 'texts', 'review']));
      expect(events.at(-1)).toMatchObject({ type: 'done', state: { status: 'completed' } });
      const replay = await readSse(`/api/jobs/${jobId}/events`, (e) => e.type === 'done');
      expect(replay.map((e) => e.type)).toContain('done');
    } finally {
      if (origDelay === undefined) delete process.env.MCT_MOCK_DELAY_MS;
      else process.env.MCT_MOCK_DELAY_MS = origDelay;
    }
  });

  it('cancels a running job and cleans up', async () => {
    const { body } = await upload([{ name: 'good.jar', data: fabricJar() }]);
    process.env.MCT_MOCK_DELAY_MS = '400';
    try {
      const res = await j('/api/jobs', {
        method: 'POST',
        json: { uploadIds: [body.mods[0]!.uploadId], provider: { id: 'mock' }, options: { targetLang: 'ko_kr', mode: 'all', useMemory: false, twoPhase: true, reviewPass: false, batchSize: 1, concurrency: 1 } },
      });
      const { jobId } = (await res.json()) as { jobId: string };
      await new Promise((r) => setTimeout(r, 150));
      const c = await j(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
      const st = (await c.json()) as JobState;
      expect(st.status).toBe('cancelled');
      expect(st.counts.pending).toBeGreaterThan(0);
      expect(st.mods[0]!.status).toBe('cancelled');
      expect(st.finishedAt).toBeTruthy();
    } finally {
      delete process.env.MCT_MOCK_DELAY_MS;
    }
  });

  it('rejects jobs for unknown uploads / unavailable providers / missing keys', async () => {
    const body = (id: string, pid = 'mock') => ({ uploadIds: [id], provider: { id: pid }, options: { targetLang: 'ko_kr' } });
    expect((await j('/api/jobs', { method: 'POST', json: body('missing-id') })).status).toBe(404);
    const up = (await upload([{ name: 'good.jar', data: fabricJar() }])).body.mods[0]!.uploadId;
    delete process.env.OPENAI_API_KEY;
    const r = await j('/api/jobs', { method: 'POST', json: body(up, 'openai') });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toBe('api_key_required');
    expect((await j('/api/jobs', { method: 'POST', json: body(up, 'nonexistent') })).status).toBe(400);
  });
});

describe('provider test endpoint', () => {
  it('mock models + test', async () => {
    expect(await (await j('/api/providers/models', { method: 'POST', json: { id: 'mock' } })).json()).toEqual({ models: ['mock-1'] });
    const t = (await (await j('/api/providers/test', { method: 'POST', json: { id: 'mock' } })).json()) as { ok: boolean; sample?: { source: string; target: string } };
    expect(t.ok).toBe(true);
    expect(t.sample).toEqual({ source: 'Iron Sword', target: '[KO] Iron Sword' });
  });
});

describe('glossary, settings, memory', () => {
  it('glossary CRUD + builtin', async () => {
    const put = await j('/api/glossary', { method: 'PUT', json: [{ id: '', source: 'Ruby', target: '루비', caseSensitive: false }] });
    const list = (await put.json()) as { id: string; source: string }[];
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBeTruthy();
    expect(((await (await j('/api/glossary')).json()) as unknown[]).length).toBe(1);
    expect((await j('/api/glossary', { method: 'PUT', json: [{ source: '', target: 'x', caseSensitive: false }] })).status).toBe(400);
    const builtin = (await (await j('/api/glossary/builtin')).json()) as { source: string }[];
    expect(builtin.length).toBeGreaterThan(50);
    expect(builtin.length).toBeLessThanOrEqual(150);
    expect(builtin.find((t) => t.source === 'Redstone')).toBeTruthy();
    await j('/api/glossary', { method: 'PUT', json: [] });
  });

  it('user glossary and style guide reach the prompt', async () => {
    const seen: string[] = [];
    const { MockProvider } = await import('../src/providers/mock');
    const orig = MockProvider.prototype.translate;
    MockProvider.prototype.translate = function (p, c, s) {
      seen.push(p.system + p.user);
      return orig.call(this, p, c, s);
    };
    try {
      await j('/api/glossary', { method: 'PUT', json: [{ source: 'Settings', target: '환경설정', caseSensitive: false }] });
      await j('/api/settings', { method: 'PUT', json: { styleGuide: 'CUSTOM-STYLE-MARKER' } });
      const { body } = await upload([{ name: 'good.jar', data: fabricJar() }]);
      await runJob([body.mods[0]!.uploadId], { useMemory: false });
      const joined = seen.join('\n');
      expect(joined).toContain('Settings => 환경설정');
      expect(joined).toContain('CUSTOM-STYLE-MARKER');
      expect(joined).toContain('NON-NEGOTIABLE RULES');
    } finally {
      MockProvider.prototype.translate = orig;
      await j('/api/glossary', { method: 'PUT', json: [] });
      await j('/api/settings', { method: 'PUT', json: { styleGuide: '' } });
    }
  });

  it('settings default / edit / restore', async () => {
    const s0 = (await (await j('/api/settings')).json()) as { styleGuide: string; defaultStyleGuide: string };
    expect(s0.styleGuide).toBe(s0.defaultStyleGuide);
    await j('/api/settings', { method: 'PUT', json: { styleGuide: '내 스타일' } });
    expect(((await (await j('/api/settings')).json()) as { styleGuide: string }).styleGuide).toBe('내 스타일');
    await j('/api/settings', { method: 'PUT', json: { styleGuide: s0.defaultStyleGuide } });
    expect(((await (await j('/api/settings')).json()) as { styleGuide: string }).styleGuide).toBe(s0.defaultStyleGuide);
  });

  it('ark export / import over HTTP', async () => {
    const exp = await j('/api/memory/export');
    expect(exp.headers.get('content-disposition')).toContain('attachment');
    const ark = (await exp.json()) as { format: string; entries: unknown[] };
    expect(ark.format).toBe('mct-ark');
    expect(ark.entries.length).toBeGreaterThan(0);
    const payload = JSON.stringify({
      format: 'mct-ark', version: 1, exportedAt: new Date().toISOString(),
      entries: [{ sourceLang: 'en_us', targetLang: 'ko_kr', source: 'Imported Thing', target: '가져온 것', origin: 'human', updatedAt: new Date().toISOString() }],
    });
    const m = multipart([{ name: 'file', filename: 'a.json', data: payload }]);
    const imp = await fetch(base + '/api/memory/import', { method: 'POST', headers: { 'content-type': m.contentType }, body: new Uint8Array(m.body) });
    expect(await imp.json()).toEqual({ imported: 1, skipped: 0 });
    const bad = multipart([{ name: 'file', filename: 'a.json', data: '{"format":"nope"}' }]);
    expect((await fetch(base + '/api/memory/import', { method: 'POST', headers: { 'content-type': bad.contentType }, body: new Uint8Array(bad.body) })).status).toBe(400);
  });
});

async function readSse(path: string, until: (e: JobEvent) => boolean): Promise<JobEvent[]> {
  const res = await fetch(base + path);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const events: JobEvent[] = [];
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      const ev = JSON.parse(line.slice(6)) as JobEvent;
      events.push(ev);
      if (until(ev)) {
        await reader.cancel();
        return events;
      }
    }
  }
  return events;
}
