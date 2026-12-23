import { zipSync } from 'fflate';
import type { Job } from '../jobs/manager';
import { setByPath, type LangFileData } from '../jar/analyze';
import { applyLiterals } from '../modpack/literals';
import { HttpError } from '../util/errors';
import { bookSlot, exportValue } from './resourcePack';

const folderName = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 80) || 'modpack';

/**
 * Translated copies of files that live in the modpack folder itself (quests, scripts, external books).
 * Packs often use the same file names, so with several packs in the job each one gets its own folder.
 */
export function buildOverlay(job: Job): Buffer {
  const byFile = new Map<LangFileData, Map<string, string>>();
  const owner = new Map<LangFileData, string>(); // file -> upload id
  const folders = new Map<string, string>(); // upload id -> folder
  for (const e of job.entries) {
    if (!e.fileData.overlay) continue;
    const value = exportValue(e, false);
    if (value === undefined || value === e.source) continue;
    const m = byFile.get(e.fileData) ?? new Map<string, string>();
    m.set(e.key, value);
    byFile.set(e.fileData, m);
    owner.set(e.fileData, e.uploadId);
    if (!folders.has(e.uploadId)) {
      const base = folderName(e.modName);
      const taken = new Set([...folders.values()].map((f) => f.toLowerCase()));
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} (${n})`;
      folders.set(e.uploadId, name);
    }
  }
  const pathOf = (f: LangFileData) => (folders.size > 1 ? `${folders.get(owner.get(f)!)}/${f.targetPath}` : f.targetPath);
  const out: Record<string, Uint8Array> = {};
  const enc = new TextEncoder();
  for (const [f, values] of byFile) {
    if (f.literals) out[pathOf(f)] = enc.encode(applyLiterals(f.literals, values));
    else {
      const { doc } = bookSlot(f);
      for (const [k, v] of values) setByPath(doc, k, v);
      out[pathOf(f)] = enc.encode(JSON.stringify(doc, null, 2));
    }
  }
  if (!Object.keys(out).length) throw new HttpError(404, 'no_overlay', '모드팩 폴더에 따로 넣을 번역 파일이 없습니다.');
  return Buffer.from(zipSync(out, { level: 6 }));
}
