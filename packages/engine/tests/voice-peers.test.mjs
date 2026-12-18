// Whom a page talks with, and what it says to them for it: ../extras/voice/VoicePeers.ts, on channels, people and
// blocks made of nothing. Most cases are one page and what a peer says to it, with the page's words
// written down. The last ones are two pages whose words reach each other, each a moment after it was said.
//
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { VoicePeers, MOST, NEAR, FAR } = await import('../extras/voice/VoicePeers.ts');
const { MAX_VOICE_BYTES } = await import('../extras/voice/VoiceNetwork.ts');

/** How often it is looked who is near, and how long somebody asked keeps their place without an answer: ../extras/voice/VoicePeers.ts has them. */
const LOOK_MS = 250;
const PATIENCE_MS = 3000;

const YES = Uint8Array.of(1);
const NO = Uint8Array.of(0);
/** A message of the channel that is not a word of the handshake, as a frame of sound is. */
const STEP = Uint8Array.of(2, 0, 0, 0, 0, 0, 1, 0xfc);

/** Where the head of somebody is who stands at `x`, with the visitor of the page at 0. */
const HEAD = 1.6;

/**
 * A page's side of voice with everything it asks made of nothing. `told` is what voice was told, with whom it
 * could see at that moment, and `said` what went out, as `[peer, bytes]`.
 */
function page(t, name = 'own') {
  let events;
  let leave;
  const own = { name, now: 0, told: [], said: [], channels: new Set(), refuses: false, stopped: 0 };
  const people = new Map();
  const boxes = new Map();
  const head = { x: 0, y: HEAD, z: 0 };
  const world = {
    interiors: { drawn: undefined },
    entities: {
      people,
      blocks: boxes,
      player: { drive: { head: { position: head } } },
      blockAt: ({ x }) => [...boxes.values()].find((box) => x >= box.from && x <= box.to) ?? null,
    },
    network: {
      on(event, listener) {
        assert.equal(event, 'left');
        leave = listener;
        return () => { leave = undefined; };
      },
    },
  };
  const voice = new VoicePeers(world, {
    start(listener) { events = listener; },
    stop() {
      events = undefined;
      own.stopped += 1;
    },
    open: (peer) => own.channels.has(peer),
    link: () => assert.fail('voice asks for no connection'),
    send(peer, bytes) {
      if (own.refuses || !own.channels.has(peer)) return false;
      own.said.push([peer, bytes]);
      return true;
    },
  });
  const handlers = {
    changed: () => own.told.push(['changed', [...voice.peers()]]),
    message: (peer, bytes) => own.told.push(['message', peer, bytes]),
    left: () => own.told.push(['left']),
  };
  t.mock.method(performance, 'now', () => own.now);

  return Object.assign(own, {
    voice, world, boxes,
    start: () => voice.start(handlers),
    /** Somebody stands at `x`, and their head is at `y`. */
    at(peer, x, y = HEAD) {
      const drive = { position: { x, y: 0, z: 0 }, head: { position: { x, y, z: 0 } } };
      people.set(peer, { drawn: () => drive });
    },
    /** Somebody is there, and no pose of theirs has come yet. */
    unseen: (peer) => people.set(peer, { drawn: () => null }),
    gone: (peer) => people.delete(peer),
    /** The voice channel of a link opens, direct or relayed. */
    opens(peer) {
      own.channels.add(peer);
      events?.opened(peer);
    },
    /** The channel closes, alone or with its link. */
    closes(peer) {
      own.channels.delete(peer);
      events?.closed(peer);
    },
    hears: (peer, bytes) => events?.message(peer, bytes),
    leaves: () => leave?.(),
    /** The tick in which it is next looked who is near. */
    look() {
      own.now += LOOK_MS;
      voice.update(own.now);
    },
    /** Takes what was said, and what voice was told, since the last time. */
    words: () => own.said.splice(0).map(([peer, bytes]) => [peer, ...bytes]),
    news: () => own.told.splice(0),
    /** Whom it has said it wants, by the last word to each. */
    wants: () => [...new Map(own.said.map(([peer, bytes]) => [peer, bytes[0] === 1]))].filter(([, yes]) => yes).map(([peer]) => peer).sort(),
  });
}

/** A page that has begun, with `peer` two metres away on a link whose channel is open. */
function beside(t, peer = 'ann') {
  const own = page(t);
  own.start();
  own.at(peer, 2);
  own.opens(peer);
  return own;
}

