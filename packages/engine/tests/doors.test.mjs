// Entering and leaving an enclosed block (../extras/block/Doors.ts), and what the gate accepts
// (rule 12 of ../sandbox/wire.ts). Run it with `node --test packages/engine/tests/doors.test.mjs`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { DOOR_REACH, DOOR_STEP, pressingWall, nearestDoor, outsideDoor, outsideNearest } = await import('../extras/block/Doors.ts');
const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { readDoors } = await import('../sandbox/control.ts');

const SIZE = { x: 10, y: 6, z: 8 };
const RADIUS = 0.3;
const door = (face, at, width = 2) => ({ face, at, width, height: 2.4, arrive: [0, 0, 0], yaw: 0 });
const DOORS = [door(0, 1), door(1, -2), door(2, 3), door(3, 0, 1)];
const feet = (x, z, y = 0) => ({ x, y, z });
const spot = (found, expected) => {
  for (const key of ['x', 'z', 'yaw']) assert.ok(Math.abs(found[key] - expected[key]) < 1e-9, `${key}: ${found[key]}, not ${expected[key]}`);
};

test('whoever leaves by a door stands a step in front of it, facing away from the box', () => {
  spot(outsideDoor(DOORS[0], SIZE), { x: 5 + DOOR_STEP, z: 1, yaw: -Math.PI / 2 });
  spot(outsideDoor(DOORS[1], SIZE), { x: -5 - DOOR_STEP, z: -2, yaw: Math.PI / 2 });
  spot(outsideDoor(DOORS[2], SIZE), { x: 3, z: 4 + DOOR_STEP, yaw: Math.PI });
  spot(outsideDoor(DOORS[3], SIZE), { x: 0, z: -4 - DOOR_STEP, yaw: 0 });
  // And is not taken straight back in: farther from the wall than whoever walks into a door is.
  for (const one of DOORS) {
    const { x, z } = outsideDoor(one, SIZE);
    assert.ok(Math.max(Math.abs(x) - SIZE.x / 2, Math.abs(z) - SIZE.z / 2) > RADIUS + DOOR_REACH);
  }
});

test('the nearest door, and with none the nearest wall', () => {
  assert.equal(nearestDoor(DOORS, feet(4, 1), SIZE), 0);
  assert.equal(nearestDoor(DOORS, feet(1, -3), SIZE), 3);
  assert.equal(nearestDoor([], feet(1, -3), SIZE), -1);
  spot(outsideNearest(feet(4, 1), SIZE), { x: 5 + DOOR_STEP, z: 1, yaw: -Math.PI / 2 });
  spot(outsideNearest(feet(-1, 3.5), SIZE), { x: -1, z: 4 + DOOR_STEP, yaw: Math.PI });
  spot(outsideNearest(feet(-4.5, -3), SIZE), { x: -5 - DOOR_STEP, z: -3, yaw: Math.PI / 2 });
});

/** The real gate before one sandbox of a block 8 x 12 x 6 m: `make` posts items and gives what the page's next frame is handed, and whether the sandbox was ended. */
function gate(role = 'visitor') {
  const port = { onmessage: null, postMessage() {}, close() {} };
  const batches = [], ended = [];
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, ops, () => 0);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size: [8, 12, 6], limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  return (items) => {
    port.onmessage({ data: { t: 'make', items }, ports: [] });
    tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const out = batches.splice(0);
    return { items: out.flatMap((b) => b.items), reports: out.flatMap((b) => b.reports.map((r) => r.message)), ended: ended.length > 0 };
  };
}
const world = (doors) => ({ k: 'world', num: { walls: 1 }, tone: 'none', fog: null, background: [0, 0, 0], envBackground: [0, 0, 0], backgroundNode: null, env: 0, post: null, doors });

test('the gate hands on doors that fit their box as they are, and holds the others to it', () => {
  const make = gate();
  const fits = [2, 1, 2, 2.4, -2, 8, 1, Math.PI / 2, 0, 0, 1, 1.8, 0, 0, 0, 0];
  let { items, reports, ended } = make([world(fits)]);
  assert.deepEqual([ended, reports], [false, []]);
  assert.deepEqual(items[0].doors, fits);
  assert.equal(items[0].num.walls, 1);
  assert.deepEqual(readDoors(items[0].doors).map(({ face, arrive }) => [face, arrive]), [[2, [-2, 8, 1]], [0, [0, 0, 0]]]);
  // Wider than its wall, off its end, too low, arriving out of the box: each is brought in, and said.
  ({ items, reports, ended } = make([world([1, 9, 50, 1, 9, 20, -9, 7])]));
  assert.equal(ended, false);
  assert.deepEqual(items[0].doors, [1, 0, 6, 1.8, 4, 10, -3, 7 % (2 * Math.PI)]);
  assert.equal(reports.length, 6);
  // A door at the side of a wall keeps its width and goes along the wall.
  ({ items } = make([world([3, 5, 2, 2, 0, 0, 0, 0])]));
  assert.equal(items[0].doors[1], 3);
});

