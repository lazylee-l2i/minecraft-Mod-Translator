import fs from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { buildPackMeta, formatValue, listVersions } from '../src/export/packFormats';
import { makeJar, multipart, tmpDir } from './helpers';

describe('pack.mcmeta', () => {
  it('uses pack_format before 1.21.9 and min_format/max_format from 25w31a/1.21.9 on', () => {
    expect(buildPackMeta(46, 'd')).toEqual({ pack: { pack_format: 46, description: 'd' } });
    expect(buildPackMeta(64, 'd')).toEqual({ pack: { pack_format: 64, description: 'd' } });
    expect(buildPackMeta(69, 'd')).toEqual({ pack: { min_format: 69, max_format: 69, description: 'd' } });
    expect(buildPackMeta(97.1, 'd')).toEqual({ pack: { min_format: [97, 1], max_format: 97, description: 'd' } });
    expect(formatValue(84)).toBe(84);
  });
  it('version table is sorted newest first with unique entries', () => {
    const v = listVersions().map((x) => x.version);
    expect(new Set(v).size).toBe(v.length);
    expect(v.slice(0, 3)).toEqual(['26.3', '26.2', '26.1.2']);
    expect(v.indexOf('1.21.11')).toBeLessThan(v.indexOf('1.21.9'));
    expect(listVersions().filter((x) => x.legacyLang).map((x) => x.version)).toEqual(expect.arrayContaining(['1.12.2', '1.11', '1.10.2', '1.8.9']));
  });
});

