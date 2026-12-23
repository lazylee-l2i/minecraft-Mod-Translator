import type { EntryStatus, JobOptions, JobPhase } from '@mct/shared';
import type { Prompt } from '../providers/types';
import { ProviderError, isAbort } from '../util/errors';
import { GlossaryMatcher, type GlossaryPair } from './glossary';
import { isNameKey } from './names';
import { hasTranslatableText, humanizeIssue, mask, placeholderSignature } from './placeholders';
import { buildReviewPrompt, buildTranslatePrompt } from './prompt';
import { parseJsonObject, validateTranslation } from './validate';

/**
 * Engine-independent translation quality pipeline (PLAN 1.3).
 * An engine is just `llm(prompt) -> text`; everything else (filtering, TM, masking, two phases,
 * glossary, validation, retries, review) happens here.
 */

export interface PipelineEntry {
  id: string; // unique within the job
  /** one source file; entries of a file stay together when batches are built */
  groupId: string;
  modKey: string; // upload id; glossary scope
  modName: string;
  modId: string;
  sourceLang: string;
  key: string;
  source: string;
  existing?: string;
  target: string | null;
  status: EntryStatus;
  issues: string[];
}

export interface MemoryHit {
  target: string;
  origin: 'ai' | 'human' | 'existing';
}

export interface PipelineDeps {
  llm(prompt: Prompt, signal: AbortSignal): Promise<string>;
  memoryLookup?(sourceLang: string, targetLang: string, source: string): MemoryHit | undefined;
  builtinGlossary: GlossaryPair[];
  userGlossary: GlossaryPair[];
  styleGuide: string;
  signal: AbortSignal;
  onPhase?(phase: JobPhase): void;
  onLog?(level: 'info' | 'warn' | 'error', message: string): void;
  /** called whenever entries changed status (for progress/SSE) */
  onEntries?(changed: PipelineEntry[]): void;
  /** called with entries that reached a final good state in this step (translated / existing) */
  onSettled?(entries: PipelineEntry[]): void;
  retryDelayMs?: number;
}

export const MAX_RETRIES = 2;
const MAX_BATCH_CHARS = 8000;

type Options = Pick<JobOptions, 'targetLang' | 'mode' | 'useMemory' | 'twoPhase' | 'reviewPass' | 'batchSize' | 'concurrency'>;

interface Masks {
  masked: string;
  tokens: string[];
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(abortError());
      },
      { once: true },
    );
  });
}

