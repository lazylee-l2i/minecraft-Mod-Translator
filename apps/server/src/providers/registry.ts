import type { ProviderConfig, ProviderId, ProviderStatus } from '@mct/shared';
import type { AppConfig } from '../config';
import { HttpError } from '../util/errors';
import { AnthropicProvider, GeminiApiProvider, OllamaProvider, OpenAiProvider, OpenRouterProvider } from './api';
import { CliProvider, claudeSpec, codexSpec, geminiSpec } from './cli';
import { MockProvider } from './mock';
import { validModel, type DetectResult, type TranslationProvider } from './types';

export class ProviderRegistry {
  private providers = new Map<ProviderId, TranslationProvider>();
  private detectCache = new Map<ProviderId, { at: number; res: DetectResult }>();

  constructor(private cfg: AppConfig) {
    const list: TranslationProvider[] = [
      new CliProvider(claudeSpec(cfg.bins.claude, cfg.cliTimeoutMs)),
      new CliProvider(codexSpec(cfg.bins.codex, cfg.cliTimeoutMs)),
      new CliProvider(geminiSpec(cfg.bins.gemini, cfg.cliTimeoutMs)),
      new AnthropicProvider(cfg.apiTimeoutMs),
      new OpenAiProvider(cfg.apiTimeoutMs),
      new OpenRouterProvider(cfg.apiTimeoutMs),
      new GeminiApiProvider(cfg.apiTimeoutMs),
      new OllamaProvider(cfg.apiTimeoutMs),
    ];
    if (cfg.enableMock) list.push(new MockProvider());
    for (const p of list) this.providers.set(p.id, p);
  }

  get(id: string): TranslationProvider {
    const p = this.providers.get(id as ProviderId);
    if (!p) throw new HttpError(400, 'unknown_provider', `알 수 없는 엔진입니다: ${id}`);
    return p;
  }

  ids(): ProviderId[] {
    return [...this.providers.keys()];
  }

  async detect(p: TranslationProvider, force = false): Promise<DetectResult> {
    const c = this.detectCache.get(p.id);
    if (!force && c && Date.now() - c.at < 60_000) return c.res;
    const res = await p.detect().catch((e: Error) => ({ available: false, detail: e.message }));
    this.detectCache.set(p.id, { at: Date.now(), res });
    return res;
  }

  async statuses(): Promise<ProviderStatus[]> {
    return Promise.all(
      [...this.providers.values()].map(async (p) => {
        const d = await this.detect(p);
        return {
          id: p.id,
          kind: p.kind,
          label: p.label,
          available: d.available,
          version: d.version,
          detail: d.detail,
          needsApiKey: p.needsApiKey,
          hasEnvApiKey: !!(p.envKeyVar && process.env[p.envKeyVar]),
          supportsBaseUrl: p.supportsBaseUrl,
          defaultModel: p.defaultModel,
          defaultConcurrency: p.defaultConcurrency,
        } satisfies ProviderStatus;
      }),
    );
  }

  /** Validate a client-supplied config and make sure the engine can run. */
  async assertUsable(cfg: ProviderConfig): Promise<TranslationProvider> {
    const p = this.get(cfg.id);
    if (!validModel(cfg.model)) throw new HttpError(400, 'invalid_model', '모델 이름에 허용되지 않는 문자가 있습니다.');
    const d = await this.detect(p, p.kind === 'cli');
    if (!d.available) throw new HttpError(409, 'provider_unavailable', d.detail ?? '사용할 수 없는 엔진입니다.');
    if (p.needsApiKey && !cfg.apiKey && !(p.envKeyVar && process.env[p.envKeyVar])) {
      throw new HttpError(400, 'api_key_required', 'API 키가 필요합니다.');
    }
    return p;
  }
}
