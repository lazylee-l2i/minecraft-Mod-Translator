import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { tmpDir } from './helpers';

it('serves web/dist with SPA fallback but keeps /api 404s as JSON', async () => {
  const web = tmpDir('mct-web-');
  fs.writeFileSync(path.join(web, 'index.html'), '<html>app</html>');
  fs.mkdirSync(path.join(web, 'assets'));
  fs.writeFileSync(path.join(web, 'assets', 'a.js'), 'console.log(1)');
  const { app } = await buildApp({ dataDir: tmpDir(), webDist: web });
  const h = { host: '127.0.0.1:4317' };
  expect((await app.inject({ url: '/', headers: h })).body).toContain('app');
  expect((await app.inject({ url: '/review/step', headers: h })).body).toContain('app');
  expect((await app.inject({ url: '/assets/a.js', headers: h })).body).toContain('console');
  const api = await app.inject({ url: '/api/nope', headers: h });
  expect(api.statusCode).toBe(404);
  expect(api.json().error).toBe('not_found');
  expect((await app.inject({ url: '/', headers: { host: 'evil.com' } })).statusCode).toBe(403);
  await app.close();
});
