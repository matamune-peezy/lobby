// The link rules of ../extras/transport/TransportLinks.ts that are about how much a peer may make a transport hold, judged on
// connections made of nothing: the platform handed to `rtcLinks` here counts what is asked of it and
// links to nobody. A peer is whoever a node introduces, so every such case is a stranger doing its worst with
// signalling alone, and what is counted is what the stranger made the transport keep or make.
//
// The cases at the end are about the channel for voice, which only a page's links have: the link does without
// it, and nothing of the sound goes through a node.
//
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { rtcLinks, VOICE_MESSAGES } = await import('../extras/transport/TransportLinks.ts');

/** The limits of ../extras/transport/TransportLinks.ts, as they are written there under these names. */
const MAX_CANDIDATES = 64;
const MAX_CANDIDATE_BYTES = 1024;
const CONNECTIONS_AT_ONCE = 4;
const CONNECTION_EVERY_MS = 2000;

const STRANGER = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const bytes = (message) => new TextEncoder().encode(JSON.stringify(message));
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** A connection made of nothing. It takes every description but one whose `sdp` is `bad`. */
class Connection {
  closed = false;
  described = [];
  candidates = [];
  signalingState = 'stable';
  connectionState = 'new';
  localDescription = null;
  channels = [];
  createDataChannel(label, options) {
    const channel = { label, options, readyState: 'connecting', bufferedAmount: 0, sent: [], send(bytes) { this.sent.push(bytes); }, close() { this.readyState = 'closing'; } };
    this.channels.push(channel);
    return channel;
  }
  /** The peer closes the link: every channel says so. */
  peerCloses() {
    for (const channel of this.channels) channel.onclose?.();
  }
  async setLocalDescription() {
    this.localDescription = { type: this.signalingState === 'have-remote-offer' ? 'answer' : 'offer', sdp: 'local' };
    this.signalingState = this.localDescription.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(description) {
    if (description.sdp === 'bad') throw new Error('a description that cannot be read');
    this.described.push(description);
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  async addIceCandidate(candidate) {
    this.candidates.push(candidate);
  }
  close() {
    this.closed = true;
  }
}

/** Links on a platform that counts, started, with what they reported kept as `[name, ...arguments]`. */
function made(platform = {}) {
  const connections = [];
  const events = [];
  const links = rtcLinks({
    ...platform,
    connection() {
      const connection = new Connection();
      connections.push(connection);
      return connection;
    },
  });
  const names = ['linkOpened', 'linkClosed', 'linkSignal', 'linkReliable', 'linkDatagram', 'linkBlob', 'linkBlobQueued'];
  links.start(Object.fromEntries(names.map((name) => [name, (...given) => events.push([name, ...given])])), { blobLowMark: 65_536 });
  return { links, connections, events, of: (name) => events.filter((event) => event[0] === name) };
}

const candidate = (index) => ({ type: 'candidate', candidate: `candidate:${index} 1 udp 2113937151 192.0.2.7 ${50000 + index} typ host`, sdpMid: '0' });

test('candidates that come before the offer are kept only up to the limit, and a candidate too long to be one is not kept', async () => {
  const { links, connections } = made();
  links.openLink(STRANGER, false);
  // One as long as a signal may be, which is no candidate, and then more candidates than a link takes.
  links.signal(STRANGER, bytes({ type: 'candidate', candidate: `candidate:${'x'.repeat(16_000)}`, sdpMid: '0' }));
  const over = bytes({ type: 'candidate', candidate: `candidate:${'y'.repeat(MAX_CANDIDATE_BYTES)}` });
  assert.ok(over.length > MAX_CANDIDATE_BYTES);
  links.signal(STRANGER, over);
  for (let index = 0; index < MAX_CANDIDATES + 10; index += 1) links.signal(STRANGER, bytes(candidate(index)));
  links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();

  assert.equal(connections.length, 1);
  const added = connections[0].candidates;
  assert.equal(added.length, MAX_CANDIDATES, 'exactly the limit was kept and handed on');
  assert.deepEqual(added.map((each) => each.candidate), Array.from({ length: MAX_CANDIDATES }, (_, index) => candidate(index).candidate));

  // The link has taken all it takes: what comes after the description is not handed on either.
  for (let index = 0; index < 10; index += 1) links.signal(STRANGER, bytes(candidate(1000 + index)));
  await settled();
  assert.equal(added.length, MAX_CANDIDATES);
});

test('candidates that come after the offer are handed on only up to the limit, counted with those before it', async () => {
  const { links, connections } = made();
  links.openLink(STRANGER, false);
  for (let index = 0; index < 10; index += 1) links.signal(STRANGER, bytes(candidate(index)));
  links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();
  for (let index = 10; index < MAX_CANDIDATES + 50; index += 1) links.signal(STRANGER, bytes(candidate(index)));
  links.signal(STRANGER, bytes({ type: 'candidate', candidate: 7 }));
  await settled();
  assert.equal(connections[0].candidates.length, MAX_CANDIDATES);
});

test('offers in a row for a link that has not opened make only as many connections as a peer is allowed at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { links, connections, of } = made();
  links.openLink(STRANGER, false);
  for (let index = 0; index < 500; index += 1) links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();

  assert.equal(connections.length, CONNECTIONS_AT_ONCE, 'the one the link began with and the replacements the allowance covers');
  assert.equal(connections.filter((connection) => !connection.closed).length, 1, 'every connection that was replaced is closed');
  assert.deepEqual(links.links(), { open: 0, opening: 1 }, 'the link stands, as the last offer taken left it');
  assert.deepEqual(of('linkClosed'), [], 'an offer that is not taken is ignored, and ends nothing');
  assert.equal(connections.at(-1).described.length, 1);

  // The allowance comes back one connection at a time.
  t.mock.timers.tick(CONNECTION_EVERY_MS);
  for (let index = 0; index < 50; index += 1) links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();
  assert.equal(connections.length, CONNECTIONS_AT_ONCE + 1);
});

test('a peer whose every offer fails, and whose link is opened again at once each time, costs no more connections than its allowance', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { links, connections, of } = made();
  // What the state machine does for a peer that makes the offer: a signal from it while its link waits to
  // be tried again opens the link at once, and the signal is then handed to the transport.
  let open = false;
  const signalled = async (message) => {
    const ended = of('linkClosed').length;
    if (!open) links.openLink(STRANGER, false);
    links.signal(STRANGER, bytes(message));
    await settled();
    open = of('linkClosed').length === ended;
  };
  for (let round = 0; round < 200; round += 1) await signalled({ type: 'offer', sdp: 'bad' });

  assert.equal(connections.length, CONNECTIONS_AT_ONCE);
  assert.ok(connections.every((connection) => connection.closed));
  assert.equal(of('linkClosed').length, 200, 'each time the link is reported as ended, which is what makes the state machine wait');
  assert.deepEqual(links.links(), { open: 0, opening: 0 });

  // Once the peer has been quiet for long enough, it has its whole allowance again.
  t.mock.timers.tick(CONNECTIONS_AT_ONCE * CONNECTION_EVERY_MS);
  for (let round = 0; round < 20; round += 1) await signalled({ type: 'offer', sdp: 'bad' });
  assert.equal(connections.length, 2 * CONNECTIONS_AT_ONCE);

  // Another peer is not held to what this one used up.
  links.openLink(OTHER, false);
  assert.equal(connections.length, 2 * CONNECTIONS_AT_ONCE + 1);
  assert.deepEqual(links.links(), { open: 0, opening: 1 });
});

