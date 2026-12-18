// Whose a thing is: every rule at the top of ../extras/host/HostProgramJudge.ts, each with who has the thing then and where it
// goes on from. Run it with `node --test packages/engine/tests/program-judge.test.mjs`.
//
// What the copies make of it is in ./program-games.test.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { CLAIM, MAX_COUNTER, MIN_SPOT_BYTES } = await import('../extras/program/ProgramFrames.ts');
const { HELD_MOST, Judge, SILENT_AT_REST_MS, SILENT_MS, SPEED_MOST } = await import('../extras/host/HostProgramJudge.ts');

/** The host's clock when a test begins, and what a visitor's clock says then. */
const NOW = 5_000;
const THEIRS = 1_700_000_000_000;

/** A spot of a thing with `state` bytes of state, all of them `mark`, and this speed. */
function spot(mark, speed = [1, 2, 3], state = 0) {
  const bytes = new Uint8Array(MIN_SPOT_BYTES + state).fill(mark);
  speed.forEach((value, axis) => new DataView(bytes.buffer).setFloat32(bytes.length - 12 + 4 * axis, value, true));
  return bytes;
}
const claim = (what, turn, mark, speed, index = 0) => ({ what: CLAIM[what], index, turn, time: THEIRS, spot: spot(mark, speed) });
/** What the judge says of a thing, without its spot, and the spot's first byte and speed. */
const says = (judge, index = 0) => {
  const { owner, turn, time, spot: bytes } = judge.entry(index);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return { owner, turn, time, at: bytes[0], speed: bytes.length === 0 ? undefined : [0, 4, 8].map((n) => view.getFloat32(bytes.length - 12 + n, true)) };
};

test('everything begins with the host half, as declared: no spot', () => {
  const judge = new Judge([0, 16], NOW);
  assert.equal(judge.size, 2);
  for (const index of [0, 1]) assert.deepEqual(judge.entry(index), { index, refused: false, owner: 0, turn: 0, time: NOW, spot: new Uint8Array() });
  assert.equal(judge.entry(1, true).refused, true);
  assert.throws(() => new Judge([65], NOW), RangeError);
});

test('a visitor takes it: theirs, one turn on, from their spot with the kick in it and their clock', () => {
  const judge = new Judge([0], NOW);
  assert.equal(judge.claim(3, claim('TAKE', 0, 7, [4, 0, -2]), true, NOW + 10), 'changed');
  assert.deepEqual(says(judge), { owner: 3, turn: 1, time: THEIRS, at: 7, speed: [4, 0, -2] });
  // Again what is theirs already: only where it is.
  assert.equal(judge.claim(3, claim('TAKE', 1, 8), true, NOW + 20), 'changed');
  assert.deepEqual([says(judge).turn, says(judge).at], [1, 8]);
});

test('two take it in one moment: the first has it, the other is told no, and nothing changes', () => {
  const judge = new Judge([0], NOW);
  judge.claim(3, claim('TAKE', 0, 7), true, NOW);
  const before = judge.entry(0);
  assert.equal(judge.claim(4, claim('TAKE', 0, 9), true, NOW), 'refused');
  assert.deepEqual(judge.entry(0), before);
  // Who has heard of the first and takes it then has it: anybody inside may take anything.
  assert.equal(judge.claim(4, claim('TAKE', 1, 9), true, NOW), 'changed');
  assert.deepEqual([says(judge).owner, says(judge).turn], [4, 2]);
  // And what the first still says of it is of no thing of theirs.
  assert.equal(judge.claim(3, claim('REST', 1, 5), true, NOW), 'nothing');
  assert.equal(judge.claim(3, claim('GIVE', 1, 5), true, NOW), 'nothing');
  assert.deepEqual([says(judge).owner, says(judge).at], [4, 9]);
});

