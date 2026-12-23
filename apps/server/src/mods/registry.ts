import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ModSummary } from '@mct/shared';
import { analyzeJar, type ModData } from '../jar/analyze';
import { ZipError } from '../jar/zip';

interface Upload {
  uploadId: string;
  fileName: string;
  jarPath: string;
  byLang: Map<string, ModData>;
}

/** Uploaded jars live under <dataDir>/uploads; parsed lang data is cached in memory per target language. */
export class ModRegistry {
  private uploads = new Map<string, Upload>();
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'uploads');
    fs.rmSync(this.dir, { recursive: true, force: true }); // uploads are temporary: clean leftovers of a previous run
    fs.mkdirSync(this.dir, { recursive: true });
  }

  newUploadPath(): { uploadId: string; jarPath: string } {
    const uploadId = randomUUID();
    return { uploadId, jarPath: path.join(this.dir, `${uploadId}.jar`) };
  }

  /** Parse an already-stored jar. Throws a Korean-message Error on rejection (file is removed). */
  register(uploadId: string, jarPath: string, fileName: string): ModSummary {
    try {
      const data = analyzeJar(fs.readFileSync(jarPath), fileName, uploadId, 'ko_kr');
      this.uploads.set(uploadId, { uploadId, fileName, jarPath, byLang: new Map([['ko_kr', data]]) });
      return data.summary;
    } catch (e) {
      fs.rmSync(jarPath, { force: true });
      if (e instanceof ZipError) throw new Error(e.message);
      throw e;
    }
  }

  list(): ModSummary[] {
    return [...this.uploads.values()].map((u) => u.byLang.get('ko_kr')!.summary);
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
      d = analyzeJar(fs.readFileSync(u.jarPath), u.fileName, uploadId, lang);
      u.byLang.set(lang, d);
    }
    return d;
  }

  remove(uploadId: string): boolean {
    const u = this.uploads.get(uploadId);
    if (!u) return false;
    this.uploads.delete(uploadId);
    fs.rmSync(u.jarPath, { force: true });
    return true;
  }
}
