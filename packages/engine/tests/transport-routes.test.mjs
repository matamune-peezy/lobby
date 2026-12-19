import './resolve-ts.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { routes } = await import('../extras/transport/TransportRoutes.ts');
const { MAX_VOICE_BYTES } = await import('../extras/voice/VoiceNetwork.ts');
const { VOICE_MESSAGES } = await import('../extras/transport/TransportLinks.ts');
const peer = 'a'.repeat(64);
const end = Uint8Array.of(255);

// The real handshake, scheduler and data paths run in network.test.mjs. Here
// each path can be advanced on its own, even halfway through a handoff. The tests up to the relay-only ones are
// of the direct way beside the relay, which a transport has only when it says `direct`.
function setup(t, overrides = {}, nodeBuffered = () => 0, { direct: both = true, voice } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const log = [];
  const record = (name) => (...args) => log.push([name, ...args]);
  let direct;
  const transport = routes({
    relay: true,
    ...(both ? { direct: true } : {}),
    ...(voice ? { voice } : {}),
    nodeBuffered,
    start(events) { direct = events; },
    openLink: record('probe'),
    closeLink: record('stop-probe'),
    signal: record('signal'),
    sendReliable: record('control'),
    sendDatagram: record('pose'),
    sendBlob: record('blob'),
    takeBlobQueues() {},
    stop() {},
  }, {
    direct_only: () => false,
    relay_routes: () => Uint16Array.of(3, 0, 1),
    relay_start(key, node) { log.push(['start', node]); return true; },
    relay_close: record('close'),
    relay_send(key, lane, bytes) { log.push(['send', lane, bytes]); return true; },
    relay_queued: () => 0,
    relay_node: () => 3,
    relay_committing: () => false,
    take_relay_upload: () => [],
    ...overrides,
  }, () => {});
  transport.start({
    linkOpened: record('opened'),
    linkClosed: record('closed'),
    linkReliable: record('received'),
    linkBlob: record('download'),
    linkSignal: record('outgoing'),
  }, { blobLowMark: 65536 });
  t.after(() => transport.stop());
  const relay = (what, bytes = new Uint8Array()) => transport.relayEvent(peer, 'relay-' + what, bytes);
  transport.openLink(peer, true);
  return { transport, direct, log, relay };
}

for (const direct of [false, true]) {
  test(`standalone host links never fall back or accept a relay, direct switch ${direct}`, (t) => {
    const { transport, direct: rtc, log, relay } = setup(t, { direct_only: () => true }, undefined, { direct });
    t.mock.timers.tick(60000);
    relay('open');
    rtc.linkClosed(peer);
    t.mock.timers.tick(60000);
    assert.deepEqual(log, [['probe', peer, true], ['closed', peer]]);
    transport.openLink(peer, false);
    transport.signal(peer, end);
    rtc.linkSignal(peer, end);
    rtc.linkOpened(peer);
    transport.sendBlob(peer, end);
    transport.sendReliable(peer, end);
    transport.sendDatagram(peer, end);
    assert.equal(transport.peerRoute(peer), 'direct');
    assert.deepEqual(log.slice(2), [
      ['probe', peer, false], ['signal', peer, end], ['outgoing', peer, end], ['opened', peer],
      ['blob', peer, end], ['control', peer, end], ['pose', peer, end],
    ]);
  });
}

test('direct wins before the relay deadline and closing cancels all probes', (t) => {
  const { direct, log, transport } = setup(t);
  direct.linkOpened(peer);
  t.mock.timers.tick(60000);
  assert.deepEqual(log, [['probe', peer, true], ['opened', peer]]);
  transport.closeLink(peer);
  t.mock.timers.tick(60000);
  assert.equal(log.length, 3);
});

test('a refused relay rotates among live nodes while the direct attempt goes on', (t) => {
  const { log, relay } = setup(t);
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(2000);
    relay('closed');
  }
  assert.deepEqual(log, [['probe', peer, true], ['start', 3], ['start', 0], ['start', 1], ['start', 3]]);
});