test('an old turn is good as long as every change since was their own doing', () => {
  const judge = new Judge([0], NOW);
  // Taken, given and taken again before the first answer came: all three name turn 0.
  for (const [what, owner, turn] of [['TAKE', 3, 1], ['GIVE', 0, 2], ['TAKE', 3, 3]]) {
    assert.equal(judge.claim(3, claim(what, 0, turn), true, NOW), 'changed', what);
    assert.deepEqual([says(judge).owner, says(judge).turn], [owner, turn]);
  }
  judge.claim(3, claim('GIVE', 0, 4), true, NOW);
  // Somebody else in between ends that, also if it is the host half's again by then.
  judge.claim(4, claim('TAKE', 4, 5), true, NOW);
  judge.claim(4, claim('GIVE', 5, 6), true, NOW);
  assert.deepEqual([says(judge).owner, says(judge).turn], [0, 6]);
  assert.equal(judge.claim(3, claim('TAKE', 0, 7), true, NOW), 'refused');
  assert.equal(judge.claim(3, claim('TAKE', 4, 7), true, NOW), 'refused');
  assert.equal(judge.claim(3, claim('TAKE', 6, 7), true, NOW), 'changed');
  // It is theirs by their own doing again, but a turn from before the other is still too old.
  judge.claim(3, claim('GIVE', 7, 8), true, NOW);
  assert.equal(judge.claim(3, claim('TAKE', 5, 7), true, NOW), 'refused');
  assert.equal(judge.claim(3, claim('TAKE', 6, 7), true, NOW), 'changed');
  // A turn that has not been is no turn.
  assert.equal(judge.claim(4, claim('TAKE', 10, 7), true, NOW), 'refused');
});

test('the host half has whatever it takes, from whoever has it and with whatever turn', () => {
  const judge = new Judge([0], NOW);
  judge.claim(3, claim('TAKE', 0, 7), true, NOW);
  assert.equal(judge.claim(0, { ...claim('TAKE', 0, 9), time: NOW - 50 }, true, NOW), 'changed');
  assert.deepEqual(says(judge), { owner: 0, turn: 2, time: NOW - 50, at: 9, speed: [1, 2, 3] });
  // Whoever had it is told no if they take it without having heard of that.
  assert.equal(judge.claim(3, claim('TAKE', 1, 7), true, NOW), 'refused');
});

test('given: the host half goes on from there, speed and all, and by its own clock', () => {
  const judge = new Judge([0], NOW);
  judge.claim(3, claim('TAKE', 0, 7), true, NOW);
  assert.equal(judge.claim(3, claim('GIVE', 1, 8, [0, 5, 0]), true, NOW + 30), 'changed');
  assert.deepEqual(says(judge), { owner: 0, turn: 2, time: NOW + 30, at: 8, speed: [0, 5, 0] });
});

test('at rest: the spot is new, the owner is not, and it has no speed', () => {
  const judge = new Judge([0], NOW);
  judge.claim(3, claim('TAKE', 0, 7), true, NOW);
  assert.equal(judge.claim(3, claim('REST', 1, 8, [0, 5, 0]), true, NOW), 'changed');
  assert.deepEqual(says(judge), { owner: 3, turn: 1, time: THEIRS, at: 8, speed: [0, 0, 0] });
  assert.equal(judge.claim(4, claim('REST', 1, 9), true, NOW), 'nothing');
  assert.equal(judge.claim(0, claim('REST', 1, 9), true, NOW), 'nothing');
});

test('whoever is gone loses everything at once: the host half has it, where it was last seen', () => {
  const judge = new Judge([0, 0, 0], NOW);
  judge.claim(3, claim('TAKE', 0, 7, undefined, 0), true, NOW);
  judge.claim(4, claim('TAKE', 0, 7, undefined, 1), true, NOW);
  judge.claim(3, claim('TAKE', 0, 7, undefined, 2), true, NOW);
  assert.deepEqual(judge.gone(3, NOW + 40), [0, 2]);
  for (const index of [0, 2]) assert.deepEqual(judge.entry(index), { index, refused: false, owner: 0, turn: 2, time: NOW + 40, spot: new Uint8Array() });
  assert.equal(says(judge, 1).owner, 4);
  assert.deepEqual(judge.gone(3, NOW + 50), []);
  assert.deepEqual(judge.gone(0, NOW + 50), [], 'the host half lost its things');
  // It was not their doing, so what they took before they heard of it is not theirs.
  assert.equal(judge.claim(3, claim('TAKE', 1, 7), true, NOW + 60), 'refused');
});

test('whoever is silent for two seconds is as good as gone, and whoever is heard of is not', () => {
  assert.equal(SILENT_MS, 2_000);
  const judge = new Judge([0, 0], NOW);
  judge.claim(3, claim('TAKE', 0, 7, undefined, 0), true, NOW);
  judge.claim(4, claim('TAKE', 0, 7, undefined, 1), true, NOW);
  judge.heard(4, NOW + 1_500);
  assert.deepEqual(judge.silent(NOW + 2_000), []);
  assert.deepEqual(judge.silent(NOW + 2_001), [0]);
  assert.deepEqual([says(judge, 0).owner, says(judge, 1).owner], [0, 4]);
  // What they still claim of it is not theirs. A claim of something else is a sign of them.
  assert.equal(judge.claim(3, claim('GIVE', 1, 9), true, NOW + 2_100), 'nothing');
  assert.equal(judge.claim(3, claim('TAKE', 2, 9), true, NOW + 2_100), 'changed');
  assert.deepEqual(judge.silent(NOW + 3_000), []);
});

