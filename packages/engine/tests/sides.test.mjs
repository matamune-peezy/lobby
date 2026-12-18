// Which side runs a file is said by its name: `Client...` is the page's, `Host...` a block's host's, and a
// system with neither is both's. The entities are the page's, whatever they are called. A page can also run a
// host beside itself, for its person's own block, and `Tab...` is what that one is made of: through those files
// alone does a page come to what is a host's. This follows every import from both programs' own sources and holds the
// engine to it, so that a change for the one never reaches the other by accident. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ENGINE = fileURLToPath(new URL('..', import.meta.url));
const APPS = join(ENGINE, '..', '..', 'apps');

/** Every file below this folder. */
const below = (folder) => readdirSync(folder, { recursive: true }).map((name) => join(folder, name)).filter((path) => statSync(path).isFile());

/** The file that `named` is when `from` names it, or undefined for a package or a file that is built. */
function found(from, named) {
  const path = named.startsWith('mv-engine/') ? join(ENGINE, named.slice('mv-engine/'.length)) : join(dirname(from), named);
  return ['', '.ts', '.js', '.mjs'].map((extension) => path + extension).find((file) => existsSync(file) && statSync(file).isFile());
}

/** What a host in a tab is made of. */
const ofTab = (file) => /^Tab/.test(basename(file)) && !file.includes(`${sep}ui${sep}`);

/** The files of the engine these files come to: by import, types and workers too, and by being read as text. It stops before those that are `left` out. */
function reached(starts, left = () => false) {
  const seen = new Set(), open = [...starts];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    if (seen.has(file) || !/\.(ts|js|mjs)$/.test(file)) continue;
    seen.add(file);
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    for (const [, named] of code.matchAll(/(?:\bfrom|\bimport|\bimport\(|\bURL\(|\bread\()\s*['"]((?:\.{1,2}|mv-engine)\/[^'"?]+)/g)) {
      const next = found(file, named);
      if (next && !next.includes('node_modules') && !left(next)) open.push(next);
    }
  }
  return new Set([...seen].map((file) => relative(ENGINE, file)).filter((file) => !file.startsWith('..')));
}

const page = reached([join(ENGINE, 'createClientWorld.ts'), ...below(join(APPS, 'web', 'src'))], ofTab);
const tab = reached(below(join(ENGINE, 'extras')).filter(ofTab));
const host = reached([join(ENGINE, 'createHostWorld.ts'), ...below(join(APPS, 'host', 'src')), ...below(join(APPS, 'host', 'bin'))]);

/** Whose a file is by its name alone: 'client', 'host', or undefined where the name says nothing. */
const named = (file) => (/^(createClient|entities\/|ui\/)/.test(file) || /^Client/.test(basename(file)) ? 'client'
  : /^(createHost|sandbox\/hostside\/)/.test(file) || /^Host/.test(basename(file)) ? 'host' : undefined);

test('the page comes to nothing of the host, and the host to nothing of the page', () => {
  // Both are followed far enough for this to mean something.
  for (const file of ['systems/ClientPrograms.ts', 'systems/Network.ts', 'entities/Entity.ts', 'sandbox/gate.ts', 'sandbox/inside/app.js']) assert.ok(page.has(file), `the page does not come to ${file}`);
  for (const file of ['systems/HostPrograms.ts', 'systems/Network.ts', 'sandbox/hostside/gate-thread.ts', 'sandbox/inside/app.js']) assert.ok(host.has(file), `the host does not come to ${file}`);
  assert.deepEqual([...page].filter((file) => named(file) === 'host'), []);
  assert.deepEqual([...host].filter((file) => named(file) === 'client'), []);
  assert.ok(tab.has('createHostWorld.ts') && tab.has('extras/tab/TabFolder.ts'));
  assert.deepEqual([...host].filter((file) => ofTab(file)), []);
});

test('a system says in its name who runs it, and the page runs the entities', () => {
  for (const path of ['systems', 'entities'].flatMap((folder) => readdirSync(join(ENGINE, folder)).map((file) => `${folder}/${file}`))) {
    const runs = page.has(path) ? (host.has(path) ? undefined : 'client') : host.has(path) ? 'host' : 'nobody';
    assert.equal(named(path), runs, `${path} is run by ${runs ?? 'both'}`);
  }
});
