// The physics of a block's program (../sandbox/inside/physics.js): the world a copy of the program steps,
// queries and draws from, as PHYSICS in ../program.d.ts describes it. The script is evaluated as the sandbox
// evaluates it, a classic script that leaves `__mv_physics` on `self`, and is handed a PhysX module of its own
// and three's core, with nothing of a browser. Run it with `node --test packages/engine/tests/program-physics.test.mjs`.
//
// Everything here is simulated in this process: no page, no sandbox, no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as THREE from 'three';

const PHYSX = new URL('../node_modules/physx-js-webidl/', import.meta.url);

/**
 * A PhysX module, as a worker instantiates it. The module is built for pages and workers alone: it is told
 * that it runs in a worker, and is handed its WebAssembly as bytes, as the sandbox hands it over.
 */
async function physx() {
  const { default: PhysX } = await import(new URL('physx-js-webidl.mjs', PHYSX));
  const wasmBinary = readFileSync(new URL('physx-js-webidl.wasm', PHYSX));
  const process = globalThis.process;
  globalThis.WorkerGlobalScope ??= function WorkerGlobalScope() {};
  globalThis.process = undefined;
  try {
    return PhysX({ wasmBinary });
  } finally {
    globalThis.process = process;
  }
}

globalThis.self ??= globalThis;
await import('../sandbox/inside/physics.js');
const make = globalThis.self.__mv_physics;
const P = await physx();

/** A world of the program's own, started, with its scene: as `physics.start(options)` leaves it. */
function world({ role = 'visitor', ground = true, gravity } = {}) {
  const scene = new THREE.Scene();
  const lines = [];
  const made = make(P, { THREE, scene, role, log: (level, text) => lines.push(text) });
  made.physics.start({ ground, ...(gravity ? { gravity } : {}) });
  return { ...made, scene, lines };
}

/** Steps a world `seconds` long in frames of `dt`, and gives every event that came, copied. */
function run(physics, seconds, dt = 1 / 60) {
  const seen = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    for (const event of physics.step(dt)) seen.push({ ...event, point: event.point?.slice(), normal: event.normal?.slice() });
  }
  return seen;
}

const near = (found, expected, within, what) => assert.ok(Math.abs(found - expected) <= within, `${what}: ${found}, not ${expected} within ${within}`);
const slab = (w, h, d, y, material = new THREE.MeshBasicMaterial()) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.y = y;
  return mesh;
};
const crate = (physics, y, options = {}) => {
  const body = physics.body('dynamic', { position: [0, y, 0], ...options });
  body.shape({ box: [0.5, 0.5, 0.5] });
  return body;
};

test('a crate falls onto the ground and comes to rest on it, asleep', () => {
  const { physics, counts, close } = world();
  const body = crate(physics, 3);
  assert.equal(body.kind, 'dynamic');
  assert.equal(body.id, 1);
  const events = run(physics, 3);
  near(body.position.y, 0.5, 0.02, 'its middle');
  assert.ok(body.asleep, 'it sleeps once it lies still');
  const contact = events.find((event) => event.type === 'contact');
  assert.ok(contact, 'it touched the ground');
  // The ground is no body: null on its side.
  assert.ok((contact.a === body && contact.b === null) || (contact.b === body && contact.a === null));
  assert.deepEqual(counts().actors, 2);
  close();
});

test('a crate lands on a drawn solid: the floor the program draws is solid to its world', () => {
  const { physics, scene, close } = world({ ground: false });
  const floor = slab(6, 1, 6, 0.5);
  scene.add(floor);
  const body = crate(physics, 4);
  run(physics, 3);
  near(body.position.y, 1.5, 0.03, 'it lies on the top of the floor, at 1 m');
  // A ray from above hits what is drawn, and says which object it is.
  const hit = physics.raycast([2, 10, 2], [0, -1, 0], 20);
  assert.equal(hit.object, floor);
  assert.equal(hit.body, null);
  near(hit.distance, 9, 1e-3, 'the distance to the floor');
  near(hit.normal[1], 1, 1e-3, 'the normal');
  // Taken out of the scene, it is gone from the world at the next step.
  scene.remove(floor);
  run(physics, 1.5);
  assert.ok(body.position.y < 0, 'with no floor and no ground it falls');
  close();
});