test('a link asked for when its peer has no connection left is reported as ended, and nothing is made for it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { links, connections, of } = made();
  for (let round = 0; round < CONNECTIONS_AT_ONCE; round += 1) links.openLink(STRANGER, true);
  assert.equal(connections.length, CONNECTIONS_AT_ONCE);
  assert.deepEqual(of('linkClosed'), []);

  links.openLink(STRANGER, true);
  assert.equal(connections.length, CONNECTIONS_AT_ONCE, 'no connection was made');
  assert.ok(connections.every((connection) => connection.closed), 'and the link there was is closed, as for any link that is replaced');
  assert.deepEqual(of('linkClosed'), [['linkClosed', STRANGER]]);
  assert.deepEqual(links.links(), { open: 0, opening: 0 });

  t.mock.timers.tick(CONNECTION_EVERY_MS);
  links.openLink(STRANGER, true);
  assert.equal(connections.length, CONNECTIONS_AT_ONCE + 1);
  assert.deepEqual(links.links(), { open: 0, opening: 1 });
});

test('a link this side closes is gone at once, and its connection is left to the peer to close first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { links, connections, events } = made({ lingerMs: 250 });
  const opened = (peer) => { links.openLink(peer, false); return connections.at(-1); };

  // The peer closes it: then this side does, at once, and reports nothing.
  const first = opened(STRANGER);
  links.closeLink(STRANGER);
  assert.deepEqual([first.closed, links.links()], [false, { open: 0, opening: 0 }]);
  first.peerCloses();
  assert.equal(first.closed, true);

  // The peer does not: it is closed when the time is over.
  const second = opened(STRANGER);
  links.closeLink(STRANGER);
  t.mock.timers.tick(249);
  assert.equal(second.closed, false);
  t.mock.timers.tick(1);
  assert.equal(second.closed, true);

  // A new link to the same peer, and the end of the links, wait for nothing.
  const third = opened(STRANGER);
  links.closeLink(STRANGER);
  const fourth = opened(STRANGER);
  assert.deepEqual([third.closed, fourth.closed], [true, false]);
  const other = opened(OTHER);
  links.closeLink(OTHER);
  links.stop();
  assert.deepEqual([fourth.closed, other.closed], [true, true]);
  assert.deepEqual(events, []);
});