function abortError(): Error {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

/** `existing` counts as a real translation unless it is just the English text copied over. */
export function isRealTranslation(source: string, existing: string | undefined): existing is string {
  if (existing === undefined || !existing.trim()) return false;
  if (existing.trim() === source.trim() && /\p{L}{3}/u.test(source)) return false;
  return true;
}

async function pool<T>(items: T[], concurrency: number, signal: AbortSignal, fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0;
  let firstError: unknown;
  const worker = async () => {
    while (next < items.length && firstError === undefined && !signal.aborted) {
      const item = items[next++] as T;
      try {
        await fn(item);
      } catch (e) {
        firstError ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  if (firstError !== undefined) throw firstError;
  if (signal.aborted) throw abortError();
}

/**
 * One request = strings of one mod, files kept together. Leftovers of small mods share a request: a modpack has
 * hundreds of mods with a handful of strings each, and every CLI call has a fixed cost.
 */
export function makeBatches(entries: PipelineEntry[], batchSize: number): PipelineEntry[][] {
  const mods = new Map<string, PipelineEntry[]>();
  for (const e of entries) {
    const id = `${e.sourceLang}\u0000${e.modKey}`;
    const g = mods.get(id);
    if (g) g.push(e);
    else mods.set(id, [e]);
  }
  const full: PipelineEntry[][] = [];
  const small: PipelineEntry[][] = [];
  const cmp = new Intl.Collator('en', { numeric: true }).compare; // desc.2 before desc.10: long texts keep their order
  for (const list of mods.values()) {
    // same-prefix keys end up adjacent: item.x and item.x.tooltip travel together
    const sorted = list.slice().sort((a, b) => cmp(a.groupId, b.groupId) || cmp(a.key, b.key));
    let cur: PipelineEntry[] = [];
    let chars = 0;
    for (const e of sorted) {
      if (cur.length > 0 && (cur.length >= batchSize || chars + e.source.length > MAX_BATCH_CHARS)) {
        full.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(e);
      chars += e.source.length;
    }
    if (cur.length) (cur.length * 2 <= batchSize ? small : full).push(cur);
  }
  const size = (b: PipelineEntry[]) => b.reduce((n, e) => n + e.source.length, 0);
  const shared: PipelineEntry[][] = [];
  for (const b of small) {
    const last = shared[shared.length - 1];
    if (last && last[0]!.sourceLang === b[0]!.sourceLang && last.length + b.length <= batchSize && size(last) + size(b) <= MAX_BATCH_CHARS) last.push(...b);
    else shared.push(b.slice());
  }
  return [...full, ...shared];
}

/** Keys shown to the engine: the real key, made unique when several files in the batch use the same one. */
export function promptKeys(items: PipelineEntry[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const e of items) count.set(e.key, (count.get(e.key) ?? 0) + 1);
  const used = new Set<string>();
  const out = new Map<string, string>();
  for (const e of items) {
    let k = e.key;
    if (count.get(k)! > 1) k = `${e.groupId.replace(/^.*[\\/\u0000]/, '').replace(/\.\w+$/, '')}/${k}`;
    for (let n = 2, base = k; used.has(k); n++) k = `${base}#${n}`;
    used.add(k);
    out.set(e.id, k);
  }
  return out;
}

function modLabel(items: PipelineEntry[], pick: (e: PipelineEntry) => string): string {
  const names = [...new Set(items.map(pick))];
  return names.length > 8 ? `${names.slice(0, 8).join(', ')}, ...` : names.join(', ');
}

export async function runPipeline(entries: PipelineEntry[], opts: Options, deps: PipelineDeps): Promise<void> {
  const masks = new Map<string, Masks>();
  const log = deps.onLog ?? (() => {});
  const produced = new Set<string>(); // translated by AI in this run

  // ---- 1. pre-filter ----
  deps.onPhase?.('analyze');
  const changed: PipelineEntry[] = [];
  const settled: PipelineEntry[] = [];
  const todo: PipelineEntry[] = [];
  for (const e of entries) {
    if (e.status !== 'pending') continue;
    const m = mask(e.source);
    masks.set(e.id, m);
    if (!e.source.trim() || !hasTranslatableText(m.masked)) {
      e.status = 'skipped';
      e.target = e.source;
      e.issues = [];
      changed.push(e);
      continue;
    }
    if (opts.mode === 'missing-only' && isRealTranslation(e.source, e.existing)) {
      e.status = 'existing';
      e.target = e.existing;
      e.issues = [];
      changed.push(e);
      settled.push(e);
      continue;
    }
    todo.push(e);
  }

  // ---- 2. translation memory ----
  let remaining = todo;
  if (opts.useMemory && deps.memoryLookup) {
    remaining = [];
    // translations shipped by the uploaded mods help the other mods of this job right away
    const shipped = new Map(settled.map((e) => [`${e.sourceLang}\u0000${e.source}`, e.target!]));
    for (const e of todo) {
      const target = deps.memoryLookup(e.sourceLang, opts.targetLang, e.source)?.target ?? shipped.get(`${e.sourceLang}\u0000${e.source}`);
      if (target !== undefined && placeholderSignature(e.source) === placeholderSignature(target)) {
        e.status = 'memory';
        e.target = target;
        e.issues = [];
        changed.push(e);
      } else remaining.push(e);
    }
  }
  if (changed.length) deps.onEntries?.(changed);
  if (settled.length) deps.onSettled?.(settled);
  log('info', `사전 필터: 번역 대상 ${remaining.length}개 (건너뜀/기존/메모리 ${changed.length}개)`);

  // ---- identical strings are translated once and shared ----
  const isName = (e: PipelineEntry) => opts.twoPhase && isNameKey(e.key, e.source);
  const leaders = new Map<string, PipelineEntry>();
  const copies = new Map<string, PipelineEntry[]>();
  for (const e of [...remaining.filter(isName), ...remaining.filter((e) => !isName(e))]) {
    const id = `${e.sourceLang}\u0000${e.source}`;
    const leader = leaders.get(id);
    if (!leader) leaders.set(id, e);
    else copies.set(leader.id, [...(copies.get(leader.id) ?? []), e]);
  }
  const unique = [...leaders.values()];
  if (unique.length < remaining.length) log('info', `같은 문장 ${remaining.length - unique.length}개는 한 번만 번역해 함께 씁니다.`);

  // ---- 3/4. phases ----
  const names = unique.filter(isName);
  const texts = unique.filter((e) => !isName(e));
  const runCtx: RunCtx = { opts, deps, masks, produced, copies };

  if (names.length) {
    deps.onPhase?.('names');
    const batches = makeBatches(names, opts.batchSize);
    log('info', `1단계: 이름 ${names.length}개 번역 (요청 ${batches.length}회)`);
    const matcher = new GlossaryMatcher([deps.builtinGlossary, deps.userGlossary]);
    await runBatches(batches, runCtx, () => matcher);
  }
  if (texts.length) {
    deps.onPhase?.('texts');
    const batches = makeBatches(texts, opts.batchSize);
    log('info', `${opts.twoPhase ? '2단계: ' : ''}본문 ${texts.length}개 번역 (요청 ${batches.length}회)`);
    const byMod = buildModGlossaries(entries);
    const base = new GlossaryMatcher([crossModGlossary(byMod), deps.builtinGlossary]);
    const matchers = new Map<string, GlossaryMatcher>();
    await runBatches(batches, runCtx, (batch) => {
      const mods = [...new Set(batch.map((e) => e.modKey))];
      const id = mods.join('\u0000');
      let m = matchers.get(id);
      if (!m) {
        m = new GlossaryMatcher([...mods.map((k) => byMod.get(k) ?? []), deps.userGlossary], base);
        matchers.set(id, m);
      }
      return m;
    });
  }

  // ---- 9. optional review pass ----
  if (opts.reviewPass) {
    const toReview = entries.filter((e) => produced.has(e.id) && e.status === 'translated');
    if (toReview.length) {
      deps.onPhase?.('review');
      log('info', `검수 패스: ${toReview.length}개`);
      await reviewEntries(toReview, runCtx);
    }
  }
  deps.onPhase?.('done');
}

/** Phase-1 results become the glossary of their mod, injected into phase 2 prompts. */
export function buildModGlossaries(entries: PipelineEntry[]): Map<string, GlossaryPair[]> {
  const out = new Map<string, GlossaryPair[]>();
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.target || !['translated', 'memory', 'human', 'existing'].includes(e.status)) continue;
    if (!isNameKey(e.key, e.source)) continue;
    const src = e.source.trim();
    const id = `${e.modKey}\u0000${src.toLowerCase()}`;
    if (seen.has(id) || mask(src).tokens.length > 0) continue;
    seen.add(id);
    const list = out.get(e.modKey) ?? [];
    list.push({ source: src, target: e.target.trim(), caseSensitive: false });
    out.set(e.modKey, list);
  }
  return out;
}

/**
 * Names of every mod in the job, for texts that mention other mods' items (quests above all). Matched with exact
 * case; single words that mods translate differently ("Light") are too ambiguous to help.
 */
export function crossModGlossary(byMod: Map<string, GlossaryPair[]>): GlossaryPair[] {
  if (byMod.size < 2) return [];
  const terms = new Map<string, GlossaryPair | null>();
  for (const list of byMod.values()) {
    for (const p of list) {
      if (p.source.length < 4 || !/^\p{Lu}/u.test(p.source)) continue;
      const known = terms.get(p.source);
      if (known === undefined) terms.set(p.source, { ...p, caseSensitive: true });
      else if (known && known.target !== p.target && !/\s/.test(p.source)) terms.set(p.source, null);
    }
  }
  return [...terms.values()].filter((p): p is GlossaryPair => p !== null);
}

interface RunCtx {
  opts: Options;
  deps: PipelineDeps;
  masks: Map<string, Masks>;
  produced: Set<string>;
  /** leader id -> entries with exactly the same source text */
  copies: Map<string, PipelineEntry[]>;
}

/** Hand the result of each entry to its copies; returns everything that changed. */
function share(list: PipelineEntry[], ctx: RunCtx): PipelineEntry[] {
  const out = [...list];
  for (const e of list) {
    if (e.status === 'pending') continue;
    for (const c of ctx.copies.get(e.id) ?? []) {
      c.status = e.status;
      c.target = e.target;
      c.issues = [...e.issues];
      out.push(c);
    }
  }
  return out;
}

async function runBatches(batches: PipelineEntry[][], ctx: RunCtx, matcherFor: (batch: PipelineEntry[]) => GlossaryMatcher): Promise<void> {
  await pool(batches, ctx.opts.concurrency, ctx.deps.signal, async (batch) => {
    const matcher = matcherFor(batch);
    const finished: PipelineEntry[] = [];
    await solve(batch, 0, undefined, ctx, matcher, finished);
    const changed = share(batch, ctx);
    ctx.deps.onEntries?.(changed);
    const good = finished.filter((e) => e.status === 'translated');
    if (good.length) ctx.deps.onSettled?.(good);
  });
}

interface Attempt {
  engineError?: string;
  items: Map<string, { hard: string[]; soft: string[]; target?: string }>;
}

async function attempt(
  items: PipelineEntry[],
  ctx: RunCtx,
  matcher: GlossaryMatcher,
  feedback: Record<string, string[]> | undefined,
): Promise<Attempt> {
  const first = items[0]!;
  const keys = promptKeys(items);
  const maskedItems: Record<string, string> = {};
  for (const e of items) maskedItems[keys.get(e.id)!] = ctx.masks.get(e.id)!.masked;
  const glossary = matcher.find(items.map((e) => e.source));
  const prompt = buildTranslatePrompt({
    modName: modLabel(items, (e) => e.modName),
    modId: modLabel(items, (e) => e.modId),
    sourceLang: first.sourceLang,
    targetLang: ctx.opts.targetLang,
    styleGuide: ctx.deps.styleGuide,
    glossary: glossary.map((g) => ({ source: g.source, target: g.target })),
    items: maskedItems,
    ...(feedback ? { feedback: Object.fromEntries(items.filter((e) => feedback[e.id]).map((e) => [keys.get(e.id)!, feedback[e.id]!])) } : {}),
  });

  let text: string;
  try {
    text = await ctx.deps.llm(prompt, ctx.deps.signal);
  } catch (e) {
    if (isAbort(e) || ctx.deps.signal.aborted) throw e;
    if (e instanceof ProviderError && e.fatal) throw e;
    return { engineError: (e as Error).message, items: new Map() };
  }

  const out = new Map<string, { hard: string[]; soft: string[]; target?: string }>();
  const parsed = parseJsonObject(text);
  if (!parsed.ok) {
    for (const e of items) out.set(e.id, { hard: [parsed.error], soft: [] });
    return { items: out };
  }
  const known = new Set(keys.values());
  const extra = Object.keys(parsed.value).filter((k) => !known.has(k));
  if (extra.length) ctx.deps.onLog?.('warn', `응답에 요청하지 않은 키 ${extra.length}개가 있어 무시했습니다.`);
  for (const e of items) {
    const key = keys.get(e.id)!;
    if (!Object.prototype.hasOwnProperty.call(parsed.value, key)) {
      out.set(e.id, { hard: ['응답에 이 키가 없음'], soft: [] });
      continue;
    }
    const m = ctx.masks.get(e.id)!;
    out.set(
      e.id,
      validateTranslation({
        value: parsed.value[key],
        maskedSource: m.masked,
        tokens: m.tokens,
        targetLang: ctx.opts.targetLang,
      }),
    );
  }
  return { items: out };
}

/**
 * `feedback`: entry id -> problems of the previous attempt.
 * level 0: whole batch. level 1: retry only the bad items, batch halved. level 2: retry each bad item alone.
 * Final failure => `failed` (never the source text silently).
 */
async function solve(
  items: PipelineEntry[],
  level: number,
  feedback: Record<string, string[]> | undefined,
  ctx: RunCtx,
  matcher: GlossaryMatcher,
  finished: PipelineEntry[],
): Promise<void> {
  const att = await attempt(items, ctx, matcher, feedback);
  const log = ctx.deps.onLog ?? (() => {});

  if (att.engineError !== undefined) {
    if (level < MAX_RETRIES) {
      log('warn', `엔진 오류, 재시도합니다(${level + 1}/${MAX_RETRIES}): ${att.engineError}`);
      await sleep((ctx.deps.retryDelayMs ?? 1000) * (level + 1), ctx.deps.signal);
      return solve(items, level + 1, feedback, ctx, matcher, finished);
    }
    for (const e of items) markFailed(e, [`엔진 오류: ${att.engineError}`], finished);
    log('error', `${items.length}개 항목 번역 실패: ${att.engineError}`);
    return;
  }

  const bad: PipelineEntry[] = [];
  const fb: Record<string, string[]> = {};
  for (const e of items) {
    const v = att.items.get(e.id)!;
    if (v.hard.length === 0 && v.soft.length === 0) {
      e.status = 'translated';
      e.target = v.target!;
      e.issues = [];
      ctx.produced.add(e.id);
      finished.push(e);
    } else if (v.hard.length === 0 && level >= MAX_RETRIES) {
      e.status = 'flagged';
      e.target = v.target!;
      e.issues = shown(ctx, e, v.soft);
      ctx.produced.add(e.id);
      finished.push(e);
    } else if (level >= MAX_RETRIES) {
      markFailed(e, shown(ctx, e, v.hard), finished);
    } else {
      bad.push(e);
      fb[e.id] = [...v.hard, ...v.soft];
    }
  }
  if (bad.length === 0) return;

  log('warn', `${bad.length}개 항목 검증 실패, ${level === 0 ? '배치를 나눠' : '개별로'} 재시도합니다(${level + 1}/${MAX_RETRIES})`);
  const groups: PipelineEntry[][] =
    level === 0 && bad.length > 1
      ? [bad.slice(0, Math.ceil(bad.length / 2)), bad.slice(Math.ceil(bad.length / 2))]
      : level === 0
        ? [bad]
        : bad.map((e) => [e]);
  for (const g of groups) {
    const gfb: Record<string, string[]> = {};
    for (const e of g) gfb[e.id] = fb[e.id]!;
    await solve(g, level + 1, gfb, ctx, matcher, finished);
  }
}

/** user-visible issue text (original placeholders); retry feedback keeps raw tokens */
function shown(ctx: RunCtx, e: PipelineEntry, msgs: string[]): string[] {
  const tokens = ctx.masks.get(e.id)?.tokens ?? [];
  return msgs.map((m) => humanizeIssue(m, tokens));
}

function markFailed(e: PipelineEntry, issues: string[], finished: PipelineEntry[]): void {
  e.status = 'failed';
  e.target = null;
  e.issues = issues;
  finished.push(e);
}

async function reviewEntries(list: PipelineEntry[], ctx: RunCtx): Promise<void> {
  const size = Math.min(ctx.opts.batchSize, 30);
  const batches = makeBatches(list, size);
  await pool(batches, ctx.opts.concurrency, ctx.deps.signal, async (batch) => {
    const first = batch[0]!;
    const keys = promptKeys(batch);
    const items: Record<string, { source: string; target: string }> = {};
    for (const e of batch) {
      items[keys.get(e.id)!] = { source: e.source, target: e.target ?? '' };
    }
    let text: string;
    try {
      text = await ctx.deps.llm(
        buildReviewPrompt({ modName: modLabel(batch, (e) => e.modName), sourceLang: first.sourceLang, targetLang: ctx.opts.targetLang, items }),
        ctx.deps.signal,
      );
    } catch (e) {
      if (isAbort(e) || ctx.deps.signal.aborted || (e instanceof ProviderError && e.fatal)) throw e;
      ctx.deps.onLog?.('warn', `검수 패스 실패(건너뜀): ${(e as Error).message}`);
      return;
    }
    const parsed = parseJsonObject(text);
    if (!parsed.ok) {
      ctx.deps.onLog?.('warn', '검수 패스 응답을 해석하지 못해 건너뜁니다.');
      return;
    }
    const flagged: PipelineEntry[] = [];
    for (const e of batch) {
      const v = parsed.value[keys.get(e.id)!];
      if (typeof v === 'string' && v.trim() && v.trim().toUpperCase() !== 'OK') {
        e.status = 'flagged';
        e.issues = [...e.issues, `검수: ${humanizeIssue(v.trim().slice(0, 200), ctx.masks.get(e.id)?.tokens ?? [])}`];
        flagged.push(e);
      }
    }
    const changed = share(flagged, ctx);
    if (changed.length) ctx.deps.onEntries?.(changed);
  });
}
