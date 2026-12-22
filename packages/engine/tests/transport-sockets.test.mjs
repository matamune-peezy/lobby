// The link between a standalone host and its visitor over a WebSocket (extras/transport/TransportSockets.ts): what the two say to
// each other, when it is left to WebRTC, and what goes on the socket. Both ends are here, joined by this test, with a
// clock it turns. The host's real server is in apps/host/tests/files.test.mjs, and the page's frame with a real host
// in apps/web/tests/built.mjs (`files` and `blocked`).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import './resolve-ts.mjs';

const { LINK_PATH, LINK_PROTOCOL, linkSockets, proofOf } = await import('../extras/transport/TransportSockets.ts');

const ADDRESS = 'https://1.2.3.4';
const MARK = 1000;
const text = new TextDecoder();
const bytes = (...values) => Uint8Array.of(...values);

/**
 * One end: the links under test before a WebRTC transport that writes down what it is asked. `log` has that and what is
 * reported, in order, and `said` the signals for the other end.
 */
function end({ standalone = false, version = 3, directOnly = true, reach } = {}) {
  const log = [];
  const said = [];
  let rtc;
  const raw = {
    start: (events) => (rtc = events),
    openLink: (_, initiator) => log.push(['rtc-open', initiator]),
    closeLink: () => log.push(['rtc-close']),
    signal: (_, payload) => log.push(['rtc-signal', JSON.parse(text.decode(payload)).type]),
    sendReliable: () => log.push(['rtc-reliable']),
    sendDatagram: () => log.push(['rtc-datagram']),
    sendBlob: () => log.push(['rtc-blob']),
    takeBlobQueues: () => undefined,
    links: () => ({ open: 0, opening: 0 }),
    stop: () => log.push(['rtc-stop']),
    ...(reach ? { reachHost: reach } : {}),
  };
  const links = linkSockets(raw, { direct_only: () => directOnly, peer_version: () => version ?? undefined }, standalone);
  const report = (name) => (_, ...rest) => log.push([name, ...rest.map((one) => (one instanceof Uint8Array ? [...one] : one))]);
  links.start({
    linkOpened: report('opened'), linkClosed: report('closed'), linkReliable: report('reliable'), linkDatagram: report('datagram'),
    linkBlob: report('blob'), linkBlobQueued: report('queued'), linkSignal: (_, payload) => said.push(JSON.parse(text.decode(payload))),
  }, { blobLowMark: MARK });
  return { links, log, said, rtc: () => rtc, hear: (message) => links.signal('peer', new TextEncoder().encode(JSON.stringify(message))) };
}

/** A visitor and its host, whose WebSockets reach each other unless `blocked`. `carry` hands each what the other has said. */
function pair(t, { initiator = true, address = ADDRESS, blocked = false } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_000_000 });
  const host = end({ standalone: true });
  const reached = [];
  const it = { host, reached, held: 0, cut: false };
  const visitor = end({
    reach(to, secret, hears) {
      const there = { left: false };
      reached.push({ to, secret, there });
      if (blocked) return () => void (there.left = true);
      queueMicrotask(() => {
        const theirs = host.links.admit(secret);
        if (!theirs) return hears.closed();
        let open = true;
        const close = () => {
          if (!open || it.cut) return;
          open = false;
          hears.closed();
          theirs.closed();
        };
        theirs.opened({ send: (message, gone) => (it.gone = gone, it.cut || hears.message(message)), queued: () => it.held, close });
        hears.opened({ send: (message) => it.cut || theirs.message(message), queued: () => 0, close });
      });
      return () => void (there.left = true);
    },
  });
  host.links.setLinkAddress(address ?? undefined);
  it.visitor = visitor;
  it.carry = async () => {
    for (let round = 0; round < 4; round += 1) {
      for (const message of visitor.said.splice(0)) host.hear(message);
      for (const message of host.said.splice(0)) visitor.hear(message);
      await Promise.resolve();
    }
  };
  it.open = () => {
    host.links.openLink('peer', !initiator);
    visitor.links.openLink('peer', initiator);
  };
  t.after(() => { visitor.links.stop(); host.links.stop(); });
  return it;
}

