// The host half's requests to the web: what the runtime inside (../sandbox/inside/app.js) gives a program as
// `fetch`, and what the gate (../sandbox/checks.ts) lets through of them and of their answers. The runtime is
// evaluated in a context of its own, as ./program-store.test.mjs does; the gate is the real one, before one
// sandbox. The host's process is ./hostside-fetch.test.mjs's.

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

/** A copy of the runtime: `fetch` is the program's, `sent` every message it sent, `down` hands it a message. */
function copy(role = 'host') {
  const self = { URL, TextEncoder, TextDecoder };
  self.self = self;
  createContext(self);
  runInContext(APP, self);
  const sent = [];
  let clock = 0;
  const made = self.__mv_app({
    role, wire: W, size: [10, 4, 10], limits: wire.LIMITS,
    things: { stateOf: () => ({}), forget() {}, self: {} },
    send: (message) => sent.push(message),
    log() {}, fail: (error) => { throw error; },
    now: () => clock, later() {},
  });
  return { fetch: made.mv.fetch, down: made.runtime.down, sent, pass: (ms) => { clock += ms; } };
}

/** What a promise came to: its value, or the message it was rejected with. */
const outcome = (promise) => promise.then((value) => ({ value }), (error) => ({ error: String(error.message ?? error) }));

/** The real gate before one sandbox: `up(message, at)` hands it a message of the sandbox, `net(down)` one of the page, and each gives what came of it. */
function gate(role = 'host') {
  const downs = [];
  const port = { onmessage: null, postMessage: (message) => downs.push(message), close() {} };
  const batches = [];
  const ended = [];
  let clock = 0;
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, ops, () => clock);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size: [8, 12, 6], limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  downs.length = 0;
  const after = () => {
    tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const out = batches.splice(0);
    return { out: out.flatMap((b) => b.out), reports: out.flatMap((b) => b.reports.map((r) => r.message)), ended: ended.splice(0).map((e) => e.message ?? e.why ?? e), downs: downs.splice(0).filter((d) => d.t === 'fetched') };
  };
  return {
    up(message, at = clock) {
      clock = at;
      port.onmessage({ data: message, ports: [] });
      return after();
    },
    net(down) {
      tell({ t: 'net', host: 'h', down });
      return after();
    },
  };
}

const request = (id, more = {}) => ({ t: 'fetch', id, url: 'https://example.com/a?b=c', method: 'GET', headers: [], body: null, ...more });
const answer = (id, more = {}) => ({ t: 'fetched', id, status: 200, url: 'https://example.com/a?b=c', headers: [['content-type', 'application/json']], body: new TextEncoder().encode('{"ok":1}'), ...more });

test('the host\'s copy asks, and is answered with a response it can read', async () => {
  const one = copy();
  const asked = one.fetch('https://example.com/a?b=c', { headers: { Authorization: 'Bearer {{KEY}}', 'X-Two': 2 } });
  const posted = one.fetch('https://example.com/p', { method: 'post', body: 'héllo' });
  assert.deepEqual(one.sent.map((m) => [m.t, m.id, m.method]), [['fetch', 1, 'GET'], ['fetch', 2, 'POST']]);
  assert.deepEqual(JSON.parse(JSON.stringify(one.sent[0].headers)), [['authorization', 'Bearer {{KEY}}'], ['x-two', '2']], 'names in lower case, values as text, a secret\'s name as it is');
  assert.equal(one.sent[0].body, null);
  assert.deepEqual([...one.sent[1].body], [...new TextEncoder().encode('héllo')], 'text goes as UTF-8');
  assert.deepEqual(JSON.parse(JSON.stringify(one.sent[1].headers)), [['content-type', 'text/plain;charset=UTF-8']]);
  one.down({ ...answer(1), headers: [['content-type', 'application/json'], ['x-many', 'a'], ['x-many', 'b']] });
  one.down({ t: 'fetched', id: 2, error: 'the site is out of reach' });
  const got = await asked;
  assert.equal(got.ok, true);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('Content-Type'), 'application/json');
  assert.equal(got.headers.get('x-many'), 'a, b');
  assert.equal(got.headers.get('none'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(await got.json())), { ok: 1 });
  assert.equal(await got.text(), '{"ok":1}');
  assert.equal((await got.arrayBuffer()).byteLength, 8);
  assert.deepEqual(await outcome(posted), { error: 'fetch: the site is out of reach' });
  // A 404 is an answer, not a failure.
  const missing = one.fetch('https://example.com/none');
  one.down(answer(3, { status: 404, body: new Uint8Array(0) }));
  const gone = await missing;
  assert.equal(gone.ok, false);
  assert.equal(gone.status, 404);
  // An answer to nothing that waits is not heard.
  one.down(answer(99));
});

