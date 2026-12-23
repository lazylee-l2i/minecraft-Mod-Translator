import type { LangFileSummary, ModLoader, ModSummary, PackInfo } from '@mct/shared';
import { isRealTranslation } from '../quality/pipeline';
import type { LiteralSource } from '../modpack/literals';
import { isVanillaString } from './vanilla';
import { ZipError, ZipReader, type ZipLimits, DEFAULT_LIMITS } from './zip';

export interface LangFileData {
  /** path inside the jar of the SOURCE file */
  path: string;
  /** path (in the output pack) of the target-language file */
  targetPath: string;
  namespace: string;
  /** quest/script: text written directly in the file; those literals are replaced in a copy of the file */
  kind: 'lang' | 'patchouli' | 'quest' | 'script';
  format: 'json' | 'lang' | 'snbt' | 'js';
  /** true: a resource pack cannot carry this file, it has to be copied into the modpack folder */
  overlay?: boolean;
  sourceLang: string;
  entries: Map<string, string>;
  existing: Map<string, string>;
  /** patchouli only: parsed source JSON, cloned on export */
  raw?: unknown;
  /** quest/script only: original text and the position of every entry */
  literals?: LiteralSource;
}

export interface ModData {
  uploadId: string;
  fileName: string;
  modId: string;
  name: string;
  version: string;
  loader: ModLoader;
  files: LangFileData[];
  warnings: string[];
  summary: ModSummary;
  /** modpack only: translations the pack ships for any namespace (they win over the ones inside mod jars) */
  packExisting?: Map<string, Map<string, string>>;
}

const LANG_RE = /^assets\/([^/]+)\/lang\/([A-Za-z]{2,3}_[A-Za-z0-9]{2,4})\.(json|lang)$/;
const PATCHOULI_RE = /^assets\/([^/]+)\/patchouli_books\/([^/]+)\/en_us\/(.+\.json)$/i;
/** books with `i18n` point at language keys, which are translated in the language file itself */
const LANG_KEY = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_/-]+)+$/;
const PATCHOULI_FIELDS = new Set(['title', 'text', 'name', 'description', 'landing_text', 'subtitle', 'header']);
export const ENGLISH_PREF = ['en_us', 'en_gb', 'en_au', 'en_ca', 'en_nz'];

/** JSON plus what Minecraft's own reader lets through in hand-written files: comments, trailing commas, raw line breaks. */
export function parseRelaxedJson(text: string): unknown {
  const t = text.replace(/^\ufeff/, '');
  try {
    return JSON.parse(t);
  } catch (e) {
    const cleaned = t
      .replace(/("(?:[^"\\]|\\[^])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, str: string | undefined) => str ?? ' ')
      .replace(/("(?:[^"\\]|\\[^])*")|,(?=\s*[}\]])/g, (_m, str: string | undefined) =>
        // raw line breaks and tabs inside a string are tolerated by the game as well
        str === undefined ? '' : str.replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
      );
    if (cleaned === t) throw e;
    return JSON.parse(cleaned);
  }
}

export function parseLangJson(text: string): Map<string, string> {
  const data = parseRelaxedJson(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('JSON 객체가 아님');
  const m = new Map<string, string>();
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) if (typeof v === 'string') m.set(k, v);
  return m;
}

export function parseLangFile(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.replace(/^﻿/, '').split('\n')) {
    const l = line.replace(/\r$/, '');
    if (!l.trim() || l.trimStart().startsWith('#')) continue;
    const i = l.indexOf('=');
    if (i <= 0) continue;
    m.set(l.slice(0, i), l.slice(i + 1));
  }
  return m;
}

/** Walk a Patchouli JSON document and collect translatable text fields keyed by their path. */
export function extractPatchouli(doc: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (node: unknown, path: string) => {
    if (Array.isArray(node)) node.forEach((v, i) => walk(v, path ? `${path}.${i}` : String(i)));
    else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        const p = path ? `${path}.${k}` : k;
        if (typeof v === 'string') {
          if (PATCHOULI_FIELDS.has(k) && v.trim() && !LANG_KEY.test(v.trim())) out.set(p, v);
        } else walk(v, p);
      }
    }
  };
  walk(doc, '');
  return out;
}

export function setByPath(doc: unknown, path: string, value: string): void {
  const segs = path.split('.');
  let cur = doc as Record<string, unknown>;
  for (let i = 0; i < segs.length - 1; i++) {
    const next = cur?.[segs[i]!] as Record<string, unknown> | undefined;
    if (!next || typeof next !== 'object') return;
    cur = next;
  }
  if (cur && typeof cur === 'object') cur[segs[segs.length - 1]!] = value;
}