test('on a platform that names no time, a link this side closes has its connection closed at once', () => {
  const { links, connections } = made();
  links.openLink(STRANGER, false);
  links.closeLink(STRANGER);
  assert.equal(connections[0].closed, true);
});

test('a peer that opens a channel of its own has its link ended, and that is reported once', () => {
  const { links, connections, events } = made({ lingerMs: 250 });
  links.openLink(STRANGER, false);
  connections[0].ondatachannel({ channel: {} });
  connections[0].ondatachannel({ channel: {} });
  assert.equal(connections[0].closed, true);
  assert.deepEqual(links.links(), { open: 0, opening: 0 });
  assert.deepEqual(events, [['linkClosed', STRANGER]]);
});

// The channel for voice.

/** The channel of a connection that has this label opens, closes, or brings a message, as a browser tells it. */
const channelOf = (connection, label) => connection.channels.find((channel) => channel.label === label);
function opens(connection, ...labels) {
  for (const label of labels) {
    const channel = channelOf(connection, label);
    channel.readyState = 'open';
    channel.onopen?.();
  }
}
function closes(connection, label) {
  const channel = channelOf(connection, label);
  channel.readyState = 'closed';
  channel.onclose?.();
}
function brings(connection, label, ...data) {
  const channel = channelOf(connection, label);
  assert.equal(channel.binaryType, 'arraybuffer', 'a browser may give a Blob otherwise');
  channel.onmessage({ data: Uint8Array.from(data).buffer });
}

/** Links of a page, and what they say of the channels for voice from the moment `listen` is called. */
function withVoice(platform = {}) {
  const page = made({ voice: true, ...platform });
  const heard = [];
  const listener = Object.fromEntries(['opened', 'closed', 'message'].map((name) => [name, (...given) => {
    heard.push([name, ...given]);
    if (name === 'closed') assert.equal(page.links.voice.open(given[0]), false, 'it is gone by the time it is told');
  }]));
  return { ...page, heard, listen: () => page.links.voice.start(listener), news: () => heard.splice(0) };
}

/** A page with a link to the stranger that has opened, all four channels of it. */
async function talking(initiator = true, platform = {}) {
  const page = withVoice(platform);
  page.listen();
  page.links.openLink(STRANGER, initiator);
  await settled();
  const [connection] = page.connections;
  page.links.signal(STRANGER, bytes({ type: initiator ? 'answer' : 'offer', sdp: 'good' }));
  await settled();
  opens(connection, 'ctl', 'pose', 'blob', 'voice');
  assert.deepEqual(page.links.links(), { open: 1, opening: 0 });
  page.news();
  page.events.length = 0;
  return { ...page, connection };
}

