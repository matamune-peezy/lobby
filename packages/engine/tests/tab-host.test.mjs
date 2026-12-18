// What a tab has of its own for hosting a block (../extras/tab/TabHost.ts): the folder it serves, the clock it goes by,
// and the door it turns. The host itself, the check and the program's host half need a browser and are tried in
// apps/web/tests/own-block.mjs. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { KeptFolder, OpenedFolder, TabFolder, filesPicked, resized, sizeIn } = await import('../extras/tab/TabFolder.ts');
const { withFront } = await import('../systems/ClientOwnBlock.ts');
const { World } = await import('../World.ts');
const { HostTicker } = await import('../systems/HostTicker.ts');

const bytes = (text) => new TextEncoder().encode(text);
const text = (bytes) => new TextDecoder().decode(bytes);
const STARTER = new URL('../../../dev/blocks/starter/', import.meta.url);
const starter = () => new Map(['block.json', 'main.js'].map((name) => [name, new Uint8Array(readFileSync(new URL(name, STARTER)))]));

/** A folder as a browser hands it over, made of this map: names, or maps for the folders in it. Whatever is written goes into the map. */
function handle(files, name = 'garden') {
  const missing = () => { throw new DOMException('not there', 'NotFoundError'); };
  return {
    name,
    async getDirectoryHandle(part) {
      const inner = files.get(part);
      if (inner === undefined) missing();
      if (!(inner instanceof Map)) throw new DOMException('a file', 'TypeMismatchError');
      return handle(inner, part);
    },
    async getFileHandle(part, { create = false } = {}) {
      if (!files.has(part) && !create) missing();
      if (files.get(part) instanceof Map) throw new DOMException('a folder', 'TypeMismatchError');
      if (!files.has(part)) files.set(part, '');
      return {
        getFile: async () => new File([files.get(part)], part, { lastModified: 7 }),
        createWritable: async () => ({ write: async (data) => void files.set(part, typeof data === 'string' ? data : text(data)), close: async () => {} }),
      };
    },
  };
}

test('a block.json is given another size and keeps all else', () => {
  const before = bytes('{ "size": [12, 6, 12], "main": "garden.js", "files": ["garden.js", "more.js"] }');
  const after = resized(before, [20, 8, 10]);
  assert.deepEqual(sizeIn(after), [20, 8, 10]);
  assert.deepEqual(JSON.parse(text(after)), { size: [20, 8, 10], main: 'garden.js', files: ['garden.js', 'more.js'] });
  assert.match(text(after), /"size": \[20, 8, 10\],\n/);
  for (const none of [undefined, bytes(''), bytes('{'), bytes('{"size": [1, 2]}'), bytes('{"size": [1, 2, 3], "sise": 1}')]) assert.equal(sizeIn(none), undefined);
});

test('the door of the starter is put in every side, and a program that says nothing of one is left as it is', () => {
  const files = starter();
  for (const side of ['+x', '-x', '-z', '+z']) {
    const turned = withFront(files, side);
    assert.match(text(turned.get('main.js')), new RegExp(`^const FRONT = '\\${side}';$`, 'm'));
    assert.equal(text(turned.get('main.js')).length, text(files.get('main.js')).length, 'nothing else is another');
    assert.equal(turned.get('block.json'), files.get('block.json'));
  }
  const own = new Map([['main.js', bytes('const FRONTAGE = 3; // const FRONT = none')]]);
  assert.equal(withFront(own, '-x').get('main.js'), own.get('main.js'));
});

test('an opened folder is given what it lacks, and the guides in place of what was there', async () => {
  const guides = new Map([['AGENTS.md', bytes('read me')]]);
  const empty = new Map();
  assert.equal(await new OpenedFolder(handle(empty)).furnish(starter(), guides), false);
  assert.deepEqual([...empty.keys()].sort(), ['AGENTS.md', 'block.json', 'main.js']);

  const block = new Map([['block.json', '{ "size": [8, 4, 8], "main": "house.js" }'], ['AGENTS.md', 'mine']]);
  assert.equal(await new OpenedFolder(handle(block)).furnish(starter(), guides), true);
  assert.deepEqual([...block.keys()], ['block.json', 'AGENTS.md'], 'the starter\'s program is not put beside somebody\'s block');
  assert.equal(block.get('AGENTS.md'), 'read me');
});

test('an opened folder is read by the rules of every folder', async () => {
  const folder = new OpenedFolder(handle(new Map([['main.js', 'hello'], ['parts', new Map([['wall.js', 'brick']])]])));
  assert.equal(folder.label, 'garden');
  assert.deepEqual(await folder.look('parts/wall.js'), { modified: 7, length: 5 });
  assert.equal(text((await folder.read('parts/wall.js', 10)).bytes), 'brick');
  assert.deepEqual((await folder.read('main.js', 4)).unusable, { kind: 'too-long', length: 5 });
  assert.deepEqual((await folder.read('roof.js', 10)).unusable, { kind: 'not-found' });
  assert.deepEqual((await folder.read('parts', 10)).unusable, { kind: 'not-a-file' });
  assert.equal(await folder.look('roof.js'), null);
});

test('a host\'s folder is changed for another while it runs, and tells of the size it reads', async () => {
  const kept = new KeptFolder(starter());
  const folder = new TabFolder(kept);
  const sizes = [];
  folder.onsize = (size) => sizes.push(size);
  await folder.read('main.js', 1e6);
  await folder.read('block.json', 1e6);
  const before = await folder.look('main.js');
  kept.set('main.js', bytes('// another'));
  assert.notDeepEqual(await folder.look('main.js'), before);
  folder.source = new OpenedFolder(handle(new Map([['block.json', '{ "size": [30, 9, 20] }']]), 'hall'));
  await folder.read('block.json', 1e6);
  assert.deepEqual(sizes, [[12, 6, 12], [30, 9, 20]]);
  assert.equal(folder.label, 'hall');
  assert.equal(await folder.look('main.js'), null);
});

test('of a folder that is picked once only what the block names is taken', async () => {
  const picked = (path, content) => Object.defineProperty(new File([content], path.split('/').at(-1)), 'webkitRelativePath', { value: path });
  const block = '{ "size": [8, 4, 8], "files": ["main.js", "parts/wall.js", "gone.js"] }';
  const taken = await filesPicked([picked('house/block.json', block), picked('house/main.js', 'a'), picked('house/parts/wall.js', 'b'), picked('house/secret.txt', 'c')]);
  assert.equal(taken.label, 'house');
  assert.deepEqual([...taken.files.keys()], ['block.json', 'main.js', 'parts/wall.js']);
  assert.equal(await filesPicked([picked('house/main.js', 'a')]), undefined);
});

test('a world goes by the clock it is given, from its start to its end', async () => {
  const world = new World();
  world.register('ticker', HostTicker);
  let tick;
  const heard = [];
  await world.init({ tickMs: 50, ticks: (everyMs, each) => {
    heard.push(everyMs);
    tick = each;
    return () => heard.push('stopped');
  } });
  assert.equal(world.frame, 0, 'it ticks when the clock says so and no sooner');
  tick();
  tick();
  assert.equal(world.frame, 2);
  world.destroy();
  assert.deepEqual(heard, [50, 'stopped']);
});