test('the gate ends a sandbox whose doors are of the wrong shape or too many, or whose host asks for a visitor to leave', () => {
  assert.equal(gate()([world([0, 0, 1])]).ended, true);
  assert.equal(gate()([world([5, 0, 1, 2, 0, 0, 0, 0])]).ended, true);
  assert.equal(gate()([world(Array(wire.DOOR.LENGTH * (wire.MAX_DOORS + 1)).fill(0))]).ended, true);
  assert.equal(gate()([{ k: 'leave', door: wire.MAX_DOORS }]).ended, true);
  assert.equal(gate('host')([{ k: 'leave', door: -1 }]).ended, true);
});

test('the gate hands on the newest leave of a frame alone', () => {
  const { items, ended } = gate()([{ k: 'leave', door: 0 }, { k: 'leave', door: -1 }]);
  assert.equal(ended, false);
  assert.deepEqual(items.filter((item) => item.k === 'leave'), [{ k: 'leave', door: -1 }]);
});

/** The 'mv' module of a program as the sandbox makes it (../sandbox/inside/mv.js), at a visitor or at the host. */
async function mvOf(role = 'visitor') {
  globalThis.self ??= globalThis;
  if (!globalThis.self.__mv_mv) await import(`../sandbox/inside/mv.js?${role}`);
  const make = globalThis.self.__mv_mv;
  const THREE = await import('three');
  return make(THREE, { files: new Map(), flush() {}, role, wire: wire.APP_TABLES, log() {}, isStep: () => false });
}

test('a program names its doors and asks its visitor to leave by one, and what is no door throws, at both ends', async () => {
  for (const role of ['visitor', 'host']) {
    const { mv, state } = await mvOf(role);
    mv.world.set({ walls: 'solid', doors: [{ name: 'front', wall: '+z', arrive: [0, 4, -1] }, { name: 'back', wall: '-x', at: 1, width: 1, height: 2, arrive: [1, 0, 0], yaw: 2 }] });
    const wrong = [
      { walls: 'shut' }, { doors: {} }, { doors: [{ wall: '+z', arrive: [0, 0, 0] }] }, { doors: [{ name: 'a', wall: 'up', arrive: [0, 0, 0] }] },
      { doors: [{ name: 'a', wall: '+x' }] }, { doors: [{ name: 'a', wall: '+x', arrive: [0, 0, 0], width: '2' }] },
      { doors: [{ name: 'a', wall: '+x', arrive: [0, 0, 0] }, { name: 'a', wall: '-x', arrive: [0, 0, 0] }] },
      { doors: Array.from({ length: wire.MAX_DOORS + 1 }, (_, k) => ({ name: `${k}`, wall: '+x', arrive: [0, 0, 0] })) },
    ];
    for (const settings of wrong) assert.throws(() => mv.world.set(settings), TypeError, JSON.stringify(settings));
    mv.world.leave('back');
    mv.world.leave();
    if (role === 'host') {
      assert.deepEqual([state.world, state.items], [{}, []], 'the host keeps nothing of it');
      continue;
    }
    assert.throws(() => mv.world.leave('side'), /names no such door/);
    assert.equal(state.world.walls, 'solid');
    // Left out: in the middle of its wall, 1.6 by 2.4 m, facing into the box.
    assert.deepEqual(state.world.doors.map(({ face, at, width, height, arrive, yaw }) => [face, at, width, height, arrive, yaw]), [[2, 0, 1.6, 2.4, [0, 4, -1], 0], [1, 1, 1, 2, [1, 0, 0], 2]]);
    assert.deepEqual(state.items, [{ k: 'leave', door: 1 }, { k: 'leave', door: -1 }]);
  }
});

test('entry needs inward movement at a wall on the ground', () => {
  const here = feet(5.3, 2);
  assert.ok(pressingWall(here, SIZE, feet(-1, 0), RADIUS));
  for (const direction of [feet(0, 0), feet(0, 1), feet(1, 0)]) {
    assert.ok(!pressingWall(here, SIZE, direction, RADIUS));
  }
  for (const position of [feet(5.3, 2, 1), feet(5.3, 4.1), feet(5.8, 0), feet(4.9, 0)]) {
    assert.ok(!pressingWall(position, SIZE, feet(-1, 0), RADIUS));
  }
  spot(outsideNearest(here, SIZE), { x: 6, z: 2, yaw: -Math.PI / 2 });
});

test('a single spawn takes the same checked route as an arrival and exposes no named exit', async () => {
  for (const role of ['visitor', 'host']) {
    const { mv: { world }, state } = await mvOf(role);
    for (const settings of [{ spawn: [0, 1] }, { spawn: [0, Infinity, 0] }, { spawn: [0, 0, 0], yaw: NaN }, { spawn: null, doors: [] }, { yaw: 1 }]) {
      assert.throws(() => world.set(settings), TypeError);
    }
    world.set({ walls: 'solid', spawn: [1, 2, -3], yaw: 0.25 });
    if (role === 'host') {
      assert.deepEqual(state.world, {});
      continue;
    }
    assert.deepEqual(state.world.doors[0].arrive, [1, 2, -3]);
    assert.equal(state.world.doors[0].yaw, 0.25);
    assert.throws(() => world.leave('front'), /names no such door/);
    world.leave();
    assert.deepEqual(state.items, [{ k: 'leave', door: -1 }]);
    world.set({ spawn: null });
    assert.deepEqual(state.world.doors, []);
  }
});