test('what is solid: passable and solid on the nearest object win, and a mesh is solid by default', () => {
  const landsAt = (mark) => {
    const { physics, scene, close } = world();
    const group = new THREE.Group();
    const floor = slab(6, 1, 6, 1.5);
    group.add(floor);
    scene.add(group);
    mark(group, floor);
    const body = crate(physics, 5);
    run(physics, 3);
    const y = body.position.y;
    close();
    return Math.round(y * 10) / 10;
  };
  // On the floor (top at 2 m, the crate's middle at 2.5) or through it on the ground (0.5).
  assert.equal(landsAt(() => {}), 2.5);
  assert.equal(landsAt((group, floor) => { floor.userData.passable = true; }), 0.5);
  assert.equal(landsAt((group) => { group.userData.passable = true; }), 0.5);
  // The nearest wins.
  assert.equal(landsAt((group, floor) => { group.userData.passable = true; floor.userData.solid = true; }), 2.5);
  assert.equal(landsAt((group, floor) => { group.userData.solid = true; floor.userData.passable = true; }), 0.5);
  // What is not drawn, or not a mesh, is not solid.
  assert.equal(landsAt((group) => { group.visible = false; }), 0.5);
  assert.equal(landsAt((group, floor) => { group.remove(floor); group.add(new THREE.Points(floor.geometry)); }), 0.5);
  const skinned = (solid) => (group, floor) => {
    group.remove(floor);
    const made = new THREE.SkinnedMesh(floor.geometry, floor.material);
    made.position.y = 1.5;
    if (solid) made.userData.solid = true;
    group.add(made);
  };
  assert.equal(landsAt(skinned(false)), 0.5, 'a skinned mesh is passable unless it says solid');
  assert.equal(landsAt(skinned(true)), 2.5);
});

test('an instanced mesh is solid in each instance', () => {
  const { physics, scene, close } = world({ ground: false });
  const steps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 3);
  for (let i = 0; i < 3; i++) steps.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(i * 2, i, 0), new THREE.Quaternion(), new THREE.Vector3(1.5, 1, 1.5)));
  scene.add(steps);
  const crates = [0, 1, 2].map((i) => crate(physics, 5 + i, { position: [i * 2, 5 + i, 0] }));
  run(physics, 3);
  crates.forEach((body, i) => near(body.position.y, i + 1, 0.03, `the crate on step ${i}`));
  close();
});

test('the first question of a world is asked where it is asked, though what is drawn comes into the world with it', () => {
  for (const ask of ['overlap', 'sweep']) {
    const { physics, scene, close } = world();
    // Drawn and not yet in the world: a slab sunk into the ground far away, which the first question brings in.
    const sunk = slab(2, 2, 2, 0);
    sunk.position.set(40, 0, 40);
    scene.add(sunk);
    scene.updateMatrixWorld(true);
    if (ask === 'overlap') assert.deepEqual(physics.overlap({ sphere: 0.5 }, [0, 3, 0]), []);
    else assert.equal(physics.sweep({ sphere: 0.5 }, [0, 3, 0], null, [1, 0, 0], 5), null);
    // And where it is drawn it is met.
    assert.equal(physics.overlap({ sphere: 0.5 }, [40, 1, 40])[0]?.object, sunk);
    close();
  }
});

test('a light ball dropped onto a table from 20 cm bounces, and one lying still stays still', () => {
  const { physics, close } = world();
  const table = physics.body('static', { position: [0, 0.75, 0] });
  table.shape({ box: [1.4, 0.02, 0.76] }, { restitution: 0.9 });
  const ball = physics.body('dynamic', { position: [0, 0.97, 0], mass: 0.0027 });
  ball.shape({ sphere: 0.02 }, { restitution: 0.9 });
  // It meets the table at about 1.9 m/s, under what PhysX would bounce by itself.
  let top = 0, low = Infinity, after = 0;
  for (let k = 0; k < 120; k += 1) {
    physics.step(1 / 60);
    const y = ball.position.y;
    if (y < low) low = y;
    else if (low < 0.8) after = Math.max(after, y);
    top = Math.max(top, y);
  }
  assert.ok(after > 0.9, `it rose again to ${after.toFixed(3)} m, lowest ${low}`);
  const still = physics.body('dynamic', { position: [0.5, 0.79, 0], mass: 0.0027 });
  still.shape({ sphere: 0.02 }, { restitution: 0.9 });
  for (let k = 0; k < 120; k += 1) physics.step(1 / 60);
  assert.ok(Math.abs(still.position.y - 0.79) < 0.005, `it lies at ${still.position.y}`);
  close();
});

