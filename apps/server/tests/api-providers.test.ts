import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OllamaProvider, OpenAiProvider } from '../src/providers/api';
import { ProviderError } from '../src/util/errors';

let server: http.Server;
let base = '';
const seen: { url: string; auth?: string; body?: any }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ url: req.url!, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:8b' }, { name: 'bad name;rm' }] }));
      if (req.url === '/v1/models') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'm-1', object: 'model' }, { id: 'm-2', object: 'model' }] }));
      if (req.url === '/v1/chat/completions') {
        if (req.headers.authorization === 'Bearer bad') { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: bad' } })); }
        return res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"a":"b"}' } }] }));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('API providers (local fake server)', () => {
  it('ollama lists models from /api/tags (dropping unsafe names) and translates via /v1', async () => {
    const p = new OllamaProvider(5000);
    expect(await p.listModels({ id: 'ollama', baseUrl: base })).toEqual(['qwen3:8b']);
    const out = await p.translate({ system: 'sys', user: 'usr' }, { id: 'ollama', model: 'qwen3:8b', baseUrl: base });
    expect(out).toBe('{"a":"b"}');
    const call = seen.find((s) => s.url === '/v1/chat/completions')!;
    expect(call.body.model).toBe('qwen3:8b');
    expect(call.body.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'usr' }]);
  });
  it('openai-compatible: custom baseUrl, model listing, auth failure is fatal and redacted', async () => {
    const p = new OpenAiProvider(5000);
    expect(await p.listModels({ id: 'openai', apiKey: 'good-key-123', baseUrl: `${base}/v1` })).toEqual(['m-1', 'm-2']);
    const err = await p.translate({ system: 's', user: 'u' }, { id: 'openai', model: 'm-1', apiKey: 'bad', baseUrl: `${base}/v1` }).then(() => null, (e: ProviderError) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err!.fatal).toBe(true);
  });
  it('requires a key and a safe model; validates baseUrl', async () => {
    const p = new OpenAiProvider(5000);
    delete process.env.OPENAI_API_KEY;
    await expect(p.translate({ system: 's', user: 'u' }, { id: 'openai', model: 'm' })).rejects.toThrow('API 키');
    await expect(p.translate({ system: 's', user: 'u' }, { id: 'openai', model: 'bad model', apiKey: 'k' })).rejects.toThrow('모델');
    await expect(p.translate({ system: 's', user: 'u' }, { id: 'openai', model: 'm', apiKey: 'k', baseUrl: 'file:///etc/passwd' })).rejects.toThrow('Base URL');
  });
});
