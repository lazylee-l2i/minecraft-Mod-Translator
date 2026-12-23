/**
 * Text written directly inside a file (KubeJS scripts, FTB Quests SNBT) instead of behind a language key.
 * We never re-serialize such files: we remember where each literal sits and replace only those characters,
 * so code, comments and formatting stay byte-for-byte the same.
 */

export type Quote = '"' | "'" | '`';

export interface Literal {
  /** offsets of the whole literal including its quotes */
  start: number;
  end: number;
  quote: Quote;
  /** json: the literal holds a raw JSON text component; `path` points at one string inside it */
  json?: { path: (string | number)[] };
}

export interface LiteralSource {
  text: string;
  /** entry key -> location */
  literals: Map<string, Literal>;
}

/** Decode the escapes shared by JS and SNBT strings. Returns undefined for anything we cannot round-trip. */
export function decodeLiteral(raw: string, quote: Quote): string | undefined {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote === '`' && c === '$' && raw[i + 1] === '{') {
      const close = raw.indexOf('}', i);
      const expr = raw.slice(i, close + 1);
      // keep `${name}` verbatim; anything with nested braces, quotes or escapes is left alone entirely
      if (close < 0 || /[\\`{'"]/.test(expr.slice(2))) return undefined;
      out += expr;
      i = close;
      continue;
    }
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) return undefined;
    if (n === 'n') out += '\n';
    else if (n === 't') out += '\t';
    else if (n === 'r') out += '\r';
    else if (n === 'u') {
      const hex = raw.slice(i + 1, i + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return undefined;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else if (n === '\n') continue; // line continuation
    else if (n === '\r') i += raw[i + 1] === '\n' ? 1 : 0;
    else if (/[0-9xbfv]/.test(n)) return undefined;
    else out += n;
  }
  return out;
}

export function encodeLiteral(value: string, quote: Quote): string {
  let s = value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
  s = s.split(quote).join(`\\${quote}`);
  // In a template only plain `${name}` can appear (see decodeLiteral); any other "${" is escaped.
  if (quote === '`') s = s.replace(/\$\{(?![^\\`{}'"]*\})/g, '\\${');
  return quote + s + quote;
}

/** Collect the visible strings of a JSON text component. */
export function jsonTexts(value: string): { path: (string | number)[]; text: string }[] | undefined {
  if (!/^\s*[[{]/.test(value)) return undefined;
  let doc: unknown;
  try {
    doc = JSON.parse(value);
  } catch {
    return undefined;
  }
  const out: { path: (string | number)[]; text: string }[] = [];
  const walk = (node: unknown, path: (string | number)[]) => {
    if (typeof node === 'string') {
      const last = path[path.length - 1];
      const parent = path[path.length - 2];
      if (last === 'text' || (typeof last === 'number' && (path.length === 1 || parent === 'extra'))) out.push({ path, text: node });
    } else if (Array.isArray(node)) node.forEach((v, i) => walk(v, [...path, i]));
    else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k === 'text' || k === 'extra' || k === 'hoverEvent' || k === 'contents' || k === 'value') walk(v, [...path, k]);
      }
    }
  };
  walk(doc, []);
  return out;
}

/** Replace the given literals. Untranslated keys keep their original characters. */
export function applyLiterals(src: LiteralSource, values: Map<string, string>): string {
  const bySpan = new Map<number, { lit: Literal; edits: { lit: Literal; value: string }[] }>();
  for (const [key, value] of values) {
    const lit = src.literals.get(key);
    if (!lit) continue;
    const slot = bySpan.get(lit.start) ?? { lit, edits: [] };
    slot.edits.push({ lit, value });
    bySpan.set(lit.start, slot);
  }
  let out = '';
  let pos = 0;
  for (const { lit, edits } of [...bySpan.values()].sort((a, b) => a.lit.start - b.lit.start)) {
    let value = edits[0]!.value;
    if (lit.json) {
      const doc = JSON.parse(decodeLiteral(src.text.slice(lit.start + 1, lit.end - 1), lit.quote)!) as Record<string | number, unknown>;
      for (const e of edits) {
        const path = e.lit.json!.path;
        let cur = doc;
        for (const seg of path.slice(0, -1)) cur = cur[seg] as Record<string | number, unknown>;
        cur[path[path.length - 1]!] = e.value;
      }
      value = JSON.stringify(doc);
    }
    out += src.text.slice(pos, lit.start) + encodeLiteral(value, lit.quote);
    pos = lit.end;
  }
  return out + src.text.slice(pos);
}

const KEY_LIKE = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_/-]+)+$/; // quest.chapter1.title
const ID_LIKE = /^[#@%]?[a-z0-9_.-]+:[a-z0-9_./*-]+$/; // minecraft:stone, #forge:ingots

/** Is this a sentence or name a player reads (and not a key, id or image tag)? */
export function isDisplayText(value: string): boolean {
  // {lang.key}, {image:... width:100}, ${expr} and colour codes are not text by themselves
  const s = value.replace(/\$?\{[^{}]*\}/g, ' ').replace(/[&§](?:#[0-9a-fA-F]{6}|[0-9a-fk-orA-FK-OR])/g, '').trim();
  if (!/\p{L}{2}/u.test(s)) return false;
  if (KEY_LIKE.test(s) || ID_LIKE.test(s)) return false;
  return true;
}

/** Register one literal (or every text inside it when it is a JSON component) and return its entries. */
export function addLiteral(src: LiteralSource, entries: Map<string, string>, key: string, lit: Literal, accept: (s: string) => boolean = isDisplayText): void {
  const value = decodeLiteral(src.text.slice(lit.start + 1, lit.end - 1), lit.quote);
  if (value === undefined) return;
  const parts = jsonTexts(value);
  if (!parts) {
    if (!accept(value)) return;
    src.literals.set(key, lit);
    entries.set(key, value);
    return;
  }
  for (const p of parts) {
    if (!accept(p.text)) continue;
    const k = `${key}~${p.path.join('.')}`;
    src.literals.set(k, { ...lit, json: { path: p.path } });
    entries.set(k, p.text);
  }
}