/** The same once both want to talk, with what was said and told until then taken away. */
function joined(t, peer = 'ann') {
  const own = beside(t, peer);
  own.look();
  own.hears(peer, YES);
  assert.equal(own.voice.peers().has(peer), true);
  own.words();
  own.news();
  return own;
}

// Whom one wants.

test('somebody is wanted from 12 metres on and until they are further than 16, between the heads', (t) => {
  assert.deepEqual([MOST, NEAR, FAR], [8, 12, 16]);
  const own = page(t);
  own.start();
  own.opens('ann');
  const walk = (x, y) => {
    own.at('ann', x, y);
    own.look();
    return own.words();
  };
  assert.deepEqual(walk(12.01), []);
  assert.deepEqual(walk(12), [['ann', 1]]);
  assert.deepEqual(walk(15.99), [], 'kept beyond where they came in');
  assert.deepEqual(walk(16.01), [['ann', 0]]);
  assert.deepEqual(walk(12.01), [], 'and once lost, they have to come as near as anybody');
  assert.deepEqual(walk(0, HEAD + 12.01), [], 'height counts');
  assert.deepEqual(walk(0, HEAD + 11.9), [['ann', 1]]);
});

test('of many the eight nearest are wanted, and one goes only for somebody nearer by four metres', (t) => {
  const own = page(t);
  own.start();
  // From the furthest to the nearest, so that the order they came in is no help.
  for (let x = 11; x >= 2; x -= 1) {
    own.at(`at ${String(x).padStart(2, '0')}`, x);
    own.opens(`at ${String(x).padStart(2, '0')}`);
  }
  own.look();
  assert.deepEqual(own.wants(), ['at 02', 'at 03', 'at 04', 'at 05', 'at 06', 'at 07', 'at 08', 'at 09']);

  // The furthest of them goes to 11 metres, which leaves two who are not wanted nearer than them, by too little.
  own.at('at 09', 11);
  own.at('at 10', 7.1);
  own.words();
  own.look();
  assert.deepEqual(own.words(), []);
  own.at('at 10', 6.9);
  own.look();
  assert.deepEqual(own.words().sort(), [['at 09', 0], ['at 10', 1]]);
  own.look();
  assert.deepEqual(own.words(), [], 'and whoever gave way does not come back by it');
});

test('two who are about equally far away do not take turns at the last place', (t) => {
  const own = page(t);
  own.start();
  for (let index = 0; index < MOST - 1; index += 1) {
    own.at(`near ${index}`, 1);
    own.opens(`near ${index}`);
  }
  for (const peer of ['ann', 'ben']) own.opens(peer);
  for (const peer of own.channels.keys()) own.hears(peer, YES);
  own.at('ann', 9);
  own.at('ben', 10);
  own.look();
  assert.equal(own.words().length, MOST);
  for (let round = 0; round < 20; round += 1) {
    own.at('ann', round % 2 ? 8 : 11);
    own.at('ben', round % 2 ? 11 : 8);
    own.look();
  }
  assert.deepEqual(own.words(), []);
});

test('a host is never asked, nor somebody of whom no pose has come', (t) => {
  const own = page(t);
  own.start();
  own.boxes.set('home', { host: 'home', from: 50, to: 60 });
  own.at('home', 1);
  own.opens('home');
  own.unseen('ann');
  own.opens('ann');
  for (let round = 0; round < 3; round += 1) own.look();
  own.hears('home', YES);
  assert.deepEqual([own.words(), own.news(), own.voice.peers().size], [[], [], 0]);

  own.at('ann', 1);
  own.look();
  assert.deepEqual(own.words(), [['ann', 1]]);
});

test('with the inside of a block on the screen only who stands in that block is wanted, from that very tick on', (t) => {
  const own = page(t);
  own.start();
  own.boxes.set('home', { host: 'home', from: -5, to: 5 });
  own.boxes.set('next', { host: 'next', from: 6, to: 10 });
  own.at('inside', 4);
  own.at('outside', 5.5);
  own.at('next door', 7);
  for (const peer of ['inside', 'outside', 'next door']) own.opens(peer);
  own.look();
  assert.deepEqual(own.words().sort(), [['inside', 1], ['next door', 1], ['outside', 1]], 'in the street everybody is on the screen');
  for (const peer of ['inside', 'outside', 'next door']) own.hears(peer, YES);
  own.news();

  // Through the wall, a thousandth of a second after the last look.
  own.world.interiors.drawn = 'home';
  own.now += 1;
  own.voice.update(own.now);
  assert.deepEqual(own.words().sort(), [['next door', 0], ['outside', 0]]);
  assert.deepEqual(own.news(), [['changed', ['inside']]]);

  own.world.interiors.drawn = undefined;
  own.now += 1;
  own.voice.update(own.now);
  assert.deepEqual(own.words().sort(), [['next door', 1], ['outside', 1]]);
});

