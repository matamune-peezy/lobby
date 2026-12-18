// The host half's store: what the runtime inside (../sandbox/inside/app.js) gives a program as `store`,
// and what the gate (../sandbox/checks.ts) lets through of it. The runtime is evaluated in a context of
// its own, as ./contract.test.mjs does, with a clock of the test's; the gate is the real one, before
// one sandbox, with the same clock. The host's process and its disk are ./hostside-store.test.mjs's.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const W = wire.APP_TABLES;
const APP = readFileSync(new URL('../sandbox/inside/app.js', import.meta.url), 'utf8');

const bytes = (text) => Buffer.byteLength(text, 'utf8');
const entry = (key, json) => bytes(key) + (json === null ? 0 : bytes(json)) + W.STORE_ENTRY_BYTES;

/** A copy of the runtime with the test's clock: `store` is the program's, `sent` every message it sent, `pass(ms)` lets time go by and runs the timers that are due. */
function copy(role = 'host', saved = []) {
  const self = {};
  self.self = self;
  createContext(self);
  runInContext(APP, self);
  const sent = [];
  const logs = [];
  let clock = 0;
  let timers = [];
  const made = self.__mv_app({
    role, wire: W, size: [10, 4, 10], limits: wire.LIMITS, saved,
    things: { stateOf: () => ({}), forget() {}, self: {} },
    send: (message) => sent.push({ at: clock, message: JSON.parse(JSON.stringify(message)) }),
    log: (level, line) => logs.push(line), fail: (error) => { throw error; },
    now: () => clock, later: (fn, ms) => timers.push({ at: clock + ms, fn }),
  });
  const pass = (ms) => {
    const until = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > until) break;
      timers = timers.slice(1);
      clock = next.at;
      next.fn();
    }
    clock = until;
  };
  return { store: made.mv.store, settle: made.runtime.settle, sent, logs, pass, stores: () => sent.filter((one) => one.message.t === 'store').map((one) => one.message.list) };
}

/** The real gate before one host's sandbox, with the test's clock: `up(message, at)` hands it a message at that moment and gives what the page was handed, and whether the sandbox was ended. */
function gate(role = 'host', saved) {
  const port = { onmessage: null, postMessage() {}, close() {} };
  const batches = [];
  const ended = [];
  let clock = 0;
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, ops, () => clock);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size: [8, 12, 6], limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32), ...(saved ? { saved } : {}) } });
  return (message, at = clock) => {
    clock = at;
    port.onmessage({ data: message, ports: [] });
    tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const out = batches.splice(0);
    return { out: out.flatMap((b) => b.out), reports: out.flatMap((b) => b.reports.map((r) => r.message)), ended: ended.splice(0).map((e) => e.message ?? e.why ?? e) };
  };
}

test('the host\'s copy starts with what was saved, reads at once, and gives keys in order', () => {
  const { store } = copy('host', [['b', '{"x":[1,2]}'], ['a/2', '"two"'], ['a/1', '1']]);
  const value = store.get('b');
  assert.equal(JSON.stringify(value), '{"x":[1,2]}');
  value.x.push(3);
  assert.equal(JSON.stringify(store.get('b')), '{"x":[1,2]}', 'get gives a copy of its own each time');
  assert.equal(store.get('none'), undefined);
  assert.equal(store.has('a/1'), true);
  assert.deepEqual([...store.keys()], ['a/1', 'a/2', 'b']);
  assert.deepEqual([...store.keys('a/')], ['a/1', 'a/2']);
  assert.equal(store.bytes, entry('b', '{"x":[1,2]}') + entry('a/2', '"two"') + entry('a/1', '1'));
  store.set('a/0', null);
  assert.deepEqual([...store.keys('a/')], ['a/0', 'a/1', 'a/2'], 'a new key is in its place');
  assert.equal(store.get('a/0'), null, 'null is a value');
});

test('changes go up after settle, the latest of a key winning, and those that make the store smaller first', () => {
  const one = copy('host', [['old', '"x"']]);
  one.store.set('n', 1);
  one.store.set('n', 2);
  one.store.set('gone', true);
  one.store.delete('gone');
  one.store.set('big', 'y'.repeat(100));
  one.store.delete('old');
  assert.equal(one.store.delete('old'), false);
  assert.deepEqual(one.stores(), [], 'nothing goes before the runtime settles');
  one.settle();
  // `gone` never reached the gate, so no word of it goes; `old` did, and goes first.
  assert.deepEqual(one.stores(), [[['old', null], ['n', '2'], ['big', `"${'y'.repeat(100)}"`]]]);
  one.settle();
  assert.equal(one.stores().length, 1, 'a settle with nothing new sends nothing');
  one.pass(1000);
  one.store.set('n', 2);
  one.store.set('big', 'y'.repeat(100));
  one.settle();
  one.pass(1000);
  assert.equal(one.stores().length, 1, 'the values the keys hold already went up again');
});

