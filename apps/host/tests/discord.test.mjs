import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { engineImports } from '../src/engine.ts';
import { deviceDraft, sign } from '../../../packages/engine/extras/nostr/nostr.ts';

engineImports();
const { discord } = await import('../src/discord.ts');
const url = 'https://discord.com/api/webhooks/12/fake_token';
const id = 'ab'.repeat(32);
const pose = x => Float32Array.of(x, 0, 5, ...Array(26).fill(0));

function start(t, post, address = url, live = true) {
  const events = new EventEmitter();
  const network = {
    hosting: () => ({ box: [0, 0, 10, 10, 10] }),
    on(name, fn) { events.on(name, fn); return () => events.off(name, fn); },
  };
  const warnings = [];
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const stop = discord(network, address, 'Cafe', line => warnings.push(line), post, Date.now);
  t.after(stop);
  const emit = events.emit.bind(events);
  if (live) emit('blockLive', [0, 0, 10, 10, 10, 8]);
  emit('visitorJoined', 'peer');
  emit('peerJoined', 'peer', id);
  return { emit, warnings, stop };
}

test('only crossing the wall counts, with a checked name and no extra visits on reconnect', async t => {
  const sent = [];
  const { emit, warnings } = start(t, async (to, options) => {
    sent.push([to, options]);
    return new Response(null, { status: 204 });
  });
  emit('peerPose', 'peer', pose(-1));
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 0);
  emit('peerPose', 'peer', pose(1));
  const event = sign(new Uint8Array(32).fill(1), deviceDraft(id, 'Pat'));
  emit('peerAbout', 'peer', new TextEncoder().encode(JSON.stringify(event)));
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.equal(sent.length, 1);
  const [to, options] = sent[0];
  assert.equal(to, url);
  assert.equal(options.redirect, 'error');
  assert.equal(options.method, 'POST');
  const body = JSON.parse(options.body);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.content, '🟢 **Pat #' + event.pubkey.slice(0, 4) + '** entered Cafe · 1 inside');
  emit('peerPose', 'peer', pose(-0.1));
  t.mock.timers.tick(30_000);
  emit('peerLeft', 'peer');
  t.mock.timers.tick(28_000);
  emit('peerJoined', 'again', id);
  emit('visitorJoined', 'again');
  emit('peerPose', 'again', pose(5));
  emit('peerAbout', 'again', new TextEncoder().encode(JSON.stringify(event)));
  t.mock.timers.tick(20_000);
  emit('peerPose', 'again', pose(-1));
  t.mock.timers.tick(29_999);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sent.length, 2);
  assert.match(JSON.parse(sent[1][1].body).content, /Pat #....\*\* left Cafe after 1m · 0 inside/);
  assert.deepEqual(warnings, []);
});

test('a statement for somebody else stays anonymous and transport errors never log the URL', async t => {
  const sent = [];
  const { emit, warnings } = start(t, async (_, { body }) => {
    sent.push(JSON.parse(body).content);
    throw new Error(url);
  });
  const fake = sign(new Uint8Array(32).fill(2), deviceDraft('cd'.repeat(32), '@everyone'));
  emit('peerAbout', 'peer', new TextEncoder().encode(JSON.stringify(fake)));
  emit('peerPose', 'peer', pose(1));
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.deepEqual(sent, ['🟢 **Guest #abab** entered Cafe · 1 inside']);
  assert.deepEqual(warnings, ['Discord activity notification failed']);
});

test('a bad URL disables delivery without printing it', t => {
  const { warnings } = start(t, assert.fail, 'https://example.com/secret');
  assert.deepEqual(warnings, ['Invalid DISCORD_WEBHOOK_URL, Discord activity notifications disabled']);
});

test('a visitor admitted before blockLive counts once across tabs', async t => {
  const sent = [];
  const { emit } = start(t, async (_, { body }) => {
    sent.push(JSON.parse(body).content);
    return new Response(null, { status: 204 });
  }, url, false);
  emit('peerPose', 'peer', pose(1));
  emit('peerJoined', 'other', id);
  emit('visitorJoined', 'other');
  emit('peerPose', 'other', pose(2));
  t.mock.timers.tick(2000);
  await setImmediate();
  emit('visitorLeft', 'peer');
  t.mock.timers.tick(32_000);
  assert.deepEqual(sent, ['🟢 **Guest #abab** entered Cafe · 1 inside']);
  emit('visitorLeft', 'other');
  t.mock.timers.tick(30_000);
  assert.equal(sent[1], '🔴 **Guest #abab** left Cafe after 34s · 0 inside');
});