// What is said.

test('nothing is said before voice has begun, nor before it was looked who is near', (t) => {
  const own = page(t);
  own.at('ann', 2);
  for (let round = 0; round < 3; round += 1) own.look();
  assert.deepEqual(own.words(), []);
  own.start();
  own.opens('ann');
  assert.deepEqual(own.words(), [], 'nobody has been looked for yet');
  own.look();
  assert.deepEqual(own.words(), [['ann', 1]]);
});

test('what one wants is said once for each change, and it is looked for four times a second', (t) => {
  const own = beside(t);
  for (let tick = 0; tick < 100; tick += 1) {
    own.now += 10;
    own.voice.update(own.now);
  }
  assert.deepEqual(own.words(), [['ann', 1]]);
  own.hears('ann', YES);
  own.look();
  assert.deepEqual(own.words(), [], 'their word changes nothing about ours');

  own.at('ann', 30);
  own.now += LOOK_MS - 1;
  own.voice.update(own.now);
  assert.deepEqual(own.words(), []);
  own.now += 1;
  own.voice.update(own.now);
  assert.deepEqual(own.words(), [['ann', 0]]);
  for (let round = 0; round < 10; round += 1) own.look();
  assert.deepEqual(own.words(), []);
});

test('a word the channel did not take is said again at the next look, and nobody is joined by it meanwhile', (t) => {
  const own = beside(t);
  own.refuses = true;
  own.look();
  own.hears('ann', YES);
  assert.deepEqual([own.words(), own.voice.peers().size], [[], 0]);
  own.refuses = false;
  own.look();
  assert.deepEqual(own.words(), [['ann', 1]]);
  assert.deepEqual([...own.voice.peers()], ['ann']);
});

// Both have to want it.

test('two are joined once both want it, whoever says so first, and no longer when one does not', (t) => {
  const own = beside(t);
  own.look();
  assert.deepEqual([own.voice.peers().size, own.news()], [0, []], 'we want them, and they have not said');
  own.hears('ann', YES);
  assert.deepEqual(own.news(), [['changed', ['ann']]]);
  own.hears('ann', YES);
  own.look();
  assert.deepEqual(own.news(), [], 'what is as it was is not told again');
  own.hears('ann', NO);
  assert.deepEqual(own.news(), [['changed', []]]);

  // They want us first.
  own.at('ben', 30);
  own.opens('ben');
  own.hears('ben', YES);
  own.look();
  assert.deepEqual([own.voice.peers().size, own.news()], [0, []], 'they want us, and we do not want them');
  own.at('ben', 3);
  own.look();
  assert.deepEqual(own.news(), [['changed', ['ben']]]);
  own.at('ben', 30);
  own.look();
  assert.deepEqual(own.news(), [['changed', []]]);
});

test('a frame counts only while both want it, and voice knows of the person before the first', (t) => {
  const own = beside(t);
  own.hears('ann', STEP);
  own.look();
  own.hears('ann', STEP);
  assert.deepEqual(own.news(), []);
  own.hears('ann', YES);
  own.hears('ann', STEP);
  assert.deepEqual(own.news(), [['changed', ['ann']], ['message', 'ann', STEP]]);
  own.hears('ann', new Uint8Array(MAX_VOICE_BYTES));
  own.hears('ann', new Uint8Array(MAX_VOICE_BYTES + 1));
  assert.deepEqual(own.news().map(([what, , bytes]) => [what, bytes.length]), [['message', MAX_VOICE_BYTES]]);
  own.hears('ann', NO);
  own.hears('ann', STEP);
  assert.deepEqual(own.news(), [['changed', []]]);
  own.hears('nobody', YES);
  own.hears('nobody', STEP);
  assert.deepEqual(own.news(), []);
});

test('a frame is sent only to somebody joined, and only one of a length the channel is for', (t) => {
  const own = beside(t);
  const send = (bytes = STEP, peer = 'ann') => own.voice.send(peer, bytes);
  assert.equal(send(), false, 'neither has said a word');
  own.look();
  assert.equal(send(), false, 'they have not said that they want it');
  own.hears('ann', YES);
  own.words();
  assert.equal(send(), true);
  assert.deepEqual(own.said.splice(0), [['ann', STEP]]);
  assert.equal(send(new Uint8Array(MAX_VOICE_BYTES)), true);
  assert.equal(send(new Uint8Array(MAX_VOICE_BYTES + 1)), false);
  assert.equal(send(YES), false, 'one byte is a word of our own');
  assert.equal(send(new Uint8Array(0)), false);
  assert.equal(send(STEP, 'nobody'), false);
  own.words();

  own.refuses = true;
  assert.equal(send(), false, 'the channel did not take it');
  own.refuses = false;
  own.at('ann', 30);
  own.look();
  own.words();
  assert.equal(send(), false, 'we do not want it any more');
  assert.deepEqual(own.words(), []);
});

