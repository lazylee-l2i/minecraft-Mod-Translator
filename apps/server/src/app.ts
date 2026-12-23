import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import Fastify, { type FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import type { EntryStatus, ProviderTestResult } from '@mct/shared';
import { loadConfig, type AppConfig } from './config';
import { Store } from './db/store';
import { buildOverlay } from './export/overlay';
import { buildResourcePack, sanitizePackName } from './export/resourcePack';
import { listVersions } from './export/packFormats';
import { JobManager } from './jobs/manager';
import { ModRegistry } from './mods/registry';
import { BUILTIN_GLOSSARY } from './quality/glossary';
import { DEFAULT_STYLE_GUIDE } from './quality/styleGuide';
import { buildTranslatePrompt } from './quality/prompt';
import { mask } from './quality/placeholders';
import { parseJsonObject, validateTranslation } from './quality/validate';
import { ProviderRegistry } from './providers/registry';
import { validModel } from './providers/types';
import { registerSecurity } from './security';
import { HttpError, ProviderError } from './util/errors';

const ProviderCfg = z.object({
  id: z.string().min(1).max(32),
  model: z.string().max(128).optional(),
  apiKey: z.string().max(1024).optional(),
  baseUrl: z.string().max(300).optional(),
});

const JobBody = z.object({
  uploadIds: z.array(z.string().min(1).max(64)).min(1).max(3000),
  provider: ProviderCfg,
  options: z.object({
    targetLang: z.string().regex(/^[A-Za-z]{2,3}_[A-Za-z0-9]{2,4}$/),
    mode: z.enum(['missing-only', 'all']).default('missing-only'),
    useMemory: z.boolean().default(true),
    twoPhase: z.boolean().default(true),
    reviewPass: z.boolean().default(false),
    batchSize: z.number().int().min(1).max(200).default(40),
    concurrency: z.number().int().min(1).max(8).default(1),
  }),
});

const STATUS = ['pending', 'translated', 'memory', 'existing', 'human', 'flagged', 'failed', 'skipped'] as const;
const EntriesQuery = z.object({
  uploadId: z.string().max(64).optional(),
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').filter(Boolean) : undefined))
    .pipe(z.array(z.enum(STATUS)).optional()),
  q: z.string().max(200).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});
const Ref = z.object({ uploadId: z.string().max(64), file: z.string().max(500), key: z.string().max(500) });
const GlossaryBody = z
  .array(
    z.object({
      id: z.string().max(64).optional(),
      source: z.string().trim().min(1).max(200),
      target: z.string().trim().min(1).max(200),
      note: z.string().max(500).optional(),
      caseSensitive: z.boolean().default(false),
    }),
  )
  .max(5000);

export interface BuiltApp {
  app: FastifyInstance;
  store: Store;
  cfg: AppConfig;
  jobs: JobManager;
}

export async function buildApp(overrides: Partial<AppConfig> = {}, opts: { logger?: boolean } = {}): Promise<BuiltApp> {
  const cfg = loadConfig(process.env, overrides);
  const store = new Store(cfg.dataDir);
  const providers = new ProviderRegistry(cfg);
  const mods = new ModRegistry(cfg.uploadsDir ?? path.join(cfg.dataDir, 'uploads'));
  const jobs = new JobManager(cfg, store, providers, mods);

  const app = Fastify({ logger: opts.logger ? { level: 'warn' } : false, bodyLimit: 8 * 1024 * 1024 });
  let port = cfg.port;
  app.addHook('onListen', async () => {
    const a = app.server.address();
    if (a && typeof a === 'object') port = a.port;
  });
  registerSecurity(app, cfg, () => port);

  // tolerate empty JSON bodies (e.g. POST /cancel sent with a JSON content-type)
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '' || body === undefined) return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new HttpError(400, 'invalid_json', '요청 본문이 올바른 JSON이 아닙니다.'), undefined);
    }
  });
  await app.register(multipart, { throwFileSizeLimit: false, limits: { fileSize: cfg.maxUploadBytes, files: 50, fields: 10, parts: 120 } });

  const sse = new Set<{ end(): void }>();
  app.addHook('preClose', () => jobs.cancelAll());
  app.addHook('onClose', async () => {
    for (const r of sse) r.end();
    store.close();
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
    if (err instanceof z.ZodError) {
      return reply.code(400).send({
        error: 'invalid_request',
        message: `요청 형식이 올바르지 않습니다: ${err.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ').slice(0, 300)}`,
      });
    }
    if (err instanceof ProviderError) return reply.code(err.fatal ? 400 : 502).send({ error: 'provider_error', message: err.message });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) app.log.error({ err: err.message }, 'unhandled error');
    const message =
      status === 413 ? '업로드 크기 제한을 초과했습니다.' : status === 500 ? '서버 내부 오류가 발생했습니다.' : err.message;
    return reply.code(status).send({ error: status === 500 ? 'internal_error' : (err.code ?? 'bad_request').toLowerCase(), message });
  });

  // ---------- health / providers ----------
  app.get('/api/health', async () => ({ ok: true, version: cfg.version }));
  app.get('/api/providers', async () => providers.statuses());

  app.post('/api/providers/models', async (req) => {
    const body = ProviderCfg.parse(req.body);
    const p = providers.get(body.id);
    if (!validModel(body.model)) throw new HttpError(400, 'invalid_model', '모델 이름에 허용되지 않는 문자가 있습니다.');
    return { models: await p.listModels({ ...body, id: p.id }) };
  });

  app.post('/api/providers/test', async (req): Promise<ProviderTestResult> => {
    const body = ProviderCfg.parse(req.body);
    const p = await providers.assertUsable({ ...body, id: providers.get(body.id).id });
    const source = 'Iron Sword';
    const t0 = Date.now();
    const m = mask(source);
    const prompt = buildTranslatePrompt({
      modName: 'Connection test', modId: 'test', sourceLang: 'en_us', targetLang: 'ko_kr',
      styleGuide: DEFAULT_STYLE_GUIDE, glossary: [], items: { 'item.test.iron_sword': m.masked },
    });
    try {
      const text = await p.translate(prompt, { ...body, id: p.id });
      const parsed = parseJsonObject(text);
      if (!parsed.ok) return { ok: false, latencyMs: Date.now() - t0, message: `응답이 JSON이 아닙니다: ${text.slice(0, 120)}` };
      const v = validateTranslation({
        value: parsed.value['item.test.iron_sword'], maskedSource: m.masked, tokens: m.tokens, targetLang: 'ko_kr',
      });
      if (v.hard.length) return { ok: false, latencyMs: Date.now() - t0, message: v.hard.join('; ') };
      return { ok: true, latencyMs: Date.now() - t0, sample: { source, target: v.target! }, ...(v.soft.length ? { message: v.soft.join('; ') } : {}) };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - t0, message: (e as Error).message };
    }
  });

  // ---------- mods ----------
  app.post('/api/mods', async (req) => {
    const accepted: ReturnType<ModRegistry['register']> = [];
    const rejected: { fileName: string; reason: string }[] = [];
    for await (const part of req.parts()) {
      if (part.type !== 'file') continue;
      const fileName = (part.filename || 'unknown.jar').replace(/^.*[\\/]/, '').slice(0, 200);
      if (part.fieldname !== 'files' || !/\.(jar|zip|mrpack)$/i.test(fileName)) {
        part.file.resume();
        rejected.push({ fileName, reason: part.fieldname !== 'files' ? '필드 이름은 files여야 합니다.' : '모드(.jar)나 모드팩(.zip, .mrpack) 파일만 올릴 수 있습니다.' });
        continue;
      }
      const { uploadId, filePath } = mods.newUploadPath();
      try {
        await pipeline(part.file, fs.createWriteStream(filePath));
        if (part.file.truncated) {
          fs.rmSync(filePath, { force: true });
          rejected.push({ fileName, reason: `파일이 너무 큽니다(최대 ${Math.round(cfg.maxUploadBytes / 1048576)}MB).` });
          continue;
        }
        accepted.push(...mods.register(uploadId, filePath, fileName));
      } catch (e) {
        fs.rmSync(filePath, { force: true });
        rejected.push({ fileName, reason: (e as Error).message });
      }
    }
    return { mods: accepted, rejected };
  });
  app.get('/api/mods', async () => mods.list());
  app.delete('/api/mods', async (_req, reply) => {
    for (const m of mods.list()) mods.remove(m.uploadId);
    return reply.code(204).send();
  });
  app.delete<{ Params: { uploadId: string } }>('/api/mods/:uploadId', async (req, reply) => {
    if (!mods.remove(req.params.uploadId)) throw new HttpError(404, 'mod_not_found', '업로드를 찾을 수 없습니다.');
    return reply.code(204).send();
  });

  // ---------- jobs ----------
  app.post('/api/jobs', async (req, reply) => {
    const body = JobBody.parse(req.body);
    const job = await jobs.create({ uploadIds: body.uploadIds, provider: { ...body.provider, id: providers.get(body.provider.id).id }, options: body.options });
    return reply.code(201).send({ jobId: job.id });
  });
  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req) => jobs.get(req.params.id).state());
  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (req) => jobs.cancel(req.params.id));

  app.get<{ Params: { id: string } }>('/api/jobs/:id/events', (req, reply) => {
    const job = jobs.get(req.params.id);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const write = (ev: unknown) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
    write({ type: 'state', state: job.state() });
    if (job.status !== 'running' && job.status !== 'queued') write({ type: 'done', state: job.state() });
    job.listeners.add(write);
    const hb = setInterval(() => res.write(': ping\n\n'), 15_000);
    const handle = { end: () => res.end() };
    sse.add(handle);
    req.raw.on('close', () => {
      clearInterval(hb);
      job.listeners.delete(write);
      sse.delete(handle);
    });
  });

  app.get<{ Params: { id: string } }>('/api/jobs/:id/entries', async (req) => {
    const q = EntriesQuery.parse(req.query);
    return jobs.listEntries(req.params.id, { ...q, status: q.status as EntryStatus[] | undefined });
  });
  app.patch<{ Params: { id: string } }>('/api/jobs/:id/entries', async (req) => {
    const b = Ref.extend({ target: z.string().min(1).max(20000) }).parse(req.body);
    return jobs.patchEntry(req.params.id, b);
  });
  app.post<{ Params: { id: string } }>('/api/jobs/:id/retranslate', async (req) => {
    const b = z
      .object({
        items: z.array(Ref).max(5000).optional(),
        filter: z
          .object({ uploadId: z.string().max(64).optional(), status: z.array(z.enum(STATUS)).optional(), q: z.string().max(200).optional() })
          .optional(),
      })
      .parse(req.body ?? {});
    return jobs.retranslate(req.params.id, b);
  });

  // ---------- export ----------
  app.get('/api/versions', async () => listVersions());
  app.post('/api/export/resource-pack', async (req, reply) => {
    const b = z
      .object({
        jobId: z.string().max(64),
        mcVersion: z.string().max(32).optional(),
        packFormat: z.number().min(1).max(1000).optional(),
        packName: z.string().max(100).optional(),
        includeFailed: z.boolean().default(false),
      })
      .parse(req.body);
    const zip = buildResourcePack(jobs.get(b.jobId), b);
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${sanitizePackName(b.packName)}.zip"`)
      .send(zip);
  });

  app.post('/api/export/overlay', async (req, reply) => {
    const b = z.object({ jobId: z.string().max(64), packName: z.string().max(100).optional() }).parse(req.body);
    const zip = buildOverlay(jobs.get(b.jobId));
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${sanitizePackName(b.packName)}_modpack_files.zip"`)
      .send(zip);
  });

  // ---------- glossary / settings / memory ----------
  app.get('/api/glossary', async () => store.listGlossary());
  app.put('/api/glossary', async (req) => store.replaceGlossary(GlossaryBody.parse(req.body)));
  app.get('/api/glossary/builtin', async () => BUILTIN_GLOSSARY);

  app.get('/api/settings', async () => ({ styleGuide: store.getStyleGuide(), defaultStyleGuide: DEFAULT_STYLE_GUIDE }));
  app.put('/api/settings', async (req) => {
    const b = z.object({ styleGuide: z.string().max(10000) }).parse(req.body);
    if (b.styleGuide.trim() === '') store.setSetting('styleGuide', DEFAULT_STYLE_GUIDE);
    else store.setSetting('styleGuide', b.styleGuide);
    return { styleGuide: store.getStyleGuide() };
  });

  app.get('/api/memory/stats', async () => store.stats());
  app.get('/api/memory/export', async (_req, reply) =>
    reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="mct-ark-${new Date().toISOString().slice(0, 10)}.json"`)
      .send(JSON.stringify(store.exportArk())),
  );
  app.post('/api/memory/import', async (req) => {
    const file = await req.file({ limits: { fileSize: 64 * 1024 * 1024 } });
    if (!file) throw new HttpError(400, 'file_required', '파일(file 필드)이 필요합니다.');
    const buf = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, 'file_too_large', '파일이 너무 큽니다(최대 64MB).');
    let data: unknown;
    try {
      data = JSON.parse(buf.toString('utf8'));
    } catch {
      throw new HttpError(400, 'invalid_ark', 'JSON 파일이 아닙니다.');
    }
    try {
      return store.importArk(data);
    } catch (e) {
      throw new HttpError(400, 'invalid_ark', (e as Error).message);
    }
  });

  // ---------- static web app + SPA fallback ----------
  if (cfg.webDist) {
    await app.register(fastifyStatic, { root: cfg.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not_found', message: '존재하지 않는 경로입니다.' });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found', message: '존재하지 않는 경로입니다.' }));
  }

  return { app, store, cfg, jobs };
}
