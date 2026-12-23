import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ModSummary } from '@mct/shared';
import { buildApp } from '../src/app';
import { makeJar, multipart, tmpDir } from './helpers';

afterEach(() => {
  delete process.env.MCT_MOCK_DELAY_MS;
});

describe('shutdown', () => {
  it('close() cancels running jobs, and uploads can live outside dataDir', async () => {
    const dataDir = tmpDir();
    const uploadsDir = path.join(tmpDir(), 'up');
    const { app, jobs } = await buildApp({ dataDir, uploadsDir, enableMock: true, port: 4317 });
    const headers = { host: '127.0.0.1:4317' };
    const lang = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`item.m.i${i}`, `Thing ${i}`]));
    const jar = makeJar({ 'fabric.mod.json': JSON.stringify({ id: 'm', version: '1' }), 'assets/m/lang/en_us.json': JSON.stringify(lang) });
    const mp = multipart([{ name: 'files', filename: 'm.jar', data: jar }]);
    const up = await app.inject({ method: 'POST', url: '/api/mods', headers: { ...headers, 'content-type': mp.contentType }, payload: mp.body });
    const mod = (up.json() as { mods: ModSummary[] }).mods[0]!;
    expect(fs.readdirSync(uploadsDir)).toHaveLength(1);
    expect(fs.existsSync(path.join(dataDir, 'uploads'))).toBe(false);

    process.env.MCT_MOCK_DELAY_MS = '300';
    const res = await app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers,
      payload: { uploadIds: [mod.uploadId], provider: { id: 'mock' }, options: { targetLang: 'ko_kr', useMemory: false, batchSize: 1 } },
    });
    const { jobId } = res.json() as { jobId: string };
    expect(jobs.hasActive()).toBe(true);
    await app.close();
    expect(jobs.hasActive()).toBe(false);
    expect(jobs.get(jobId).status).toBe('cancelled');
  });
});