test('the store goes up at its pace: one message in 250 ms, and its bytes at 64 KiB a second', () => {
  const one = copy();
  const big = 'z'.repeat(W.MAX_STORE_VALUE_BYTES - 2);
  for (let n = 0; n < 4; n += 1) one.store.set(`big${n}`, big);
  one.settle();
  one.store.set('small', 1);
  one.settle();
  one.pass(10_000);
  const sent = one.sent.filter((s) => s.message.t === 'store');
  assert.equal(sent.length, 4, 'one big value to a message, and the small one with the next, as it makes the store smaller than a big one');
  assert.deepEqual(sent[1].message.list.map(([key]) => key), ['small', 'big1']);
  for (const s of sent) assert.ok(s.message.list.reduce((sum, [key, json]) => sum + entry(key, json), 0) <= W.MAX_STORE_MESSAGE_BYTES);
  for (let n = 1; n < sent.length; n += 1) {
    const counted = sent[n - 1].message.list.reduce((sum, [key, json]) => sum + entry(key, json), 0);
    assert.ok(sent[n].at - sent[n - 1].at >= Math.max(W.STORE_GAP_MS, (counted / W.STORE_BYTES_A_SECOND) * 1000) - 1e-9, `message ${n} came ${sent[n].at - sent[n - 1].at} ms after the one before`);
  }
});

test('what cannot be kept throws, and nothing of it is kept', () => {
  const { store, settle, stores } = copy();
  assert.throws(() => store.set('', 1), { name: 'TypeError' });
  assert.throws(() => store.set('k'.repeat(W.MAX_STORE_KEY_CHARS + 1), 1), { name: 'TypeError' });
  assert.throws(() => store.set('\ud800', 1), { name: 'TypeError' }, 'half of a surrogate pair is no key');
  assert.throws(() => store.set(5, 1), { name: 'TypeError' });
  assert.throws(() => store.set('k', undefined), /store\.delete/);
  const loop = {};
  loop.loop = loop;
  assert.throws(() => store.set('k', loop), /JSON/);
  assert.throws(() => store.set('k', 'v'.repeat(W.MAX_STORE_VALUE_BYTES - 1)), { name: 'RangeError' });
  store.set('k', 'v'.repeat(W.MAX_STORE_VALUE_BYTES - 2));
  assert.equal(store.bytes, entry('k', `"${'v'.repeat(W.MAX_STORE_VALUE_BYTES - 2)}"`), 'exactly the most a value may be is kept');
  assert.throws(() => store.keys(3), { name: 'TypeError' });
  settle();
  assert.deepEqual(stores().map((list) => list.map(([key]) => key)), [['k']]);
});

test('a store that would count more than 16 MiB refuses what makes it larger, and takes what makes it smaller', () => {
  const value = `"${'v'.repeat(W.MAX_STORE_VALUE_BYTES - 2)}"`;
  const saved = [];
  let total = 0;
  for (let n = 0; total + entry(`k${n}`, value) <= W.MAX_STORE_BYTES; n += 1) {
    saved.push([`k${n}`, value]);
    total += entry(`k${n}`, value);
  }
  const { store } = copy('host', saved);
  assert.equal(store.bytes, total);
  const room = W.MAX_STORE_BYTES - total;
  assert.throws(() => store.set('more', 'x'.repeat(room)), { name: 'RangeError' });
  store.set('more', 'x'.repeat(room - entry('more', '""')));
  assert.equal(store.bytes, W.MAX_STORE_BYTES, 'the store fills to the byte');
  assert.throws(() => store.set('more2', 1), { name: 'RangeError' });
  store.delete('k0');
  store.set('more2', 1);
});

test('a visitor\'s copy has a store, and every part of it throws', () => {
  const { store } = copy('visitor', [['a', '1']]);
  for (const call of [() => store.get('a'), () => store.has('a'), () => store.set('a', 2), () => store.delete('a'), () => store.keys(), () => store.bytes]) {
    assert.throws(call, /the host's: a visitor's copy keeps nothing/);
  }
});