// The link.

test('a link replaced by another for the same peer begins again once they are seen near, with neither having said a word', (t) => {
  const own = joined(t);
  own.closes('ann');
  assert.deepEqual(own.news(), [['changed', []]]);
  own.opens('ann');
  own.hears('ann', YES);
  assert.deepEqual([own.words(), own.news()], [[], []], 'a page that does not look, since it is hidden, would not play them');
  own.hears('ann', NO);
  own.look();
  assert.deepEqual(own.words(), [['ann', 1]]);
  own.hears('ann', STEP);
  assert.deepEqual([own.news(), own.voice.peers().size], [[], 0], 'what they said on the old one is over');
  own.hears('ann', YES);
  assert.deepEqual(own.news(), [['changed', ['ann']]]);
});

test('a channel that closes alone ends voice with that peer and nobody else', (t) => {
  const own = joined(t);
  own.at('ben', 3);
  own.opens('ben');
  own.hears('ben', YES);
  own.look();
  own.hears('ben', YES);
  own.words();
  own.news();
  own.closes('ann');
  assert.deepEqual(own.news(), [['changed', ['ben']]]);
  assert.equal(own.voice.send('ann', STEP), false);
  for (let round = 0; round < 3; round += 1) own.look();
  // The link ends later, and says so of the channel once more.
  own.closes('ann');
  own.closes('never opened');
  assert.deepEqual([own.words(), own.news()], [[], []]);
});

test('a peer may change its mind as often as its channel lets it', (t) => {
  const own = joined(t);
  for (let change = 0; change < 199; change += 1) own.hears('ann', change % 2 ? YES : NO);
  assert.equal(own.news().length, 199);
  assert.equal(own.voice.peers().size, 0);
  own.hears('ann', YES);
  assert.deepEqual([...own.voice.peers()], ['ann']);
});

// Who takes one of the places.

/** A page with `MOST` peers two metres away whose channels are open, unless `open` is false, and Ann four metres away,
 * who has said that she wants to talk. */
function crowded(t, open = true) {
  const own = page(t);
  own.start();
  for (let index = 0; index < MOST; index += 1) {
    own.at(`near ${index}`, 2);
    if (open) own.opens(`near ${index}`);
  }
  own.at('ann', 4);
  own.opens('ann');
  own.hears('ann', YES);
  return own;
}

test('somebody without an open channel takes no place and is not listed', (t) => {
  const own = crowded(t, false);
  own.at('one more', 5);
  own.look();
  assert.deepEqual([own.words(), [...own.voice.peers()]], [[['ann', 1]], ['ann']]);
  // Nor whoever had one and lost it.
  const other = crowded(t);
  for (let index = 0; index < MOST; index += 1) other.closes(`near ${index}`);
  other.look();
  assert.deepEqual([other.words(), [...other.voice.peers()]], [[['ann', 1]], ['ann']]);
});

test('eight who are asked and never answer give way after three seconds, to one only, and not again on their links', (t) => {
  const own = crowded(t);
  own.look();
  assert.equal(own.words().length, MOST);
  for (let ms = 0; ms < PATIENCE_MS; ms += LOOK_MS) own.look();
  assert.deepEqual([own.words(), own.voice.peers().size], [[], 0]);
  own.look();
  assert.deepEqual(own.words().sort(), [['ann', 1], ['near 7', 0]], 'the others are still asked, as there is room');
  assert.deepEqual(own.news(), [['changed', ['ann']]]);
  for (let round = 0; round < 100; round += 1) own.look();
  assert.deepEqual(own.words(), []);

  // Ann goes and comes back: they are known by then, so she does not wait.
  own.at('ann', 30);
  own.look();
  own.words();
  own.at('ann', 4);
  own.look();
  assert.equal(own.voice.peers().has('ann'), true);
});

