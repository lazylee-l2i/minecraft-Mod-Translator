import { addLiteral, decodeLiteral, isDisplayText, type LiteralSource, type Quote } from './literals';

/**
 * Finds player-visible text in KubeJS scripts without running them.
 *  - names of items/blocks created by the script become normal language keys (item.kubejs.<id>), because
 *    KubeJS registers them as such: a resource pack can translate them and the script stays untouched
 *  - tooltips, chat and status messages only exist as string literals, so those literals are replaced in a
 *    copy of the script
 * Only known text-displaying calls are considered. Everything else (ids, tags, NBT, commands) is ignored.
 */

interface Tok {
  t: 'id' | 'str' | 'p' | 'other';
  v: string;
  start: number;
  end: number;
  quote?: Quote;
}

/** Lexer: enough JavaScript to tell strings, comments and regular expressions apart. */
export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const start = i;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? src.length : e + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] !== '\\' ? 1 : src.startsWith('\r\n', i + 1) ? 3 : 2;
      i++;
      out.push({ t: 'str', v: src.slice(start + 1, i - 1), start, end: i, quote: c });
      continue;
    }
    if (c === '`') {
      i++;
      let depth = 0;
      while (i < src.length) {
        if (src[i] === '\\') i += 2;
        else if (depth === 0 && src[i] === '`') break;
        else if (src[i] === '$' && src[i + 1] === '{') {
          depth++;
          i += 2;
        } else {
          if (depth > 0 && src[i] === '{') depth++;
          if (depth > 0 && src[i] === '}') depth--;
          i++;
        }
      }
      i++;
      out.push({ t: 'str', v: src.slice(start + 1, i - 1), start, end: i, quote: '`' });
      continue;
    }
    if (c === '/') {
      const prev = out[out.length - 1];
      const regex = !prev || (prev.t === 'p' && !/[)\]}]/.test(prev.v)) || (prev.t === 'id' && /^(return|typeof|case|in|of)$/.test(prev.v));
      if (regex) {
        i++;
        let cls = false;
        while (i < src.length && src[i] !== '\n' && (cls || src[i] !== '/')) {
          if (src[i] === '\\') i++;
          else if (src[i] === '[') cls = true;
          else if (src[i] === ']') cls = false;
          i++;
        }
        i++;
        out.push({ t: 'other', v: 'regex', start, end: i });
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(c)) {
      while (i < src.length && /[\w$]/.test(src[i]!)) i++;
      out.push({ t: 'id', v: src.slice(start, i), start, end: i });
      continue;
    }
    if (/[0-9]/.test(c)) {
      while (i < src.length && /[\w.]/.test(src[i]!)) i++;
      out.push({ t: 'other', v: 'num', start, end: i });
      continue;
    }
    i++;
    out.push({ t: 'p', v: c, start, end: i });
  }
  return out;
}

const REGISTRY_KEY: Record<string, string> = { item: 'item', block: 'block', fluid: 'fluid', mob_effect: 'effect', enchantment: 'enchantment', entity_type: 'entity' };
const NOT_LITERAL = new Set(['translate', 'translatable', 'translateWithFallback', 'translatableWithFallback', 'keybind', 'score', 'selector', 'join', 'icon', 'nbt']);
const MESSAGE_CALLS = new Set(['tell', 'setStatusMessage', 'displayClientMessage', 'sendSuccess', 'sendFailure', 'sendSystemMessage', 'tooltip']);

export interface ScriptText {
  source: LiteralSource;
  /** literals to replace in the script */
  entries: Map<string, string>;
  /** language keys defined by the script: namespace -> key -> English text */
  lang: Map<string, Map<string, string>>;
}