function tomlSection(content: string): string {
  const i = content.search(/^\s*\[\[\s*mods\s*\]\]/m);
  if (i < 0) return content;
  const rest = content.slice(i).replace(/^\s*\[\[\s*mods\s*\]\]/, '');
  const next = rest.search(/^\s*\[/m);
  return next < 0 ? rest : rest.slice(0, next);
}

function tomlValue(content: string, key: string): string | undefined {
  const m = content.match(new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'm'));
  return m ? (m[1] ?? m[2]) : undefined;
}

function manifestVersion(zip: ZipReader): string | undefined {
  if (!zip.has('META-INF/MANIFEST.MF')) return undefined;
  try {
    const t = zip.readText('META-INF/MANIFEST.MF');
    return (
      t.match(/^Implementation-Version:\s*(.+?)\s*$/m)?.[1] ?? t.match(/^Specification-Version:\s*(.+?)\s*$/m)?.[1]
    );
  } catch {
    return undefined;
  }
}

export interface ModInfo {
  modId: string;
  name: string;
  version: string;
  loader: ModLoader;
}

export function detectModInfo(zip: ZipReader, fallbackName: string): ModInfo {
  const stem = fallbackName.replace(/\.jar$/i, '');
  const fix = (v: string | undefined) => (!v || v.startsWith('${') ? (manifestVersion(zip) ?? 'unknown') : v);
  const tryRead = <T>(fn: () => T): T | undefined => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };

  if (zip.has('fabric.mod.json')) {
    const d = tryRead(() => JSON.parse(zip.readText('fabric.mod.json')) as { id?: string; version?: string; name?: string });
    if (d) return { modId: d.id || stem, name: d.name || d.id || stem, version: fix(d.version), loader: 'fabric' };
  }
  if (zip.has('quilt.mod.json')) {
    const d = tryRead(
      () =>
        JSON.parse(zip.readText('quilt.mod.json')) as {
          quilt_loader?: { id?: string; version?: string; metadata?: { name?: string } };
        },
    );
    const q = d?.quilt_loader;
    if (q) return { modId: q.id || stem, name: q.metadata?.name || q.id || stem, version: fix(q.version), loader: 'quilt' };
  }
  for (const [file, loader] of [
    ['META-INF/neoforge.mods.toml', 'neoforge'],
    ['META-INF/mods.toml', 'forge'],
  ] as const) {
    if (zip.has(file)) {
      const t = tryRead(() => zip.readText(file));
      if (t !== undefined) {
        const sec = tomlSection(t);
        const modId = tomlValue(sec, 'modId');
        return { modId: modId || stem, name: tomlValue(sec, 'displayName') || modId || stem, version: fix(tomlValue(sec, 'version')), loader };
      }
    }
  }
  if (zip.has('mcmod.info')) {
    const d = tryRead(() => JSON.parse(zip.readText('mcmod.info')) as unknown);
    const list = Array.isArray(d) ? d : ((d as { modList?: unknown[] } | undefined)?.modList ?? []);
    const first = list[0] as { modid?: string; name?: string; version?: string } | undefined;
    if (first) return { modId: first.modid || stem, name: first.name || first.modid || stem, version: fix(first.version), loader: 'forge' };
  }
  return { modId: stem, name: stem, version: manifestVersion(zip) ?? 'unknown', loader: 'unknown' };
}

