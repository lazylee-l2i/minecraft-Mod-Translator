import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ModSummary } from '@mct/shared';
import { analyzeJar, summarize, type ModData } from '../jar/analyze';
import { ZipError } from '../jar/zip';
import { analyzeModpack, looksLikePack } from '../modpack/analyze';

interface Upload {
  uploadId: string;
  fileName: string;
  filePath: string;
  hash: string;
  byLang: Map<string, ModData>;
}

/** Uploaded files live in `dir` (one running instance per directory); parsed lang data is cached in memory per target language. */
export class ModRegistry {
  private uploads = new Map<string, Upload>();
  constructor(readonly dir: string) {
    fs.rmSync(this.dir, { recursive: true, force: true }); // uploads are temporary: clean leftovers of a previous run
    fs.mkdirSync(this.dir, { recursive: true });
  }

  newUploadPath(): { uploadId: string; filePath: string } {
    const uploadId = randomUUID();
    return { uploadId, filePath: path.join(this.dir, `${uploadId}.bin`) };
  }

  /**
   * Parse an already-stored jar or modpack. A modpack also registers every mod jar inside it, so the result can
   * hold several entries. Throws a Korean-message Error on rejection (file is removed).
   */
  register(uploadId: string, filePath: string, fileName: string): ModSummary[] {
    try {
      const buf = fs.readFileSync(filePath);
      const hash = createHash('sha1').update(buf).digest('hex');
      const same = [...this.uploads.values()].find((u) => u.hash === hash);
      if (same) {
        fs.rmSync(filePath, { force: true }); // the same file again, e.g. a mod that is also bundled in the pack
        return [this.summaryOf(same)];
      }
      const upload: Upload = { uploadId, fileName, filePath, hash, byLang: new Map() };
      if (!looksLikePack(fileName)) {
        upload.byLang.set('ko_kr', analyzeJar(buf, fileName, uploadId));
        this.uploads.set(uploadId, upload);
        return [this.summaryOf(upload)];
      }
      const { data, jars } = analyzeModpack(buf, fileName, uploadId);
      upload.byLang.set('ko_kr', data);
      this.uploads.set(uploadId, upload);
      const inner: ModSummary[] = [];
      for (const jar of jars) {
        const slot = this.newUploadPath();
        try {
          fs.writeFileSync(slot.filePath, jar.read());
          inner.push(...this.register(slot.uploadId, slot.filePath, jar.fileName));
        } catch (e) {
          fs.rmSync(slot.filePath, { force: true });
          data.warnings.push(`mods/${jar.fileName}: ${(e as Error).message}`);
        }
      }
      data.summary = summarize(uploadId, fileName, data, data.files, data.warnings, data.summary.pack);
      return [data.summary, ...inner];
    } catch (e) {
      fs.rmSync(filePath, { force: true });
      if (e instanceof ZipError) throw new Error(e.message);
      throw e;
    }
  }

  private summaryOf(u: Upload): ModSummary {
    return u.byLang.get('ko_kr')!.summary;
  }

  list(): ModSummary[] {
    return [...this.uploads.values()].map((u) => this.summaryOf(u));
  }

  has(uploadId: string): boolean {
    return this.uploads.has(uploadId);
  }

  get(uploadId: string, targetLang: string): ModData | undefined {
    const u = this.uploads.get(uploadId);
    if (!u) return undefined;
    const lang = targetLang.toLowerCase();
    let d = u.byLang.get(lang);
    if (!d) {
      const buf = fs.readFileSync(u.filePath);
      d = looksLikePack(u.fileName) ? analyzeModpack(buf, u.fileName, uploadId, lang).data : analyzeJar(buf, u.fileName, uploadId, lang);
      u.byLang.set(lang, d);
    }
    return d;
  }

  remove(uploadId: string): boolean {
    const u = this.uploads.get(uploadId);
    if (!u) return false;
    this.uploads.delete(uploadId);
    fs.rmSync(u.filePath, { force: true });
    return true;
  }
}