test('a platform without voice has three channels and no `voice`, and a page has a fourth, agreed in advance', () => {
  const agreed = [
    ['ctl', { negotiated: true, id: 0 }],
    ['pose', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 }],
    ['blob', { negotiated: true, id: 2 }],
  ];
  for (const platform of [{}, { voice: false }]) {
    const { links, connections } = made(platform);
    links.openLink(STRANGER, true);
    assert.equal('voice' in links, false);
    assert.deepEqual(connections[0].channels.map(({ label, options }) => [label, options]), agreed);
  }
  const { links, connections } = withVoice();
  links.openLink(STRANGER, true);
  assert.ok(links.voice);
  assert.deepEqual(connections[0].channels.map(({ label, options }) => [label, options]), [...agreed, ['voice', { negotiated: true, id: 3 }]]);
});

test('a link is open with its three channels, and neither waits for the one for voice nor ends with it', () => {
  const { links, connections, events, listen, news } = withVoice();
  listen();
  links.openLink(STRANGER, false);
  const [connection] = connections;
  // The one for voice is no stand-in for one of the three either.
  opens(connection, 'voice', 'ctl', 'pose');
  assert.deepEqual([events, news()], [[], [['opened', STRANGER]]]);
  opens(connection, 'blob');
  assert.deepEqual(events, [['linkOpened', STRANGER]]);

  links.openLink(OTHER, false);
  opens(connections[1], 'ctl', 'pose', 'blob');
  assert.deepEqual(events.splice(0), [['linkOpened', STRANGER], ['linkOpened', OTHER]]);
  assert.deepEqual([links.voice.open(OTHER), links.voice.send(OTHER, Uint8Array.of(1))], [false, false]);

  closes(connection, 'voice');
  assert.deepEqual([events, news(), links.links()], [[], [['closed', STRANGER]], { open: 2, opening: 0 }]);
  assert.deepEqual([links.voice.open(STRANGER), links.voice.send(STRANGER, Uint8Array.of(1))], [false, false]);
  assert.equal(connection.closed, false);
  links.sendReliable(STRANGER, Uint8Array.of(7));
  brings(connection, 'ctl', 8);
  assert.deepEqual([channelOf(connection, 'ctl').sent, events], [[Uint8Array.of(7)], [['linkReliable', STRANGER, Uint8Array.of(8)]]]);
});

test('the channel for voice moves bytes on its own link, whichever side opened it, and is told apart from the rest', async () => {
  for (const initiator of [true, false]) {
    const { links, connection, events, news } = await talking(initiator);
    assert.equal(links.voice.open(STRANGER), true);
    assert.equal(links.voice.send(STRANGER, Uint8Array.of(1)), true);
    assert.deepEqual(connection.channels.map((channel) => channel.sent.length), [0, 0, 0, 1]);
    brings(connection, 'voice', 1);
    assert.deepEqual([news(), events], [[['message', STRANGER, Uint8Array.of(1)]], []]);

    channelOf(connection, 'voice').send = () => { throw new Error('the queue is full'); };
    assert.equal(links.voice.send(STRANGER, Uint8Array.of(1)), false);
    assert.deepEqual([links.links(), links.voice.send(OTHER, Uint8Array.of(1))], [{ open: 1, opening: 0 }, false]);
  }
});

test('after `stop` nobody is told of any channel', () => {
  const { links, connections, listen, news } = withVoice();
  listen();
  links.openLink(STRANGER, false);
  links.openLink(OTHER, false);
  opens(connections[0], 'voice');
  opens(connections[1], 'voice');
  assert.deepEqual(news(), [['opened', STRANGER], ['opened', OTHER]]);
  links.voice.stop();
  brings(connections[0], 'voice', 1);
  closes(connections[0], 'voice');
  links.closeLink(OTHER);
  assert.deepEqual(news(), []);
});

test('only a candidate for the section of the channels is signalled', async () => {
  const { connection, events } = await talking();
  const line = candidate(1).candidate;
  const gathered = (sdpMid, sdpMLineIndex) => connection.onicecandidate({ candidate: { toJSON: () => ({ candidate: line, sdpMid, sdpMLineIndex }) } });
  gathered('1', 1);
  gathered('2', 2);
  connection.onicecandidate({ candidate: null });
  assert.deepEqual(events, []);
  gathered('0', 0);
  const [[name, peer, payload], ...more] = events;
  assert.deepEqual([name, peer, more], ['linkSignal', STRANGER, []]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(payload)), { type: 'candidate', candidate: line, sdpMid: '0', sdpMLineIndex: 0 });
});

