import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import type { ExportRequest } from '@mct/shared';
import type { Job, JobEntry } from '../jobs/manager';
import { setByPath, type LangFileData } from '../jar/analyze';
import { HttpError } from '../util/errors';
import { buildPackMeta, findVersion, legacyLangUppercase } from './packFormats';

const ICON = path.resolve(import.meta.dirname, '../../assets/pack_icon.png');
const GOOD = new Set(['translated', 'memory', 'existing', 'human', 'flagged']);

export function sanitizePackName(name: string | undefined): string {
  const n = (name ?? '').replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '').slice(0, 64);
  return n || 'MCT_Korean_Pack';
}

function upperRegion(code: string): string {
  const [l, r] = code.toLowerCase().split('_');
  return r ? `${l}_${r.toUpperCase()}` : code;
}

const enc = (s: string) => new TextEncoder().encode(s);

function toLangFile(map: Map<string, string>): string {
  return [...map].map(([k, v]) => `${k}=${v.replace(/\r?\n/g, '\\n')}`).join('\n') + '\n';
}

/** What an entry contributes to an export; undefined = leave it out (the game falls back to English). */
export function exportValue(e: JobEntry, includeFailed: boolean): string | undefined {
  if (GOOD.has(e.status) && e.target) return e.target;
  return e.status === 'skipped' || (e.status === 'failed' && includeFailed) ? e.source : undefined;
}

/** A book page: the English document with the mod's own translation as the starting point. */
export function bookSlot(data: LangFileData): { data: LangFileData; doc: unknown } {
  const doc = structuredClone(data.raw);
  for (const [k, v] of data.existing) setByPath(doc, k, v);
  return { data, doc };
}

export function buildResourcePack(job: Job, req: Pick<ExportRequest, 'mcVersion' | 'packFormat' | 'packName' | 'includeFailed'>): Buffer {
  let format = req.packFormat;
  let legacy = false;
  let upper = false;
  if (req.mcVersion) {
    const v = findVersion(req.mcVersion);
    if (!v) throw new HttpError(400, 'unknown_version', `알 수 없는 마인크래프트 버전입니다: ${req.mcVersion} (pack_format을 직접 입력하세요)`);
    format ??= v.packFormat;
    legacy = v.legacyLang;
  }
  if (format === undefined) throw new HttpError(400, 'pack_format_required', 'mcVersion 또는 packFormat이 필요합니다.');

  if (req.mcVersion === undefined) legacy = format <= 3; // manual pack_format: formats 1-3 are the .lang era
  upper = legacy && legacyLangUppercase(format);
  const pack = sanitizePackName(req.packName);
  const files: Record<string, Uint8Array> = {};
  files['pack.mcmeta'] = enc(JSON.stringify(buildPackMeta(format, `MC Mod Translator - ${pack}`), null, 2));
  if (fs.existsSync(ICON)) files['pack.png'] = new Uint8Array(fs.readFileSync(ICON));

  // group translated values by output file; existing translations of the mod are the base (merge)
  const lang = new Map<string, { ns: string; map: Map<string, string> }>(); // key: target path (before legacy conversion)
  const patch = new Map<string, { data: LangFileData; doc: unknown }>();

  // several uploads can feed the same output file (a mod and the modpack that adjusts it): merge first, then translate
  const sources = new Set(job.entries.map((e) => e.fileData).filter((f) => !f.overlay));
  for (const f of sources) {
    if (f.kind === 'lang') {
      const slot = lang.get(f.targetPath) ?? { ns: f.namespace, map: new Map<string, string>() };
      for (const [k, v] of f.existing) if (!slot.map.has(k)) slot.map.set(k, v);
      lang.set(f.targetPath, slot);
    } else if (!patch.has(f.targetPath)) patch.set(f.targetPath, bookSlot(f));
  }
  for (const e of job.entries) {
    const f = e.fileData;
    if (f.overlay) continue;
    const value = exportValue(e, req.includeFailed);
    if (value === undefined) continue;
    if (f.kind === 'lang') lang.get(f.targetPath)!.map.set(e.key, value);
    else {
      const slot = patch.get(f.targetPath)!;
      if (slot.data === f) setByPath(slot.doc, e.key, value);
    }
  }

  for (const [target, { ns, map }] of lang) {
    if (map.size === 0) continue;
    const code = path.posix.basename(target).replace(/\.(json|lang)$/, '');
    if (legacy) files[`assets/${ns}/lang/${upper ? upperRegion(code) : code.toLowerCase()}.lang`] = enc(toLangFile(map));
    else files[`assets/${ns}/lang/${code.toLowerCase()}.json`] = enc(JSON.stringify(Object.fromEntries(map), null, 2));
  }
  for (const [target, { doc }] of patch) files[target] = enc(JSON.stringify(doc, null, 2));

  return Buffer.from(zipSync(files, { level: 6 }));
}
