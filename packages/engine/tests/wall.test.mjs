// What the walls of closed blocks do to whoever walks over the ground: the person's body
// (../extras/world/PlayerBody.ts) among closed blocks in the page's PhysX world (../systems/ClientPhysics.ts), and
// the arithmetic of how far a place is outside a box (../extras/world/boxes.ts). Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';
import { IDLE, at, physicsWorld } from './physics-world.mjs';

const { PLAYER } = await import('../extras/world/PlayerBody.ts');
const { outside: outsideBox } = await import('../extras/world/boxes.ts');

const BODY = PLAYER.radius;
/** How far PhysX's single floats leave a place from the one worked out, in metres. */
const MM = 2e-3;
let made = 0;
const box = (x, z, width, depth) => ({ host: `box ${(made += 1)}`, min: { x, z }, size: { x: width, y: 8, z: depth }, closed: true });
const outside = ({ x, y = 3, z }, one) => outsideBox({ x, y, z }, PLAYER.height, one);
/** How far a place is from a box over the ground, round its corners as a body is round. */
const apart = ({ x, z }, { min, size }) => Math.hypot(Math.max(min.x - x, 0, x - min.x - size.x), Math.max(min.z - z, 0, z - min.z - size.z));
const BOX = box(10, 20, 6, 8);
const close = (found, expected, said = 'a number', within = MM) => assert.ok(Math.abs(found - expected) <= within, `${said}: ${found}, not ${expected}`);

/** A body on the ground among `blocks`, at `from`; `walk` goes `seconds` along x and z at `speed`, and gives where it is. */
async function among(blocks, from) {
  const world = await physicsWorld({ blocks, stage: false });
  world.body.reset(at(from.x, 0, from.z));
  world.step();
  const walk = (way, seconds, { speed = 3, each } = {}) => {
    const length = Math.hypot(way.x, way.z);
    if (length > 0) world.body.yaw = Math.atan2(-way.x, -way.z);
    world.tick(seconds, length > 0 ? { ...IDLE, z: -1 } : IDLE, { speeds: { usual: speed, fast: speed }, each });
    return world.body.position;
  };
  return { ...world, walk };
}

test('how far outside a box a place is', () => {
  assert.equal(outside({ x: 8, z: 24 }, BOX), 2);
  assert.equal(outside({ x: 8, z: 31 }, BOX), 3);
  assert.equal(outside({ x: 16, z: 24 }, BOX), 0);
  assert.equal(outside({ x: 12, z: 24 }, BOX), -2);
  assert.equal(outside({ x: 12, y: 8, z: 24 }, BOX), 0);
  assert.equal(outside({ x: 8, y: 13, z: 24 }, BOX), 5);
});

test('every wall stops whoever walks straight at it, a body away from it', async () => {
  for (const [from, way, axis, end] of [
    [{ x: 8, z: 24 }, { x: 1, z: 0 }, 'x', 10 - BODY],
    [{ x: 18, z: 24 }, { x: -1, z: 0 }, 'x', 16 + BODY],
    [{ x: 13, z: 18 }, { x: 0, z: 1 }, 'z', 20 - BODY],
    [{ x: 13, z: 30 }, { x: 0, z: -1 }, 'z', 28 + BODY],
  ]) {
    const { walk, body } = await among([box(10, 20, 6, 8)], from);
    const found = walk(way, 2);
    const other = axis === 'x' ? 'z' : 'x';
    close(found[axis], end, axis);
    close(found[other], from[other], other, 1e-4);
    close(body.velocity[axis], 0, `the speed along ${axis}`, 1e-6);
  }
});

test('no speed is enough to go through a thin box', async () => {
  for (const speed of [1, 8.7, 21.6, 90]) {
    for (let from = 3; from < 9.7; from += 0.97) {
      const { walk } = await among([box(10, 20, 1, 1)], { x: from, z: 20.5 });
      close(walk({ x: 1, z: 0 }, 1 + 10 / speed, { speed }).x, 10 - BODY, `at ${speed} m/s from ${from}`);
    }
  }
});

test('pressed against a wall a person slides along it and off its end', async () => {
  const { walk } = await among([box(10, 20, 6, 8)], { x: 9, z: 21 });
  walk({ x: 1, z: 0 }, 1);
  const pressed = walk({ x: 1, z: 1 }, 1);
  close(pressed.x, 10 - BODY);
  assert.ok(pressed.z > 22.5);
  // Beyond the corner nothing is in the way.
  const off = walk({ x: 1, z: 1 }, 6);
  assert.ok(off.z > 30 && off.x > 11, `it is past the corner at ${off.x}, ${off.z}`);
});