test('whoever said nothing new may be silent for longer, and what came before that does not cut it short', () => {
  assert.equal(SILENT_AT_REST_MS, 6_000);
  const judge = new Judge([0, 0], NOW);
  judge.claim(3, claim('TAKE', 0, 7, undefined, 0), true, NOW);
  judge.claim(4, claim('TAKE', 0, 7, undefined, 1), true, NOW);
  // They stand still and are heard of once a second, and four of those packets are lost.
  judge.heard(3, NOW + 1_000, true);
  judge.heard(4, NOW + 1_000, true);
  assert.deepEqual(judge.silent(NOW + 6_000), []);
  judge.heard(3, NOW + 6_000, true);
  // The other says something new and then nothing more: the two seconds.
  judge.heard(4, NOW + 6_010);
  assert.deepEqual(judge.silent(NOW + 8_010), []);
  assert.deepEqual(judge.silent(NOW + 8_011), [1]);
  // A claim that comes late over the other way is a sign as well, and takes nothing from what was given.
  judge.claim(3, claim('REST', 1, 8, undefined, 0), true, NOW + 6_100);
  assert.deepEqual(judge.silent(NOW + 12_000), []);
  assert.deepEqual(judge.silent(NOW + 12_001), [0]);
});

test('nobody has more than they may hold, nobody outside the box takes anything, and what is no claim is nothing', () => {
  const most = HELD_MOST;
  const judge = new Judge(Array.from({ length: most + 3 }, () => 0), NOW);
  for (let index = 0; index < most; index += 1) assert.equal(judge.claim(3, claim('TAKE', 0, 7, undefined, index), true, NOW), 'changed');
  assert.equal(judge.claim(3, claim('TAKE', 0, 7, undefined, most), true, NOW), 'refused');
  assert.equal(judge.claim(3, claim('TAKE', 1, 8, undefined, 0), true, NOW), 'changed', 'one more includes what is theirs already');
  judge.claim(3, claim('GIVE', 1, 7, undefined, 0), true, NOW);
  assert.equal(judge.claim(3, claim('TAKE', 0, 7, undefined, most), true, NOW), 'changed');
  // The half has as many as there are.
  assert.equal(judge.claim(0, claim('TAKE', 0, 7, undefined, most + 1), true, NOW), 'changed');
  assert.equal(judge.claim(4, claim('TAKE', 0, 7, undefined, most + 2), false, NOW), 'refused');
  // A thing that is not there, and a spot of another thing's length.
  assert.equal(judge.claim(4, claim('TAKE', 0, 7, undefined, most + 3), true, NOW), 'nothing');
  assert.equal(judge.claim(4, { ...claim('TAKE', 0, 7, undefined, most + 2), spot: spot(7, [0, 0, 0], 4) }, true, NOW), 'nothing');
  assert.equal(says(judge, most + 2).owner, 0);
});

test('a speed is held to what a thing may have, and one that is no number is none', () => {
  const judge = new Judge([0], NOW);
  const given = claim('TAKE', 0, 7, [1e9, -Infinity, NaN]);
  const bytes = given.spot.slice();
  judge.claim(3, given, true, NOW);
  assert.deepEqual(says(judge).speed, [SPEED_MOST, 0, 0]);
  judge.claim(3, claim('TAKE', 1, 7, [-5_000, 99, -99]), true, NOW);
  assert.deepEqual(says(judge).speed, [-SPEED_MOST, 99, -99]);
  assert.deepEqual(given.spot, bytes, 'the claim itself was written to');
});

test('the turn goes up by one at every change of the owner and at nothing else, and a turn that is not yet is none', () => {
  const judge = new Judge([0], NOW);
  assert.equal(judge.claim(3, claim('TAKE', MAX_COUNTER, 7), true, NOW), 'refused');
  for (let turn = 0; turn < 1_000; turn += 2) {
    judge.claim(3, claim('TAKE', turn, 7), true, NOW);
    judge.claim(3, claim('REST', turn + 1, 7), true, NOW);
    judge.claim(0, claim('TAKE', turn + 1, 7), true, NOW);
    judge.claim(0, claim('REST', turn + 2, 7), true, NOW);
  }
  assert.deepEqual([says(judge).owner, says(judge).turn], [0, 1_000]);
});
