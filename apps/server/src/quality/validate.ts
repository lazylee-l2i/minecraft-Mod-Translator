import { checkTokens, normalizeTokens, unmask } from './placeholders';

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힣]/;

export interface Verdict {
  /** unusable: must retry, finally `failed` */
  hard: string[];
  /** usable but suspicious: retried, finally accepted as `flagged` */
  soft: string[];
  /** final text with placeholders restored (only when hard is empty) */
  target?: string;
}

export interface ValidateInput {
  value: unknown;
  maskedSource: string;
  tokens: string[];
  targetLang: string;
}

/** Parse a model answer into an object, tolerating code fences and surrounding chatter. */
export function parseJsonObject(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) t = fence[1].trim();
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  let obj = tryParse(t);
  if (!obj) {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) obj = tryParse(t.slice(a, b + 1));
  }
  return obj ? { ok: true, value: obj } : { ok: false, error: '응답이 올바른 JSON 객체가 아님' };
}

function residual(masked: string): string {
  return masked.replace(/⟦\d+⟧/g, '').trim();
}

function conventionallyUntranslated(s: string): boolean {
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length > 1) return false;
  return /\d/.test(s) || s === s.toUpperCase() || !/[a-z]/.test(s);
}

export function validateTranslation(inp: ValidateInput): Verdict {
  const hard: string[] = [];
  const soft: string[] = [];
  if (typeof inp.value !== 'string') return { hard: ['값이 문자열이 아님'], soft };
  const raw = normalizeTokens(inp.value);
  if (!raw.trim()) return { hard: ['번역이 비어 있음'], soft };

  const tc = checkTokens(raw, inp.tokens.length);
  hard.push(...tc.problems);
  if (hard.length) return { hard, soft };

  const src = residual(inp.maskedSource);
  const dst = residual(raw);
  if (!dst) return { hard: ['번역에 텍스트가 없음'], soft };

  if (inp.targetLang.toLowerCase() === 'ko_kr' && !HANGUL.test(dst)) {
    const letters = (src.match(/\p{L}/gu) ?? []).length;
    if (dst.toLowerCase() === src.toLowerCase() && letters >= 3 && !conventionallyUntranslated(src)) {
      soft.push('원문과 동일함(번역되지 않은 것으로 보임)');
    }
  }
  if (raw.length > inp.maskedSource.length * 8 + 80) soft.push('번역이 원문보다 비정상적으로 김');

  // spaces around a string separate it from what the game puts next to it ("Speed: "); models tend to drop them
  const [lead, trail] = [/^ */.exec(inp.maskedSource)![0], / *$/.exec(inp.maskedSource)![0]];
  return { hard, soft, target: unmask(lead + raw.replace(/^ +| +$/g, '') + trail, inp.tokens) };
}
