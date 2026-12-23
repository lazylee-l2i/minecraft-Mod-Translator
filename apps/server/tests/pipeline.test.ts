import { describe, expect, it } from 'vitest';
import { runPipeline, makeBatches, type PipelineEntry, type PipelineDeps } from '../src/quality/pipeline';
import { DEFAULT_STYLE_GUIDE } from '../src/quality/styleGuide';
import { INPUT_MARK } from '../src/quality/prompt';
import type { Prompt } from '../src/providers/types';
import { ProviderError } from '../src/util/errors';

function entry(key: string, source: string, extra: Partial<PipelineEntry> = {}): PipelineEntry {
  return {
    id: `m|f|${key}`, groupId: 'm|f', modKey: 'm', modName: 'Test Mod', modId: 'testmod', sourceLang: 'en_us',
    key, source, target: null, status: 'pending', issues: [], ...extra,
  };
}
const OPTS = { targetLang: 'ko_kr', mode: 'all' as const, useMemory: true, twoPhase: true, reviewPass: false, batchSize: 40, concurrency: 1 };

function inputOf(p: Prompt): Record<string, string> {
  return JSON.parse(p.user.slice(p.user.lastIndexOf(INPUT_MARK) + INPUT_MARK.length));
}
const korean = (m: Record<string, string>) => JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, `번역:${v}`])));

function deps(llm: PipelineDeps['llm'], extra: Partial<PipelineDeps> = {}): PipelineDeps & { logs: string[] } {
  const logs: string[] = [];
  return {
    llm, builtinGlossary: [], userGlossary: [], styleGuide: 'guide', signal: new AbortController().signal,
    onLog: (_l, m) => logs.push(m), retryDelayMs: 0, logs, ...extra,
  };
}