test('a body bound to a drawn object writes where it is into the object, and that object is dynamic to the writer', () => {
  const { physics, scene, isDynamicObject, close } = world();
  const group = new THREE.Group();
  group.position.set(1, 0, 0);
  scene.add(group);
  const box = slab(1, 1, 1, 4);
  const lid = slab(1, 0.1, 1, 0.55);
  box.add(lid);
  group.add(box);
  const body = physics.body('dynamic', { object: box });
  assert.equal(body.object, box);
  // Its own geometry makes its shapes, once a step comes: it falls onto the ground with them.
  run(physics, 3);
  box.updateWorldMatrix(true, false);
  const at = new THREE.Vector3().setFromMatrixPosition(box.matrixWorld);
  near(at.y, 0.5, 0.03, 'the box\'s middle in the block');
  near(at.x, 1, 0.03, 'the box stays where it fell');
  near(box.position.x, 0, 0.03, 'it is written in its parent\'s frame');
  assert.ok(isDynamicObject(box) && isDynamicObject(lid), 'the object and what is under it');
  assert.ok(!isDynamicObject(group));
  const shelf = slab(2, 0.1, 2, 3);
  scene.add(shelf);
  physics.body('kinematic', { object: shelf });
  assert.ok(!isDynamicObject(shelf), 'a kinematic body\'s object is no dynamic one');
  assert.throws(() => physics.body('dynamic', { object: box }), TypeError, 'an object is bound once');
  close();
});

test('a kinematic body goes to its target over a step, and carries what stands on it', () => {
  const { physics, close } = world();
  const platform = physics.body('kinematic', { position: [0, 1, 0] });
  platform.shape({ box: [2, 0.1, 2] });
  const rider = crate(physics, 1.7);
  run(physics, 1);
  near(rider.position.y, 1.6, 0.03, 'the crate on the platform');
  platform.moveTo([1, 1, 0]);
  physics.step(0.1);
  near(platform.position.x, 1, 1e-6, 'the platform is at its target');
  near(platform.velocity.x, 10, 1e-3, 'its velocity');
  // Slowly along x: the crate rides it.
  const from = rider.position.x;
  for (let k = 1; k <= 60; k++) { platform.moveTo([1 + k * 0.01, 1, 0]); physics.step(1 / 60); }
  near(platform.velocity.x, 0.6, 1e-3, 'its velocity');
  near(rider.position.x - from, 0.6, 0.05, 'the crate went along with it');
  physics.step(1 / 60);
  assert.equal(platform.velocity.x, 0, 'a kinematic body that is not moved stands still');
  assert.throws(() => rider.moveTo([0, 0, 0]), TypeError);
  close();
});

test('a drawn solid that moves is kinematic and carries what lies on it', () => {
  const { physics, scene, close } = world({ ground: false });
  const lift = slab(4, 0.5, 4, 0.25);
  scene.add(lift);
  const body = crate(physics, 1.5);
  run(physics, 1);
  near(body.position.y, 1, 0.03, 'on the lift');
  for (let k = 0; k < 60; k++) { lift.position.y += 0.02; physics.step(1 / 60); }
  near(body.position.y, 2.2, 0.05, 'lifted with it');
  close();
});

