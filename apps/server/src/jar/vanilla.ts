import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FILE = path.resolve(import.meta.dirname, '../../assets/vanilla_en_us.bin');
let known: Set<number> | undefined;

function load(): Set<number> {
  const s = new Set<number>();
  if (fs.existsSync(FILE)) {
    const b = fs.readFileSync(FILE);
    for (let i = 0; i + 4 <= b.length; i += 4) s.add(b.readUInt32BE(i));
  }
  return s;
}

/** True for a string that vanilla Minecraft ships unchanged: the game already has its official translation. */
export function isVanillaString(namespace: string, key: string, value: string): boolean {
  if (namespace !== 'minecraft' && namespace !== 'realms') return false;
  known ??= load();
  return known.has(createHash('sha1').update(`${key}\0${value}`).digest().readUInt32BE(0));
}
