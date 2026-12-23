import type { ProviderConfig } from '@mct/shared';
import type { DetectResult, Prompt, TranslationProvider } from './types';
import { INPUT_MARK, REVIEW_MARK } from '../quality/prompt';

/**
 * Deterministic fake engine for E2E tests (MCT_ENABLE_MOCK=1 only).
 * - translation: "[KO] " + source, placeholder tokens preserved
 * - source containing "FAILME": placeholder tokens are corrupted (extra token) so validation fails
 * - review prompts: everything "OK"
 * - MCT_MOCK_DELAY_MS adds a cancellable delay per call (to test cancel/progress)
 */
export class MockProvider implements TranslationProvider {
  id = 'mock' as const;
  kind = 'api' as const;
  label = 'Mock (테스트용)';
  needsApiKey = false;
  supportsBaseUrl = false;
  defaultModel = 'mock-1';
  defaultConcurrency = 3;

  async detect(): Promise<DetectResult> {
    return { available: true, detail: '테스트용 가짜 번역 엔진' };
  }
  async listModels(): Promise<string[]> {
    return ['mock-1'];
  }
  async translate(prompt: Prompt, _cfg: ProviderConfig, signal?: AbortSignal): Promise<string> {
    const delay = Number(process.env.MCT_MOCK_DELAY_MS ?? 0);
    if (delay > 0) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delay);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          },
          { once: true },
        );
      });
    }
    const review = prompt.user.lastIndexOf(REVIEW_MARK);
    if (review >= 0) {
      const data = JSON.parse(prompt.user.slice(review + REVIEW_MARK.length).trim()) as Record<string, unknown>;
      return JSON.stringify(Object.fromEntries(Object.keys(data).map((k) => [k, 'OK'])));
    }
    const at = prompt.user.lastIndexOf(INPUT_MARK);
    if (at < 0) return 'ping';
    const input = JSON.parse(prompt.user.slice(at + INPUT_MARK.length).trim()) as Record<string, string>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = v.includes('FAILME') ? `${v.replace(/⟦\d+⟧/g, '')} ⟦99⟧` : `[KO] ${v}`;
    }
    return JSON.stringify(out);
  }
}
