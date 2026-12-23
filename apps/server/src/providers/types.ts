import type { ProviderConfig, ProviderId } from '@mct/shared';

export interface Prompt {
  system: string;
  user: string;
}

export interface DetectResult {
  available: boolean;
  version?: string;
  detail?: string;
}

/** An engine only turns a prompt into text. Quality logic lives in ../quality. */
export interface TranslationProvider {
  id: ProviderId;
  kind: 'api' | 'cli';
  label: string;
  needsApiKey: boolean;
  supportsBaseUrl: boolean;
  envKeyVar?: string;
  defaultModel?: string;
  defaultConcurrency: number;
  detect(): Promise<DetectResult>;
  listModels(cfg: ProviderConfig): Promise<string[]>;
  translate(prompt: Prompt, cfg: ProviderConfig, signal?: AbortSignal): Promise<string>;
}

/** Model names reach CLI argv: strict whitelist, must not start with "-". */
export const MODEL_RE = /^[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,127}$/;

export function validModel(m: string | undefined): boolean {
  return m === undefined || MODEL_RE.test(m);
}

export function redact(text: string, secrets: (string | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('***');
  return out
    .replace(/\b(sk|key|AIza|xai|gsk)[-_A-Za-z0-9]{12,}/g, '***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***');
}