describe('legacy and patchouli export', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let dir: string;
  beforeAll(async () => {
    dir = tmpDir('mct-exp-');
    app = (await buildApp({ dataDir: dir, enableMock: true })).app;
  });
  afterAll(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const headers = { host: '127.0.0.1:4317' };

  it('.lang jar: ko_kr.lang for 1.11-1.12 packs, ko_KR.lang for <=1.10 packs, lowercase json for modern packs', async () => {
    const jar = makeJar({
      'mcmod.info': JSON.stringify([{ modid: 'old', name: 'Old', version: '1' }]),
      'assets/old/lang/en_US.lang': 'item.a.name=Apple\nitem.b.name=Banana %s\n',
      'assets/old/lang/ko_kr.lang': 'item.b.name=바나나 %s\n',
    });
    const m = multipart([{ name: 'files', filename: 'old.jar', data: jar }]);
    const up = await app.inject({ method: 'POST', url: '/api/mods', headers: { ...headers, 'content-type': m.contentType }, payload: m.body });
    const uploadId = up.json().mods[0].uploadId as string;
    const created = await app.inject({
      method: 'POST', url: '/api/jobs', headers,
      payload: { uploadIds: [uploadId], provider: { id: 'mock' }, options: { targetLang: 'ko_kr', mode: 'missing-only', useMemory: false, twoPhase: false, reviewPass: false, batchSize: 10, concurrency: 1 } },
    });
    const jobId = created.json().jobId as string;
    for (let i = 0; i < 100; i++) {
      if ((await app.inject({ url: `/api/jobs/${jobId}`, headers })).json().status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const legacy = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, mcVersion: '1.12.2', includeFailed: false } });
    const lf = unzipSync(new Uint8Array(legacy.rawPayload));
    expect(Object.keys(lf).sort()).toEqual(['assets/old/lang/ko_kr.lang', 'pack.mcmeta', 'pack.png']);
    expect(strFromU8(lf['assets/old/lang/ko_kr.lang']!)).toBe('item.b.name=바나나 %s\nitem.a.name=[KO] Apple\n');
    expect(JSON.parse(strFromU8(lf['pack.mcmeta']!)).pack.pack_format).toBe(3);

    const old = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, mcVersion: '1.10.2', includeFailed: false } });
    const of = unzipSync(new Uint8Array(old.rawPayload));
    expect(Object.keys(of).sort()).toEqual(['assets/old/lang/ko_KR.lang', 'pack.mcmeta', 'pack.png']);
    expect(JSON.parse(strFromU8(of['pack.mcmeta']!)).pack.pack_format).toBe(2);
    const v11 = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, mcVersion: '1.11', includeFailed: false } });
    expect(Object.keys(unzipSync(new Uint8Array(v11.rawPayload)))).toContain('assets/old/lang/ko_kr.lang');
    const manual = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, packFormat: 1, includeFailed: false } });
    expect(Object.keys(unzipSync(new Uint8Array(manual.rawPayload)))).toContain('assets/old/lang/ko_KR.lang');

    const modern = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, mcVersion: '1.21.4', includeFailed: false } });
    const mf = unzipSync(new Uint8Array(modern.rawPayload));
    expect(JSON.parse(strFromU8(mf['assets/old/lang/ko_kr.json']!))).toEqual({ 'item.b.name': '바나나 %s', 'item.a.name': '[KO] Apple' });
  });

  it('en_us.lang (1.11-1.12 style) exports lowercase ko_kr.lang', async () => {
    const jar = makeJar({
      'mcmod.info': JSON.stringify([{ modid: 'mid', name: 'Mid', version: '1' }]),
      'assets/mid/lang/en_us.lang': 'item.a.name=Apple\n',
    });
    const m = multipart([{ name: 'files', filename: 'mid.jar', data: jar }]);
    const up = await app.inject({ method: 'POST', url: '/api/mods', headers: { ...headers, 'content-type': m.contentType }, payload: m.body });
    const uploadId = up.json().mods[0].uploadId as string;
    const jobId = (await app.inject({
      method: 'POST', url: '/api/jobs', headers,
      payload: { uploadIds: [uploadId], provider: { id: 'mock' }, options: { targetLang: 'ko_kr', mode: 'all', useMemory: false, twoPhase: false, reviewPass: false, batchSize: 10, concurrency: 1 } },
    })).json().jobId as string;
    for (let i = 0; i < 100; i++) {
      if ((await app.inject({ url: `/api/jobs/${jobId}`, headers })).json().status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const res = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, mcVersion: '1.12', includeFailed: false } });
    expect(Object.keys(unzipSync(new Uint8Array(res.rawPayload))).sort()).toEqual(['assets/mid/lang/ko_kr.lang', 'pack.mcmeta', 'pack.png']);
  });

  it('patchouli books are translated in place of the en_us tree', async () => {
    const jar = makeJar({
      'fabric.mod.json': JSON.stringify({ id: 'pm', version: '1', name: 'PM' }),
      'assets/pm/patchouli_books/guide/en_us/entries/intro.json': JSON.stringify({ name: 'Intro', icon: 'minecraft:stick', pages: [{ type: 'patchouli:text', text: 'Use $(item)the wand$() well' }] }),
    });
    const m = multipart([{ name: 'files', filename: 'pm.jar', data: jar }]);
    const up = await app.inject({ method: 'POST', url: '/api/mods', headers: { ...headers, 'content-type': m.contentType }, payload: m.body });
    const uploadId = up.json().mods[0].uploadId as string;
    expect(up.json().mods[0].langFiles[0]).toMatchObject({ kind: 'patchouli', entries: 2 });
    const jobId = (await app.inject({
      method: 'POST', url: '/api/jobs', headers,
      payload: { uploadIds: [uploadId], provider: { id: 'mock' }, options: { targetLang: 'ko_kr', mode: 'all', useMemory: false, twoPhase: true, reviewPass: false, batchSize: 10, concurrency: 1 } },
    })).json().jobId as string;
    for (let i = 0; i < 100; i++) {
      if ((await app.inject({ url: `/api/jobs/${jobId}`, headers })).json().status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const res = await app.inject({ method: 'POST', url: '/api/export/resource-pack', headers, payload: { jobId, mcVersion: '1.21.1', includeFailed: false } });
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const doc = JSON.parse(strFromU8(files['assets/pm/patchouli_books/guide/ko_kr/entries/intro.json']!));
    expect(doc).toEqual({ name: '[KO] Intro', icon: 'minecraft:stick', pages: [{ type: 'patchouli:text', text: '[KO] Use $(item)the wand$() well' }] });
  });
});
