// A folder somebody opened for the page (../extras/tab/TabFolder.ts), with a stand-in for what the browser hands over.
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { OpenedFolder } = await import('../extras/tab/TabFolder.ts');

const text = (bytes) => new TextDecoder().decode(bytes);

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

test('an opened folder is read and written, and says why a file cannot be had', async () => {
  const folder = new OpenedFolder(handle(new Map([['main.js', 'hello'], ['parts', new Map([['wall.js', 'brick']])]])));
  assert.equal(folder.label, 'garden');
  assert.deepEqual(await folder.look('parts/wall.js'), { modified: 7, length: 5 });
  assert.equal(text((await folder.read('parts/wall.js', 10)).bytes), 'brick');
  assert.deepEqual((await folder.read('main.js', 4)).unusable, { kind: 'too-long', length: 5 });
  assert.deepEqual((await folder.read('roof.js', 10)).unusable, { kind: 'not-found' });
  assert.deepEqual((await folder.read('parts', 10)).unusable, { kind: 'not-a-file' });
  assert.equal(await folder.look('roof.js'), null);
  await folder.write('roof.js', 'tiles');
  assert.equal(text((await folder.read('roof.js', 10)).bytes), 'tiles');
});
