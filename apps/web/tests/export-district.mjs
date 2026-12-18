// From the checkout root, run node apps/web/tests/export-district.mjs.
// The check runs trusted local folders with Node's privileges. Only inert
// shape records go to the browser. This export has no network client.
// The buildings are the starter, the engine's tests' block folders and every folder of blocks/ (the author's own,
// which git does not hold) that has a block.json. One of those whose outside is not drawn is left out, and said.
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { checkFolder } from '../../../packages/engine/tests/check-outside.mjs';

const own = existsSync('blocks') ? readdirSync('blocks').filter(name => existsSync(join('blocks',name,'block.json'))) : [];
const folders = [
  'dev/blocks/starter',
  ...readdirSync('packages/engine/tests/blocks').map(name => join('packages/engine/tests/blocks',name)),
  ...own.map(name => join('blocks',name)),
];
const plots = [];
for (const folder of folders) {
  const name = folder.slice(folder.lastIndexOf('/')+1);
  const found = await checkFolder(folder).catch(error => ({ failed:error }));
  if (!found.outside || found.refused || found.failed) {
    if (!folder.startsWith('blocks/')) throw Error('Invalid exterior for '+folder);
    console.log('left out: '+folder+' has no outside that is drawn');
    continue;
  }
  const { buffer, vertices, triangles } = found.outside;
  plots.push({ name, size:found.size, vertices, triangles, records:[...new Uint8Array(buffer)] });
}

const outDir = await mkdtemp(join(tmpdir(),'lobby-district-'));
await build({
  root: resolve('apps/web'),
  configFile: false,
  publicDir: false,
  resolve: { dedupe:['three'] },
  build: {
    target: 'es2022',
    outDir,
    emptyOutDir: false,
    rollupOptions: { input:resolve('apps/web/tests/district.html') },
  },
});
await rename(join(outDir,'tests/district.html'),join(outDir,'index.html'));
await writeFile(join(outDir,'blocks.json'),JSON.stringify(plots));
console.log('To view the district and the examples, run');
console.log('python3 -m http.server 17854 --bind 127.0.0.1 --directory '+JSON.stringify(outDir));