test('joints: fixed, hinge, ball, slider, rope and spring hold as they say', () => {
  {
    const { physics, close } = world();
    const held = crate(physics, 3, { mass: 1 });
    const joint = physics.joint('fixed', null, held);
    assert.equal(joint.kind, 'fixed');
    run(physics, 1);
    near(held.position.y, 3, 0.01, 'held where it was');
    close();
  }
  {
    // A wheel turned by a motor, by the right hand about its axis.
    const { physics, close } = world({ gravity: [0, 0, 0] });
    const wheel = crate(physics, 3, { mass: 1 });
    const hinge = physics.joint('hinge', null, wheel, { axis: [0, 1, 0], motor: { speed: 2, force: 1000 } });
    run(physics, 1);
    near(wheel.angularVelocity.y, 2, 0.05, 'it turns at the motor\'s speed');
    hinge.set({ motor: { speed: -1, force: 1000 } });
    run(physics, 1);
    near(wheel.angularVelocity.y, -1, 0.05, 'and the other way after set()');
    close();
  }
  {
    // A door a metre wide on a hinge, pulled round by gravity, held by its limits.
    const { physics, close } = world({ ground: false });
    const door = physics.body('dynamic', { position: [1, 2, 0], mass: 1 });
    door.shape({ box: [0.5, 0.05, 0.05] });
    physics.joint('hinge', null, door, { at: [0, 2, 0], axis: [0, 0, 1], min: -0.5, max: 0.5 });
    run(physics, 2);
    const angle = Math.atan2(door.position.y - 2, door.position.x);
    near(angle, -0.5, 0.03, 'it swings down to its limit and no further');
    near(Math.hypot(door.position.x, door.position.y - 2), 1, 0.01, 'about its hinge');
    close();
  }
  {
    const { physics, close } = world({ ground: false });
    const bob = physics.body('dynamic', { position: [1, 3, 0], mass: 1 });
    bob.shape({ sphere: 0.1 });
    physics.joint('ball', null, bob, { at: [0, 3, 0] });
    let lowest = 3;
    for (let k = 0; k < 120; k++) { physics.step(1 / 60); lowest = Math.min(lowest, bob.position.y); near(bob.position.distanceTo(new THREE.Vector3(0, 3, 0)), 1, 0.02, 'a pendulum of a metre'); }
    near(lowest, 2, 0.05, 'it swings through the bottom');
    close();
  }
  {
    const { physics, close } = world();
    const drawer = crate(physics, 2, { mass: 1 });
    const slider = physics.joint('slider', null, drawer, { axis: [1, 0, 0], motor: { speed: 1, force: 1000 } });
    run(physics, 0.25);
    near(drawer.velocity.x, 1, 0.05, 'the motor runs it along its axis');
    near(drawer.position.y, 2, 0.01, 'and holds it there');
    slider.set({ min: -0.5, max: 0.5 });
    run(physics, 1);
    near(drawer.position.x, 0.5, 0.02, 'up to its limit');
    close();
  }
  {
    const { physics, close } = world({ ground: false });
    const anchor = new THREE.Vector3(0, 5, 0);
    const load = crate(physics, 4.5, { mass: 1 });
    physics.joint('rope', null, load, { at: [0, 5, 0], max: 1 });
    run(physics, 2);
    near(load.position.distanceTo(anchor), 1, 0.02, 'it hangs at the rope\'s length');
    close();
  }
  {
    const { physics, close } = world({ ground: false });
    const load = physics.body('dynamic', { position: [0, 3, 0], mass: 1 });
    load.shape({ sphere: 0.1 });
    // Rests at 2 m; 100 N/m holds a kilogram 0.1 m longer than that.
    physics.joint('spring', null, load, { at: [0, 5, 0], stiffness: 100, damping: 4 });
    run(physics, 8);
    near(load.position.y, 5 - 2 - 9.81 / 100, 0.02, 'it hangs where its spring holds it');
    close();
  }
  {
    // Ten kilograms hang from a joint that snaps at 50 N.
    const { physics, close } = world({ ground: false });
    const load = crate(physics, 3, { mass: 10 });
    const joint = physics.joint('fixed', null, load, { breaks: 50 });
    const events = run(physics, 0.5);
    assert.ok(joint.broken);
    assert.deepEqual(events.filter((event) => event.type === 'broke').map((event) => event.joint), [joint]);
    assert.ok(load.position.y < 2.5, 'and it falls');
    close();
  }
  {
    // Two bodies on a joint between them.
    const { physics, counts, close } = world();
    const a = crate(physics, 3, { mass: 1 });
    const b = crate(physics, 3, { position: [1.5, 3, 0], mass: 1 });
    physics.joint('ball', a, b, { at: [0.75, 3, 0] });
    run(physics, 3);
    near(a.position.distanceTo(b.position), 1.5, 0.05, 'they stay apart by what joins them');
    assert.equal(counts().joints, 1);
    b.remove();
    assert.equal(counts().joints, 0, 'a body that goes takes its joints with it');
    close();
  }
});

