import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ArkFileV1, GlossaryTerm, MemoryStats } from '@mct/shared';
import { z } from 'zod';
import { DEFAULT_STYLE_GUIDE } from '../quality/styleGuide';

export type Origin = 'ai' | 'human' | 'existing';
const RANK: Record<Origin, number> = { ai: 1, existing: 2, human: 3 };

export interface MemoryRecord {
  sourceLang: string;
  targetLang: string;
  source: string;
  target: string;
  origin: Origin;
  modId?: string;
  key?: string;
  version?: string;
  provider?: string;
  model?: string;
  updatedAt?: string;
}

const MIGRATIONS: string[] = [
  `CREATE TABLE tm (
     source_lang TEXT NOT NULL,
     target_lang TEXT NOT NULL,
     source TEXT NOT NULL,
     target TEXT NOT NULL,
     origin TEXT NOT NULL CHECK (origin IN ('ai','human','existing')),
     mod_id TEXT,
     key TEXT,
     version TEXT,
     provider TEXT,
     model TEXT,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (source_lang, target_lang, source)
   );
   CREATE INDEX tm_mod ON tm(mod_id);
   CREATE TABLE glossary (
     id TEXT PRIMARY KEY,
     source TEXT NOT NULL,
     target TEXT NOT NULL,
     note TEXT,
     case_sensitive INTEGER NOT NULL DEFAULT 0,
     position INTEGER NOT NULL
   );
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
];

const ArkSchema = z.object({
  format: z.literal('mct-ark'),
  version: z.literal(1),
  exportedAt: z.string().optional(),
  entries: z.array(z.unknown()),
});
const ArkEntry = z.object({
  sourceLang: z.string().min(1).max(32),
  targetLang: z.string().min(1).max(32),
  source: z.string().min(1).max(20000),
  target: z.string().min(1).max(20000),
  origin: z.enum(['ai', 'human', 'existing']),
  modId: z.string().max(200).optional(),
  key: z.string().max(500).optional(),
  updatedAt: z.string().max(40),
});

export class Store {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'data.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
    this.migrate();
  }

  private migrate(): void {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = row.user_version; v < MIGRATIONS.length; v++) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------- translation memory ----------

  lookup(sourceLang: string, targetLang: string, source: string): { target: string; origin: Origin } | undefined {
    const r = this.db
      .prepare('SELECT target, origin FROM tm WHERE source_lang=? AND target_lang=? AND source=?')
      .get(sourceLang, targetLang, source) as { target: string; origin: Origin } | undefined;
    return r ? { target: r.target, origin: r.origin } : undefined;
  }

  /**
   * Merge rule: human > existing > ai; same rank => newer updatedAt wins (ties: incoming wins).
   * Returns the number of rows written.
   */
  upsertMany(records: MemoryRecord[]): { written: number; skipped: number } {
    let written = 0;
    let skipped = 0;
    this.tx(() => {
      const sel = this.db.prepare('SELECT origin, updated_at FROM tm WHERE source_lang=? AND target_lang=? AND source=?');
      const put = this.db.prepare(
        `INSERT INTO tm (source_lang,target_lang,source,target,origin,mod_id,key,version,provider,model,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(source_lang,target_lang,source) DO UPDATE SET
           target=excluded.target, origin=excluded.origin, mod_id=excluded.mod_id, key=excluded.key,
           version=excluded.version, provider=excluded.provider, model=excluded.model, updated_at=excluded.updated_at`,
      );
      for (const r of records) {
        const at = r.updatedAt ?? new Date().toISOString();
        const cur = sel.get(r.sourceLang, r.targetLang, r.source) as { origin: Origin; updated_at: string } | undefined;
        if (cur) {
          const a = RANK[r.origin];
          const b = RANK[cur.origin];
          if (a < b || (a === b && at < cur.updated_at)) {
            skipped++;
            continue;
          }
        }
        put.run(
          r.sourceLang, r.targetLang, r.source, r.target, r.origin,
          r.modId ?? null, r.key ?? null, r.version ?? null, r.provider ?? null, r.model ?? null, at,
        );
        written++;
      }
    });
    return { written, skipped };
  }

  stats(): MemoryStats {
    const total = (this.db.prepare('SELECT COUNT(*) c FROM tm').get() as { c: number }).c;
    const by = this.db.prepare('SELECT origin, COUNT(*) c FROM tm GROUP BY origin').all() as { origin: Origin; c: number }[];
    const mods = (this.db.prepare('SELECT COUNT(DISTINCT mod_id) c FROM tm WHERE mod_id IS NOT NULL').get() as { c: number }).c;
    const byOrigin = { ai: 0, human: 0, existing: 0 };
    for (const r of by) byOrigin[r.origin] = r.c;
    return { total, byOrigin, mods, dbPath: this.dbPath };
  }

  exportArk(): ArkFileV1 {
    const rows = this.db
      .prepare('SELECT source_lang,target_lang,source,target,origin,mod_id,key,updated_at FROM tm ORDER BY source_lang,target_lang,source')
      .all() as Record<string, string | null>[];
    return {
      format: 'mct-ark',
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: rows.map((r) => ({
        sourceLang: r.source_lang!,
        targetLang: r.target_lang!,
        source: r.source!,
        target: r.target!,
        origin: r.origin as Origin,
        ...(r.mod_id ? { modId: r.mod_id } : {}),
        ...(r.key ? { key: r.key } : {}),
        updatedAt: r.updated_at!,
      })),
    };
  }

  /** Throws on malformed container; individual bad entries are counted as skipped. */
  importArk(data: unknown): { imported: number; skipped: number } {
    const head = ArkSchema.safeParse(data);
    if (!head.success) throw new Error('방주(mct-ark v1) 형식이 아닙니다.');
    const valid: MemoryRecord[] = [];
    let invalid = 0;
    for (const raw of head.data.entries) {
      const e = ArkEntry.safeParse(raw);
      if (!e.success || Number.isNaN(Date.parse(e.data.updatedAt))) {
        invalid++;
        continue;
      }
      valid.push({ ...e.data, updatedAt: new Date(e.data.updatedAt).toISOString() });
    }
    const { written, skipped } = this.upsertMany(valid);
    return { imported: written, skipped: skipped + invalid };
  }

  // ---------- glossary ----------

  listGlossary(): GlossaryTerm[] {
    const rows = this.db.prepare('SELECT * FROM glossary ORDER BY position').all() as {
      id: string; source: string; target: string; note: string | null; case_sensitive: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      target: r.target,
      ...(r.note ? { note: r.note } : {}),
      caseSensitive: !!r.case_sensitive,
    }));
  }

  replaceGlossary(terms: { id?: string; source: string; target: string; note?: string; caseSensitive: boolean }[]): GlossaryTerm[] {
    this.tx(() => {
      this.db.exec('DELETE FROM glossary');
      const ins = this.db.prepare('INSERT INTO glossary (id,source,target,note,case_sensitive,position) VALUES (?,?,?,?,?,?)');
      const used = new Set<string>();
      terms.forEach((t, i) => {
        let id = t.id && !used.has(t.id) ? t.id : randomUUID();
        used.add(id);
        ins.run(id, t.source, t.target, t.note ?? null, t.caseSensitive ? 1 : 0, i);
      });
    });
    return this.listGlossary();
  }

  // ---------- settings ----------

  getSetting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined;
    return r?.value;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }

  getStyleGuide(): string {
    return this.getSetting('styleGuide') ?? DEFAULT_STYLE_GUIDE;
  }
}
