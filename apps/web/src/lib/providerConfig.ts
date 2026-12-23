import type { ProviderConfig, ProviderStatus } from '@mct/shared';

export interface EngineDraft {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export const EMPTY_DRAFT: EngineDraft = { apiKey: '', baseUrl: '', model: '' };

export function buildProviderConfig(status: Pick<ProviderStatus, 'id'>, draft: EngineDraft = EMPTY_DRAFT): ProviderConfig {
  const config: ProviderConfig = { id: status.id };
  if (draft.model.trim()) config.model = draft.model.trim();
  if (draft.apiKey.trim()) config.apiKey = draft.apiKey.trim();
  if (draft.baseUrl.trim()) config.baseUrl = draft.baseUrl.trim();
  return config;
}

export function isEngineReady(status: ProviderStatus | undefined, draft: EngineDraft = EMPTY_DRAFT): boolean {
  if (!status || !status.available) return false;
  if (status.needsApiKey && !draft.apiKey.trim() && !status.hasEnvApiKey) return false;
  return true;
}