test('a trigger tells who goes in and out, and stops nobody', () => {
  const { physics, close } = world();
  const pad = physics.body('static', { position: [0, 1, 0] });
  const zone = pad.shape({ box: [1, 0.5, 1] }, { trigger: true });
  assert.equal(zone.trigger, true);
  assert.equal(zone.body, pad);
  const ball = physics.body('dynamic', { position: [0, 3, 0] });
  const skin = ball.shape({ sphere: 0.2 });
  const events = run(physics, 2).filter((event) => event.type !== 'contact');
  assert.deepEqual(events.map((event) => event.type), ['enter', 'leave']);
  assert.equal(events[0].trigger, zone);
  assert.equal(events[0].other, skin);
  near(ball.position.y, 0.2, 0.02, 'it fell through to the ground');
  // A kinematic capsule, as a program moves one with its visitor, walks into a trigger that stands still.
  const visitor = physics.body('kinematic', { position: [5, 1, 0] });
  const capsule = visitor.shape({ capsule: [0.3, 0.6] });
  visitor.moveTo([0, 1, 0]);
  const walked = physics.step(0.1).filter((event) => event.type === 'enter');
  assert.equal(walked.length, 1);
  assert.equal(walked[0].other, capsule);
  // A body that goes from inside leaves.
  visitor.remove();
  assert.deepEqual(physics.step(1 / 60).map((event) => [event.type, event.other]), [['leave', capsule]]);
  close();
});

test('a contact tells where, how hard and how fast', () => {
  const { physics, close } = world();
  const body = physics.body('dynamic', { position: [0, 2.5, 0], mass: 1 });
  body.shape({ box: [0.5, 0.5, 0.5] }, { restitution: 0 });
  const events = run(physics, 1.5).filter((event) => event.type === 'contact');
  assert.equal(events.length, 1, 'it began to touch once');
  const [contact] = events;
  // Fallen two metres: 6.26 m/s, and about as much momentum to stop.
  const speed = Math.sqrt(2 * 9.81 * 2);
  near(contact.speed, speed, 0.3, 'the speed it came at');
  near(contact.impulse, speed, 0.8, 'the impulse that stopped it');
  near(contact.point[1], 0, 0.05, 'where');
  near(Math.abs(contact.normal[1]), 1, 1e-3, 'the normal');
  assert.equal(contact.objectA, null);
  assert.equal(contact.objectB, null);
  close();
});

test('rays, sweeps and overlaps find bodies, drawn objects and the ground, by mask, passing over what they are told', () => {
  const { physics, scene, close } = world();
  const wall = slab(1, 4, 4, 2);
  wall.position.x = 5;
  scene.add(wall);
  const box = physics.body('static', { position: [2, 1, 0] });
  const boxShape = box.shape({ box: [0.5, 0.5, 0.5] }, { layer: 3 });
  const pad = physics.body('static', { position: [1, 1, 0] });
  pad.shape({ box: [0.2, 0.5, 0.5] }, { trigger: true });

  let hit = physics.raycast([0, 1, 0], [1, 0, 0], 20);
  assert.equal(hit.body, box);
  assert.equal(hit.shape, boxShape);
  near(hit.distance, 1.5, 1e-3, 'to the box');
  hit = physics.raycast([0, 1, 0], [1, 0, 0], 20, { triggers: true });
  assert.equal(hit.body, pad, 'triggers when asked');
  hit = physics.raycast([0, 1, 0], [1, 0, 0], 20, { ignore: box });
  assert.equal(hit.object, wall, 'past what it ignores, to the drawn wall');
  hit = physics.raycast([0, 1, 0], [1, 0, 0], 20, { mask: 1 });
  assert.equal(hit.object, wall, 'past the layers it is not asked for');
  assert.equal(physics.raycast([0, 1, 0], [1, 0, 0], 1), null, 'not further than it is told');
  hit = physics.raycast([0, 5, 0], [0, -1, 0]);
  assert.equal(hit.body, null);
  assert.equal(hit.object, null, 'the ground');
  near(hit.distance, 5, 1e-3, 'to the ground');
  assert.equal(physics.raycast([0, 1, 0], [1, 0, 0], 20, { mask: 0 }), null);

  hit = physics.sweep({ sphere: 0.25 }, [0, 1, 0], null, [1, 0, 0], 20);
  near(hit.distance, 1.25, 1e-3, 'a ball sweeps to the box');
  assert.equal(hit.body, box);
  hit = physics.sweep({ capsule: [0.25, 0.5] }, [0, 3, 0], null, [0, -1, 0], 20);
  near(hit.distance, 3 - 0.75, 1e-3, 'a capsule stands up, and sweeps down to the ground');

  const found = physics.overlap({ box: [3, 0.5, 0.5] }, [2.5, 1, 0], null);
  assert.ok(found.some((h) => h.body === box) && found.some((h) => h.object === wall));
  assert.ok(!found.some((h) => h.body === pad), 'no trigger unless asked');
  assert.ok(physics.overlap({ box: [3, 0.5, 0.5] }, [2.5, 1, 0], null, { triggers: true }).some((h) => h.body === pad));
  close();
});

