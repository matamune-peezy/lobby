// The crash guard's answer to a lost graphics device (../sandbox/guard.ts `lost`): an owner drawn at one loss
// is only remembered, and is blamed when it is drawn at a second within `SUSPECT_MS`. Each page of a tab is a
// fresh copy of the module over one store, as the page after a reload is, and tells when it began: a tab
// open at a loss that tells of it after another tab did tells of the same loss. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

/** The browser's store, shared by every page of the test, as one browser's localStorage is. */
class Store {
  items = new Map();
  get length() { return this.items.size; }
  key(at) { return [...this.items.keys()][at] ?? null; }
  getItem(key) { return this.items.has(key) ? this.items.get(key) : null; }
  setItem(key, value) { this.items.set(key, String(value)); }
  removeItem(key) { this.items.delete(key); }
  clear() { this.items.clear(); }
}
const store = new Store();
Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true });
// No Web Locks, so the guard reads every other page's key as a dead page's; this test writes no such key.
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.addEventListener ??= () => {};

let pages = 0;
/**
 * A page loaded anew: the guard as that page loads it, with what the store keeps. Its `lost` tells when
 * the page began, as the page does: now, or `began` for a tab that was open already.
 */
async function page(began = Date.now()) {
  const guard = await import(`../sandbox/guard.ts?page=${++pages}`);
  await guard.settled;
  return { ...guard, lost: (owners) => guard.lost(owners, began) };
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const [A, B, C] = ['a1', 'b1', 'c1'].map((head) => head.padEnd(64, '0'));
const MINUTE = 60_000;

/** Moves what the store keeps for the lost GPU back by `ms`, as if that much time had gone by since. */
function age(ms) {
  for (const key of ['mv.gpu-suspect', 'mv.gpu-blame']) {
    const times = JSON.parse(store.getItem(key) ?? '{}');
    for (const [owner, kept] of Object.entries(times)) {
      if (typeof kept === 'number') times[owner] = kept - ms;
      else times[owner] = { since: kept.since - ms, until: kept.until - ms };
    }
    if (Object.keys(times).length > 0) store.setItem(key, JSON.stringify(times));
  }
}

test('the window is the time a blamed owner is kept out', async () => {
  const guard = await page();
  assert.equal(guard.SUSPECT_MS, guard.CRASH_SKIP_MS);
  assert.equal(guard.SUSPECT_MS, 10 * MINUTE);
});

test('one loss blames nobody, and is remembered across the reload', async (t) => {
  t.after(() => store.clear());
  const first = await page();
  assert.deepEqual(first.lost([A]), []);
  assert.equal(first.skippedFor(A), 0);
  assert.equal(first.stoppedGpu(A), false);
  assert.deepEqual(first.skipped(), []);
  const next = await page();
  assert.equal(next.skippedFor(A), 0);
  assert.ok(JSON.parse(store.getItem('mv.gpu-suspect'))[A].until > Date.now() + 9 * MINUTE, 'the owner drawn at the loss is not remembered');
});

test('a second loss in the same block blames it, in that page and the next', async (t) => {
  t.after(() => store.clear());
  (await page()).lost([A]);
  // The page did not load itself again (the second loss came within two minutes): it blames all the same.
  const second = await page();
  assert.deepEqual(second.lost([A]), [A]);
  assert.ok(second.skippedFor(A) > 9 * MINUTE);
  assert.equal(second.stoppedGpu(A), true);
  const next = await page();
  assert.ok(next.skippedFor(A) > 9 * MINUTE);
  assert.equal(next.stoppedGpu(A), true);
  assert.deepEqual(next.skipped().map(([owner]) => owner), [A]);
});

test('a loss in one block and then one in another blames neither', async (t) => {
  t.after(() => store.clear());
  (await page()).lost([A]);
  assert.deepEqual((await page()).lost([B]), []);
  const next = await page();
  assert.equal(next.skippedFor(A), 0);
  assert.equal(next.skippedFor(B), 0);
});

test('only the owners drawn at both losses are blamed', async (t) => {
  t.after(() => store.clear());
  (await page()).lost([A, B]);
  assert.deepEqual((await page()).lost([B, C, B]), [B]);
  const next = await page();
  assert.equal(next.skippedFor(A), 0);
  assert.ok(next.skippedFor(B) > 9 * MINUTE);
  assert.equal(next.skippedFor(C), 0);
});

test('a loss at which an owner was not drawn does not make it forgotten', async (t) => {
  t.after(() => store.clear());
  (await page()).lost([A]);
  (await page()).lost([B]);
  assert.deepEqual((await page()).lost([A]), [A]);
  assert.deepEqual((await page()).lost([B]), [B]);
});

test('one loss heard by two tabs that both drew the block blames nobody, whichever tells first', async (t) => {
  t.after(() => store.clear());
  for (const order of [[0, 1], [1, 0]]) {
    // Both tabs were open a minute before the browser ended its GPU process.
    const tabs = [await page(Date.now() - MINUTE), await page(Date.now() - MINUTE)];
    for (const at of order) assert.deepEqual(tabs[at].lost([A]), []);
    const next = await page();
    assert.equal(next.skippedFor(A), 0);
    store.clear();
  }
});

test('the page loaded anew after a loss that two tabs heard blames the block at its own loss', async (t) => {
  t.after(() => store.clear());
  const open = Date.now() - MINUTE;
  (await page(open)).lost([A]);
  await sleep(5);
  const anew = await page();
  await sleep(5);
  // The other tab hears of the same loss only now, after the page loaded anew began: it does not count
  // as a loss of its own, and does not move the time the owner was first told at.
  assert.deepEqual((await page(open)).lost([A]), []);
  await sleep(5);
  assert.deepEqual(anew.lost([A]), [A]);
  assert.ok((await page()).skippedFor(A) > 9 * MINUTE);
});

test('a page that was open at a loss does not blame at its own later one, and the next page does', async (t) => {
  t.after(() => store.clear());
  const open = Date.now() - MINUTE;
  (await page()).lost([A]);
  await sleep(5);
  assert.deepEqual((await page(open)).lost([A]), []);
  await sleep(5);
  assert.deepEqual((await page()).lost([A]), [A]);
});

test('a second loss after the window blames nobody, and starts it again', async (t) => {
  t.after(() => store.clear());
  (await page()).lost([A]);
  age(10 * MINUTE + 1000);
  assert.deepEqual((await page()).lost([A]), []);
  assert.equal((await page()).skippedFor(A), 0);
  age(9 * MINUTE);
  assert.deepEqual((await page()).lost([A]), [A]);
});

test('the blame ends after ten minutes, and the owner is drawn afresh', async (t) => {
  t.after(() => store.clear());
  (await page()).lost([A]);
  (await page()).lost([A]);
  age(10 * MINUTE + 1000);
  const later = await page();
  assert.equal(later.skippedFor(A), 0);
  assert.equal(later.stoppedGpu(A), false);
  assert.deepEqual(later.lost([A]), []);
});

test('a store that cannot be read is no memory, and throws nothing', async (t) => {
  t.after(() => store.clear());
  store.setItem('mv.gpu-suspect', 'not json');
  store.setItem('mv.gpu-blame', '[1, 2]');
  assert.deepEqual((await page()).lost([A]), []);
  store.setItem('mv.gpu-suspect', JSON.stringify({ [A]: 'later', [B]: { since: Date.now() - MINUTE, until: Date.now() + MINUTE }, [C]: Date.now() + MINUTE }));
  assert.deepEqual((await page()).lost([A, B, C]), [B]);
  assert.deepEqual((await page()).lost([A]), [A]);
});
