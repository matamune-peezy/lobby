// The store of a host half, through the real child process and its gate (../sandbox/hostside): what the
// host keeps comes down before the program loads, and what the program changes comes up whole, also a
// value of nearly the most one may be, whose quotes a line's own quoting doubles. The runtime's own rules
// and the gate's rows are ./program-store.test.mjs's.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { run, stopAll, written } from './hostside.mjs';

after(stopAll);

const MAX_STORE_VALUE_BYTES = 65536;

test('what the host keeps is there before init, and what the program changes comes up in order', async () => {
  // Some 2 MiB kept, in values of every size, so that it comes down in many pieces.
  const saved = [['count', '41'], ['nested', '{"a":[1,{"b":"é"}]}'], ['quotes', JSON.stringify('"'.repeat(30_000))]];
  for (let n = 0; n < 64; n += 1) saved.push([`bulk/${String(n).padStart(2, '0')}`, JSON.stringify('b'.repeat(n * 1000))]);
  const one = run({ ...written(`import { app, store } from 'mv';
    export function init() {
      app.state.seen = { count: store.get('count'), nested: store.get('nested'), quotes: store.get('quotes').length, keys: store.keys('bulk/').length, bytes: store.bytes };
      store.set('count', store.get('count') + 1);
      store.delete('nested');
      store.set('big', '"\\\\'.repeat(${(MAX_STORE_VALUE_BYTES - 4) / 4}));
    }`), saved });
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'share') && all.filter((event) => event[0] === 'store').flatMap((event) => event[1]).length >= 3, 10_000, 'the state and the store');
  stop();
  const seen = JSON.parse(one.of('share')[0][1].set).seen;
  const bytes = saved.reduce((sum, [key, json]) => sum + Buffer.byteLength(key) + Buffer.byteLength(json) + 64, 0);
  assert.deepEqual(seen, { count: 41, nested: { a: [1, { b: 'é' }] }, quotes: 30_000, keys: 64, bytes });
  const changes = one.of('store').flatMap((event) => event[1]);
  assert.deepEqual(changes.map(([key, json]) => [key, json === null ? null : json.length]), [['nested', null], ['count', 2], ['big', MAX_STORE_VALUE_BYTES - 2]]);
  assert.equal(changes[2][1], JSON.stringify('"\\'.repeat((MAX_STORE_VALUE_BYTES - 4) / 4)), 'the largest value, all of it quotes and backslashes, came up whole');
  assert.deepEqual(one.logs().filter((line) => /limit|longer than a line/.test(line)), []);
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('a half that is handed nothing kept starts with an empty store', async () => {
  const one = run(written(`import { app, store } from 'mv';
    export function init() { app.state.seen = { keys: store.keys(), bytes: store.bytes }; }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'share'), 5000, 'the state');
  stop();
  assert.deepEqual(JSON.parse(one.of('share')[0][1].set).seen, { keys: [], bytes: 0 });
  one.host.stop();
});
