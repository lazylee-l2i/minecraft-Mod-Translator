import { zip, type AsyncZippable } from 'fflate';

/**
 * Turns whatever the user picked or dropped (files, a mods folder, a whole modpack folder) into uploads:
 * mod jars and pack files as they are, plus one small zip with the text files of a folder.
 */

export interface Picked {
  /** path including the picked folder's name, e.g. "My Pack/kubejs/startup_scripts/items.js" */
  path: string;
  file: File;
}

const SKIP = new Set(['saves', 'shaderpacks', 'logs', 'crash-reports', 'screenshots', 'backups', 'simplebackups', 'downloads', 'journeymap', 'xaero', 'schematics', 'libraries', 'versions', 'node_modules']);
const PACK_TEXT = [
  /(?:^|\/)minecraftinstance\.json$/i,
  /(?:^|\/)assets\/[^/]+\/lang\/[^/]+\.(?:json|lang)$/i,
  /(?:^|\/)patchouli_books\/.+\.json$/i,
  /(?:^|\/)config\/ftbquests\/quests\/.+\.snbt$/i,
  /(?:^|\/)kubejs\/(?:startup|client|server)_scripts\/.+\.(?:js|ts)$/i,
  /(?:^|\/)(?:resourcepacks|config|kubejs|paxi|openloader|tacz)\/.+\.zip$/i,
];

export function skipDir(name: string): boolean {
  return SKIP.has(name.toLowerCase()) || (name.startsWith('.') && name.toLowerCase() !== '.minecraft');
}

const isPackFile = (p: string) => /\.(zip|mrpack)$/i.test(p);

export async function toUploads(picked: Picked[]): Promise<File[]> {
  const direct: File[] = [];
  const text: Picked[] = [];
  for (const p of picked) {
    const inFolder = p.path.includes('/');
    if (!inFolder) direct.push(p.file); // chosen by hand: let the server explain when it is the wrong kind
    else if (p.path.split('/').slice(1, -1).some(skipDir)) continue; // the picked folder itself may have any name
    else if (/\.jar$/i.test(p.path)) {
      if (/(?:^|\/)mods\//i.test(p.path) || p.path.split('/').length === 2) direct.push(p.file);
    } else if (PACK_TEXT.some((re) => re.test(p.path))) text.push(p);
    else if (isPackFile(p.path) && p.path.split('/').length === 2) direct.push(p.file);
  }
  if (text.length) direct.push(await zipFolder(text));
  return direct;
}

async function zipFolder(files: Picked[]): Promise<File> {
  const tree: AsyncZippable = {};
  for (const { path, file } of files) tree[path] = [new Uint8Array(await file.arrayBuffer()), { level: 0 }]; // stays on this computer: speed over size
  const data = await new Promise<Uint8Array>((resolve, reject) => zip(tree, (err, out) => (err ? reject(err) : resolve(out))));
  const roots = new Set(files.map((f) => f.path.split('/')[0]!));
  const first = [...roots][0]!;
  const known = /^(config|kubejs|resourcepacks|mods|patchouli_books|assets)$/i;
  return new File([data as BlobPart], `${roots.size === 1 && !known.test(first) ? first : '모드팩 폴더'}.zip`, { type: 'application/zip' });
}

export function fromInput(files: FileList | null): Picked[] {
  return files ? Array.from(files, (file) => ({ path: file.webkitRelativePath || file.name, file })) : [];
}

/** Must be called synchronously inside the drop handler: the browser clears the item list afterwards. */
export function fromDrop(data: DataTransfer): Promise<Picked[]> {
  const entries = Array.from(data.items ?? [])
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry?.() ?? null);
  if (!entries.some((e) => e?.isDirectory)) return Promise.resolve(Array.from(data.files, (file) => ({ path: file.name, file })));
  return Promise.all(entries.map((e) => (e ? walk(e) : []))).then((lists) => lists.flat());
}

async function walk(entry: FileSystemEntry): Promise<Picked[]> {
  const path = entry.fullPath.replace(/^\//, '');
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ path, file }];
  }
  if (path.includes('/') && skipDir(entry.name)) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const out: Picked[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return out; // readEntries returns at most 100 entries per call
    for (const list of await Promise.all(batch.map(walk))) out.push(...list);
  }
}

/** Split uploads so that no single request gets too large. */
export function chunkFiles(files: File[], maxFiles = 20, maxBytes = 200 * 1024 * 1024): File[][] {
  const out: File[][] = [];
  let size = 0;
  for (const f of files) {
    const last = out[out.length - 1];
    if (last && last.length < maxFiles && size + f.size <= maxBytes) {
      last.push(f);
      size += f.size;
    } else {
      out.push([f]);
      size = f.size;
    }
  }
  return out;
}
