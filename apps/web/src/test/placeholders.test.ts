import { describe, expect, it } from 'vitest';
import { checkPlaceholders, extractPlaceholders, placeholderWarning, segmentText } from '../lib/placeholders';
import { applyJobEvent, overallProgress } from '../lib/jobEvents';
import type { JobState } from '@mct/shared';

describe('placeholders', () => {
  it('finds printf, color codes, braces and tags', () => {
    expect(extractPlaceholders('Hello %s, you have %1$d §a items {0} <b>x</b>')).toEqual(['%s', '%1$d', '§a', '{0}', '<b>', '</b>']);
  });

  it('does not treat a plain percent sign in prose as a placeholder', () => {
    expect(extractPlaceholders('100% sure, 5 % off')).toEqual([]);
  });

  it('segments text so placeholders can be highlighted', () => {
    expect(segmentText('A %s B')).toEqual([
      { text: 'A ', placeholder: false },
      { text: '%s', placeholder: true },
      { text: ' B', placeholder: false },
    ]);
  });

  it('reports missing and extra placeholders as a multiset', () => {
    expect(checkPlaceholders('%s and %s', '%s')).toEqual({ missing: ['%s'], extra: [] });
    expect(checkPlaceholders('§aHi', '안녕 §c')).toEqual({ missing: ['§a'], extra: ['§c'] });
    expect(placeholderWarning(checkPlaceholders('%s', '%s'))).toBeNull();
    expect(placeholderWarning(checkPlaceholders('%d', ''))).toContain('%d');
  });
});

describe('job events', () => {
  const base: JobState = {
    jobId: 'j', status: 'running', phase: 'names', provider: { id: 'mock' },
    options: { targetLang: 'ko_kr', mode: 'all', useMemory: true, twoPhase: true, reviewPass: false, batchSize: 40, concurrency: 1 },
    mods: [{ uploadId: 'a', modId: 'a', name: 'A', total: 10, done: 0, failed: 0, status: 'pending' }],
    counts: { pending: 10, translated: 0, memory: 0, existing: 0, human: 0, flagged: 0, failed: 0, skipped: 0 },
    overlayFiles: 0,
    recentLogs: [],
    startedAt: '2026-01-01T00:00:00Z',
  };

  it('restores everything from the first state event after a reconnect', () => {
    const restored = { ...base, phase: 'texts' as const };
    expect(applyJobEvent(null, { type: 'state', state: restored })).toBe(restored);
  });

  it('folds progress events into the matching mod', () => {
    const next = applyJobEvent(base, { type: 'progress', uploadId: 'a', done: 4, total: 10, failed: 1 });
    expect(next?.mods[0]).toMatchObject({ done: 4, failed: 1, status: 'running' });
    expect(overallProgress(next!)).toEqual({ done: 4, total: 10, failed: 1 });
  });
});