// The client reopens a link whose relay went with its node in one of two orders: it says that the relay is
// closed and opens the link on the report that follows, or it opens the link and says so after that.
for (const order of ['closed and then opened', 'opened and then closed']) {
  test(`a relay whose node is lost begins at another at once, ${order}`, (t) => {
    let available = [3, 1];
    const { transport, direct, log, relay } = setup(t, { relay_routes: () => Uint16Array.from(available) });
    t.mock.timers.tick(2000);
    relay('open');
    log.length = 0;
    available = [1];
    if (order === 'closed and then opened') relay('closed');
    transport.openLink(peer, true);
    if (order === 'opened and then closed') relay('closed');
    t.mock.timers.tick(0);
    const asked = log.filter(([what]) => what === 'start' || what === 'probe' || what === 'closed');
    const lost = order === 'closed and then opened' ? [['closed', peer]] : [];
    assert.deepEqual(asked, [...lost, ['probe', peer, true], ['start', 1]]);

    // It is once, and not for the links that follow: the next waits for the direct attempt as any does.
    direct.linkOpened(peer);
    log.length = 0;
    transport.openLink(peer, true);
    t.mock.timers.tick(1999);
    assert.deepEqual(log.filter(([what]) => what === 'start'), []);
    t.mock.timers.tick(1);
    assert.deepEqual(log.filter(([what]) => what === 'start'), [['start', 1]]);
  });
}

test('a request that waits at another node is answered at once by an end whose own node still lists the peer', (t) => {
  let available = [3, 1];
  const { transport, log, relay } = setup(t, { relay_routes: () => Uint16Array.from(available) });
  transport.openLink(peer, false);
  t.mock.timers.tick(2000);
  relay('open');
  log.length = 0;
  // The other end has lost node 3 and asked at node 1, which ends the relay here.
  available = [1, 3];
  relay('closed');
  transport.openLink(peer, false);
  t.mock.timers.tick(0);
  const asked = log.filter(([what]) => what !== 'stop-probe');
  assert.deepEqual(asked, [['closed', peer], ['probe', peer, false], ['start', 1]]);

  // The next relay ends for another reason, with no request at another node: it waits as ever.
  relay('open'); // Over node 3, as the fake client says.
  available = [3, 1];
  log.length = 0;
  relay('closed');
  transport.openLink(peer, false);
  t.mock.timers.tick(1999);
  assert.deepEqual(log.filter(([what]) => what === 'start'), []);
  t.mock.timers.tick(1);
  assert.deepEqual(log.at(-1), ['start', 3]);
});

test('a relay that ends while its node is there, or with the only node, waits for the direct attempt as before', (t) => {
  let available = [3, 1];
  const { transport, log, relay } = setup(t, { relay_routes: () => Uint16Array.from(available) });
  for (const left of [[3, 1], []]) {
    t.mock.timers.tick(2000);
    relay('open');
    available = left;
    relay('closed');
    available = [3, 1];
    log.length = 0;
    transport.openLink(peer, true);
    t.mock.timers.tick(1999);
    assert.deepEqual(log, [['probe', peer, true]]);
  }
});

test('a fresh direct probe can take over only after both ordered streams and the peer ACK', (t) => {
  const { transport, direct, log, relay } = setup(t);
  t.mock.timers.tick(2000);
  relay('open');
  t.mock.timers.tick(13000);
  assert.deepEqual(log.splice(0), [['probe', peer, true], ['start', 3], ['opened', peer], ['probe', peer, true]]);
  direct.linkOpened(peer);
  assert.deepEqual(log.splice(0), [['send', 0, end], ['send', 2, end]]);
  const data = Uint8Array.of(3, 4);
  transport.sendReliable(peer, data);
  transport.sendBlob(peer, data);
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 2]]);
  relay('control', end);
  direct.linkReliable(peer, end); // The other direction finished first.
  relay('blob', data);
  assert.deepEqual(log.splice(0), [['download', peer, data]]);
  relay('blob', end);
  assert.deepEqual(log.splice(0), [['control', peer, end], ['close', peer, Date.now()], ['control', peer, data], ['blob', peer, data]]);
  relay('closed');
  transport.sendDatagram(peer, data);
  assert.deepEqual(log, [['pose', peer, data]]);
});

