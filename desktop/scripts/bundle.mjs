// Builds desktop/app: the self-contained app folder that Electron runs and electron-builder packs.
// The server resolves its files relative to its own location ('../../assets', '../../web/dist'),
// so the bundle sits two levels deep (out/main/) next to copies of those folders.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const desktop = path.resolve(import.meta.dirname, '..');
const root = path.resolve(desktop, '..');
const out = path.join(desktop, 'app');
const web = path.join(root, 'apps/web/dist');
if (!existsSync(path.join(web, 'index.html'))) {
  console.error('apps/web/dist가 없습니다. 저장소 루트에서 `npm run build`를 먼저 실행하세요.');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [path.join(desktop, 'src/main.ts')],
  outfile: path.join(out, 'out/main/index.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  define: { 'import.meta.dirname': '__dirname' },
  legalComments: 'linked',
  logLevel: 'warning',
});
cpSync(web, path.join(out, 'web/dist'), { recursive: true });
cpSync(path.join(root, 'apps/server/assets'), path.join(out, 'assets'), { recursive: true });

const { name, version, description, author, license } = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));
writeFileSync(
  path.join(out, 'package.json'),
  JSON.stringify({ name, productName: 'MC Mod Translator', version, description, author, license, main: 'out/main/index.cjs' }, null, 2),
);
console.log(`bundled -> ${out}`);
