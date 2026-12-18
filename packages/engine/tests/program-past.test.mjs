// The history as a block's host keeps it and sends it (../extras/host/HostProgramPast.ts): what is added, how far each visitor
// is, and the pace. Run it with `node --test packages/engine/tests/program-past.test.mjs`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { MAX_ENTRY_BYTES, MAX_PAST_BYTES, SEEN_EVERY_BYTES, encode } = await import('../extras/program/ProgramFrames.ts');
const {
  LATE_MS, LINK_BYTES_A_SECOND, PAST_AHEAD_BYTES, PAST_BYTES_A_SECOND, PAST_FRAMES_A_SECOND, PAST_MOST_BYTES, Past, Reader,
} = await import('../extras/host/HostProgramPast.ts');

const NOW = 5_000;

/** Everything that goes to this visitor now, as it would be sent: the pieces, each checked against its frame. */
function sent(past, reader, now) {
  const pieces = [];
  for (let piece; (piece = past.next(reader, now)); ) {
    const { round, from, late, list, bytes } = piece;
    assert.equal(encode({ kind: 'past', epoch: 1, round, from, late, list }).length, bytes, 'a piece is not as long as its frame');
    reader.went(piece, now);
    pieces.push(piece);
  }
  return pieces;
}

test('an entry is 1 to 255 bytes of JSON in UTF-8, and there are 256 KiB of them', () => {
  assert.equal(PAST_MOST_BYTES, 256 * 1024);
  const past = new Past();
  for (const [json, taken] of [['0', true], ['', false], [5, false], [`"${'x'.repeat(253)}"`, true], [`"${'x'.repeat(254)}"`, false], [`"${'é'.repeat(126)}"`, true], [`"${'é'.repeat(127)}"`, false], ['"\ud800"', false], ['"🜁"', true]]) {
    assert.equal(past.add(json, NOW), taken, String(json));
  }
  assert.equal(past.length, 4);
  past.clear();
  assert.deepEqual([past.length, past.round], [0, 1]);
  let count = 0;
  while (past.add(`"${'x'.repeat(MAX_ENTRY_BYTES - 2)}"`, NOW)) count += 1;
  assert.equal(count, PAST_MOST_BYTES / (MAX_ENTRY_BYTES + 1));
  assert.equal(past.add('0', NOW), false);
  past.clear();
  assert.equal(past.add('0', NOW), true);
});

test('each visitor is sent on from where they are, and nothing twice', () => {
  const past = new Past();
  const [ann, bob] = [new Reader(), new Reader()];
  past.add('1', NOW);
  past.add('2', NOW);
  assert.deepEqual(sent(past, ann, NOW), [{ round: 0, from: 0, late: false, list: ['1', '2'], bytes: 18 }]);
  assert.deepEqual(sent(past, ann, NOW), []);
  past.add('3', NOW);
  assert.deepEqual(sent(past, ann, NOW).map(({ from, list }) => [from, list]), [[2, ['3']]]);
  assert.deepEqual(sent(past, bob, NOW).map(({ from, list }) => [from, list]), [[0, ['1', '2', '3']]]);
  // What did not go is offered again: nothing counts until it went.
  past.add('4', NOW);
  assert.deepEqual(past.next(bob, NOW), past.next(bob, NOW));
});

test('whoever is welcomed is told the round, also while there is nothing in it, and it is the number the history was made with', () => {
  const past = new Past(7);
  const reader = new Reader();
  assert.deepEqual(sent(past, reader, NOW), [{ round: 7, from: 0, late: false, list: [], bytes: 14 }]);
  assert.deepEqual(sent(past, reader, NOW), []);
  past.clear();
  assert.equal(sent(past, reader, NOW)[0].round, 8);
});

test('late is what is older than a second when it goes, and one frame is all late or not at all', () => {
  const past = new Past();
  past.add('1', NOW);
  past.add('2', NOW + 500);
  past.add('3', NOW + LATE_MS + 1);
  const pieces = sent(past, new Reader(), NOW + LATE_MS + 1);
  assert.deepEqual(pieces.map(({ from, late, list }) => [from, late, list]), [[0, true, ['1']], [1, false, ['2', '3']]]);
  assert.deepEqual(sent(past, new Reader(), NOW + 10_000).map(({ late, list }) => [late, list.length]), [[true, 3]]);
});

test('emptied: the next round, from its first entry on, also with nothing in it, and to everybody once', () => {
  const past = new Past();
  const [ann, bob] = [new Reader(), new Reader()];
  past.add('1', NOW);
  sent(past, ann, NOW);
  past.clear();
  assert.deepEqual(sent(past, ann, NOW), [{ round: 1, from: 0, late: false, list: [], bytes: 14 }]);
  assert.deepEqual(sent(past, ann, NOW), []);
  // He was sent nothing yet, but his copy may have the round before, from a welcome before this one.
  assert.deepEqual(sent(past, bob, NOW), [{ round: 1, from: 0, late: false, list: [], bytes: 14 }]);
  past.add('2', NOW);
  assert.deepEqual(sent(past, ann, NOW).map(({ round, from, list }) => [round, from, list]), [[1, 0, ['2']]]);
  // Emptied and filled before the next look: one frame says both.
  past.clear();
  past.add('3', NOW);
  for (const reader of [ann, bob]) assert.deepEqual(sent(past, reader, NOW).map(({ round, from, list }) => [round, from, list]), [[2, 0, ['3']]]);
});