test('pressing on for a minute moves nobody into the wall, nor away from it', async () => {
  const { walk, body } = await among([box(10, 20, 6, 8)], { x: 9, z: 24 });
  const there = walk({ x: 1, z: 0 }, 1).x;
  close(there, 10 - BODY);
  walk({ x: 1, z: 0 }, 60, { each: () => close(body.at.x, there, 'pressing', 1e-4) });
});

test('along a wall, as near as one comes, nothing is in the way', async () => {
  const { walk, body } = await among([box(10, 20, 6, 8)], { x: 10 - BODY - 0.001, z: 15 });
  const found = walk({ x: 0, z: 1 }, 7, { speed: 3 });
  // Brushing by its corner moves them by a millimetre or two.
  close(found.x, 10 - BODY - 0.001, 'beside it', 3e-3);
  close(body.velocity.z, 3, 'at full speed', 1e-3);
  assert.ok(found.z > 34);
});

test('a corner catches nobody, however they come at it', async () => {
  for (let turn = 1; turn < 90; turn += 8) {
    const way = { x: Math.cos((turn * Math.PI) / 180), z: Math.sin((turn * Math.PI) / 180) };
    for (const aside of [-0.5, -BODY, -0.01, 0, 0.01, BODY, 0.5]) {
      const from = { x: 10 - BODY - 3 * way.x + aside, z: 20 - BODY - 3 * way.z };
      if (outside(from, BOX) < BODY) continue;
      const { walk } = await among([box(10, 20, 6, 8)], from);
      // Slid along a wall, at what of their speed goes along it, or round the corner.
      const found = walk(way, 30, { speed: 21.6 });
      assert.ok(found.x > 17 || found.z > 29, `${turn} degrees, ${aside} aside: it ended at ${found.x}, ${found.z}`);
    }
  }
});

test('where two boxes stand side by side a person is stopped by both and can leave', async () => {
  // An inner corner: one wall ahead, one beside.
  const { walk } = await among([box(10, 0, 4, 20), box(0, 10, 9.5, 4)], { x: 8, z: 8 });
  const found = walk({ x: 1, z: 1 }, 3);
  close(found.x, 10 - BODY);
  // Past the end of the box beside, whose corner the body's round side fits against.
  close(found.z, 10 - Math.sqrt(BODY ** 2 - 0.2 ** 2), 'z', 5e-3);
  const away = walk({ x: -1, z: -1 }, 0.5);
  assert.ok(away.x < 10 - BODY - 0.3 && away.z < 10 - BODY - 0.3);
});

test('whoever is inside a closed box goes about in it and out of it, and not in again', async () => {
  const { walk } = await among([box(10, 20, 6, 8)], { x: 11, z: 24 });
  const about = walk({ x: 1, z: 0 }, 0.5);
  assert.ok(about.x > 12);
  const out = walk({ x: -1, z: 0 }, 3);
  assert.ok(out.x < 10 - BODY, `out at ${out.x}`);
  close(walk({ x: 1, z: 0 }, 3).x, 10 - BODY);
});

test('another box still stops whoever walks out of one', async () => {
  const { walk } = await among([box(0, 0, 10, 10), box(12, 0, 10, 10)], { x: 5, z: 5 });
  close(walk({ x: 1, z: 0 }, 3, { speed: 8.7 }).x, 12 - BODY);
});

test('a walk of any kind ends in no box it did not start in', async () => {
  // Every way and speed among boxes, with numbers that are the same in every run.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const boxes = [box(0, 0, 8, 8), box(9, 0, 1, 12), box(0, 9.5, 8, 3), box(-6, -2, 4, 20), box(12, 3, 0.5, 0.5)];
  const { walk, body } = await among(boxes, { x: -10, z: -10 });
  for (let turn = 0; turn < 400; turn += 1) {
    const way = random() * 2 * Math.PI;
    const home = { x: body.at.x > 4 ? -0.3 : 0.3, z: body.at.z > 4 ? -0.3 : 0.3 };
    walk({ x: Math.cos(way) + home.x, z: Math.sin(way) + home.z }, 0.1 + random(), {
      speed: random() ** 2 * 40,
      each: () => {
        for (const one of boxes) assert.ok(apart(body.at, one) > BODY - MM, `turn ${turn}: ${body.at.x}, ${body.at.z}`);
      },
    });
  }
});
