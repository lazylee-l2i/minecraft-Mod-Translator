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
  /** entries of one batch must share a group (one lang file) so keys are unique */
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

export function makeBatches(entries: PipelineEntry[], batchSize: number): PipelineEntry[][] {
  const groups = new Map<string, PipelineEntry[]>();
  for (const e of entries) {
    const g = groups.get(e.groupId);
    if (g) g.push(e);
    else groups.set(e.groupId, [e]);
  }
  const batches: PipelineEntry[][] = [];
  for (const list of groups.values()) {
    // same-prefix keys end up adjacent: item.x and item.x.tooltip travel together
    const sorted = list.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    let cur: PipelineEntry[] = [];
    let chars = 0;
    for (const e of sorted) {
      if (cur.length > 0 && (cur.length >= batchSize || chars + e.source.length > MAX_BATCH_CHARS)) {
        batches.push(cur);
        cur = [];
        chars = 0;
      }
      cur.push(e);
      chars += e.source.length;
    }
    if (cur.length) batches.push(cur);
  }
  return batches;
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
    for (const e of todo) {
      const hit = deps.memoryLookup(e.sourceLang, opts.targetLang, e.source);
      if (hit && placeholderSignature(e.source) === placeholderSignature(hit.target)) {
        e.status = 'memory';
        e.target = hit.target;
        e.issues = [];
        changed.push(e);
      } else remaining.push(e);
    }
  }
  if (changed.length) deps.onEntries?.(changed);
  if (settled.length) deps.onSettled?.(settled);
  log('info', `사전 필터: 번역 대상 ${remaining.length}개 (건너뜀/기존/메모리 ${changed.length}개)`);

  // ---- 3/4. phases ----
  const names = opts.twoPhase ? remaining.filter((e) => isNameKey(e.key, e.source)) : [];
  const texts = opts.twoPhase ? remaining.filter((e) => !isNameKey(e.key, e.source)) : remaining;
  const runCtx = { opts, deps, masks, produced };

  if (names.length) {
    deps.onPhase?.('names');
    log('info', `1단계: 이름 ${names.length}개 번역`);
    await runBatches(names, runCtx, () => new GlossaryMatcher([deps.builtinGlossary, deps.userGlossary]));
  }
  if (texts.length) {
    deps.onPhase?.('texts');
    log('info', `${opts.twoPhase ? '2단계: ' : ''}본문 ${texts.length}개 번역`);
    const matchers = new Map<string, GlossaryMatcher>();
    await runBatches(texts, runCtx, (modKey) => {
      let m = matchers.get(modKey);
      if (!m) {
        m = new GlossaryMatcher([deps.builtinGlossary, buildModGlossary(entries, modKey), deps.userGlossary]);
        matchers.set(modKey, m);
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

/** Phase-1 results become the mod glossary injected into phase 2 prompts. */
export function buildModGlossary(entries: PipelineEntry[], modKey: string): GlossaryPair[] {
  const out: GlossaryPair[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.modKey !== modKey || !e.target) continue;
    if (!['translated', 'memory', 'human', 'existing'].includes(e.status)) continue;
    if (!isNameKey(e.key, e.source)) continue;
    const src = e.source.trim();
    if (mask(src).tokens.length > 0 || seen.has(src.toLowerCase())) continue;
    seen.add(src.toLowerCase());
    out.push({ source: src, target: e.target.trim(), caseSensitive: false });
  }
  return out;
}

interface RunCtx {
  opts: Options;
  deps: PipelineDeps;
  masks: Map<string, Masks>;
  produced: Set<string>;
}

async function runBatches(list: PipelineEntry[], ctx: RunCtx, matcherFor: (modKey: string) => GlossaryMatcher): Promise<void> {
  const batches = makeBatches(list, ctx.opts.batchSize);
  await pool(batches, ctx.opts.concurrency, ctx.deps.signal, async (batch) => {
    const matcher = matcherFor(batch[0]!.modKey);
    const finished: PipelineEntry[] = [];
    await solve(batch, 0, undefined, ctx, matcher, finished);
    ctx.deps.onEntries?.(batch);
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
  const maskedItems: Record<string, string> = {};
  for (const e of items) maskedItems[e.key] = ctx.masks.get(e.id)!.masked;
  const glossary = matcher.find(items.map((e) => e.source));
  const prompt = buildTranslatePrompt({
    modName: first.modName,
    modId: first.modId,
    sourceLang: first.sourceLang,
    targetLang: ctx.opts.targetLang,
    styleGuide: ctx.deps.styleGuide,
    glossary: glossary.map((g) => ({ source: g.source, target: g.target })),
    items: maskedItems,
    feedback,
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
  const known = new Set(items.map((e) => e.key));
  const extra = Object.keys(parsed.value).filter((k) => !known.has(k));
  if (extra.length) ctx.deps.onLog?.('warn', `응답에 요청하지 않은 키 ${extra.length}개가 있어 무시했습니다.`);
  for (const e of items) {
    if (!Object.prototype.hasOwnProperty.call(parsed.value, e.key)) {
      out.set(e.id, { hard: ['응답에 이 키가 없음'], soft: [] });
      continue;
    }
    const m = ctx.masks.get(e.id)!;
    out.set(
      e.id,
      validateTranslation({
        value: parsed.value[e.key],
        maskedSource: m.masked,
        tokens: m.tokens,
        targetLang: ctx.opts.targetLang,
      }),
    );
  }
  return { items: out };
}

/**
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
      fb[e.key] = [...v.hard, ...v.soft];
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
    for (const e of g) gfb[e.key] = fb[e.key]!;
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
    const items: Record<string, { source: string; target: string }> = {};
    for (const e of batch) {
      items[e.key] = { source: e.source, target: e.target ?? '' };
    }
    let text: string;
    try {
      text = await ctx.deps.llm(
        buildReviewPrompt({ modName: first.modName, sourceLang: first.sourceLang, targetLang: ctx.opts.targetLang, items }),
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
      const v = parsed.value[e.key];
      if (typeof v === 'string' && v.trim() && v.trim().toUpperCase() !== 'OK') {
        e.status = 'flagged';
        e.issues = [...e.issues, `검수: ${humanizeIssue(v.trim().slice(0, 200), ctx.masks.get(e.id)?.tokens ?? [])}`];
        flagged.push(e);
      }
    }
    if (flagged.length) ctx.deps.onEntries?.(flagged);
  });
}