export function analyzeJar(
  buf: Buffer,
  fileName: string,
  uploadId: string,
  targetLang = 'ko_kr',
  limits: ZipLimits = DEFAULT_LIMITS,
): ModData {
  const zip = new ZipReader(buf, limits);
  const info = detectModInfo(zip, fileName);
  const target = targetLang.toLowerCase();
  const warnings: string[] = [];
  const files: LangFileData[] = [];

  // ---- lang files: group by namespace + format, choose a source language ----
  const groups = new Map<string, Map<string, string>>(); // `${ns}|${format}` -> code -> path
  for (const name of zip.names()) {
    const m = LANG_RE.exec(name);
    if (!m) continue;
    const key = `${m[1]}|${m[3]}`;
    const g = groups.get(key) ?? new Map<string, string>();
    g.set(m[2]!.toLowerCase(), name);
    groups.set(key, g);
  }
  const cache = new Map<string, Map<string, string> | undefined>();
  const parse = (path: string, format: 'json' | 'lang'): Map<string, string> | undefined => {
    if (cache.has(path)) return cache.get(path);
    const r = parseOnce(path, format);
    cache.set(path, r);
    return r;
  };
  const parseOnce = (path: string, format: 'json' | 'lang'): Map<string, string> | undefined => {
    try {
      const text = zip.readText(path);
      return format === 'json' ? parseLangJson(text) : parseLangFile(text);
    } catch (e) {
      warnings.push(`${path}: ${e instanceof ZipError ? e.message : `해석할 수 없음 (${(e as Error).message})`}`);
      return undefined;
    }
  };
  for (const [key, codes] of groups) {
    const [ns, format] = key.split('|') as [string, 'json' | 'lang'];
    const candidates = [...codes.keys()].filter((c) => c !== target);
    if (!candidates.length) continue;
    let source: { code: string; entries: Map<string, string> } | undefined;
    for (const c of ENGLISH_PREF) {
      if (candidates.includes(c)) {
        const entries = parse(codes.get(c)!, format);
        if (entries?.size) {
          source = { code: c, entries };
          break;
        }
      }
    }
    if (!source) {
      for (const c of candidates.sort()) {
        const entries = parse(codes.get(c)!, format);
        if (entries?.size && (!source || entries.size > source.entries.size)) source = { code: c, entries };
      }
    }
    if (!source) continue;
    for (const [k, v] of source.entries) if (isVanillaString(ns, k, v)) source.entries.delete(k);
    if (!source.entries.size) continue;
    const targetPathExisting = codes.get(target);
    const existing = targetPathExisting ? (parse(targetPathExisting, format) ?? new Map()) : new Map<string, string>();
    const targetFile = `${target}.${format}`;
    files.push({
      path: codes.get(source.code)!,
      targetPath: `assets/${ns}/lang/${targetFile}`,
      namespace: ns,
      kind: 'lang',
      format,
      sourceLang: source.code,
      entries: source.entries,
      existing,
    });
  }

  // ---- patchouli ----
  for (const name of zip.names()) {
    const m = PATCHOULI_RE.exec(name);
    if (!m) continue;
    let raw: unknown;
    try {
      raw = parseRelaxedJson(zip.readText(name));
    } catch (e) {
      warnings.push(`${name}: 해석할 수 없음 (${(e as Error).message})`);
      continue;
    }
    const entries = extractPatchouli(raw);
    if (!entries.size) continue;
    const targetPath = name.replace(/\/en_us\//i, `/${target}/`);
    let existing = new Map<string, string>();
    if (zip.has(targetPath)) {
      try {
        existing = extractPatchouli(parseRelaxedJson(zip.readText(targetPath)));
      } catch {
        /* ignore broken existing file */
      }
    }
    files.push({ path: name, targetPath, namespace: m[1]!, kind: 'patchouli', format: 'json', sourceLang: 'en_us', entries, existing, raw });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  const summary = summarize(uploadId, fileName, info, files, warnings);
  return { uploadId, fileName, ...info, files, warnings, summary };
}

function realExisting(f: LangFileData): number {
  let n = 0;
  for (const [k, v] of f.entries) if (isRealTranslation(v, f.existing.get(k))) n++;
  return n;
}

export function summarize(uploadId: string, fileName: string, info: ModInfo, files: LangFileData[], warnings: string[], pack?: PackInfo): ModSummary {
  const langFiles: LangFileSummary[] = [];
  const grouped = new Map<string, LangFileSummary>(); // everything except language files: one row per kind and namespace
  let total = 0;
  let existing = 0;
  for (const f of files) {
    const ex = realExisting(f);
    total += f.entries.size;
    existing += ex;
    const key = `${f.kind}|${f.namespace}`;
    const cur = f.kind === 'lang' ? undefined : grouped.get(key);
    if (cur) {
      cur.entries += f.entries.size;
      cur.existingTargetEntries += ex;
    } else {
      const row: LangFileSummary = { namespace: f.namespace, kind: f.kind, format: f.format, sourceLang: f.sourceLang, entries: f.entries.size, existingTargetEntries: ex };
      grouped.set(key, row);
      langFiles.push(row);
    }
  }
  return {
    uploadId,
    fileName,
    modId: info.modId,
    name: info.name,
    version: info.version,
    loader: info.loader,
    langFiles,
    totalEntries: total,
    existingCoverage: total ? existing / total : 0,
    ...(pack ? { pack } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}
