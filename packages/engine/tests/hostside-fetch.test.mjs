// Requests to the web of a host half, through the real child process and its gate (../sandbox/hostside): a
// request comes up whole, body and all, and its answer goes down to the program, also while `init` waits for
// it and also when it is a mebibyte, which goes down in pieces as the child reads them. The runtime's own rules
// and the gate's rows are ./program-fetch.test.mjs's; the host that makes the request is apps/host's.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { run, stopAll, written } from './hostside.mjs';

after(stopAll);

const MAX_FETCHED_BYTES = 1024 * 1024;
const MAX_FETCH_BODY_BYTES = 65536;

test('init may wait for an answer of a mebibyte, and a request with a body comes up whole', async () => {
  const one = run(written(`import { app, fetch } from 'mv';
    export async function init() {
      const body = new Uint8Array(${MAX_FETCH_BODY_BYTES});
      for (let n = 0; n < body.length; n += 1) body[n] = (n * 31) & 255;
      const posted = fetch('https://example.com/post?key={{KEY}}', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', authorization: 'Bearer {{KEY}}' }, body });
      const answer = await fetch('https://example.com/big');
      const bytes = new Uint8Array(await answer.arrayBuffer());
      let sum = 0;
      for (const byte of bytes) sum = (sum * 33 + byte) >>> 0;
      let failed = '';
      try { await posted; } catch (error) { failed = error.message; }
      app.state.seen = { status: answer.status, url: answer.url, type: answer.headers.get('content-type'), length: bytes.length, sum, failed };
    }`));
  await one.until((all) => all.filter((event) => event[0] === 'fetch').length >= 2, 10_000, 'two requests');
  const [[, postId, post], [, bigId, big]] = one.of('fetch');
  assert.equal(post.method, 'POST');
  assert.equal(post.url, 'https://example.com/post?key={{KEY}}', 'a secret\'s name comes up as the program wrote it');
  assert.deepEqual(post.headers, [['content-type', 'application/octet-stream'], ['authorization', 'Bearer {{KEY}}']]);
  assert.equal(post.body.length, MAX_FETCH_BODY_BYTES);
  assert.ok(post.body.every((byte, n) => byte === ((n * 31) & 255)), 'the body came up byte for byte');
  assert.deepEqual([big.method, big.body], ['GET', null]);
  // The answer is a mebibyte: some 1.4 MiB as base64, more than may wait to be written to a child at once.
  const body = new Uint8Array(MAX_FETCHED_BYTES);
  for (let n = 0; n < body.length; n += 1) body[n] = (n * 7 + (n >> 10)) & 255;
  let sum = 0;
  for (const byte of body) sum = (sum * 33 + byte) >>> 0;
  one.host.fetched(bigId, { status: 203, url: 'https://cdn.example.com/big', headers: [['content-type', 'application/x-test']], body });
  one.host.fetched(postId, { error: 'the site is out of reach' });
  await one.built(20_000);
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'share'), 10_000, 'the state');
  stop();
  assert.deepEqual(JSON.parse(one.of('share')[0][1].set).seen, {
    status: 203, url: 'https://cdn.example.com/big', type: 'application/x-test', length: MAX_FETCHED_BYTES, sum, failed: 'fetch: the site is out of reach',
  });
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('a half that asks many times is answered each time, in pieces that never stall the ticks', async () => {
  const one = run(written(`import { app, fetch } from 'mv';
    let got = 0, bytes = 0;
    export function init() {}
    export function frame() {
      if (app.state.asked === undefined) {
        app.state.asked = 8;
        for (let n = 0; n < 8; n += 1) fetch('https://example.com/' + n).then((answer) => answer.arrayBuffer()).then((buffer) => { got += 1; bytes += buffer.byteLength; app.state.got = got; app.state.bytes = bytes; });
      }
    }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.filter((event) => event[0] === 'fetch').length >= 8, 10_000, 'eight requests');
  const body = new Uint8Array(MAX_FETCHED_BYTES).fill(1);
  for (const [, id] of one.of('fetch')) one.host.fetched(id, { status: 200, url: 'https://example.com/', headers: [], body });
  await one.until((all) => all.some((event) => event[0] === 'share' && JSON.parse(event[1].set).got === 8), 30_000, 'all eight answers');
  stop();
  const last = one.of('share').map((event) => JSON.parse(event[1].set)).filter((set) => set.got === 8)[0];
  assert.equal(last.bytes, 8 * MAX_FETCHED_BYTES);
  assert.equal(one.of('ended').length, 0, 'eight mebibytes at once did not end a child that reads them');
  one.host.stop();
});

test('an answer that comes after the half was stopped goes nowhere', async () => {
  const one = run(written(`import { fetch } from 'mv';
    export async function init() { fetch('https://example.com/').catch(() => {}); }`));
  await one.built();
  const [[, id]] = await one.until((all) => all.filter((event) => event[0] === 'fetch').length >= 1 && all.filter((event) => event[0] === 'fetch'), 5000, 'a request');
  one.host.stop();
  // Answered after the stop: nothing is sent, nothing throws.
  one.host.fetched(id, { status: 200, url: 'https://example.com/', headers: [], body: new Uint8Array(3) });
});
