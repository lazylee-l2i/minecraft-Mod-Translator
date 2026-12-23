// Builds assets/vanilla_en_us.bin: short hashes of vanilla Minecraft's English strings, used to recognize
// (and leave out) untouched vanilla text that modpacks copy into their own files. The text itself is never shipped.
// Usage: node scripts/vanilla-hashes.mjs <dir with en_us files of several versions, e.g. 1.20.1.json 1.12.2.lang>
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/vanilla-hashes.mjs <dir>');
const hashes = new Set();
for (const f of readdirSync(dir)) {
  const text = readFileSync(path.join(dir, f), 'utf8');
  const pairs = f.endsWith('.json')
    ? Object.entries(JSON.parse(text))
    : text.split(/\r?\n/).filter((l) => l.indexOf('=') > 0).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]);
  for (const [k, v] of pairs) hashes.add(createHash('sha1').update(`${k}\0${v}`).digest().readUInt32BE(0));
}
const sorted = Uint32Array.from(hashes).sort();
const out = Buffer.alloc(sorted.length * 4);
sorted.forEach((h, i) => out.writeUInt32BE(h, i * 4));
writeFileSync(path.join(import.meta.dirname, '../assets/vanilla_en_us.bin'), out);
console.log(`${sorted.length} strings, ${out.length} bytes`);
