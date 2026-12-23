/**
 * Placeholder masking (PLAN 1.3 step 3). Format codes, printf specifiers, {vars}, <tags>, newlines and
 * Patchouli $(...) macros are replaced with opaque tokens ⟦n⟧ before translation and restored after.
 */

const PLACEHOLDER_RE = new RegExp(
  [
    String.raw`\$\([^()]*\)`, // Patchouli macros $(item), $(l:url)
    String.raw`%%`, // literal percent
    String.raw`%(?:\d+\$)?[-#+0,(]*\d*(?:\.\d+)?[sdfioxXeEgGcbn]`, // %s %d %1$s %.2f
    String.raw`[&§]#[0-9a-fA-F]{6}`, // hex colours used by quest books
    String.raw`§[0-9a-fk-orxA-FK-ORX]`, // Minecraft formatting codes
    String.raw`(?<![A-Za-z0-9])&[0-9a-fk-orA-FK-OR]`, // &-style codes
    String.raw`\$\{[^{}\n]*\}`, // ${expression} in scripts
    String.raw`\{(?:image:[^{}\n]*|@[a-z]+|[A-Za-z0-9_.:\-]*)\}`, // {name} {0} {image:...} {@pagebreak}
    String.raw`#[a-z0-9_.\-]+:[a-z0-9_\/\-]+(?:\.[a-z0-9_\/\-]+)*`, // item tags: #minecraft:logs
    String.raw`<\/?[A-Za-z][^<>\n]*>`, // <b> </b> <color=red>
    String.raw`\\[nrt]`, // literal backslash-n
    String.raw`\r\n|\n|\r|\t`, // real control whitespace
  ].join('|'),
  'g',
);

const TOKEN_RE = /⟦\s*(\d+)\s*⟧/g;

export interface Masked {
  masked: string;
  tokens: string[];
}

export function mask(text: string): Masked {
  const tokens: string[] = [];
  const masked = text.replace(PLACEHOLDER_RE, (m) => {
    tokens.push(m);
    return `⟦${tokens.length - 1}⟧`;
  });
  return { masked, tokens };
}

/** Normalize "⟦ 3 ⟧" variants the model may produce. */
export function normalizeTokens(text: string): string {
  return text.replace(TOKEN_RE, (_m, n: string) => `⟦${Number(n)}⟧`);
}

export function unmask(masked: string, tokens: string[]): string {
  return masked.replace(/⟦(\d+)⟧/g, (m, n: string) => tokens[Number(n)] ?? m);
}

export interface TokenCheck {
  ok: boolean;
  problems: string[];
}

/** The token set in `translated` must equal {⟦0⟧..⟦count-1⟧}, each exactly once. */
export function checkTokens(translated: string, count: number): TokenCheck {
  const problems: string[] = [];
  const seen = new Map<number, number>();
  for (const m of translated.matchAll(/⟦(\d+)⟧/g)) {
    const n = Number(m[1]);
    seen.set(n, (seen.get(n) ?? 0) + 1);
  }
  for (let i = 0; i < count; i++) {
    const c = seen.get(i) ?? 0;
    if (c === 0) problems.push(`플레이스홀더 ⟦${i}⟧ 누락`);
    else if (c > 1) problems.push(`플레이스홀더 ⟦${i}⟧ 중복(${c}회)`);
  }
  for (const n of seen.keys()) if (n >= count) problems.push(`존재하지 않는 플레이스홀더 ⟦${n}⟧ 추가됨`);
  const stripped = translated.replace(/⟦\d+⟧/g, '');
  if (/[⟦⟧]/.test(stripped)) problems.push('손상된 플레이스홀더 괄호(⟦ ⟧)가 있음');
  return { ok: problems.length === 0, problems };
}

/** Does the masked text contain anything a human translator would translate? */
export function hasTranslatableText(masked: string): boolean {
  return /\p{L}/u.test(masked.replace(/⟦\d+⟧/g, ''));
}

/** Placeholders (as raw text, sorted) found in a string; used to compare a human edit to its source. */
export function placeholderSignature(text: string): string {
  return mask(text).tokens.slice().sort().join('\u0000');
}

/**
 * User-facing wording for validator/reviewer messages: internal ⟦n⟧ tokens become the original
 * placeholder text. (Retry feedback sent to the LLM keeps the token form and does not use this.)
 */
export function humanizeIssue(message: string, tokens: string[]): string {
  const show = (t: string) => `'${t.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}'`;
  return message
    .replace(/존재하지 않는 플레이스홀더 ⟦\d+⟧ 추가됨/g, '원문에 없는 서식 기호가 추가됨')
    .replace(/손상된 플레이스홀더 괄호\(⟦ ⟧\)가 있음/g, '서식 기호가 손상됨')
    .replace(/⟦(\d+)⟧/g, (_m, n: string) => (tokens[Number(n)] !== undefined ? show(tokens[Number(n)]!) : '서식 기호'));
}
