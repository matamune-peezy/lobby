// The host half's store in a file: what is written is read again after the file is closed and opened, a
// read is never behind a write, and a file that is no store stops the host instead of being written over.

import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { Refusal } from '../src/errors.ts';
import { defaultStorePath, openStore } from '../src/store.ts';
import { tempDir } from './helpers.mjs';

const IDENTITY = '0123456789abcdef'.repeat(4);
const sorted = (store) => store.read().sort(([a], [b]) => (a < b ? -1 : 1));

/** Opening the store at `path` is refused with status 2, with a message that passes `says`. */
function refused(path, says) {
  assert.throws(() => openStore(path), (error) => {
    assert.ok(error instanceof Refusal, String(error));
    assert.equal(error.status, 2);
    assert.match(error.message, says);
    return true;
  });
}

test('the default store is named by the identity, in XDG_DATA_HOME or else in ~/.local/share', () => {
  assert.equal(defaultStorePath({ XDG_DATA_HOME: '/data', HOME: '/home/a' }, IDENTITY), '/data/metaverse/0123456789abcdef.store');
  assert.equal(defaultStorePath({ HOME: '/home/a' }, IDENTITY), '/home/a/.local/share/metaverse/0123456789abcdef.store');
  // A relative XDG_DATA_HOME is not one, as the XDG rules say.
  assert.equal(defaultStorePath({ XDG_DATA_HOME: 'data', HOME: '/home/a' }, IDENTITY), '/home/a/.local/share/metaverse/0123456789abcdef.store');
  // A user without a home is told what to name, and may name it.
  const none = () => undefined;
  assert.equal(defaultStorePath({ XDG_DATA_HOME: '/data' }, IDENTITY, none), '/data/metaverse/0123456789abcdef.store');
  assert.throws(() => defaultStorePath({}, IDENTITY, none), { name: 'Refusal', message: /--store, or set XDG_DATA_HOME/ });
  assert.notEqual(defaultStorePath({ HOME: '/h' }, 'fe'.repeat(32)), defaultStorePath({ HOME: '/h' }, IDENTITY));
});

test('what is written is kept across a close and an open, and null takes a key away', async (t) => {
  const path = join(await tempDir(t), 'a', 'b', 'host.store');
  const store = openStore(path);
  assert.deepEqual(store.read(), []);
  store.write('lamp', '{"on":true}');
  store.write('count', '1');
  store.write('count', '2');
  store.write('gone', '"soon"');
  store.write('gone', null);
  store.write('back', '"x"');
  store.write('back', null);
  store.write('back', '"y"');
  store.write('ünïcode 🔑', JSON.stringify({ text: 'é\u0000\n' }));
  store.close();
  // The folder is made for it, the file is its owner's alone, and closing twice or writing after it does nothing.
  assert.equal(((await stat(path)).mode & 0o777).toString(8), '600');
  store.close();
  store.write('late', '1');

  const again = openStore(path);
  t.after(() => again.close());
  assert.deepEqual(sorted(again), [['back', '"y"'], ['count', '2'], ['lamp', '{"on":true}'], ['ünïcode 🔑', JSON.stringify({ text: 'é\u0000\n' })]]);
  again.write('lamp', null);
  again.close();
  const third = openStore(path);
  assert.deepEqual(sorted(third), [['back', '"y"'], ['count', '2'], ['ünïcode 🔑', JSON.stringify({ text: 'é\u0000\n' })]]);
  third.close();
});

test('a read reflects every write at once, and the file has them within a flush', async (t) => {
  const path = join(await tempDir(t), 'host.store');
  const warned = [];
  const store = openStore(path, (line) => warned.push(line), 50);
  t.after(() => store.close());
  const onDisk = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare('SELECT key, json FROM kept ORDER BY key').all().map(({ key, json }) => [key, json]);
    } finally {
      db.close();
    }
  };
  store.write('a', '1');
  store.write('b', '[1,2]');
  assert.deepEqual(sorted(store), [['a', '1'], ['b', '[1,2]']]);
  assert.deepEqual(onDisk(), [], 'a write reached the file before its flush');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(onDisk(), [['a', '1'], ['b', '[1,2]']]);
  store.write('a', null);
  assert.deepEqual(sorted(store), [['b', '[1,2]']]);
  store.flush();
  assert.deepEqual(onDisk(), [['b', '[1,2]']]);
  // Large values go whole: a value may be 64 KiB.
  const large = JSON.stringify('x'.repeat(64 * 1024 - 2));
  store.write('large', large);
  store.flush();
  assert.equal(onDisk().find(([key]) => key === 'large')?.[1], large);
  assert.deepEqual(warned, []);
});

test('a change that comes alone is in the file at once, and those that follow it within a second wait for the second', async (t) => {
  const path = join(await tempDir(t), 'host.store');
  const store = openStore(path, () => {}, 400);
  t.after(() => store.close());
  const onDisk = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare('SELECT key, json FROM kept ORDER BY key').all().map(({ key, json }) => [key, json]);
    } finally {
      db.close();
    }
  };
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // The writes of one turn go together, in one transaction, as soon as the turn is over.
  store.write('first', '1');
  store.write('also', '2');
  await pause(20);
  assert.deepEqual(onDisk(), [['also', '2'], ['first', '1']]);
  store.write('next', '3');
  await pause(100);
  assert.deepEqual(onDisk(), [['also', '2'], ['first', '1']], 'a change within the wait went to the file before it');
  await pause(400);
  assert.deepEqual(onDisk(), [['also', '2'], ['first', '1'], ['next', '3']]);
});

test('a file that is no store is refused and left as it was', async (t) => {
  const dir = await tempDir(t);
  const text = join(dir, 'text.store');
  const garbage = 'not a database at all, and nothing a host should start empty over. '.repeat(40);
  await writeFile(text, garbage);
  refused(text, new RegExp(`^the store ${text} cannot be used: file is not a database$`));
  assert.equal(await readFile(text, 'utf8'), garbage);

  // Another program's database is not written into either.
  const other = join(dir, 'other.db');
  const db = new DatabaseSync(other);
  db.exec('CREATE TABLE notes (text TEXT)');
  db.close();
  refused(other, /cannot be used: it is a database, but not a block's store$/);

  // A folder where the file would be, and a file where its folder would be.
  refused(dir, /cannot be used/);
  refused(join(text, 'inside.store'), /^the store .* cannot be used: it cannot be made \(E[A-Z]+\)$/);
});