test('layers and masks: two shapes meet only if each one\'s mask has the other\'s layer', () => {
  const { physics, close } = world();
  const ghost = physics.body('dynamic', { position: [0, 2, 0] });
  ghost.shape({ box: [0.5, 0.5, 0.5] }, { layer: 2, mask: 1 << 2 });
  const solid = physics.body('dynamic', { position: [3, 2, 0] });
  solid.shape({ box: [0.5, 0.5, 0.5] }, { layer: 2 });
  const fussy = physics.body('dynamic', { position: [6, 2, 0] });
  fussy.shape({ box: [0.5, 0.5, 0.5] }, { mask: 0 });
  run(physics, 1.5);
  assert.ok(ghost.position.y < -1, 'one that does not meet layer 0 falls through the ground');
  near(solid.position.y, 0.5, 0.02, 'one on another layer that meets layer 0 stands');
  assert.ok(fussy.position.y < -1, 'one that meets nothing');
  close();
});

test('step clamps its time to 0..0.1 s and takes substeps of at most 1/60 s', () => {
  const { physics, close } = world({ ground: false });
  const body = crate(physics, 10);
  physics.step(1);
  near(body.velocity.y, -0.981, 1e-3, 'a second is a tenth');
  physics.step(-1);
  near(body.velocity.y, -0.981, 1e-3, 'less than nothing is nothing');
  physics.step(0);
  near(body.velocity.y, -0.981, 1e-3);
  assert.throws(() => physics.step(Number.NaN), TypeError);
  assert.throws(() => physics.step('0.1'), TypeError);
  // The arrays are used again: the same array every step.
  assert.equal(physics.step(0.01), physics.step(0.01));
  close();
});

test('removing everything leaves the world as it began, with nothing held', () => {
  const { physics, scene, counts, close } = world();
  const empty = counts();
  assert.equal(empty.actors, 1, 'the ground');
  const floor = slab(4, 0.2, 4, 0.1);
  const steps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.2, 1), new THREE.MeshBasicMaterial(), 4);
  scene.add(floor, steps, slab(1, 1, 1, 3));
  const made = [];
  for (let i = 0; i < 5; i++) made.push(crate(physics, 2 + i, { position: [i * 0.1, 2 + i, 0] }));
  const kinematic = physics.body('kinematic', { position: [3, 1, 0] });
  const shape = kinematic.shape({ convex: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]) });
  kinematic.shape({ mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 0, 1], indices: [0, 1, 2] } });
  const joints = [physics.joint('ball', made[0], made[1]), physics.joint('spring', null, made[2], { at: [0, 8, 0] })];
  const bound = slab(1, 1, 1, 6);
  scene.add(bound);
  made.push(physics.body('dynamic', { object: bound }));
  run(physics, 1);
  const full = counts();
  assert.equal(full.drawn, 3);
  assert.equal(full.actors, 1 + 3 + 7);
  assert.equal(full.joints, 2);
  shape.remove();
  joints[0].remove();
  for (const body of made) body.remove();
  kinematic.remove();
  scene.clear();
  physics.step(1 / 60);
  const after = counts();
  assert.deepEqual({ ...after, materials: 0 }, { ...empty, materials: 0 });
  assert.equal(after.meshes, 0, 'no cooked mesh is held');
  assert.throws(() => made[0].addForce([0, 1, 0]), TypeError, 'a removed body\'s calls throw');
  made[0].remove();
  joints[0].remove();
  close();
  assert.equal(counts().actors, 0);
});

