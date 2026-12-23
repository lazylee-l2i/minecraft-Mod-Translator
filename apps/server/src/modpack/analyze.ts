import type { ModLoader, PackInfo } from '@mct/shared';
import {
  ENGLISH_PREF, extractPatchouli, parseLangFile, parseLangJson, parseRelaxedJson, summarize, type LangFileData, type ModData,
} from '../jar/analyze';
import { isVanillaString } from '../jar/vanilla';
import { DEFAULT_LIMITS, ZipError, ZipReader, type ZipLimits } from '../jar/zip';
import { extractKubeJs } from './kubejs';
import { extractQuestLang, extractQuestLiterals } from './snbt';

/** jars and resource pack zips inside a modpack */
const NESTED_LIMIT = 512 * 1024 * 1024;
const SKIP_DIRS = new Set(['saves', 'shaderpacks', 'logs', 'crash-reports', 'screenshots', 'backups', 'simplebackups', 'downloads', 'local', 'journeymap', 'xaero', 'schematics']);
const ROOT_DIRS = new Set(['mods', 'config', 'kubejs', 'resourcepacks', 'patchouli_books', 'defaultconfigs', 'assets']);

const LANG_RE = /(?:^|\/)assets\/([^/]+)\/lang\/([A-Za-z]{2,3}_[A-Za-z0-9]{2,4})\.(json|lang)$/;
const BOOK_RE = /(?:^|\/)(assets\/([^/]+)\/patchouli_books\/[^/]+\/)en_us\/(.+\.json)$/i;
const EXTERNAL_BOOK_RE = /^patchouli_books\/([^/]+)\/(?:en_us\/(.+\.json)|book\.json)$/i;
const QUEST_LANG_RE = /^(config\/ftbquests\/quests\/lang\/)en_us((?:\/.+)?\.snbt)$/i;
const QUEST_RE = /^config\/ftbquests\/quests\/(?!lang\/).+\.snbt$/i;
const SCRIPT_RE = /^kubejs\/(?:startup|client|server)_scripts\/.+(?<!\.d)\.(?:js|ts)$/i;

interface Src {
  /** path relative to the instance folder; files of a nested zip continue the path of that zip */
  path: string;
  text(): string;
}

export interface NestedJar {
  fileName: string;
  read(): Buffer;
}

export interface AnalyzedPack {
  data: ModData;
  jars: NestedJar[];
}