test('a request that cannot go rejects at once, and nothing of it is sent', async () => {
  const one = copy();
  const refused = [
    ['http://example.com/', /https/],
    ['not a url', /no URL/],
    ['https://user:pw@example.com/', /user/],
    [`https://example.com/${'a'.repeat(W.MAX_URL_CHARS)}`, /longer than 2048/],
  ];
  for (const [url, said] of refused) assert.match((await outcome(one.fetch(url))).error, said, url);
  const options = [
    [{ method: 'CONNECT' }, /method/],
    [{ headers: { Cookie: 'a=1' } }, /the host's to set/],
    [{ headers: { 'sec-fetch-mode': 'x' } }, /the host's to set/],
    [{ headers: { 'proxy-authorization': 'x' } }, /the host's to set/],
    [{ headers: { 'bad name': 'x' } }, /no name of a header/],
    [{ headers: { a: 'one\r\ntwo' } }, /line break/],
    [{ headers: { a: 'x'.repeat(W.MAX_FETCH_HEADER_BYTES) } }, /16384 bytes together/],
    [{ headers: Object.fromEntries(Array.from({ length: W.MAX_FETCH_HEADERS + 1 }, (_, n) => [`h${n}`, 'v'])) }, /more than 64 headers/],
    [{ body: 'x' }, /a GET has no body/],
    [{ method: 'POST', body: new Uint8Array(W.MAX_FETCH_BODY_BYTES + 1) }, /more than 65536/],
    [5, /an object/],
  ];
  for (const [given, said] of options) assert.match((await outcome(one.fetch('https://example.com/', given))).error, said, JSON.stringify(given));
  assert.deepEqual(one.sent, []);
  // Exactly the most a body may be goes.
  void one.fetch('https://example.com/', { method: 'PUT', body: new Uint8Array(W.MAX_FETCH_BODY_BYTES) });
  assert.equal(one.sent.length, 1);
});

test('at most 8 wait and 120 go in a minute', async () => {
  const one = copy();
  const first = Array.from({ length: W.MAX_FETCHES_WAITING }, () => outcome(one.fetch('https://example.com/')));
  assert.match((await outcome(one.fetch('https://example.com/'))).error, /8 requests wait/);
  for (let id = 1; id <= W.MAX_FETCHES_WAITING; id += 1) one.down({ t: 'fetched', id, error: 'no' });
  await Promise.all(first);
  let sent = one.sent.length;
  for (; sent < W.MAX_FETCHES_A_MINUTE; sent += 1) {
    const waiting = outcome(one.fetch('https://example.com/'));
    one.down({ t: 'fetched', id: one.sent.at(-1).id, error: 'no' });
    await waiting;
  }
  assert.match((await outcome(one.fetch('https://example.com/'))).error, /more than 120 requests in a minute/);
  one.pass(60_000);
  void one.fetch('https://example.com/');
  assert.equal(one.sent.length, W.MAX_FETCHES_A_MINUTE + 1, 'a minute later it may again');
});

test('a visitor\'s copy has fetch, and it rejects', async () => {
  const one = copy('visitor');
  assert.match((await outcome(one.fetch('https://example.com/'))).error, /fetch is the host's/);
  assert.deepEqual(one.sent, []);
});

test('the gate lets an honest request through, answers it once, and passes its answer down', () => {
  const g = gate();
  const passed = g.up(request(1));
  assert.deepEqual(passed.ended, []);
  assert.deepEqual(passed.out, [request(1)]);
  const body = new Uint8Array(W.MAX_FETCHED_BYTES).fill(7);
  const down = g.net(answer(1, { body }));
  assert.equal(down.downs.length, 1);
  assert.equal(down.downs[0].body.length, W.MAX_FETCHED_BYTES, 'an answer of the most bytes there may be passes');
  // Not twice: the request no longer waits.
  assert.deepEqual(g.net(answer(1)).downs, []);
  // An error passes, cut.
  g.up(request(2));
  const error = g.net({ t: 'fetched', id: 2, error: 'e'.repeat(5000) }).downs[0];
  assert.equal(error.error.length <= wire.MAX_TEXT_CHARS, true);
});

test('the gate answers what it refuses itself, and an answer that is not as the wire says with an error', () => {
  const refusals = [
    [request(1, { url: 'http://example.com/' }), /not https/],
    [request(1, { url: 'nothing' }), /does not parse/],
    [request(1, { method: 'TRACE' }), /method/],
    [request(1, { headers: [['host', 'x']] }), /the host's to set/],
    [request(1, { headers: [['a', 'x'.repeat(W.MAX_FETCH_HEADER_BYTES)]] }), /together/],
    [request(1, { body: new Uint8Array(1) }), /a GET has no body/],
    [request(1, { method: 'POST', body: new Uint8Array(W.MAX_FETCH_BODY_BYTES + 1) }), /more than 65536/],
  ];
  for (const [message, said] of refusals) {
    const answered = gate().up(message);
    assert.deepEqual(answered.ended, []);
    assert.deepEqual(answered.out, []);
    assert.equal(answered.downs.length, 1);
    assert.equal(answered.downs[0].id, 1);
    assert.match(answered.downs[0].error, said);
  }
  // Eight wait, the ninth is answered at once; the minute's count likewise.
  const g = gate();
  for (let id = 1; id <= W.MAX_FETCHES_WAITING; id += 1) assert.equal(g.up(request(id)).out.length, 1);
  assert.match(g.up(request(100)).downs[0].error, /wait/);
  const answers = [
    [answer(1, { status: 99 }), /status/],
    [answer(2, { url: 'u'.repeat(wire.MAX_FETCHED_URL_BYTES + 1) }), /URL/],
    [answer(3, { headers: [['Bad', 'x']] }), /header/],
    [answer(4, { headers: [['a', 'x'.repeat(W.MAX_FETCH_HEADER_BYTES)]] }), /together/],
    [answer(5, { body: new Uint8Array(W.MAX_FETCHED_BYTES + 1) }), /body/],
    [answer(6, { body: 'text' }), /body/],
  ];
  for (const [down, said] of answers) {
    const passed = g.net(down);
    assert.equal(passed.downs.length, 1);
    assert.match(passed.downs[0].error, said);
  }
  // A whole answer with an empty body passes.
  assert.equal(g.net(answer(7, { body: new Uint8Array(0) })).downs[0].status, 200);
});

test('the gate holds a request to the wire: who may send one and its shape', () => {
  assert.notDeepEqual(gate('visitor').up(request(1)).ended, [], 'a visitor\'s sandbox asks nothing');
  const shapes = [
    { t: 'fetch', id: 1 }, request(0), request(2 ** 32), request(1.5), request(1, { url: 5 }), request(1, { method: null }),
    request(1, { headers: 'x' }), request(1, { headers: [['a']] }), request(1, { headers: [['a', 1]] }), request(1, { body: 'text' }), { ...request(1), more: 1 },
  ];
  for (const message of shapes) assert.notDeepEqual(gate().up(message).ended, [], `${JSON.stringify(message)} is no breach`);
  const g = gate();
  g.up(request(1));
  assert.notDeepEqual(g.up(request(1)).ended, [], 'an id that waits already is a breach');
  // The page's answer to nothing that waits is dropped.
  assert.deepEqual(gate().net(answer(5)).downs, []);
});

test('the runtime and the gate agree: what the runtime sends passes, whole', async () => {
  const one = copy();
  const g = gate();
  void one.fetch('https://example.com/x', { method: 'PATCH', headers: [['Content-Type', 'application/json'], ['x-a', 'b'.repeat(W.MAX_FETCH_HEADER_BYTES - 'content-type'.length - 'application/json'.length - 'x-a'.length)]], body: new Uint8Array(W.MAX_FETCH_BODY_BYTES) });
  void one.fetch('https://example.com/y', { method: 'DELETE' });
  for (const message of one.sent) {
    // As a worker's message would come: cloned into the gate's realm.
    const passed = g.up(structuredClone(message));
    assert.deepEqual(passed.ended, []);
    assert.deepEqual(passed.downs, [], 'the gate refused what the runtime let go');
    assert.equal(passed.out.length, 1);
  }
});
