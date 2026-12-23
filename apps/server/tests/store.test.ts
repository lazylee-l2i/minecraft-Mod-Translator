import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/db/store';
import { tmpDir } from './helpers';

let dir: string;
let store: Store;
beforeEach(() => {
  dir = tmpDir();
  store = new Store(dir);
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const rec = (origin: 'ai' | 'human' | 'existing', target: string, updatedAt: string) => ({
  sourceLang: 'en_us', targetLang: 'ko_kr', source: 'Iron Sword', target, origin, updatedAt,
});
const get = () => store.lookup('en_us', 'ko_kr', 'Iron Sword');

describe('translation memory merge priority', () => {
  it('human > existing > ai regardless of time', () => {
    store.upsertMany([rec('ai', 'ai-1', '2024-01-01T00:00:00Z')]);
    store.upsertMany([rec('existing', 'ex', '2020-01-01T00:00:00Z')]);
    expect(get()).toEqual({ target: 'ex', origin: 'existing' });
    store.upsertMany([rec('ai', 'ai-2', '2030-01-01T00:00:00Z')]); // newer ai must not beat existing
    expect(get()?.target).toBe('ex');
    store.upsertMany([rec('human', 'hu', '2019-01-01T00:00:00Z')]);
    expect(get()).toEqual({ target: 'hu', origin: 'human' });
    store.upsertMany([rec('existing', 'ex2', '2031-01-01T00:00:00Z')]);
    expect(get()?.target).toBe('hu');
  });
  it('same rank: newer wins, older is skipped', () => {
    store.upsertMany([rec('ai', 'new', '2024-06-01T00:00:00Z')]);
    const r = store.upsertMany([rec('ai', 'old', '2024-01-01T00:00:00Z')]);
    expect(r).toEqual({ written: 0, skipped: 1 });
    expect(get()?.target).toBe('new');
    store.upsertMany([rec('ai', 'newer', '2024-07-01T00:00:00Z')]);
    expect(get()?.target).toBe('newer');
  });
  it('is keyed by language pair', () => {
    store.upsertMany([rec('ai', 'a', '2024-01-01T00:00:00Z'), { ...rec('ai', 'b', '2024-01-01T00:00:00Z'), targetLang: 'ja_jp' }]);
    expect(store.stats().total).toBe(2);
  });
});

describe('ark import/export', () => {
  it('roundtrips through a second database', () => {
    store.upsertMany([rec('human', 'hu', '2024-01-01T00:00:00Z'), { ...rec('ai', 'x', '2024-01-02T00:00:00Z'), source: 'Bow', modId: 'm', key: 'item.m.bow' }]);
    const ark = store.exportArk();
    expect(ark.format).toBe('mct-ark');
    expect(ark.version).toBe(1);
    const dir2 = tmpDir();
    const s2 = new Store(dir2);
    expect(s2.importArk(JSON.parse(JSON.stringify(ark)))).toEqual({ imported: 2, skipped: 0 });
    expect(s2.stats().byOrigin).toEqual({ ai: 1, human: 1, existing: 0 });
    expect(s2.stats().mods).toBe(1);
    s2.close();
    fs.rmSync(dir2, { recursive: true, force: true });
  });
  it('import applies the same priority rules and counts invalid entries as skipped', () => {
    store.upsertMany([rec('human', 'mine', '2020-01-01T00:00:00Z')]);
    const res = store.importArk({
      format: 'mct-ark', version: 1, exportedAt: 'x',
      entries: [
        { ...rec('ai', 'theirs', '2030-01-01T00:00:00Z') },
        { sourceLang: 'en_us' },
        { ...rec('ai', 'ok', '2030-01-01T00:00:00Z'), source: 'Other' },
        { ...rec('ai', 'bad-date', 'nope'), source: 'Third' },
      ],
    });
    expect(res).toEqual({ imported: 1, skipped: 3 });
    expect(get()?.target).toBe('mine');
  });
  it('rejects non-ark documents', () => {
    expect(() => store.importArk({ format: 'other' })).toThrow();
    expect(() => store.importArk(null)).toThrow();
  });
});

describe('glossary and settings', () => {
  it('replaces the glossary and assigns ids', () => {
    const out = store.replaceGlossary([{ source: 'Ruby', target: '루비', caseSensitive: false }, { source: 'Foo', target: '푸', note: 'n', caseSensitive: true }]);
    expect(out.map((t) => t.source)).toEqual(['Ruby', 'Foo']);
    expect(out[0]!.id).toMatch(/[0-9a-f-]{36}/);
    expect(out[1]).toMatchObject({ note: 'n', caseSensitive: true });
    expect(store.replaceGlossary([]).length).toBe(0);
  });
  it('persists settings and migrates idempotently', () => {
    store.setSetting('styleGuide', 'x');
    store.close();
    store = new Store(dir);
    expect(store.getStyleGuide()).toBe('x');
  });
});
