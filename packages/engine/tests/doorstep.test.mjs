// When the visitor is at the door of a block (../extras/block/Doorstep.ts), and so has its inside got ready. Run it
// with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { atDoor, DOORSTEP_M } = await import('../extras/block/Doorstep.ts');
const { STREET } = await import('../extras/world/PlayerBody.ts');

/** A block of 20 by 20 metres and 10 high, whose near wall runs along z = 0. */
const BOX = { min: { x: 0, z: 0 }, size: { x: 20, y: 10, z: 20 } };
const at = (x, y, z) => ({ x, y, z });
const still = at(0, 0, 0);

test('in the box is at the door', () => {
  assert.equal(atDoor(BOX, at(10, 1.5, 10), at(STREET.fast, 0, 0)), 0);
});

test('standing still counts within the doorstep, and not beyond it', () => {
  assert.equal(atDoor(BOX, at(10, 1.5, -3), still), undefined);
  assert.equal(atDoor(BOX, at(10, 1.5, -DOORSTEP_M), still), DOORSTEP_M);
  assert.equal(atDoor(BOX, at(10, 1.5, -DOORSTEP_M - 0.5), still), undefined);
});

test('walking or sprinting along a wall is not at the door, however near', () => {
  for (const speed of [STREET.usual, STREET.fast]) {
    assert.equal(atDoor(BOX, at(-5, 1.5, -1), at(speed, 0, 0)), undefined);
    assert.equal(atDoor(BOX, at(10, 1.5, -0.5), at(-speed, 0, 0)), undefined);
  }
});

test('even a direct sprint must reach the last metre, including at a corner', () => {
  for (const speed of [STREET.usual, STREET.fast]) {
    for (const gap of [12, 5, 1.01]) assert.equal(atDoor(BOX, at(10, 0, -gap), at(0, 0, speed)), undefined);
    assert.equal(atDoor(BOX, at(10, 0, -1), at(0, 0, speed)), 1);
    assert.equal(atDoor(BOX, at(10, 0, -0.5), at(0, 0, -speed)), undefined);
    assert.equal(atDoor(BOX, at(-0.8, 1, -0.8), at(speed, 0, speed)), undefined);
    assert.equal(atDoor(BOX, at(-0.6, 1, -0.8), at(speed, 0, speed)), 1);
    assert.equal(atDoor(BOX, at(-0.6, 1, -0.8), at(-speed, 0, speed)), undefined);
  }
});

test('flying down onto the roof counts only within a metre', () => {
  assert.equal(atDoor(BOX, at(10, 13, 10), at(0, -3, 0)), undefined);
  assert.equal(atDoor(BOX, at(10, 11, 10), at(0, -3, 0)), 1);
  assert.equal(atDoor(BOX, at(10, 10.5, 10), at(STREET.fast, 0, 0)), undefined);
});