/**
 * Sends the whole of `past` to `reader` as a visitor takes it: what was sent is there a tick of 50 ms later, and
 * what they say of it is back then too. Says how many bytes were on the way at the most and how long it took.
 */
function read(past, reader) {
  // The page's part: it counts the bytes that came and says how far it is for every `SEEN_EVERY_BYTES`.
  let ahead = 0, unsaid = 0, owes, now = NOW, entries = 0, most = 0, silent = 0;
  let waiting = sent(past, reader, now);
  const began = now;
  while (entries < past.length) {
    ahead = waiting.reduce((sum, { bytes }) => sum + bytes, 0);
    most = Math.max(most, ahead);
    // A tick later what was sent is there, and what is said of it is back.
    now += 50;
    for (const piece of waiting) {
      assert.equal(piece.from, entries, 'an entry is missing');
      entries += piece.list.length;
      unsaid += piece.bytes;
      if (unsaid >= SEEN_EVERY_BYTES) { unsaid = 0; owes = { round: piece.round, count: entries }; }
    }
    if (owes) reader.seen(owes.round, owes.count);
    owes = undefined;
    waiting = sent(past, reader, now);
    for (const piece of waiting) assert.ok(piece.bytes <= MAX_PAST_BYTES);
    silent = waiting.length === 0 ? silent + 1 : 0;
    assert.ok(silent < 40, `nothing went for two seconds at entry ${entries}`);
  }
  return { most, seconds: (now - began) / 1000, now };
}

test('at most half a second of the link that the visitor has not said they have, and they say it often enough that it goes on', () => {
  assert.equal(PAST_AHEAD_BYTES, LINK_BYTES_A_SECOND / 2);
  const past = new Past();
  for (let n = 0; n < 3_000; n += 1) past.add(JSON.stringify([n, 1234, -567, 3, 2]), NOW);
  const first = sent(past, new Reader(), NOW);
  assert.ok(first.reduce((sum, { bytes }) => sum + bytes, 0) <= PAST_AHEAD_BYTES && first.length === 8, `${first.length} frames went at once`);
  const { most, seconds, now } = read(past, new Reader());
  assert.ok(most <= PAST_AHEAD_BYTES && most > PAST_AHEAD_BYTES / 2, `${most} bytes were on the way`);
  const bytes = past.length * 20;
  assert.ok(seconds > bytes / PAST_BYTES_A_SECOND - 1.5 && seconds < bytes / PAST_BYTES_A_SECOND + 1, `${bytes} bytes took ${seconds} s`);

  // Who never says anything is sent no more, however long they are waited for.
  const mute = new Reader();
  sent(past, mute, now);
  assert.deepEqual(sent(past, mute, now + 60_000), []);
  mute.seen(0, 0);
  assert.deepEqual(sent(past, mute, now + 60_000), [], 'who has nothing yet was sent more');
  // Who says that they have more than there is has only themselves to thank: it comes at the same pace.
  mute.seen(7, 0);
  assert.equal(sent(past, mute, now + 60_000).length, first.length);
});

test('three quarters of the link go to the history, in as many frames as that needs, and the fullest history reaches a newcomer in about four seconds', () => {
  assert.equal(PAST_BYTES_A_SECOND, LINK_BYTES_A_SECOND * 3 / 4);
  // Enough frames for the bytes when they are full, and few of the link's sixty messages a second: events go on them too.
  assert.ok(PAST_FRAMES_A_SECOND * (MAX_PAST_BYTES - MAX_ENTRY_BYTES) > PAST_BYTES_A_SECOND && PAST_FRAMES_A_SECOND < 60 / 3);
  // The longest history there may be, of the longest entries: what is saved up goes at once, the rest at the pace.
  const past = new Past();
  while (past.add(`"${'x'.repeat(MAX_ENTRY_BYTES - 2)}"`, NOW));
  const { seconds } = read(past, new Reader());
  const expected = (PAST_MOST_BYTES - PAST_BYTES_A_SECOND) / PAST_BYTES_A_SECOND;
  assert.ok(seconds > expected - 0.5 && seconds < expected + 0.5 && seconds < 5, `the fullest took ${seconds} s, not ${expected}`);
});

test('at most sixteen frames a second, however little is in them', () => {
  const past = new Past();
  const reader = new Reader();
  let frames = 0;
  for (let now = NOW; now < NOW + 10_000; now += 50) {
    past.add('0', now);
    frames += sent(past, reader, now).length;
    reader.seen(0, past.length);
  }
  assert.ok(frames <= 11 * PAST_FRAMES_A_SECOND && frames >= 10 * PAST_FRAMES_A_SECOND, `${frames} frames in ten seconds`);
  assert.equal(reader.from(0) > past.length - 3, true, 'live entries were left behind');
});