test('a belt carries what lies on it', () => {
  const { physics, scene, close } = world({ ground: false });
  const belt = slab(20, 0.2, 2, 0.1);
  belt.userData.belt = [2, 0, 0];
  scene.add(belt);
  const parcel = crate(physics, 0.8);
  run(physics, 1.5);
  near(parcel.velocity.x, 2, 0.1, 'it goes at the belt\'s speed');
  near(parcel.position.y, 0.7, 0.03, 'on the belt');
  belt.userData.belt = [100, 0, 0];
  run(physics, 1);
  near(parcel.velocity.x, 20, 0.5, 'at most 20 m/s');
  close();
});

test('forces act through every substep of a step, impulses once', () => {
  const { physics, close } = world({ ground: false, gravity: [0, 0, 0] });
  const body = physics.body('dynamic', { mass: 2 });
  body.shape({ sphere: 0.5 });
  body.addForce([4, 0, 0]);
  physics.step(0.1);
  near(body.velocity.x, 0.2, 1e-4, 'F / m * dt');
  physics.step(0.1);
  near(body.velocity.x, 0.2, 1e-4, 'and only for the step it was given for');
  body.addImpulse([0, 2, 0]);
  physics.step(0.1);
  near(body.velocity.y, 1, 1e-4, 'J / m');
  body.addImpulse([0, 0, 2], [0, 1, 0]);
  physics.step(0.1);
  assert.ok(Math.abs(body.angularVelocity.x) > 0.1, 'an impulse off the middle turns it');
  body.setVelocity([0, 0, 0], [0, 0, 0]);
  near(body.velocity.length(), 0, 1e-9);
  physics.gravity = [0, -2, 0];
  assert.deepEqual(physics.gravity.map((n) => Math.round(n * 100) / 100), [0, -2, 0]);
  physics.step(0.1);
  near(body.velocity.y, -0.2, 1e-4, 'gravity as set');
  close();
});

test('the host\'s copy has the same world', () => {
  const { physics, scene, close } = world({ role: 'host' });
  scene.add(slab(4, 1, 4, 0.5));
  const body = crate(physics, 4);
  run(physics, 3, 0.05);
  near(body.position.y, 1.5, 0.03, 'at 20 steps a second too');
  close();
});

test('wrong arguments throw TypeError, saying what is wrong', () => {
  const { physics, close } = world();
  const body = crate(physics, 2);
  const wrong = [
    () => physics.body('wobbly'),
    () => physics.body('dynamic', { masss: 1 }),
    () => physics.body('dynamic', { position: [0, Number.NaN, 0] }),
    () => physics.body('dynamic', { quaternion: [0, 0, 0, 0] }),
    () => physics.body('static', { mass: 1 }),
    () => physics.body('dynamic', { object: {} }),
    () => body.shape({ box: [1, 1] }),
    () => body.shape({ sphere: -1 }),
    () => body.shape({ box: [1, 1, 1], sphere: 1 }),
    () => body.shape({ mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] } }),
    () => body.shape({ box: [1, 1, 1] }, { layer: 16 }),
    () => body.shape({ box: [1, 1, 1] }, { mask: -1 }),
    () => physics.joint('weld', null, body),
    () => physics.joint('hinge', null, {}),
    () => physics.joint('hinge', body, body),
    () => physics.joint('fixed', null, body, { min: 0 }),
    () => physics.joint('hinge', null, body, { min: 1, max: 0 }),
    () => physics.joint('hinge', null, body, { motor: { speed: 'fast' } }),
    () => physics.raycast([0, 0, 0], [0, 0, 0]),
    () => physics.raycast([0, 0, 0], [0, 1, 0], -1),
    () => physics.raycast([0, 0, 0], [0, 1, 0], 1, { ignore: [{}] }),
    () => physics.sweep({ cone: 1 }, [0, 0, 0], null, [0, 1, 0], 1),
    () => { physics.gravity = [0, 'down', 0]; },
    () => body.moveTo([0, 0, 0]),
    () => physics.body('static', { position: [0, 0, 0] }).setVelocity([1, 0, 0]),
  ];
  for (const call of wrong) assert.throws(call, TypeError, String(call));
  close();
});
