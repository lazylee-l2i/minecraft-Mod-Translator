import type { EntryStatus, ModLoader, ProviderId } from '@mct/shared';

export const nf = new Intl.NumberFormat('ko-KR');

export function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

export const STATUS_LABEL: Record<EntryStatus, string> = {
  pending: '대기 중',
  translated: '번역됨',
  memory: '방주에서 가져옴',
  existing: '기존 번역',
  human: '직접 수정',
  flagged: '확인 필요',
  failed: '실패',
  skipped: '건너뜀',
};

export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info';

export const STATUS_TONE: Record<EntryStatus, Tone> = {
  pending: 'neutral',
  translated: 'good',
  memory: 'info',
  existing: 'neutral',
  human: 'info',
  flagged: 'warn',
  failed: 'bad',
  skipped: 'neutral',
};

export const LOADER_LABEL: Record<ModLoader, string> = {
  fabric: 'Fabric',
  quilt: 'Quilt',
  forge: 'Forge',
  neoforge: 'NeoForge',
  unknown: '알 수 없음',
};

export const PHASE_LABEL = {
  analyze: '모드 분석',
  names: '1단계 · 이름 번역',
  texts: '2단계 · 설명과 문장 번역',
  review: '검수',
  done: '완료',
} as const;

export const PROVIDER_ORDER: ProviderId[] = [
  'claude-cli',
  'codex-cli',
  'gemini-cli',
  'anthropic',
  'openai',
  'openrouter',
  'gemini',
  'ollama',
  'mock',
];

export function entryKey(e: { uploadId: string; file: string; key: string }): string {
  return `${e.uploadId}\u0000${e.file}\u0000${e.key}`;
}