test('the old route may close ahead of the direct acknowledgement', (t) => {
  const { direct, transport, log, relay } = setup(t);
  direct.linkClosed(peer);
  relay('open');
  t.mock.timers.tick(15000);
  direct.linkOpened(peer);
  relay('blob', end);
  relay('control', end);
  relay('closed');
  log.length = 0;
  transport.sendReliable(peer, Uint8Array.of(9));
  assert.deepEqual(log, []);
  direct.linkReliable(peer, end);
  assert.deepEqual(log.at(-1), ['control', peer, Uint8Array.of(9)]);
});

test('a missing boundary times out and reopens through the client instead of skipping a message', (t) => {
  const { direct, log, relay } = setup(t);
  t.mock.timers.tick(2000);
  relay('open');
  direct.linkOpened(peer);
  relay('control', end);
  t.mock.timers.tick(10000);
  assert.deepEqual(log.at(-1), ['closed', peer]);
});

// A failed fallback must not reset the physical connection at the two-second deadline.
for (const reason of ['missing', 'busy', 'refused']) {
  test('a three-second direct path survives a ' + reason + ' relay', (t) => {
    const { transport, direct, log, relay } = setup(t, {
      relay_routes: () => reason === 'missing' ? [] : [0],
      relay_start: () => reason !== 'refused',
    });
    t.mock.timers.tick(2000);
    if (reason === 'busy') relay('closed');
    t.mock.timers.tick(1000);
    direct.linkOpened(peer);
    t.mock.timers.tick(15000);
    assert.equal(transport.peerRoute(peer), 'direct');
    assert.deepEqual(log, [['probe', peer, true], ['opened', peer]]);
  });
}

test('buffered WebSocket and outstanding bytes both count until they drain', (t) => {
  let buffered = 4096;
  let outstanding = 65536;
  const { transport, relay } = setup(t, { relay_queued: () => outstanding }, () => buffered);
  t.mock.timers.tick(2000);
  relay('open');
  transport.sendBlob(peer, new Uint8Array(65536));
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 69632]]);
  buffered = 0;
  t.mock.timers.tick(25);
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 65536]]);
  outstanding = 0;
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 0]]);
});

test('unsealed bytes follow END on direct while poses switch immediately', (t) => {
  const tail = Uint8Array.of(9);
  const { transport, direct, log, relay } = setup(t, {
    take_relay_upload: () => [tail],
    relay_committing: () => true,
  });
  t.mock.timers.tick(2000);
  direct.linkOpened(peer);
  assert.equal(transport.peerRoute(peer), undefined);
  relay('open');
  assert.deepEqual(log.slice(-2), [['send', 0, end], ['send', 2, end]]);
  transport.sendBlob(peer, Uint8Array.of(10));
  transport.sendDatagram(peer, Uint8Array.of(1));
  assert.deepEqual(log.at(-1), ['pose', peer, Uint8Array.of(1)]);
  relay('control', end);
  relay('blob', end);
  direct.linkReliable(peer, end);
  assert.deepEqual(log.slice(-2), [['blob', peer, tail], ['blob', peer, Uint8Array.of(10)]]);
});

// ---- relay only: a transport that does not say `direct` ----

/** What a relay-only transport is asked of the links beneath and the client, in order. */
const relayOnly = (t, overrides = {}, voice) => setup(t, overrides, () => 0, { direct: false, voice });

test('relay only: the relay is begun at once at either end, and no link beneath is ever asked for', (t) => {
  const { transport, direct, log, relay } = relayOnly(t);
  assert.deepEqual(log, [['start', 3]]);
  relay('open');
  assert.deepEqual(log.splice(0), [['start', 3], ['opened', peer]]);
  assert.equal(transport.peerRoute(peer), 'relay');

  // A peer that still tries the direct way is not answered, and nothing is made for it.
  transport.signal(peer, new TextEncoder().encode('{"type":"offer","sdp":"v=0"}'));
  direct.linkSignal(peer, Uint8Array.of(1));
  transport.closeLink(peer);
  assert.deepEqual(log.splice(0), [['close', peer, Date.now()]]);

  // The end that waits for the request is ready for it at once too.
  transport.openLink(peer, false);
  transport.signal(peer, new TextEncoder().encode('{"type":"candidate","candidate":"x"}'));
  t.mock.timers.tick(60000);
  assert.deepEqual(log, [['start', 3]]);
  assert.equal(log.some(([what]) => ['probe', 'signal', 'outgoing', 'stop-probe'].includes(what)), false);
});

