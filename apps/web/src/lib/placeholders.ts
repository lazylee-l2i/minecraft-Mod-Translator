/** Placeholder detection shared by the review table and the edit guard. */

const PLACEHOLDER_PATTERN = new RegExp(
  [
    String.raw`%(?:\d+\$)?[-+0#,]*\d*(?:\.\d+)?[sdfxXoeEgGcbn%]`, // %s %d %1$s %.2f %%
    String.raw`[&§]#[0-9a-fA-F]{6}`, // hex colours in quest books
    String.raw`§[0-9a-fk-orx]`, // section-sign colour/format codes
    String.raw`&[0-9a-fk-or]`, // ampersand colour codes
    String.raw`\$\{[^{}\n]*\}`, // ${expression} in scripts
    String.raw`\{(?:image:[^{}\n]*|[^{}\s]*)\}`, // {0} {name} {image:...}
    String.raw`#[a-z0-9_.\-]+:[a-z0-9_\/\-]+(?:\.[a-z0-9_\/\-]+)*`, // item tags: #minecraft:logs
    String.raw`<\/?[A-Za-z][^<>]*>`, // <b> </b> <br/>
    String.raw`\\n`, // literal backslash-n
    String.raw`\$\([^)]*\)`, // Patchouli $(...)
  ].join('|'),
  'g',
);

export interface TextSegment {
  text: string;
  placeholder: boolean;
}

export function extractPlaceholders(text: string): string[] {
  return text.match(PLACEHOLDER_PATTERN) ?? [];
}

export function segmentText(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) segments.push({ text: text.slice(last, index), placeholder: false });
    segments.push({ text: match[0], placeholder: true });
    last = index + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last), placeholder: false });
  return segments;
}

function countMap(items: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) map.set(item, (map.get(item) ?? 0) + 1);
  return map;
}

function difference(a: string[], b: string[]): string[] {
  const remaining = countMap(b);
  const result: string[] = [];
  for (const item of a) {
    const left = remaining.get(item) ?? 0;
    if (left > 0) remaining.set(item, left - 1);
    else result.push(item);
  }
  return result;
}

export interface PlaceholderCheck {
  missing: string[]; // in source, not in target
  extra: string[]; // in target, not in source
}

export function checkPlaceholders(source: string, target: string): PlaceholderCheck {
  const src = extractPlaceholders(source);
  const dst = extractPlaceholders(target);
  return { missing: difference(src, dst), extra: difference(dst, src) };
}

export function placeholderWarning(check: PlaceholderCheck): string | null {
  const parts: string[] = [];
  if (check.missing.length) parts.push(`원문에 있던 ${unique(check.missing).join(' ')} 이(가) 빠졌어요`);
  if (check.extra.length) parts.push(`원문에 없는 ${unique(check.extra).join(' ')} 이(가) 들어 있어요`);
  return parts.length ? parts.join('. ') + '. 게임에서 글자가 깨질 수 있어요.' : null;
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}