test('the gate lets an honest runtime\'s store through whole, and counts it as the runtime does', () => {
  const value = (n) => JSON.stringify('w'.repeat(n));
  const saved = [['keep', value(10)], ['drop', value(60_000)]];
  const one = copy('host', saved);
  const up = gate('host', saved);
  // Fill the store to the brim in a few shapes of change, and empty part of it again.
  const plan = [];
  for (let n = 0; n < 270; n += 1) plan.push(() => one.store.set(`fill${n}`, 'f'.repeat(W.MAX_STORE_VALUE_BYTES - 200 - (n % 7) * 1000)));
  plan.push(() => one.store.delete('drop'));
  for (let n = 0; n < 3000; n += 1) plan.push(() => one.store.set(`small/${n}`, n));
  for (let n = 0; n < 240; n += 3) plan.push(() => one.store.delete(`fill${n}`));
  for (let n = 0; n < 240; n += 3) plan.push(() => one.store.set(`fill${n}`, 'g'.repeat(W.MAX_STORE_VALUE_BYTES - 100)));
  let refused = 0;
  for (const step of plan) {
    try { step(); } catch (error) { assert.equal(error.name, 'RangeError', String(error)); refused += 1; }
    one.settle();
    one.pass(5);
  }
  one.pass(600_000);
  assert.ok(refused > 0, 'the plan never reached the most a store may count');
  const kept = new Map(saved);
  for (const { at, message } of one.sent) {
    const said = up(message, at);
    assert.deepEqual(said.ended, [], 'the gate ended an honest runtime');
    assert.deepEqual(said.reports, [], 'the gate dropped something of an honest runtime');
    assert.deepEqual(said.out, [message]);
    for (const [key, json] of message.list) {
      if (json === null) kept.delete(key);
      else kept.set(key, json);
    }
  }
  assert.deepEqual([...kept.keys()].sort(), [...one.store.keys()], 'what reached the gate is what the program sees');
  for (const key of one.store.keys()) assert.equal(kept.get(key), JSON.stringify(one.store.get(key)));
});

test('the gate holds a store to the wire: who may send one, its shape, its sizes, its pace and the most a store holds', () => {
  const store = (list) => ({ t: 'store', list });
  // A visitor's sandbox has none.
  assert.notDeepEqual(gate('visitor')(store([])).ended, []);
  const shapes = [
    { t: 'store' }, { t: 'store', list: [], more: 1 }, store('x'), store([['a']]), store([[1, '1']]), store([['a', 1]]), store([['\ud800', '1']]), store([['a', '"\udc00"']]),
  ];
  for (const message of shapes) assert.notDeepEqual(gate()(message).ended, [], `${JSON.stringify(message)} is no breach`);
  // Dropped, and said, but the sandbox goes on.
  const drops = [
    [store([['', '1']]), /a key is empty or longer than 128/],
    [store([['k'.repeat(W.MAX_STORE_KEY_CHARS + 1), '1']]), /a key is empty or longer/],
    [store([['a', '']]), /a value is empty or more than 65536/],
    [store([['a', 'v'.repeat(W.MAX_STORE_VALUE_BYTES + 1)]]), /a value is empty or more than/],
    [store([['a', 'v'.repeat(W.MAX_STORE_VALUE_BYTES)], ['b', 'v'.repeat(2000)]]), /counts more than 67584 bytes/],
    [store(Array.from({ length: 2000 }, (_, n) => [`k${n}`, null])), /brings 2000 changes, more than one can count/],
  ];
  for (const [message, said] of drops) {
    const answer = gate()(message);
    assert.deepEqual(answer.ended, []);
    assert.deepEqual(answer.out, []);
    assert.match(answer.reports.join('\n'), said);
  }
  // The pace: a burst of what the buckets hold, and then one in 250 ms.
  const up = gate();
  let passed = 0;
  for (let n = 0; n < 10; n += 1) passed += up(store([[`k${n}`, '1']]), 0).out.length;
  assert.equal(passed, 1 + 1000 / W.STORE_GAP_MS, 'one message and a second of slack at once');
  assert.equal(up(store([['late', '1']]), W.STORE_GAP_MS - 1).out.length, 0);
  assert.equal(up(store([['late', '1']]), W.STORE_GAP_MS + 1).out.length, 1);
  // The most a store holds, counted from what was saved; one that holds more may still grow smaller.
  const value = 'v'.repeat(W.MAX_STORE_VALUE_BYTES - 10);
  const saved = Array.from({ length: Math.ceil(W.MAX_STORE_BYTES / entry('k000', value)) }, (_, n) => [`k${String(n).padStart(3, '0')}`, value]);
  const full = gate('host', saved);
  assert.match(full(store([['k000', `${value}x`]]), 0).reports.join('\n'), /would hold more than 16777216 bytes/);
  assert.equal(full(store([['k000', null], ['new', value.slice(10)]]), 1000).out.length, 1, 'a change that leaves less than before passes');
});