test('relay only: a relay that is refused ends the link, and the next begins at the next node at once', (t) => {
  const { transport, log, relay } = relayOnly(t);
  for (let i = 0; i < 3; i++) {
    relay('closed');
    transport.openLink(peer, true);
  }
  assert.deepEqual(log, [['start', 3], ['closed', peer], ['start', 0], ['closed', peer], ['start', 1], ['closed', peer], ['start', 3]]);
});

test('relay only: with no node that introduces both, the link ends before it began', (t) => {
  const { log } = relayOnly(t, { relay_routes: () => Uint16Array.of() });
  assert.deepEqual(log, [['closed', peer]]);
});

for (const order of ['closed and then opened', 'opened and then closed']) {
  test(`relay only: a relay whose node is lost begins at the next node of the order at once, ${order}`, (t) => {
    let available = [3, 1, 0];
    const { transport, log, relay } = relayOnly(t, { relay_routes: () => Uint16Array.from(available) });
    relay('open');
    log.length = 0;
    available = [1, 0];
    if (order === 'closed and then opened') relay('closed');
    transport.openLink(peer, true);
    if (order === 'opened and then closed') relay('closed');
    // Begun once the old relay has been said to be closed, so that saying so cannot end the new one.
    assert.deepEqual(log.filter(([what]) => what === 'start'), []);
    t.mock.timers.tick(0);
    const lost = order === 'closed and then opened' ? [['closed', peer]] : [];
    assert.deepEqual(log.filter(([what]) => what !== 'close'), [...lost, ['start', 1]]);
  });
}

test('relay only: a voice message goes on relay control and one that comes there reaches voice alone', (t) => {
  const told = [];
  let beneath;
  const sent = [];
  let carries = true;
  const { transport, log, relay } = relayOnly(t, {
    relay_carries_voice: () => carries,
    relay_voice(key, bytes) { sent.push([key, bytes]); return true; },
  }, {
    start(events) { beneath = events; },
    stop() {},
    open: () => false,
    link: () => undefined,
    send: () => assert.fail('nothing goes on a direct link'),
  });
  assert.ok(beneath, 'the routes listen to the channels beneath');
  transport.voice.start({
    opened: (who) => told.push(['opened', who]),
    closed: (who) => told.push(['closed', who]),
    message: (who, bytes) => told.push(['message', who, bytes]),
  });
  assert.equal(transport.voice.open(peer), false);
  assert.equal(transport.voice.send(peer, Uint8Array.of(1)), false);
  relay('open');
  assert.deepEqual(told.splice(0), [['opened', peer]]);
  assert.equal(transport.voice.open(peer), true);

  assert.equal(transport.voice.send(peer, Uint8Array.of(7, 8)), true);
  assert.deepEqual(sent, [[peer, Uint8Array.of(7, 8)]]);
  assert.equal(transport.voice.send(peer, new Uint8Array(MAX_VOICE_BYTES + 1)), false, 'no longer than MAX_VOICE_BYTES');

  relay('voice', Uint8Array.of(5));
  assert.deepEqual(told.splice(0), [['message', peer, Uint8Array.of(5)]]);
  assert.equal(log.some(([what]) => what === 'received'), false, 'nothing reaches the client as a control message');

  // A peer that sends more than the channel takes in a spell has it closed for the rest of the link.
  for (let i = 0; i < VOICE_MESSAGES + 5; i++) relay('voice', Uint8Array.of(i & 255));
  assert.equal(told.filter(([what]) => what === 'message').length, VOICE_MESSAGES - 1);
  assert.deepEqual(told.at(-1), ['closed', peer]);
  assert.equal(transport.voice.send(peer, Uint8Array.of(1)), false);

  // A link opened anew carries voice again; one with a peer no node introduces does not, and is not told of.
  transport.openLink(peer, true);
  relay('open');
  assert.deepEqual(told.splice(0).at(-1), ['opened', peer]);
  transport.closeLink(peer);
  assert.deepEqual(told.splice(0), [['closed', peer]]);
  carries = false;
  transport.openLink(peer, true);
  relay('open');
  relay('voice', Uint8Array.of(5));
  assert.deepEqual(told, []);
  assert.equal(transport.voice.send(peer, Uint8Array.of(1)), false);
});
