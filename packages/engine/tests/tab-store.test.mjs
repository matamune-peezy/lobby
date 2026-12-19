// What a tab keeps for good of its block's program (../extras/tab/TabStore.ts): read whole before it is handed
// over, never behind a write, written in one transaction soon after, and in memory alone where the browser keeps
// nothing. IndexedDB is played by a small stand-in that does what the store asks of it. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { forgetTabStore, openTabStore, tabStoreName } = await import('../extras/tab/TabStore.ts');

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sorted = (store) => store.read().sort(([a], [b]) => (a < b ? -1 : 1));

/** Orders two keys as IndexedDB does, for the strings and arrays a store uses: an array after every string. */
function compare(a, b) {
  const rank = (key) => (Array.isArray(key) ? 1 : 0);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (!Array.isArray(a)) return a < b ? -1 : a > b ? 1 : 0;
  for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
    const order = compare(a[at], b[at]);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** IndexedDB as far as the store goes: one database of tables, each a map of keys, and how many transactions wrote. */
function fakeIndexedDB() {
  const tables = new Map();
  const counts = { writes: 0 };
  const request = (work) => {
    const asked = {};
    setTimeout(() => {
      asked.result = work();
      asked.onsuccess?.();
    });
    return asked;
  };
  const database = {
    transaction(name, mode = 'readonly') {
      const rows = tables.get(name);
      const transaction = {};
      if (mode === 'readwrite') counts.writes += 1;
      const inRange = (range) => [...rows.values()].filter(({ key }) => compare(key, range.lower) >= 0 && compare(key, range.upper) <= 0).sort((a, b) => compare(a.key, b.key));
      transaction.objectStore = () => ({
        getAllKeys: (range) => request(() => inRange(range).map(({ key }) => key)),
        getAll: (range) => request(() => inRange(range).map(({ value }) => value)),
        put: (value, key) => void rows.set(JSON.stringify(key), { key, value }),
        delete(key) {
          if (key.lower) for (const row of inRange(key)) rows.delete(JSON.stringify(row.key));
          else rows.delete(JSON.stringify(key));
        },
      });
      setTimeout(() => setTimeout(() => transaction.oncomplete?.()));
      return transaction;
    },
  };
  globalThis.IDBKeyRange = { bound: (lower, upper) => ({ lower, upper }) };
  globalThis.indexedDB = {
    open() {
      const opening = {};
      setTimeout(() => {
        opening.result = database;
        if (tables.size === 0) {
          opening.onupgradeneeded?.();
        }
        opening.onsuccess?.();
      });
      return opening;
    },
  };
  database.createObjectStore = (name) => void tables.set(name, new Map());
  return { tables, counts };
}

test('the name of a store tells nothing of the seed, and is one for one seed', () => {
  const seed = new Uint8Array(32).fill(7);
  const name = tabStoreName(seed);
  assert.match(name, /^[0-9a-f]{32}$/);
  assert.equal(tabStoreName(new Uint8Array(32).fill(7)), name);
  assert.notEqual(tabStoreName(new Uint8Array(32).fill(8)), name);
  assert.ok(!name.includes('07070707'), 'the name holds the seed');
});

// This one comes first: the store keeps its database once it was opened.
test('a browser that keeps nothing gets a store in memory, and is told so once', async () => {
  assert.equal(typeof indexedDB, 'undefined');
  const warned = [];
  const warn = console.warn;
  console.warn = (...words) => warned.push(words.join(' '));
  try {
    const store = await openTabStore('a');
    store.write('k', '1');
    store.write('j', '[2]');
    store.write('k', null);
    assert.deepEqual(store.read(), [['j', '[2]']]);
    store.close();
    assert.equal(warned.length, 1);
    assert.match(warned[0], /keeps nothing/);
    assert.deepEqual((await openTabStore('a')).read(), []);
  } finally {
    console.warn = warn;
  }
});

test('what is written is read at once, written in one transaction soon after, and there for the next store', async () => {
  const { tables, counts } = fakeIndexedDB();
  const store = await openTabStore('mine');
  assert.deepEqual(store.read(), []);
  store.write('lamp', '{"on":true}');
  store.write('count', '1');
  store.write('count', '2');
  store.write('gone', '"soon"');
  store.write('gone', null);
  assert.deepEqual(sorted(store), [['count', '2'], ['lamp', '{"on":true}']]);
  assert.equal(counts.writes, 0, 'a write went out at once');
  await later(400);
  assert.equal(counts.writes, 1, 'the writes were not one transaction');
  assert.deepEqual([...tables.get('kept').values()].map(({ key, value }) => [key, value]).sort(), [[['mine', 'count'], '2'], [['mine', 'lamp'], '{"on":true}']]);

  // Another block's store is apart, and closing writes what waits at once.
  const other = await openTabStore('theirs');
  other.write('lamp', 'false');
  other.close();
  other.write('late', '1');
  store.write('lamp', null);
  store.close();
  await later(20);
  assert.equal(counts.writes, 3);

  const again = await openTabStore('mine');
  assert.deepEqual(again.read(), [['count', '2']]);
  assert.deepEqual((await openTabStore('theirs')).read(), [['lamp', 'false']]);
  again.close();
});

test('the original block keeps its old store and forgetting another deletes only its own keys', async () => {
  const seed = new Uint8Array(32).fill(8);
  assert.equal(tabStoreName(seed, 'own'), tabStoreName(seed));
  for (const id of ['own', 'studio', 'garden']) {
    const store = await openTabStore(tabStoreName(seed, id));
    store.write('name', id);
    store.close();
  }
  await forgetTabStore(seed, 'studio');
  for (const id of ['own', 'studio', 'garden']) {
    const store = await openTabStore(tabStoreName(seed, id));
    assert.deepEqual(store.read(), id === 'studio' ? [] : [['name', id]]);
    store.close();
  }
});