test('a visitor reaches a host at its address, whoever would make the offer, and everything goes there', async (t) => {
  for (const initiator of [true, false]) {
    await t.test(`initiator ${initiator}`, async (t) => {
      const it = pair(t, { initiator });
      const { host, visitor } = it;
      it.open();
      assert.deepEqual([host.said, host.links.links()], [[], { open: 0, opening: 1 }]);
      const [ask] = visitor.said;
      assert.deepEqual(Object.keys(ask), ['type', 'proof']);
      await it.carry();
      assert.deepEqual([host.log, visitor.log], [[['opened']], [['opened']]]);
      assert.equal(it.reached[0].to, ADDRESS);
      assert.equal(ask.proof, proofOf(it.reached[0].secret));
      assert.ok(!JSON.stringify(ask).includes(it.reached[0].secret), 'a node must not hear the secret');
      assert.deepEqual([host.links.links(), host.links.overSockets(), visitor.links.links()], [{ open: 1, opening: 0 }, 1, { open: 1, opening: 0 }]);

      visitor.links.sendReliable('peer', bytes(1, 2));
      visitor.links.sendDatagram('peer', bytes(3));
      visitor.links.sendBlob('peer', bytes(4));
      host.links.sendReliable('peer', bytes(5));
      host.links.sendDatagram('peer', bytes(6));
      host.links.sendBlob('peer', bytes(7, 8));
      assert.deepEqual(host.log.slice(1), [['reliable', [1, 2]], ['datagram', [3]], ['blob', [4]]]);
      assert.deepEqual(visitor.log.slice(1), [['reliable', [5]], ['datagram', [6]], ['blob', [7, 8]]]);

      visitor.links.closeLink('peer');
      assert.deepEqual([host.log.at(-1), visitor.log.length, host.links.overSockets()], [['closed'], 4, 0]);
    });
  }
});

test('a secret is good once, for the visitor who sent its proof, and for as long as the host waits', async (t) => {
  const it = pair(t);
  it.open();
  assert.equal(it.host.links.admit('0'.repeat(64)), undefined);
  await it.carry();
  assert.equal(it.host.links.admit(it.reached[0].secret), undefined, 'the link is open');
  it.host.links.closeLink('peer');
  assert.equal(it.host.links.admit(it.reached[0].secret), undefined, 'the link is closed');

  // What is no proof is not answered.
  it.host.links.openLink('peer', false);
  for (const proof of [undefined, 1, '', 'A'.repeat(64), '0'.repeat(65)]) it.host.hear({ type: 'socket', proof });
  assert.deepEqual(it.host.said, []);
});

test('without an address the link is WebRTC at once, and nobody waits for the other', async (t) => {
  await t.test('the visitor offers', async (t) => {
    const it = pair(t, { address: null });
    it.open();
    assert.deepEqual(it.host.log, [['rtc-open', false]]);
    await it.carry();
    assert.deepEqual([it.host.log, it.visitor.log], [[['rtc-open', false]], [['rtc-open', true]]]);
  });
  await t.test('the host offers', async (t) => {
    const it = pair(t, { address: null, initiator: false });
    it.open();
    it.host.said.push({ type: 'offer', sdp: '' }, { type: 'candidate', candidate: 'a' });
    await it.carry();
    assert.deepEqual(it.host.log, [['rtc-open', true]]);
    assert.deepEqual(it.visitor.log, [['rtc-open', false], ['rtc-signal', 'offer'], ['rtc-signal', 'candidate']]);
  });
  assert.deepEqual([LINK_PATH, LINK_PROTOCOL], ['link', 'mv-link']);
});

test('an address that cannot be reached leaves the link to WebRTC after four seconds, and is not tried again for ten minutes if that works', async (t) => {
  for (const initiator of [true, false]) {
    await t.test(`initiator ${initiator}`, async (t) => {
      const it = pair(t, { initiator, blocked: true });
      const { host, visitor } = it;
      it.open();
      await it.carry();
      t.mock.timers.tick(3999);
      assert.deepEqual([host.log, visitor.log], [[], []]);
      t.mock.timers.tick(1);
      assert.equal(it.reached[0].there.left, true);
      if (initiator) visitor.said.push({ type: 'offer', sdp: '' });
      await it.carry();
      assert.deepEqual(visitor.log, [['rtc-open', initiator]]);
      assert.deepEqual(host.log, initiator ? [['rtc-open', false], ['rtc-signal', 'offer']] : [['rtc-open', true]]);
      assert.equal(host.links.admit(it.reached[0].secret), undefined, 'the host waits no longer');

      // It never opened, so the next attempt begins as the first did.
      visitor.rtc().linkClosed('peer');
      host.rtc().linkClosed('peer');
      it.open();
      await it.carry();
      assert.equal(it.reached.length, 2);
      t.mock.timers.tick(4000);
      await it.carry();
      visitor.rtc().linkOpened('peer');
      visitor.links.closeLink('peer');
      it.open();
      await it.carry();
      assert.equal(it.reached.length, 2);
      assert.deepEqual(visitor.log.at(-1), ['rtc-open', initiator]);
      visitor.links.closeLink('peer');
      host.links.closeLink('peer');
      t.mock.timers.tick(10 * 60_000);
      it.open();
      await it.carry();
      assert.equal(it.reached.length, 3);
    });
  }
});

