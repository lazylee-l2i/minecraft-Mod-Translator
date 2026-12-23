import { addLiteral, type LiteralSource, type Quote } from './literals';

/** Small SNBT parser (FTB Quests dialect: commas optional) that keeps the position of every string. */
export type SnbtNode =
  | { t: 'str'; start: number; end: number; quote: Quote }
  | { t: 'prim'; raw: string }
  | { t: 'arr'; items: SnbtNode[] }
  | { t: 'obj'; props: [string, SnbtNode][] };

const MAX_DEPTH = 100;

export function parseSnbt(text: string): SnbtNode {
  let i = 0;
  const fail = (m: string): never => {
    throw new Error(`${m} (${text.slice(0, i).split('\n').length}번째 줄)`);
  };
  const ws = () => {
    for (;;) {
      while (i < text.length && /[\s,]/.test(text[i]!)) i++;
      if (text[i] === '#' || (text[i] === '/' && text[i + 1] === '/')) while (i < text.length && text[i] !== '\n') i++;
      else return;
    }
  };
  const str = (): { t: 'str'; start: number; end: number; quote: Quote } => {
    const start = i;
    const quote = text[i++] as Quote;
    while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) fail('닫히지 않은 문자열');
    i++;
    return { t: 'str', start, end: i, quote };
  };
  const value = (depth: number): SnbtNode => {
    if (depth > MAX_DEPTH) fail('구조가 너무 깊음');
    ws();
    const c = text[i];
    if (c === '"' || c === "'") return str();
    if (c === '{') {
      i++;
      const props: [string, SnbtNode][] = [];
      for (;;) {
        ws();
        if (text[i] === '}') {
          i++;
          return { t: 'obj', props };
        }
        let key: string;
        if (text[i] === '"' || text[i] === "'") {
          const k = str();
          key = text.slice(k.start + 1, k.end - 1);
        } else {
          const m = /[^\s:{}[\],"']+/y;
          m.lastIndex = i;
          const r = m.exec(text);
          if (!r) return fail('키를 읽을 수 없음');
          key = r[0];
          i += key.length;
        }
        ws();
        if (text[i] !== ':') fail('":"이 없음');
        i++;
        props.push([key, value(depth + 1)]);
      }
    }
    if (c === '[') {
      i++;
      if (/[BIL];/.test(text.slice(i, i + 2))) i += 2;
      const items: SnbtNode[] = [];
      for (;;) {
        ws();
        if (text[i] === ']') {
          i++;
          return { t: 'arr', items };
        }
        items.push(value(depth + 1));
      }
    }
    const m = /[^\s{}[\],:"']+/y;
    m.lastIndex = i;
    const r = m.exec(text);
    if (!r) return fail('값을 읽을 수 없음');
    i += r[0].length;
    return { t: 'prim', raw: r[0] };
  };
  const root = value(0);
  ws();
  if (i < text.length) fail('끝에 알 수 없는 내용이 있음');
  return root;
}

const TEXT_PROPS = new Set(['title', 'subtitle', 'description', 'hover']);
/** item stacks and icons carry their own "title"/"description" data that is not quest text */
const OPAQUE = new Set(['tag', 'item', 'icon', 'nbt', 'components', 'dependency', 'dependencies']);

function strings(node: SnbtNode): Extract<SnbtNode, { t: 'str' }>[] {
  if (node.t === 'str') return [node];
  return node.t === 'arr' ? node.items.filter((n) => n.t === 'str') : [];
}

export interface Extracted {
  source: LiteralSource;
  entries: Map<string, string>;
}

/** Quest text written straight into config/ftbquests chapters (most packs use {lang.keys}, which are skipped). */
export function extractQuestLiterals(text: string): Extracted {
  const source: LiteralSource = { text, literals: new Map() };
  const entries = new Map<string, string>();
  const walk = (node: SnbtNode, path: string) => {
    if (node.t === 'arr') node.items.forEach((n, i) => walk(n, `${path}.${idOf(n) ?? i}`));
    else if (node.t === 'obj') {
      for (const [k, v] of node.props) {
        const p = path ? `${path}.${k}` : k;
        if (TEXT_PROPS.has(k)) strings(v).forEach((s, i) => addLiteral(source, entries, v.t === 'arr' ? `${p}.${i}` : p, s));
        else if (!OPAQUE.has(k)) walk(v, p);
      }
    }
  };
  const idOf = (n: SnbtNode): string | undefined => {
    const id = n.t === 'obj' ? n.props.find(([k]) => k === 'id')?.[1] : undefined;
    return id?.t === 'str' ? text.slice(id.start + 1, id.end - 1) : undefined;
  };
  walk(parseSnbt(text), '');
  return { source, entries };
}

/** 1.21+ FTB Quests language file (quests/lang/en_us.snbt): a flat map of key -> string or list of strings. */
export function extractQuestLang(text: string): Extracted {
  const source: LiteralSource = { text, literals: new Map() };
  const entries = new Map<string, string>();
  const root = parseSnbt(text);
  if (root.t === 'obj') {
    for (const [k, v] of root.props) strings(v).forEach((s, i) => addLiteral(source, entries, v.t === 'arr' ? `${k}.${i}` : k, s));
  }
  return { source, entries };
}
