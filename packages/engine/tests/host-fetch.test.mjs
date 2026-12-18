// The host's side of a host half's requests to the web (../systems/HostPrograms.ts): each request is handed to
// the world's fetcher and answered once, to the half that asked and to no later one; a request is let go when
// its half ends; a world with no fetcher answers with an error; and the sites asked are counted for the host.
// The half here is a stand-in that says what the test makes it say. The real child is ./hostside-fetch.test.mjs's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostWorld } from './two-worlds.mjs';

const request = (url) => ({ url, method: 'GET', headers: [], body: null });

/** A world whose halves are stand-ins: `halves[n].on` is what the nth half may say, `halves[n].answers` what it was answered. */
async function world(t, fetch) {
  const halves = [];
  const start = (_program, on) => {
    const half = { on, answers: [], stopped: false, tick() {}, event() {}, things() {}, stop() { half.stopped = true; }, fetched(id, answer) { half.answers.push([id, answer]); } };
    halves.push(half);
    return half;
  };
  const one = await hostWorld(t, { source: 'export function init() {}', hostPrograms: { start, ...(fetch ? { fetcher: fetch } : {}) } });
  await one.until(() => halves.length === 1, 5000, 'a half');
  return { ...one, halves };
}

test('a world with no fetcher answers every request with an error, and counts it', async (t) => {
  const one = await world(t);
  one.halves[0].on.asks(1, request('https://example.com/a'));
  assert.deepEqual(one.halves[0].answers, [[1, { error: 'fetch needs a block hosted on Linux (mv-host): this host makes no requests to the web' }]]);
  assert.deepEqual(one.programs.status().fetched, [{ site: 'example.com', requests: 1, failed: 1 }]);
});

test('the fetcher\'s answer goes to the half that asked, and what fails is an error', async (t) => {
  const asked = [];
  const one = await world(t, async (given, signal) => {
    asked.push(given);
    if (given.url.endsWith('/throw')) throw new Error('it broke');
    if (given.url.endsWith('/error')) return { error: 'out of reach' };
    assert.equal(signal.aborted, false);
    return { status: 200, url: given.url, headers: [['a', 'b']], body: new Uint8Array([1, 2]) };
  });
  const { on } = one.halves[0];
  on.asks(1, request('https://a.example/ok'));
  on.asks(2, request('https://a.example/throw'));
  on.asks(3, { ...request('https://b.example/error'), method: 'POST', body: new Uint8Array(3) });
  await one.until(() => one.halves[0].answers.length === 3, 5000, 'three answers');
  const answers = new Map(one.halves[0].answers);
  assert.deepEqual(answers.get(1), { status: 200, url: 'https://a.example/ok', headers: [['a', 'b']], body: new Uint8Array([1, 2]) });
  assert.deepEqual(answers.get(2), { error: 'it broke' });
  assert.deepEqual(answers.get(3), { error: 'out of reach' });
  assert.equal(asked[2].body.length, 3, 'the request reached the fetcher as the half asked it');
  assert.deepEqual(one.programs.status().fetched, [{ site: 'a.example', requests: 2, failed: 1 }, { site: 'b.example', requests: 1, failed: 1 }]);
});

test('a request is let go when its half ends, and its answer is not handed to the next half', async (t) => {
  const signals = [];
  let answerLate;
  const one = await world(t, (_given, signal) => {
    signals.push(signal);
    return new Promise((done) => { answerLate = () => done({ status: 200, url: 'https://late.example/', headers: [], body: new Uint8Array(0) }); });
  });
  one.halves[0].on.asks(1, request('https://late.example/'));
  assert.equal(signals.length, 1);
  // Another version comes into force: the first half is stopped and another started.
  one.write('export function init() { /* another */ }');
  await one.until(() => one.halves.length === 2, 10_000, 'the second half');
  assert.equal(one.halves[0].stopped, true);
  assert.equal(signals[0].aborted, true, 'the request of a half that ended is let go');
  answerLate();
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(one.halves[0].answers, [], 'a half that was stopped hears nothing more');
  assert.deepEqual(one.halves[1].answers, [], 'the next half is not answered what it did not ask');
  // What the first half says now is not heard either.
  one.halves[0].on.asks(2, request('https://late.example/'));
  assert.equal(signals.length, 1);
});

test('the status names at most 16 sites, the most asked first, and sums the rest as others', async (t) => {
  const one = await world(t);
  let id = 0;
  for (let n = 0; n < 20; n += 1) {
    for (let times = 0; times <= n; times += 1) one.halves[0].on.asks((id += 1), request(`https://site${n}.example/`));
  }
  const fetched = one.programs.status().fetched;
  assert.equal(fetched.length, 16);
  assert.deepEqual(fetched[0], { site: 'site19.example', requests: 20, failed: 20 });
  assert.deepEqual(fetched[14], { site: 'site5.example', requests: 6, failed: 6 });
  assert.deepEqual(fetched[15], { site: 'others', requests: 1 + 2 + 3 + 4 + 5, failed: 15 });
});