describe('pipeline', () => {
  it('prefilters empty / placeholder-only / existing(missing-only) / memory', async () => {
    const entries = [
      entry('a.empty', ''), entry('a.fmt', '%s %d'), entry('a.num', '12 / 34'),
      entry('a.have', 'Hello', { existing: '안녕' }), entry('a.copy', 'Hello Again', { existing: 'Hello Again' }),
      entry('a.mem', 'Cached text'), entry('a.new', 'Fresh text'),
    ];
    const seen: Record<string, string>[] = [];
    const d = deps(async (p) => (seen.push(inputOf(p)), korean(inputOf(p))), {
      memoryLookup: (_s, _t, src) => (src === 'Cached text' ? { target: '캐시됨', origin: 'human' } : undefined),
    });
    await runPipeline(entries, { ...OPTS, mode: 'missing-only' }, d);
    const st = Object.fromEntries(entries.map((e) => [e.key, e.status]));
    expect(st).toEqual({
      'a.empty': 'skipped', 'a.fmt': 'skipped', 'a.num': 'skipped', 'a.have': 'existing',
      'a.copy': 'translated', 'a.mem': 'memory', 'a.new': 'translated',
    });
    expect(entries.find((e) => e.key === 'a.have')!.target).toBe('안녕');
    expect(entries.find((e) => e.key === 'a.mem')!.target).toBe('캐시됨');
    expect(seen.flatMap(Object.keys).sort()).toEqual(['a.copy', 'a.new']);
  });

  it('mode=all translates even when an existing translation is present', async () => {
    const e = entry('a.have', 'Hello', { existing: '안녕' });
    await runPipeline([e], OPTS, deps(async (p) => korean(inputOf(p))));
    expect(e.status).toBe('translated');
    expect(e.target).toBe('번역:Hello');
  });

  it('masks placeholders before the engine sees them and restores them after', async () => {
    const e = entry('tooltip.x', '§aDeals %d damage to {target}');
    let prompt = '';
    await runPipeline([e], OPTS, deps(async (p) => ((prompt = p.user), korean(inputOf(p)))));
    expect(prompt).not.toContain('§a');
    expect(prompt).not.toContain('%d');
    expect(prompt).toContain('⟦0⟧');
    expect(e.status).toBe('translated');
    expect(e.target).toBe('번역:§aDeals %d damage to {target}');
  });

  it('corrupted tokens: retries with feedback, then marks failed (never the source text)', async () => {
    const e = entry('tooltip.x', 'Deals %d damage');
    const prompts: string[] = [];
    const d = deps(async (p) => {
      prompts.push(p.user);
      return JSON.stringify({ 'tooltip.x': '피해를 줍니다' }); // token dropped every time
    });
    await runPipeline([e], OPTS, d);
    expect(e.status).toBe('failed');
    expect(e.target).toBeNull();
    expect(e.issues.join()).toContain('누락');
    expect(prompts.length).toBe(3); // initial + 2 retries
    expect(prompts[1]).toContain('<feedback>');
    expect(prompts[1]).toContain('tooltip.x');
  });

  it('user-visible issues show original placeholders, retry feedback keeps tokens', async () => {
    const e = entry('tooltip.x', '§aDeals %d damage');
    const prompts: string[] = [];
    await runPipeline([e], OPTS, deps(async (p) => (prompts.push(p.user), JSON.stringify({ 'tooltip.x': '피해 ⟦99⟧' }))));
    expect(e.status).toBe('failed');
    const text = e.issues.join(' / ');
    expect(text).toContain("'§a' 누락");
    expect(text).toContain("'%d' 누락");
    expect(text).toContain('원문에 없는 서식 기호가 추가됨');
    expect(text).not.toMatch(/[⟦⟧]/);
    expect(prompts[1]).toContain('⟦0⟧ 누락'); // LLM feedback stays tokenised
  });

  it('flagged/review issues are humanized too', async () => {
    const e = entry('k.a', 'Say %s');
    await runPipeline([e], { ...OPTS, reviewPass: true }, deps(async (p) =>
      p.user.includes('[REVIEW_INPUT]') ? JSON.stringify({ 'k.a': '⟦0⟧ 위치가 어색함' }) : korean(inputOf(p))));
    expect(e.issues[0]).toBe("검수: '%s' 위치가 어색함");
  });

  it('recovers when a retry fixes the output', async () => {
    const e = entry('tooltip.x', 'Deals %d damage');
    let n = 0;
    await runPipeline([e], OPTS, deps(async (p) => (++n === 1 ? '{"tooltip.x":"피해"}' : korean(inputOf(p)))));
    expect(e.status).toBe('translated');
    expect(n).toBe(2);
  });

  it('splits a batch in half then single items; good items are not re-requested', async () => {
    const entries = ['a', 'b', 'c', 'd'].map((k) => entry(`k.${k}`, `Text ${k} %s`));
    const calls: string[][] = [];
    await runPipeline(entries, OPTS, deps(async (p) => {
      const inp = inputOf(p);
      calls.push(Object.keys(inp));
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(inp)) out[k] = k === 'k.c' ? '깨짐' : `번역:${v}`;
      return JSON.stringify(out);
    }));
    expect(calls[0]).toEqual(['k.a', 'k.b', 'k.c', 'k.d']);
    expect(calls[1]).toEqual(['k.c']); // only the bad one is retried
    expect(entries.map((e) => e.status)).toEqual(['translated', 'translated', 'failed', 'translated']);
  });

  it('halves the bad set on retry 1 and goes single on retry 2', async () => {
    const entries = ['a', 'b', 'c', 'd'].map((k) => entry(`k.${k}`, `Text ${k}`));
    const calls: string[][] = [];
    await runPipeline(entries, OPTS, deps(async (p) => {
      const inp = inputOf(p);
      calls.push(Object.keys(inp));
      if (Object.keys(inp).length > 1) return 'not json at all';
      return korean(inp);
    }));
    expect(calls.map((c) => c.length)).toEqual([4, 2, 1, 1, 2, 1, 1]);
    expect(entries.every((e) => e.status === 'translated')).toBe(true);
  });

  it('missing keys are reported and retried', async () => {
    const entries = [entry('k.a', 'Alpha'), entry('k.b', 'Beta')];
    let n = 0;
    await runPipeline(entries, OPTS, deps(async (p) => {
      const inp = inputOf(p);
      if (++n === 1) delete inp['k.b'];
      return korean(inp);
    }));
    expect(entries.map((e) => e.status)).toEqual(['translated', 'translated']);
  });

  it('untranslated English ends as flagged (soft) instead of failed', async () => {
    const e = entry('k.a', 'Wooden Sword');
    await runPipeline([e], OPTS, deps(async (p) => JSON.stringify({ 'k.a': 'Wooden Sword' })));
    expect(e.status).toBe('flagged');
    expect(e.issues[0]).toContain('원문과 동일');
  });

  it('two-phase: names first, then names become glossary in the text phase', async () => {
    const entries = [
      entry('item.testmod.zap_staff', 'Zap Staff'),
      entry('item.testmod.zap_staff.tooltip', 'Fires a bolt from the Zap Staff'),
    ];
    const phases: string[] = [];
    const prompts: Prompt[] = [];
    await runPipeline(entries, OPTS, deps(async (p) => {
      prompts.push(p);
      const inp = inputOf(p);
      return JSON.stringify(Object.fromEntries(Object.entries(inp).map(([k, v]) => [k, k.endsWith('zap_staff') ? '번개 지팡이' : `설명:${v}`])));
    }, { onPhase: (ph) => phases.push(ph) }));
    expect(phases).toEqual(['analyze', 'names', 'texts', 'done']);
    expect(Object.keys(inputOf(prompts[0]!))).toEqual(['item.testmod.zap_staff']);
    expect(prompts[0]!.user).not.toContain('<glossary>');
    expect(prompts[1]!.user).toContain('<glossary>');
    expect(prompts[1]!.user).toContain('Zap Staff => 번개 지팡이');
  });

  it('the default style guide (consistency rule) reaches the phase-1 name prompt', async () => {
    const systems: string[] = [];
    await runPipeline([entry('item.testmod.rune', 'Arcane Rune')], OPTS, { ...deps(async (p) => (systems.push(p.system), korean(inputOf(p)))), styleGuide: DEFAULT_STYLE_GUIDE });
    expect(systems[0]).toContain('Arcane, Rune');
    expect(systems[0]).toContain('고유명사로 쓰인 단어도 아이템 이름에서와 같은 방식');
  });

  it('twoPhase=false sends everything in one pass', async () => {
    const entries = [entry('item.testmod.a', 'Apple'), entry('gui.b', 'Button')];
    let calls = 0;
    await runPipeline(entries, { ...OPTS, twoPhase: false }, deps(async (p) => (calls++, korean(inputOf(p)))));
    expect(calls).toBe(1);
  });

  it('injects builtin and user glossary terms only when they occur in the batch', async () => {
    const prompts: string[] = [];
    await runPipeline([entry('gui.a', 'Insert an Ender Pearl'), entry('gui.b', 'Hello')], OPTS, deps(async (p) => (prompts.push(p.user), korean(inputOf(p))), {
      builtinGlossary: [
        { source: 'Ender Pearl', target: '엔더 진주', caseSensitive: false },
        { source: 'Nether', target: '네더', caseSensitive: false },
      ],
      userGlossary: [{ source: 'Insert', target: '삽입', caseSensitive: false }],
    }));
    expect(prompts[0]).toContain('Ender Pearl => 엔더 진주');
    expect(prompts[0]).toContain('Insert => 삽입');
    expect(prompts[0]).not.toContain('네더');
  });

  it('groups same-prefix keys into one batch in sorted order', () => {
    const list = ['item.b.tooltip', 'item.a', 'item.b', 'item.a.tooltip'].map((k) => entry(k, 'x'));
    expect(makeBatches(list, 40)[0]!.map((e) => e.key)).toEqual(['item.a', 'item.a.tooltip', 'item.b', 'item.b.tooltip']);
    expect(makeBatches(list, 3).map((b) => b.length)).toEqual([3, 1]);
  });

  it('review pass flags suspicious translations', async () => {
    const entries = [entry('k.a', 'Alpha'), entry('k.b', 'Beta')];
    await runPipeline(entries, { ...OPTS, reviewPass: true }, deps(async (p) => {
      if (p.user.includes('[REVIEW_INPUT]')) return JSON.stringify({ 'k.a': 'OK', 'k.b': '오역: 의미가 다름' });
      return korean(inputOf(p));
    }));
    expect(entries[0]!.status).toBe('translated');
    expect(entries[1]!.status).toBe('flagged');
    expect(entries[1]!.issues[0]).toContain('오역');
  });

  it('engine errors are retried; fatal errors abort; abort propagates', async () => {
    const e = entry('k.a', 'Alpha');
    let n = 0;
    await runPipeline([e], OPTS, deps(async (p) => {
      if (++n < 3) throw new Error('boom');
      return korean(inputOf(p));
    }));
    expect(e.status).toBe('translated');

    const e2 = entry('k.a', 'Alpha');
    await runPipeline([e2], OPTS, deps(async () => { throw new Error('down'); }));
    expect(e2.status).toBe('failed');
    expect(e2.issues[0]).toContain('down');

    await expect(runPipeline([entry('k.a', 'Alpha')], OPTS, deps(async () => { throw new ProviderError('인증 실패', true); }))).rejects.toThrow('인증 실패');

    const ac = new AbortController();
    const d = deps(async (p) => (ac.abort(), korean(inputOf(p))), { signal: ac.signal });
    await expect(runPipeline([entry('k.a', 'A b'), entry('k.b', 'B c')], { ...OPTS, batchSize: 1 }, d)).rejects.toThrow();
  });

  it('reports settled entries for TM saving only when good', async () => {
    const entries = [entry('k.a', 'Alpha'), entry('k.b', 'Beta %s')];
    const saved: string[] = [];
    await runPipeline(entries, OPTS, deps(async () => JSON.stringify({ 'k.a': '알파', 'k.b': '베타' }), { onSettled: (l) => saved.push(...l.map((e) => e.key)) }));
    expect(saved).toEqual(['k.a']);
  });
});