test('somebody who answers late is chosen by how near they are from then on, also when they change their mind', (t) => {
  const own = crowded(t);
  for (let ms = 0; ms <= PATIENCE_MS + LOOK_MS; ms += LOOK_MS) own.look();
  for (let index = 0; index < MOST - 1; index += 1) own.hears(`near ${index}`, YES);
  own.at('ann', 7);
  own.look();
  assert.equal(own.voice.peers().size, MOST, 'the seven and Ann');
  own.words();
  own.hears('near 7', YES);
  own.look();
  assert.deepEqual(own.words().sort(), [['ann', 0], ['near 7', 1]], 'nearer by more than four metres');
  own.hears('near 7', NO);
  for (let round = 0; round < 100; round += 1) own.look();
  assert.deepEqual(own.words(), [], 'who has wanted it once has their place by distance, so that nobody takes turns');
});

// The end.

test('whoever still hears us is told at the end, and nobody is told or heard after it', (t) => {
  const own = joined(t);
  own.at('ben', 30);
  own.opens('ben');
  own.voice.dispose();
  assert.deepEqual(own.words(), [['ann', 0]]);
  assert.deepEqual([own.voice.peers().size, own.voice.send('ann', STEP), own.stopped], [0, false, 1]);
  own.look();
  own.leaves();
  own.voice.dispose();
  assert.deepEqual([own.words(), own.news(), own.stopped], [[], [], 1]);

  // Nor where the last word did not get out.
  const other = joined(t);
  other.refuses = true;
  other.voice.dispose();
  other.refuses = false;
  assert.deepEqual([other.voice.send('ann', STEP), other.words()], [false, []]);
});

test('a page that never began to talk says nothing at its end', (t) => {
  const own = page(t);
  own.at('ann', 2);
  own.opens('ann');
  own.voice.dispose();
  assert.deepEqual([own.words(), own.news(), own.stopped], [[], [], 0]);
});

test('leaving is told also with nobody near, and voice may end itself while it is told', (t) => {
  const own = page(t);
  own.start();
  own.leaves();
  assert.deepEqual(own.news(), [['left']]);

  const other = page(t);
  other.voice.start({ changed() {}, message() {}, left: () => other.voice.dispose() });
  other.at('ann', 2);
  other.opens('ann');
  other.look();
  other.words();
  // The links are gone by the time it is told.
  other.channels.clear();
  other.leaves();
  assert.deepEqual([other.words(), other.voice.peers().size, other.stopped], [[], 0, 1]);
});

// Two pages.

/** Two pages a few metres apart on one link. `arrive` hands over all that was said, in order, until it is quiet. */
function pair(t) {
  const [ann, ben] = [page(t, 'ann'), page(t, 'ben')];
  ann.start();
  ben.start();
  ann.at('ben', 3);
  ben.at('ann', 3);
  ann.opens('ben');
  ben.opens('ann');
  const arrive = () => {
    for (let moved = true; moved;) {
      moved = false;
      for (const [from, to] of [[ann, ben], [ben, ann]]) {
        const next = from.said.shift();
        if (!next) continue;
        to.hears(from.name, next[1]);
        moved = true;
      }
    }
  };
  return { ann, ben, arrive };
}

test('two pages are joined each with the other, and the first frame gets across', (t) => {
  const { ann, ben, arrive } = pair(t);
  // The one sends its first step from within `changed`, the earliest it can.
  const changed = ann.told.push.bind(ann.told);
  ann.told.push = (event) => {
    if (event[0] === 'changed') assert.equal(ann.voice.send('ben', STEP), true);
    return changed(event);
  };
  ann.look();
  arrive();
  assert.deepEqual([ann.voice.peers().size, ben.voice.peers().size], [0, 0], 'one wants it and the other has not looked');
  ben.look();
  arrive();
  assert.deepEqual([[...ann.voice.peers()], [...ben.voice.peers()]], [['ben'], ['ann']]);
  assert.deepEqual(ben.news(), [['changed', ['ann']], ['message', 'ann', STEP]]);
});

test('two pages whose people walk apart and back are joined as before, though only one of them lost the other', (t) => {
  const { ann, ben, arrive } = pair(t);
  ann.look();
  ben.look();
  arrive();
  ann.at('ben', 17);
  ann.look();
  arrive();
  assert.deepEqual([ann.voice.peers().size, ben.voice.peers().size], [0, 0]);
  // Out of reach and back before a word of it has arrived: the other is told both, and in order.
  ann.at('ben', 3);
  ann.look();
  arrive();
  ben.news();
  ann.at('ben', 17);
  ann.look();
  ann.at('ben', 3);
  ann.look();
  arrive();
  assert.deepEqual([[...ann.voice.peers()], [...ben.voice.peers()]], [['ben'], ['ann']]);
  assert.deepEqual(ben.news(), [['changed', []], ['changed', ['ann']]]);
});
