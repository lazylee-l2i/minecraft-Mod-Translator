import { describe, expect, it } from 'vitest';
import { analyzeJar, extractPatchouli } from '../src/jar/analyze';
import { ZipError, ZipReader } from '../src/jar/zip';
import { deflateRawSync } from 'node:zlib';
import { makeJar } from './helpers';

const en = JSON.stringify({ 'item.m.a': 'Apple', 'item.m.b': 'Banana', 'item.m.c': 'Cherry', 'item.m.d': 'Date' });

describe('mod info detection', () => {
  it('Fabric', () => {
    const d = analyzeJar(
      makeJar({ 'fabric.mod.json': JSON.stringify({ id: 'fabmod', version: '1.2.3', name: 'Fab Mod' }), 'assets/fabmod/lang/en_us.json': en }),
      'fab.jar', 'u1',
    );
    expect(d.summary).toMatchObject({ modId: 'fabmod', name: 'Fab Mod', version: '1.2.3', loader: 'fabric', totalEntries: 4, existingCoverage: 0 });
    expect(d.summary.langFiles[0]).toMatchObject({ namespace: 'fabmod', kind: 'lang', format: 'json', sourceLang: 'en_us', entries: 4, existingTargetEntries: 0 });
  });
  it('Quilt', () => {
    const d = analyzeJar(makeJar({ 'quilt.mod.json': JSON.stringify({ quilt_loader: { id: 'qm', version: '2.0', metadata: { name: 'Q Mod' } } }) }), 'q.jar', 'u');
    expect(d.summary).toMatchObject({ modId: 'qm', name: 'Q Mod', loader: 'quilt', totalEntries: 0 });
  });
  it('Forge with manifest version fallback', () => {
    const toml = `modLoader="javafml"\n[[mods]]\nmodId="forgemod"\nversion="\${file.jarVersion}"\ndisplayName="Forge Mod"\n[[dependencies.forgemod]]\nmodId="minecraft"\nversion="1.20"`;
    const d = analyzeJar(
      makeJar({ 'META-INF/mods.toml': toml, 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\nImplementation-Version: 9.9.9\n', 'assets/forgemod/lang/en_us.json': en }),
      'f.jar', 'u',
    );
    expect(d.summary).toMatchObject({ modId: 'forgemod', name: 'Forge Mod', version: '9.9.9', loader: 'forge' });
  });
  it('NeoForge', () => {
    const toml = `[[mods]]\nmodId = "neomod"\nversion = "4.5"\ndisplayName = "Neo Mod"`;
    const d = analyzeJar(makeJar({ 'META-INF/neoforge.mods.toml': toml, 'assets/neomod/lang/en_us.json': en }), 'n.jar', 'u');
    expect(d.summary).toMatchObject({ modId: 'neomod', version: '4.5', loader: 'neoforge' });
  });
  it('1.12 mcmod.info with .lang files and existing ko_KR coverage', () => {
    const d = analyzeJar(
      makeJar({
        'mcmod.info': JSON.stringify([{ modid: 'oldmod', name: 'Old Mod', version: '0.1' }]),
        'assets/oldmod/lang/en_US.lang': '# comment\nitem.a.name=Apple\nitem.b.name=Banana\n\ntile.c.name=Cherry=Tree\n',
        'assets/oldmod/lang/ko_KR.lang': 'item.a.name=사과\n',
      }),
      'old.jar', 'u',
    );
    expect(d.summary.loader).toBe('forge');
    const f = d.files[0]!;
    expect(f.format).toBe('lang');
    expect(f.sourceLang).toBe('en_us');
    expect(f.entries.get('tile.c.name')).toBe('Cherry=Tree');
    expect(d.summary.langFiles[0]).toMatchObject({ format: 'lang', entries: 3, existingTargetEntries: 1 });
    expect(d.summary.existingCoverage).toBeCloseTo(1 / 3);
  });
  it('falls back to the file name for unknown jars', () => {
    const d = analyzeJar(makeJar({ 'assets/x/lang/en_us.json': en }), 'Some-Lib-1.0.jar', 'u');
    expect(d.summary).toMatchObject({ modId: 'Some-Lib-1.0', loader: 'unknown' });
  });
});

describe('language selection and coverage', () => {
  it('counts only real existing translations (English copies do not count)', () => {
    const ko = JSON.stringify({ 'item.m.a': '사과', 'item.m.b': 'Banana', 'item.m.c': '', 'item.m.extra': '여분' });
    const d = analyzeJar(makeJar({ 'assets/m/lang/en_us.json': en, 'assets/m/lang/ko_kr.json': ko }), 'm.jar', 'u');
    expect(d.summary.langFiles[0]!.existingTargetEntries).toBe(1);
    expect(d.summary.existingCoverage).toBe(0.25);
  });
  it('supports non-English source languages', () => {
    const pt = JSON.stringify({ 'item.m.a': 'Maçã', 'item.m.b': 'Banana' });
    const d = analyzeJar(makeJar({ 'assets/m/lang/pt_br.json': pt, 'assets/m/lang/de_de.json': '{"a":"x"}' }), 'm.jar', 'u');
    expect(d.summary.langFiles[0]).toMatchObject({ sourceLang: 'pt_br', entries: 2 });
  });
  it('prefers other English variants over non-English when en_us is missing', () => {
    const d = analyzeJar(makeJar({ 'assets/m/lang/en_gb.json': '{"a":"Colour"}', 'assets/m/lang/fr_fr.json': '{"a":"Couleur","b":"x"}' }), 'm.jar', 'u');
    expect(d.summary.langFiles[0]!.sourceLang).toBe('en_gb');
  });
  it('tolerates BOM / trailing commas and reports broken files as warnings', () => {
    const d = analyzeJar(
      makeJar({ 'assets/a/lang/en_us.json': '\uFEFF{"k":"v",}', 'assets/b/lang/en_us.json': '{not json' }),
      'm.jar', 'u',
    );
    expect(d.summary.totalEntries).toBe(1);
    expect(d.warnings.length).toBe(1);
    expect(d.summary.warnings?.[0]).toContain('assets/b/lang/en_us.json');
  });
});

describe('patchouli', () => {
  it('extracts translatable text fields with paths', () => {
    const doc = { name: 'Book', pages: [{ type: 'patchouli:text', text: 'Hello $(item)x$()' }, { type: 'patchouli:crafting', recipe: 'minecraft:stick', title: 'Stick' }] };
    expect([...extractPatchouli(doc)]).toEqual([['name', 'Book'], ['pages.0.text', 'Hello $(item)x$()'], ['pages.1.title', 'Stick']]);
  });
  it('is discovered inside a jar with its ko_kr counterpart', () => {
    const d = analyzeJar(
      makeJar({
        'assets/m/patchouli_books/guide/en_us/entries/intro.json': JSON.stringify({ name: 'Intro', pages: [{ type: 'text', text: 'Hello there' }] }),
        'assets/m/patchouli_books/guide/ko_kr/entries/intro.json': JSON.stringify({ name: '소개', pages: [{ type: 'text', text: 'Hello there' }] }),
      }),
      'p.jar', 'u',
    );
    expect(d.files[0]!.kind).toBe('patchouli');
    expect(d.files[0]!.targetPath).toBe('assets/m/patchouli_books/guide/ko_kr/entries/intro.json');
    expect(d.summary.langFiles[0]).toMatchObject({ kind: 'patchouli', entries: 2, existingTargetEntries: 1 });
  });
});

describe('zip safety', () => {
  it('rejects zip-slip entry names', () => {
    for (const name of ['../evil.txt', 'assets/../../evil', '/abs/evil', 'C:/evil', 'a\\..\\b']) {
      expect(() => analyzeJar(makeJar({ [name]: 'x' }), 'e.jar', 'u'), name).toThrow(ZipError);
    }
  });
  it('rejects non-zip data and truncated archives', () => {
    expect(() => new ZipReader(Buffer.from('this is not a zip file at all, really'))).toThrow(ZipError);
    expect(() => new ZipReader(makeJar({ a: 'x' }).subarray(0, 30))).toThrow(ZipError);
  });
  it('enforces declared-size limits (zip bomb)', () => {
    const big = Buffer.alloc(5 * 1024 * 1024);
    const jar = makeJar({ 'assets/m/lang/en_us.json': big, 'b': big });
    expect(() => new ZipReader(jar, { maxEntries: 10, maxTotalUncompressed: 6 * 1024 * 1024, maxEntryBytes: 1024 })).toThrow(/zip bomb/);
    // entry too large for a lang file: becomes a warning, mod still analyzable
    const d = analyzeJar(jar, 'b.jar', 'u', 'ko_kr', { maxEntries: 10, maxTotalUncompressed: 1 << 30, maxEntryBytes: 1024 });
    expect(d.warnings.length).toBe(1);
    expect(d.summary.totalEntries).toBe(0);
  });
  it('caps real inflated size even when the header lies', () => {
    const payload = Buffer.alloc(2 * 1024 * 1024, 0x61);
    const comp = deflateRawSync(payload);
    const name = Buffer.from('assets/m/lang/en_us.json');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(10, 22); local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(10, 24); // lie: claims 10 bytes
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
    const body = Buffer.concat([local, name, comp]);
    const cdOff = body.length;
    const cdFull = Buffer.concat([cd, name]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdFull.length, 12); eocd.writeUInt32LE(cdOff, 16);
    const zip = new ZipReader(Buffer.concat([body, cdFull, eocd]), { maxEntries: 10, maxTotalUncompressed: 1 << 30, maxEntryBytes: 1024 });
    expect(() => zip.read('assets/m/lang/en_us.json')).toThrow(/크기 초과/);
  });
});
