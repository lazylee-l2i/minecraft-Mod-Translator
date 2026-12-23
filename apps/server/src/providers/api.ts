import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { ProviderConfig, ProviderId } from '@mct/shared';
import { ProviderError, isAbort } from '../util/errors';
import { MODEL_RE, redact, validModel, type DetectResult, type Prompt, type TranslationProvider } from './types';

function assertBaseUrl(u: string | undefined): string | undefined {
  if (!u) return undefined;
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw new ProviderError('Base URL 형식이 올바르지 않습니다.', true);
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new ProviderError('Base URL은 인증 정보가 없는 http(s) 주소여야 합니다.', true);
  }
  return u.replace(/\/+$/, '');
}

function mapError(e: unknown, secrets: (string | undefined)[]): never {
  if (isAbort(e)) throw e;
  const err = e as { status?: number; message?: string; name?: string };
  const msg = redact(String(err.message ?? e), secrets).slice(0, 400);
  if (err.name === 'APIUserAbortError') {
    const a = new Error('aborted');
    a.name = 'AbortError';
    throw a;
  }
  if (err.status === 401 || err.status === 403) {
    throw new ProviderError(`API 인증 실패(${err.status}): API 키 또는 권한을 확인하세요.`, true);
  }
  if (err.status === 404) throw new ProviderError(`모델 또는 엔드포인트를 찾을 수 없습니다(404): ${msg}`, true);
  throw new ProviderError(`API 호출 실패${err.status ? `(${err.status})` : ''}: ${msg}`);
}

abstract class ApiBase implements TranslationProvider {
  kind = 'api' as const;
  defaultConcurrency = 3;
  supportsBaseUrl = false;
  needsApiKey = true;
  envKeyVar?: string;
  defaultModel?: string;
  abstract id: ProviderId;
  abstract label: string;
  constructor(protected timeoutMs: number) {}

  async detect(): Promise<DetectResult> {
    return { available: true };
  }

  protected key(cfg: ProviderConfig): string {
    const k = cfg.apiKey || (this.envKeyVar ? process.env[this.envKeyVar] : undefined);
    if (!k) throw new ProviderError('API 키가 필요합니다.', true);
    return k;
  }
  protected model(cfg: ProviderConfig): string {
    const m = cfg.model || this.defaultModel;
    if (!m) throw new ProviderError('모델을 선택하세요.', true);
    if (!validModel(m)) throw new ProviderError('모델 이름에 허용되지 않는 문자가 있습니다.', true);
    return m;
  }
  protected cleanModels(ids: string[]): string[] {
    return [...new Set(ids)].filter((m) => MODEL_RE.test(m)).sort();
  }
  abstract listModels(cfg: ProviderConfig): Promise<string[]>;
  abstract translate(prompt: Prompt, cfg: ProviderConfig, signal?: AbortSignal): Promise<string>;
}

export class AnthropicProvider extends ApiBase {
  id = 'anthropic' as const;
  label = 'Anthropic API';
  envKeyVar = 'ANTHROPIC_API_KEY';
  defaultModel = 'claude-sonnet-5-5';

  private client(cfg: ProviderConfig) {
    return new Anthropic({ apiKey: this.key(cfg), timeout: this.timeoutMs, maxRetries: 2 });
  }

  async listModels(cfg: ProviderConfig): Promise<string[]> {
    const client = this.client(cfg);
    try {
      const ids: string[] = [];
      for await (const m of client.models.list({ limit: 100 })) ids.push(m.id);
      return this.cleanModels(ids);
    } catch (e) {
      mapError(e, [cfg.apiKey]);
    }
  }

  async translate(prompt: Prompt, cfg: ProviderConfig, signal?: AbortSignal): Promise<string> {
    const client = this.client(cfg);
    try {
      const msg = await client.messages.create(
        {
          model: this.model(cfg),
          max_tokens: 16000,
          system: prompt.system,
          messages: [{ role: 'user', content: prompt.user }],
        },
        { signal },
      );
      return msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    } catch (e) {
      mapError(e, [cfg.apiKey]);
    }
  }
}

abstract class OpenAiCompat extends ApiBase {
  protected abstract baseURL(cfg: ProviderConfig): string | undefined;
  protected stripPrefix = '';

  protected client(cfg: ProviderConfig) {
    return new OpenAI({
      apiKey: this.apiKeyFor(cfg),
      baseURL: this.baseURL(cfg),
      timeout: this.timeoutMs,
      maxRetries: 2,
    });
  }
  protected apiKeyFor(cfg: ProviderConfig): string {
    return this.key(cfg);
  }

  async listModels(cfg: ProviderConfig): Promise<string[]> {
    const client = this.client(cfg);
    try {
      const ids: string[] = [];
      for await (const m of client.models.list()) ids.push(m.id.startsWith(this.stripPrefix) ? m.id.slice(this.stripPrefix.length) : m.id);
      return this.cleanModels(ids);
    } catch (e) {
      mapError(e, [cfg.apiKey]);
    }
  }

  async translate(prompt: Prompt, cfg: ProviderConfig, signal?: AbortSignal): Promise<string> {
    const client = this.client(cfg);
    try {
      const res = await client.chat.completions.create(
        {
          model: this.model(cfg),
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
        },
        { signal },
      );
      return res.choices[0]?.message?.content ?? '';
    } catch (e) {
      mapError(e, [cfg.apiKey]);
    }
  }
}

export class OpenAiProvider extends OpenAiCompat {
  id = 'openai' as const;
  label = 'OpenAI API';
  envKeyVar = 'OPENAI_API_KEY';
  defaultModel = 'gpt-5-mini';
  supportsBaseUrl = true;
  protected baseURL(cfg: ProviderConfig) {
    return assertBaseUrl(cfg.baseUrl);
  }
}

export class OpenRouterProvider extends OpenAiCompat {
  id = 'openrouter' as const;
  label = 'OpenRouter';
  envKeyVar = 'OPENROUTER_API_KEY';
  supportsBaseUrl = true;
  protected baseURL(cfg: ProviderConfig) {
    return assertBaseUrl(cfg.baseUrl) ?? 'https://openrouter.ai/api/v1';
  }
}

export class GeminiApiProvider extends OpenAiCompat {
  id = 'gemini' as const;
  label = 'Google Gemini API';
  envKeyVar = 'GEMINI_API_KEY';
  defaultModel = 'gemini-2.5-flash';
  stripPrefix = 'models/';
  protected baseURL() {
    return 'https://generativelanguage.googleapis.com/v1beta/openai/';
  }
}

export class OllamaProvider extends OpenAiCompat {
  id = 'ollama' as const;
  label = 'Ollama (로컬)';
  needsApiKey = false;
  supportsBaseUrl = true;
  private root(cfg: ProviderConfig) {
    return assertBaseUrl(cfg.baseUrl) ?? 'http://127.0.0.1:11434';
  }
  protected baseURL(cfg: ProviderConfig) {
    return `${this.root(cfg)}/v1`;
  }
  protected apiKeyFor() {
    return 'ollama';
  }
  async listModels(cfg: ProviderConfig): Promise<string[]> {
    try {
      const res = await fetch(`${this.root(cfg)}/api/tags`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new ProviderError(`Ollama 응답 오류(${res.status})`);
      const body = (await res.json()) as { models?: { name?: string }[] };
      return this.cleanModels((body.models ?? []).map((m) => m.name ?? '').filter(Boolean));
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      throw new ProviderError('Ollama에 연결할 수 없습니다. 실행 중인지, Base URL이 맞는지 확인하세요.');
    }
  }
}
