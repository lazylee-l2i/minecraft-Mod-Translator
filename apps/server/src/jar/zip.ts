import { inflateRawSync } from 'node:zlib';

/**
 * Minimal, defensive ZIP reader (central directory based). We never extract to disk, and every inflate is
 * capped with maxOutputLength, so lying headers cannot cause a zip bomb. Entry names are validated (zip slip).
 */

export class ZipError extends Error {}

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export interface ZipLimits {
  maxEntries: number;
  maxTotalUncompressed: number; // sum of declared sizes
  maxEntryBytes: number; // per extracted entry
}

export const DEFAULT_LIMITS: ZipLimits = {
  maxEntries: 200_000,
  maxTotalUncompressed: 4 * 1024 * 1024 * 1024,
  maxEntryBytes: 32 * 1024 * 1024,
};

export function isUnsafeEntryName(name: string): boolean {
  if (name.includes('\0') || name.includes('\\')) return true;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
  return name.split('/').some((seg) => seg === '..');
}

export class ZipReader {
  readonly entries: Map<string, ZipEntry> = new Map();

  constructor(
    private buf: Buffer,
    private limits: ZipLimits = DEFAULT_LIMITS,
  ) {
    this.readDirectory();
  }

  private readDirectory(): void {
    const b = this.buf;
    if (b.length < 22) throw new ZipError('ZIP/JAR 파일이 아닙니다.');
    let eocd = -1;
    const min = Math.max(0, b.length - 22 - 0xffff);
    for (let i = b.length - 22; i >= min; i--) {
      if (b.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('ZIP 중앙 디렉터리를 찾을 수 없습니다(손상되었거나 JAR가 아님).');
    const total = b.readUInt16LE(eocd + 10);
    const cdSize = b.readUInt32LE(eocd + 12);
    const cdOffset = b.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      throw new ZipError('ZIP64 형식은 지원하지 않습니다.');
    }
    if (total > this.limits.maxEntries) throw new ZipError(`엔트리 수가 너무 많습니다(${total}).`);
    if (cdOffset + cdSize > b.length) throw new ZipError('ZIP 중앙 디렉터리가 손상되었습니다.');

    let p = cdOffset;
    let declared = 0;
    for (let i = 0; i < total; i++) {
      if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new ZipError('ZIP 중앙 디렉터리가 손상되었습니다.');
      const method = b.readUInt16LE(p + 10);
      const compressedSize = b.readUInt32LE(p + 20);
      const size = b.readUInt32LE(p + 24);
      const nameLen = b.readUInt16LE(p + 28);
      const extraLen = b.readUInt16LE(p + 30);
      const commentLen = b.readUInt16LE(p + 32);
      const offset = b.readUInt32LE(p + 42);
      const name = b.toString('utf8', p + 46, p + 46 + nameLen).replaceAll('\\', '/'); // some Windows tools write backslashes
      if (isUnsafeEntryName(name)) throw new ZipError(`안전하지 않은 경로가 포함되어 있습니다: ${name.slice(0, 120)}`);
      declared += size;
      if (declared > this.limits.maxTotalUncompressed) throw new ZipError('압축 해제 크기가 허용 한도를 초과합니다(zip bomb 의심).');
      if (!name.endsWith('/')) this.entries.set(name, { name, method, compressedSize, size, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  /** Read one entry (fully inflated, capped at maxEntryBytes). */
  read(name: string, cap = this.limits.maxEntryBytes): Buffer {
    const e = this.entries.get(name);
    if (!e) throw new ZipError(`엔트리가 없습니다: ${name}`);
    if (e.size > cap) throw new ZipError(`엔트리가 너무 큽니다: ${name}`);
    const b = this.buf;
    if (e.offset + 30 > b.length || b.readUInt32LE(e.offset) !== 0x04034b50) throw new ZipError('ZIP 로컬 헤더가 손상되었습니다.');
    const nameLen = b.readUInt16LE(e.offset + 26);
    const extraLen = b.readUInt16LE(e.offset + 28);
    const start = e.offset + 30 + nameLen + extraLen;
    const end = start + e.compressedSize;
    if (end > b.length) throw new ZipError('ZIP 데이터가 잘렸습니다.');
    const raw = b.subarray(start, end);
    if (e.method === 0) return Buffer.from(raw);
    if (e.method !== 8) throw new ZipError(`지원하지 않는 압축 방식(${e.method})`);
    try {
      return inflateRawSync(raw, { maxOutputLength: cap });
    } catch (err) {
      throw new ZipError(`압축 해제 실패 또는 크기 초과: ${name} (${(err as Error).message})`);
    }
  }

  readText(name: string): string {
    return this.read(name).toString('utf8').replace(/^﻿/, '');
  }
}