test('an open link takes no answer from the node, also while an offer for the sound waits for one', async () => {
  const { links, connection, events } = await talking();
  assert.deepEqual(connection.described, [{ type: 'answer', sdp: 'good' }], 'the one that opened it was taken');
  connection.signalingState = 'have-local-offer';
  // One that cannot be read would end the link, if it were looked at.
  for (const sdp of ['good', 'bad']) links.signal(STRANGER, bytes({ type: 'answer', sdp }));
  await settled();
  assert.equal(connection.described.length, 1);
  assert.deepEqual([connection.signalingState, events, links.links()], ['have-local-offer', [], { open: 1, opening: 0 }]);
});

test('the end of a link is the end of its channel for voice, told once, and nothing is reported of it after', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = (connection) => {
    opens(connection, 'voice');
    brings(connection, 'voice', 1);
    closes(connection, 'voice');
    connection.onicecandidate({ candidate: { toJSON: () => ({ ...candidate(1), sdpMLineIndex: 0 }) } });
    connection.peerCloses();
  };
  // This side closes it, with its connection closed at once or left to the peer.
  for (const lingerMs of [undefined, 250]) {
    const { links, connection, events, news } = await talking(true, { lingerMs });
    links.closeLink(STRANGER);
    assert.deepEqual(news(), [['closed', STRANGER]]);
    assert.deepEqual([links.voice.open(STRANGER), links.voice.send(STRANGER, Uint8Array.of(1))], [false, false]);
    late(connection);
    assert.deepEqual([news(), events], [[], []]);
  }
  // It ends on its own.
  const ended = await talking();
  closes(ended.connection, 'ctl');
  assert.deepEqual([ended.news(), ended.events.splice(0)], [[['closed', STRANGER]], [['linkClosed', STRANGER]]]);
  late(ended.connection);
  assert.deepEqual([ended.news(), ended.events], [[], []]);
});

test('a link replaced by another for the same peer takes its channel with it, and only the new one is heard', async () => {
  const { links, connections, connection, events, news } = await talking(false);
  links.openLink(STRANGER, false);
  assert.deepEqual([news(), links.voice.open(STRANGER)], [[['closed', STRANGER]], false]);
  opens(connections[1], 'voice');
  assert.deepEqual(news(), [['opened', STRANGER]]);
  brings(connection, 'voice', 0);
  closes(connection, 'voice');
  brings(connections[1], 'voice', 1);
  assert.deepEqual(news(), [['message', STRANGER, Uint8Array.of(1)]]);
  assert.equal(links.voice.open(STRANGER), true);
  links.voice.send(STRANGER, Uint8Array.of(1));
  assert.deepEqual([connection, connections[1]].map((each) => channelOf(each, 'voice').sent.length), [0, 1]);
  assert.deepEqual(events, []);
});

test('a peer that says too much on the channel for voice loses it, at once and alone, also where nobody listens', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const { links, connection, events, news } = await talking();
  // `VOICE_MESSAGES` in ten seconds are taken for as long as they like.
  for (let spell = 0; spell < 3; spell += 1) {
    for (let message = 0; message < VOICE_MESSAGES; message += 1) brings(connection, 'voice', message % 2);
    assert.equal(news().length, VOICE_MESSAGES);
    now += 10_001;
  }
  for (let message = 0; message < 100_000; message += 1) brings(connection, 'voice', 1);
  const told = news();
  assert.equal(told.length, VOICE_MESSAGES + 1);
  assert.deepEqual(told.at(-1), ['closed', STRANGER]);
  assert.equal(channelOf(connection, 'voice').readyState, 'closing');
  assert.deepEqual([links.voice.open(STRANGER), links.voice.send(STRANGER, Uint8Array.of(1))], [false, false]);
  now += 10_001;
  brings(connection, 'voice', 1);
  assert.deepEqual([news(), events, links.links(), connection.closed], [[], [], { open: 1, opening: 0 }, false]);

  // A page that can play no sound has nobody listening there.
  const deaf = withVoice();
  deaf.links.openLink(STRANGER, false);
  opens(deaf.connections[0], 'voice');
  for (let message = 0; message <= VOICE_MESSAGES; message += 1) brings(deaf.connections[0], 'voice', 1);
  assert.equal(channelOf(deaf.connections[0], 'voice').readyState, 'closing');
});