export function extractKubeJs(text: string): ScriptText {
  const toks = tokenize(text);
  const source: LiteralSource = { text, literals: new Map() };
  const entries = new Map<string, string>();
  const lang = new Map<string, Map<string, string>>();
  const used = new Set<Tok>();

  // matching brackets
  const close = new Map<number, number>();
  const stack: number[] = [];
  toks.forEach((t, i) => {
    if (t.t !== 'p') return;
    if ('([{'.includes(t.v)) stack.push(i);
    else if (')]}'.includes(t.v)) {
      const o = stack.pop();
      if (o !== undefined) close.set(o, i);
    }
  });
  const is = (i: number, v: string) => toks[i]?.t === 'p' && toks[i]!.v === v;
  const id = (i: number) => (toks[i]?.t === 'id' ? toks[i]!.v : undefined);
  const plain = (i: number) => (toks[i]?.t === 'str' ? decodeLiteral(toks[i]!.v, toks[i]!.quote!) : undefined);
  /** top-level arguments of the call whose "(" is at `open`, as token ranges [from, to) */
  const args = (open: number): [number, number][] => {
    const end = close.get(open);
    if (end === undefined) return [];
    const out: [number, number][] = [];
    let from = open + 1;
    for (let i = from; i < end; i++) {
      const c = close.get(i);
      if (c !== undefined) i = c;
      else if (is(i, ',')) {
        out.push([from, i]);
        from = i + 1;
      }
    }
    if (from < end) out.push([from, end]);
    return out;
  };
  const putLang = (ns: string, key: string, value: string) => {
    const m = lang.get(ns) ?? new Map<string, string>();
    m.set(key, value);
    lang.set(ns, m);
  };
  /** Part of "a" + b, or compared with something? Neither can be translated on its own. */
  const notText = (i: number) => is(i - 1, '+') || is(i + 1, '+') || ['=', '!', '<', '>'].some((c) => is(i - 1, c) || is(i + 1, c));
  const lineStarts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = lineStarts.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid]! <= pos) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  };
  const perLine = new Map<number, number>();
  const literal = (i: number, strict = false) => {
    const t = toks[i]!;
    if (used.has(t) || notText(i)) return;
    used.add(t);
    const line = lineOf(t.start);
    const n = perLine.get(line) ?? 0;
    const before = entries.size;
    addLiteral(source, entries, `L${line}.${n}`, { start: t.start, end: t.end, quote: t.quote! }, (s) => isDisplayText(s) && (!strict || /[A-Z\s\u0080-\uffff]/.test(s)));
    if (entries.size > before) perLine.set(line, n + 1);
  };
  /**
   * Strings in [from, to) that are shown as they are: 'x', ['x', 'y'], a ? 'x' : 'y', { text: 'x' } and .append('x').
   * Arguments of any other call are colours, commands, ids or keys. (Text.of('x') is found by the main loop.)
   */
  const literalsIn = (from: number, to: number, strict = false) => {
    for (let i = from; i < to; i++) {
      const end = close.get(i);
      const afterValue = toks[i - 1]?.t === 'id' || is(i - 1, ')') || is(i - 1, ']');
      if (toks[i]!.t === 'str') literal(i, strict);
      else if (end === undefined) continue;
      else if (is(i, '{')) {
        for (let k = i + 1; k < end; k++) if (id(k) === 'text' && is(k + 1, ':') && toks[k + 2]?.t === 'str') literal(k + 2, strict);
        i = end;
      } else if (afterValue && !(is(i, '(') && id(i - 1) === 'append')) i = end; // call arguments, or an index like map['key']
    }
  };

  // event handlers: remember which kind of code we are in
  type Region = { from: number; to: number; kind: 'registry' | 'tooltip' | 'lang'; type: string; owners?: Set<string> };
  const regions: Region[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (!is(i, '(')) continue;
    const to = close.get(i);
    if (to === undefined) continue;
    const fn = id(i - 1);
    const owner = is(i - 2, '.') ? id(i - 3) : undefined;
    const first = plain(i + 1) ?? '';
    if (owner === 'StartupEvents' && fn === 'registry') regions.push({ from: i, to, kind: 'registry', type: first.replace(/^minecraft:/, '') });
    else if (fn === 'onEvent' && first.endsWith('.registry')) regions.push({ from: i, to, kind: 'registry', type: first.replace(/\.registry$/, '') });
    else if (owner === 'ItemEvents' && (fn === 'tooltip' || fn === 'modifyTooltips')) regions.push({ from: i, to, kind: 'tooltip', type: '' });
    else if (fn === 'onEvent' && first === 'item.tooltip') regions.push({ from: i, to, kind: 'tooltip', type: '' });
    else if (owner === 'ClientEvents' && fn === 'lang' && /^en_us$/i.test(first)) regions.push({ from: i, to, kind: 'lang', type: '' });
  }
  /** parameter names of the callback that starts at token `i`: e => ..., (a, b) => ..., function (a, b) {...} */
  const params = (i: number): string[] => {
    if (id(i) === 'function') i += id(i + 1) ? 2 : 1;
    if (!is(i, '(')) return id(i) ? [id(i)!] : [];
    return args(i).map(([f]) => id(f) ?? '');
  };
  // Inside a tooltip handler only the event itself and the tooltip lists it hands out take text.
  for (const r of regions) {
    if (r.kind !== 'tooltip') continue;
    const cb = args(r.from).pop();
    r.owners = new Set(cb ? params(cb[0]).slice(0, 1) : []);
    for (let i = r.from; i < r.to; i++) {
      const fn = id(i);
      if ((fn !== 'addAdvanced' && fn !== 'modify') || !is(i + 1, '(')) continue;
      const list = args(i + 1).pop();
      const last = list ? params(list[0]).pop() : undefined;
      if (last) r.owners.add(last);
    }
  }
  const regionAt = (i: number, kind: Region['kind']) => regions.find((r) => r.kind === kind && r.from < i && i < r.to);

  for (let i = 0; i < toks.length; i++) {
    const fn = id(i);
    if (!fn || !is(i + 1, '(')) continue;
    const open = i + 1;
    const method = is(i - 1, '.');

    // event.create('id').displayName('Name')
    const reg = regionAt(i, 'registry');
    if (fn === 'create' && method && reg) {
      const prefix = REGISTRY_KEY[reg.type];
      const rl = plain(open + 1);
      const literalId = rl !== undefined && !rl.includes('${') && !notText(open + 1);
      let name: string | undefined;
      let end = close.get(open) ?? i;
      let fixedName = false; // .formattedDisplayName() shows the literal itself, a language key would be ignored
      for (let k = end; is(k + 1, '.') && id(k + 2); k = is(k + 3, '(') ? (close.get(k + 3) ?? toks.length) : k + 2) {
        if (id(k + 2) === 'formattedDisplayName') fixedName = true;
      }
      while (is(end + 1, '.') && id(end + 2)) {
        const o = is(end + 3, '(') ? end + 3 : undefined;
        if (o === undefined) {
          end += 2;
          continue;
        }
        const c = close.get(o);
        if (c === undefined) break;
        if (id(end + 2) === 'displayName') {
          const strs: number[] = [];
          for (let k = o + 1; k < c; k++) if (toks[k]!.t === 'str') strs.push(k);
          const only = strs.length === 1 && !notText(strs[0]!) ? strs[0]! : undefined;
          const v = only !== undefined ? plain(only) : undefined;
          if (v !== undefined && prefix && literalId && !fixedName && !v.includes('${')) {
            name = v;
            used.add(toks[only!]!);
          } else if (only !== undefined) literal(only, true);
        }
        end = c;
      }
      if (prefix && literalId) {
        const [ns, p] = rl.includes(':') ? (rl.split(':', 2) as [string, string]) : ['kubejs', rl];
        const key = `${prefix}.${ns}.${p.replace(/\//g, '.')}`;
        if (name !== undefined) putLang(ns, key, name);
        // KubeJS derives a title from the id when no name is given
        else if (ns === 'kubejs' && !fixedName) putLang(ns, key, p.replace(/^.*\//, '').split('_').filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' '));
      }
      continue;
    }

    if (method && regionAt(i, 'lang')) {
      const a = args(open).map(([f, t]) => (t - f === 1 ? plain(f) : undefined));
      const last = a[a.length - 1];
      if (last === undefined) continue;
      if (fn === 'add' && a.length === 3 && a[0] && a[1]) putLang(a[0], a[1], last);
      else if (fn === 'add' && a.length === 2 && a[0]) putLang('minecraft', a[0], last);
      else if ((fn === 'renameItem' || fn === 'renameBlock') && a.length === 2 && a[0]?.includes(':')) {
        const [ns, p] = a[0].split(':', 2) as [string, string];
        putLang(ns, `${fn === 'renameItem' ? 'item' : 'block'}.${ns}.${p.replace(/\//g, '.')}`, last);
      }
      continue;
    }

    const owner = method ? id(i - 2) : undefined;
    if ((fn === 'add' || fn === 'insert') && owner && regionAt(i, 'tooltip')?.owners?.has(owner)) {
      const a = args(open);
      for (const [f, t] of a.length > 1 ? a.slice(1) : a) literalsIn(f, t);
      continue;
    }

    if (owner === 'Text' || owner === 'Component') {
      if (!NOT_LITERAL.has(fn) && toks[open + 1]?.t === 'str') literal(open + 1, !regionAt(i, 'tooltip'));
      continue;
    }
    const message = method && MESSAGE_CALLS.has(fn) ? args(open)[0] : undefined;
    if (message) literalsIn(message[0], message[1], true);
  }
  return { source, entries, lang };
}