/** Where resources win in game: scripts' own assets, then the global pack loaders, then plain resource packs. */
function rank(p: string): number {
  if (p.startsWith('kubejs/')) return 0;
  if (/^(config\/)?(openloader|paxi)\//.test(p)) return 1;
  return p.startsWith('resourcepacks/') ? 2 : 3;
}

const isZip = (p: string) => /\.zip$/i.test(p);

interface Layout {
  roots: string[];
  info: PackInfo;
  name?: string;
  version?: string;
  loader: ModLoader;
}

const LOADERS: [RegExp, ModLoader][] = [[/neoforge/i, 'neoforge'], [/forge/i, 'forge'], [/quilt/i, 'quilt'], [/fabric/i, 'fabric']];
const loaderOf = (s: string): ModLoader => LOADERS.find(([re]) => re.test(s))?.[1] ?? 'unknown';

function readJson(zip: ZipReader, name: string): Record<string, unknown> | undefined {
  if (!zip.has(name)) return undefined;
  try {
    const d = parseRelaxedJson(zip.readText(name));
    return d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function detectLayout(zip: ZipReader): Layout {
  const mr = readJson(zip, 'modrinth.index.json');
  if (mr) {
    const deps = (mr.dependencies ?? {}) as Record<string, unknown>;
    const files = Array.isArray(mr.files) ? (mr.files as { path?: unknown }[]) : [];
    const mods = files.filter((f) => str(f?.path)?.startsWith('mods/')).length;
    return {
      roots: ['client-overrides/', 'overrides/'], name: str(mr.name), version: str(mr.versionId), loader: loaderOf(Object.keys(deps).join(' ')),
      info: { format: 'modrinth', mcVersion: str(deps.minecraft), listedMods: mods, bundledMods: 0 },
    };
  }
  const cf = readJson(zip, 'manifest.json');
  if (cf && cf.minecraft && Array.isArray(cf.files)) {
    const mc = cf.minecraft as { version?: unknown; modLoaders?: { id?: unknown }[] };
    return {
      roots: [`${str(cf.overrides) ?? 'overrides'}/`], name: str(cf.name), version: str(cf.version), loader: loaderOf(str(mc.modLoaders?.[0]?.id) ?? ''),
      info: { format: 'curseforge', mcVersion: str(mc.version), listedMods: cf.files.length, bundledMods: 0 },
    };
  }
  // an instance folder (possibly inside another folder), a server pack or a plain resource pack
  let root: string[] | undefined;
  for (const name of zip.names()) {
    const seg = name.split('/');
    const i = seg.slice(0, -1).findIndex((s) => ROOT_DIRS.has(s));
    if (i >= 0 && i <= 3 && (!root || i < root.length)) root = seg.slice(0, i);
  }
  if (!root) throw new ZipError('모드팩에서 볼 수 있는 폴더(mods, config, kubejs, resourcepacks)를 찾지 못했습니다.');
  const prefix = root.length ? `${root.join('/')}/` : '';
  const inst = readJson(zip, `${prefix}minecraftinstance.json`);
  const loader = (inst?.baseModLoader as { name?: unknown } | undefined)?.name;
  return {
    roots: [prefix], name: str(inst?.name) ?? root[root.length - 1], loader: loaderOf(str(loader) ?? ''),
    info: { format: 'folder', mcVersion: str(inst?.gameVersion), listedMods: 0, bundledMods: 0 },
  };
}

export function looksLikePack(fileName: string): boolean {
  return /\.(zip|mrpack)$/i.test(fileName);
}

export function analyzeModpack(buf: Buffer, fileName: string, uploadId: string, targetLang = 'ko_kr', limits: ZipLimits = DEFAULT_LIMITS): AnalyzedPack {
  const zip = new ZipReader(buf, limits);
  const layout = detectLayout(zip);
  const target = targetLang.toLowerCase();
  const warnings: string[] = [];
  const files: LangFileData[] = [];
  const jars: NestedJar[] = [];
  const srcs = new Map<string, Src>();
  const warn = (path: string, e: unknown) => warnings.push(`${path}: 읽지 못했습니다 (${(e as Error).message})`);

  // ---- list the files we care about, looking into nested resource pack zips once ----
  const interesting = (p: string) => LANG_RE.test(p) || BOOK_RE.test(p);
  for (const root of layout.roots) {
    for (const name of zip.names()) {
      if (!name.startsWith(root)) continue;
      const p = name.slice(root.length);
      const top = p.split('/')[0]!.toLowerCase();
      if (SKIP_DIRS.has(top) || top.startsWith('.') || srcs.has(p)) continue;
      if (top === 'mods') {
        if (/\.jar$/i.test(p)) jars.push({ fileName: p.replace(/^.*\//, ''), read: () => zip.read(name, NESTED_LIMIT) });
      } else if (isZip(p)) {
        try {
          const inner = new ZipReader(zip.read(name, NESTED_LIMIT), limits);
          for (const n of inner.names()) {
            if (!interesting(n)) continue;
            // read now, so that the unpacked zip (possibly hundreds of MB of textures) can be released
            let content = '';
            const code = LANG_RE.exec(n)?.[2]?.toLowerCase();
            if (!code || code === target || ENGLISH_PREF.includes(code)) content = inner.readText(n);
            srcs.set(`${p}/${n}`, { path: `${p}/${n}`, text: () => content });
          }
        } catch (e) {
          warn(p, e);
        }
      } else if (interesting(p) || EXTERNAL_BOOK_RE.test(p) || /^patchouli_books\/.+\.json$/i.test(p) || /^config\/ftbquests\/quests\/.+\.snbt$/i.test(p) || SCRIPT_RE.test(p)) {
        srcs.set(p, { path: p, text: () => zip.readText(name) });
      }
    }
  }
  const all = [...srcs.values()].sort((a, b) => rank(a.path) - rank(b.path) || (a.path < b.path ? -1 : 1));

  // ---- language files: every source of a namespace is merged, the first one to define a key wins ----
  const packExisting = new Map<string, Map<string, string>>();
  const english = new Map<string, { src: Src; code: string; format: 'json' | 'lang' }[]>();
  const foreign = new Set<string>();
  const parse = (s: Src, format: string) => (format === 'json' ? parseLangJson(s.text()) : parseLangFile(s.text()));
  for (const s of all) {
    const m = LANG_RE.exec(s.path);
    if (!m) continue;
    const [, ns, rawCode, format] = m as unknown as [string, string, string, 'json' | 'lang'];
    const code = rawCode.toLowerCase();
    if (code === target) {
      try {
        const known = packExisting.get(ns) ?? new Map<string, string>();
        for (const [k, v] of parse(s, format)) if (!known.has(k)) known.set(k, v);
        packExisting.set(ns, known);
      } catch (e) {
        warn(s.path, e);
      }
    } else if (ENGLISH_PREF.includes(code)) english.set(ns, [...(english.get(ns) ?? []), { src: s, code, format }]);
    else foreign.add(ns);
  }
  const claimed = new Map<string, Set<string>>(); // namespace -> keys that already have a source
  const claim = (ns: string, entries: Map<string, string>): Map<string, string> => {
    const taken = claimed.get(ns) ?? new Set<string>();
    claimed.set(ns, taken);
    const out = new Map<string, string>();
    for (const [k, v] of entries) {
      if (taken.has(k)) continue;
      taken.add(k);
      if (!isVanillaString(ns, k, v)) out.set(k, v);
    }
    return out;
  };
  const addLang = (path: string, ns: string, sourceLang: string, format: LangFileData['format'], entries: Map<string, string>) => {
    if (!entries.size) return;
    const ext = format === 'lang' ? 'lang' : 'json';
    files.push({
      path, targetPath: `assets/${ns}/lang/${target}.${ext}`, namespace: ns, kind: 'lang', format: ext, sourceLang, entries,
      existing: packExisting.get(ns) ?? new Map(),
    });
  };
  for (const [ns, list] of english) {
    const best = ENGLISH_PREF.find((c) => list.some((l) => l.code === c));
    for (const { src, code, format } of list) {
      if (code !== best) continue;
      try {
        addLang(src.path, ns, code, format, claim(ns, parse(src, format)));
      } catch (e) {
        warn(src.path, e);
      }
    }
  }
  const noEnglish = [...foreign].filter((ns) => !english.has(ns));
  if (noEnglish.length) {
    warnings.push(`영어 원문 없이 다른 언어 번역만 들어 있는 파일은 건너뛰었습니다(${noEnglish.slice(0, 5).join(', ')}${noEnglish.length > 5 ? ` 외 ${noEnglish.length - 5}개` : ''}). 원문은 해당 모드의 jar에 있습니다.`);
  }

  // ---- Patchouli books ----
  const seenBooks = new Set<string>();
  const addBook = (s: Src, ns: string, targetPath: string, existingPath: string | undefined, overlay: boolean) => {
    if (seenBooks.has(targetPath)) return;
    seenBooks.add(targetPath);
    try {
      const raw = parseRelaxedJson(s.text());
      const entries = extractPatchouli(raw);
      if (!entries.size) return;
      const ex = existingPath ? srcs.get(existingPath) : undefined;
      let existing = new Map<string, string>();
      if (ex) {
        try {
          existing = extractPatchouli(parseRelaxedJson(ex.text()));
        } catch (e) {
          warn(ex.path, e);
        }
      }
      files.push({ path: s.path, targetPath, namespace: ns, kind: 'patchouli', format: 'json', sourceLang: 'en_us', entries, existing, raw, ...(overlay ? { overlay } : {}) });
    } catch (e) {
      warn(s.path, e);
    }
  };
  for (const s of all) {
    const ext = EXTERNAL_BOOK_RE.exec(s.path);
    const res = ext ? null : BOOK_RE.exec(s.path);
    if (ext) {
      const localized = ext[2] ? `patchouli_books/${ext[1]}/${target}/${ext[2]}` : undefined;
      addBook(s, ext[1]!, localized ?? s.path, localized, true);
    } else if (res) addBook(s, res[2]!, `${res[1]}${target}/${res[3]}`, s.path.replace(/\/en_us\/(?=[^]*$)/i, `/${target}/`), false);
  }

  // ---- quests and scripts ----
  for (const s of all) {
    const ql = QUEST_LANG_RE.exec(s.path);
    try {
      if (ql) {
        const { source, entries } = extractQuestLang(s.text());
        const targetPath = `${ql[1]}${target}${ql[2]}`;
        const ex = srcs.get(targetPath);
        if (entries.size) files.push({ path: s.path, targetPath, namespace: 'ftbquests', kind: 'quest', format: 'snbt', sourceLang: 'en_us', entries, existing: ex ? extractQuestLang(ex.text()).entries : new Map(), literals: source, overlay: true });
      } else if (QUEST_RE.test(s.path) && !/credit/i.test(s.path)) {
        // credit pages are lists of people and mod names
        const { source, entries } = extractQuestLiterals(s.text());
        if (entries.size) files.push({ path: s.path, targetPath: s.path, namespace: 'ftbquests', kind: 'quest', format: 'snbt', sourceLang: 'en_us', entries, existing: new Map(), literals: source, overlay: true });
      } else if (SCRIPT_RE.test(s.path)) {
        const { source, entries, lang } = extractKubeJs(s.text());
        for (const [ns, keys] of lang) addLang(s.path, ns, 'en_us', 'json', claim(ns, keys));
        if (entries.size) files.push({ path: s.path, targetPath: s.path, namespace: 'kubejs', kind: 'script', format: 'js', sourceLang: 'en_us', entries, existing: new Map(), literals: source, overlay: true });
      }
    } catch (e) {
      warn(s.path, e);
    }
  }

  const name = layout.name ?? fileName.replace(/\.(zip|mrpack)$/i, '');
  const info = { modId: 'modpack', name, version: layout.version ?? 'unknown', loader: layout.loader };
  layout.info.bundledMods = jars.length;
  return {
    data: { uploadId, fileName, ...info, files, warnings, packExisting, summary: summarize(uploadId, fileName, info, files, warnings, layout.info) },
    jars,
  };
}