test('a visitor asks again for four seconds and then leaves the link to WebRTC', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_000_000 });
  const visitor = end({ reach: () => assert.fail('there is no address') });
  visitor.links.openLink('peer', false);
  for (let i = 0; i < 3; i += 1) t.mock.timers.tick(1000);
  assert.equal(visitor.said.length, 4);
  assert.equal(new Set(visitor.said.map(({ proof }) => proof)).size, 1);
  assert.deepEqual(visitor.log, []);
  t.mock.timers.tick(1000);
  assert.deepEqual([visitor.log, visitor.said.at(-1)], [[['rtc-open', false]], { type: 'rtc' }]);
  // An answer that comes now is too late.
  visitor.hear({ type: 'socket', address: ADDRESS });
  assert.equal(visitor.log.length, 1);
});

test('a peer of an older version, one that is no standalone host and a visitor without WebSockets have WebRTC as before', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_000_000 });
  for (const other of [{ version: 2 }, { version: null }, { directOnly: false }]) {
    for (const standalone of [true, false]) {
      const it = end({ ...other, standalone, reach: () => assert.fail('nobody is reached') });
      it.links.setLinkAddress(ADDRESS);
      it.links.openLink('peer', true);
      it.hear({ type: 'answer' });
      it.links.sendReliable('peer', bytes(1));
      it.links.sendDatagram('peer', bytes(1));
      it.links.sendBlob('peer', bytes(1));
      it.links.closeLink('peer');
      assert.deepEqual([it.said, it.log], [[], [['rtc-open', true], ['rtc-signal', 'answer'], ['rtc-reliable'], ['rtc-datagram'], ['rtc-blob'], ['rtc-close']]]);
    }
  }
  const bare = end();
  bare.links.openLink('peer', true);
  assert.deepEqual([bare.said, bare.log], [[], [['rtc-open', true]]]);
  bare.links.openLink('peer', false);
  assert.deepEqual([bare.said, bare.log.at(-1)], [[{ type: 'rtc' }], ['rtc-open', false]]);
});

test('a visitor that starts again is let in again, whatever became of its link before', async (t) => {
  for (const initiator of [true, false]) {
    await t.test(`initiator ${initiator}`, async (t) => {
      const it = pair(t, { initiator });
      it.open();
      await it.carry();
      // The visitor's connection is gone, and the host has not noticed.
      it.cut = true;
      it.visitor.links.openLink('peer', initiator);
      const late = it.visitor.said.map((message) => ({ ...message }));
      await it.carry();
      assert.deepEqual(it.host.log.slice(1), [['closed']]);
      it.cut = false;
      it.host.links.openLink('peer', !initiator);
      t.mock.timers.tick(1000);
      await it.carry();
      assert.deepEqual([it.host.log.at(-1), it.visitor.log.at(-1)], [['opened'], ['opened']]);
      // The same ask, come late, changes nothing.
      for (const message of late) it.host.hear(message);
      assert.deepEqual(it.host.log.at(-1), ['opened']);
    });
  }
});

test('either end takes a link for dead on which it heard nothing for twenty seconds, but not because it slept itself', async (t) => {
  const it = pair(t);
  it.open();
  await it.carry();
  for (let i = 0; i < 20; i += 1) t.mock.timers.tick(5000);
  assert.deepEqual([it.host.log, it.visitor.log], [[['opened']], [['opened']]]);
  it.cut = true;
  for (let i = 0; i < 4; i += 1) t.mock.timers.tick(5000);
  assert.equal(it.host.log.length, 1);
  t.mock.timers.tick(5000);
  assert.deepEqual([it.host.log.at(-1), it.visitor.log.at(-1)], [['closed'], ['closed']]);

  it.cut = false;
  it.open();
  await it.carry();
  t.mock.timers.setTime(Date.now() + 60_000);
  assert.deepEqual([it.host.log.at(-1), it.visitor.log.at(-1)], [['opened'], ['opened']]);
});

test('what waits on a socket is counted for downloads, holds poses back, and ends a link that takes nothing', async (t) => {
  const it = pair(t);
  it.open();
  await it.carry();
  const { links, log } = it.host;
  assert.equal(links.takeBlobQueues(), undefined);
  it.held = 5000;
  links.sendBlob('peer', bytes(1));
  assert.deepEqual([links.takeBlobQueues(), links.takeBlobQueues()], [[['peer', 5000]], undefined]);
  it.gone();
  assert.equal(log.length, 1);
  it.held = MARK;
  it.gone();
  it.gone();
  assert.deepEqual(log.slice(1), [['queued', MARK]]);

  const poses = () => it.visitor.log.filter(([what]) => what === 'datagram').length;
  it.held = 64 * 1024;
  links.sendDatagram('peer', bytes(1));
  assert.equal(poses(), 1);
  it.held += 1;
  links.sendDatagram('peer', bytes(1));
  assert.equal(poses(), 1);
  it.held = 9 * 1024 * 1024;
  links.sendReliable('peer', bytes(1));
  assert.deepEqual([log.at(-1), links.overSockets()], [['closed'], 0]);
});
