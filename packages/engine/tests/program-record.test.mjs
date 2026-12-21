// The record of a visited block's program (../entities/Program.ts), and what becomes of an answer that comes when
// the record has moved on or is gone: with the page's own systems for it (../systems/ClientPrograms.ts,
// ClientInteriors.ts, ClientOutsides.ts, ClientContent.ts, ClientEntities.ts) and, in place of the sandbox, one
// that answers when the test says so. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import * as THREE from 'three';
import './resolve-ts.mjs';

/** Called for every copy that is started, and for every outside that is run alone. */
globalThis.startCopy = undefined;
globalThis.runOutside = undefined;
const played = (code) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../sandbox/program') return played('export const sandboxedProgram = (...given) => globalThis.startCopy(...given); export const runOutside = (...given) => globalThis.runOutside(...given); export const spare = () => {}; export class NoInside extends Error {}');
    if (specifier === '../sandbox/guard') return played('export const settled = Promise.resolve(), skippedFor = () => 0;');
    return next(specifier, context);
  },
});
globalThis.location = { search: '' };
globalThis.window = { innerWidth: 1280, innerHeight: 720 };
globalThis.document = { hidden: false, body: { classList: { toggle() {} } } };

const { World } = await import('../World.ts');
const { System } = await import('../systems/System.ts');
const { ClientContent } = await import('../systems/ClientContent.ts');
const { ClientEntities } = await import('../systems/ClientEntities.ts');
const { ClientInteriors } = await import('../systems/ClientInteriors.ts');
const { ClientOutsides } = await import('../systems/ClientOutsides.ts');
const { ClientPrograms } = await import('../systems/ClientPrograms.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');
const { FakeNetwork } = await import('./fakes.mjs');

class Network extends FakeNetwork {
  blob() { return new Uint8Array(1); }
  saysEmpty() { return false; }
  sendProgram() { return 'not-linked'; }
}
class Graphics extends System {
  backend = 'webgpu';
  pixelRatio = 1;
  rig = new THREE.Group();
  view = new THREE.PerspectiveCamera();
  renderer = { getPixelRatio: () => 1 };
}
/** The page's physics, for which every inside is cooked and nobody is at a door. */
class Physics extends System {
  cooked() { return true; }
  door() { return -1; }
}

class Controls extends System {
  bind() { return { camera: { write: false } }; }
}

const [A, B, OWNER] = ['a1', 'b1', 'c1'].map((head) => head.padEnd(64, '0'));
const version = (number) => String(number).padStart(64, '0');

/** A mesh of no triangle that is known by its vertices, as an outside that was drawn. */
const drawn = (vertices) => ({ state: 'drawn', raw: {}, placed: { buffer: new ArrayBuffer(0), vertices, triangles: 0 } });

/**
 * A page that starts a program as often as it is named. Its person stands still at `at`: by default one metre
 * from the box every block is listed with, at its door (../extras/block/Doorstep.ts).
 */
function page(at = new THREE.Vector3(4, 1, -1)) {
  const world = new World();
  world.register('graphics', Graphics);
  world.register('stage', ClientStage);
  world.register('network', Network);
  world.register('physics', Physics);
  world.register('controls', Controls);
  world.register('entities', ClientEntities);
  world.register('content', ClientContent);
  world.register('outsides', ClientOutsides);
  world.register('programs', ClientPrograms);
  world.register('interiors', ClientInteriors);
  const player = { pivot: world.graphics.rig.position.copy(at), body: { position: world.graphics.rig.position, requested: new THREE.Vector3(), velocity: new THREE.Vector3() }, update() {}, postUpdate() {}, lateUpdate() {}, postLateUpdate() {} };
  world.entities.player = player;
  world.stage.postUpdate = () => {};
  world.programs.init({ programTimes: { paceMs: 0 }, outsideCache: { get: async () => undefined, put() {}, forget() {}, clear: async () => {} } });
  const copies = [];
  globalThis.startCopy = (start, options) => {
    const recorded = world.entities.programs.get(start.host);
    const copy = { recorded, stopped: 0, disposed: 0 };
    const interior = { resize() {}, dispose: () => (copy.disposed += 1) };
    const made = new Promise((resolve) => (copy.makeInside = () => (resolve(interior), turn())));
    /** Its outside answers, with a mesh of no triangle that is known by its vertices. */
    copy.drawOutside = (vertices) => options.onOutside(drawn(vertices));
    copies.push(copy);
    return { create: () => ((copy.starting = world.interiors.state(start.host)), made), stop: () => (copy.stopped += 1), net() {}, act() {}, answered: () => 0 };
  };
  /** The outsides run alone: each answers when the test says so. */
  const alone = [];
  globalThis.runOutside = (start, backend) => new Promise((answer) => alone.push({ start, backend, answer }));
  const said = [];
  world.interiors.on('said', (text) => said.push(text));
  world.start();
  const { network, entities } = world;
  return {
    world, network, entities, copies, alone, said, player,
    list(host, owner = OWNER) {
      network.say('blockSeen', host, owner, Int32Array.of(0, 0, 8, 8, 4, 2));
      network.say('visitsChanged', new Map([...entities.blocks.keys()].map((each) => [each, 'visiting'])));
    },
    /** The host names a version, whose files are here at once, and the page has a moment to start it. */
    async serve(host, number) {
      network.say('sceneKnown', host, { manifest: version(number), size: [8, 4, 8], main: 'main.js', files: [{ path: 'main.js', blob: 'blob' }], blobs: ['blob'] });
      network.say('sceneComplete', host);
      for (let wait = 0; wait < 50 && copies.length < number; wait += 1) await turn();
      assert.equal(copies.length, number);
    },
    /** The host names a version and its files are here at once, and the page has a moment to do what it does with it. */
    async name(host, number) {
      network.say('sceneKnown', host, { manifest: version(number), size: [8, 4, 8], main: 'main.js', files: [{ path: 'main.js', blob: 'blob' }], blobs: ['blob'] });
      network.say('sceneComplete', host);
      for (let wait = 0; wait < 20; wait += 1) await turn();
    },
    tick: () => world.tick(performance.now()),
    seen: (host) => ({ record: entities.programs.get(host), inside: world.interiors.state(host), outside: world.outsides.of(host)?.vertices }),
  };
}

test('only a loading interior around the visitor holds the first picture', async () => {
  const { world, network, list, serve, copies, player } = page();
  const { interiors } = world;
  list(A);
  assert.equal(interiors.loadingInside, false, 'on the street');
  player.pivot.z = 0;
  assert.equal(interiors.loadingInside, false, 'on the wall');
  player.pivot.z = 3;
  assert.equal(interiors.loadingInside, true, 'waiting for the host');
  network.say('visitsChanged', new Map([[A, 'full']]));
  assert.equal(interiors.loadingInside, false, 'no room');
  network.say('visitsChanged', new Map([[A, 'visiting']]));
  network.saysEmpty = () => true;
  assert.equal(interiors.loadingInside, false, 'empty block');
  network.saysEmpty = () => false;
  world.graphics.backend = 'webgl2';
  assert.equal(interiors.loadingInside, false, 'cannot show an interior');
  world.graphics.backend = 'webgpu';
  network.say('sceneKnown', A, { manifest: version(0), size: [8, 4, 8], main: 'main.js', files: [], blobs: [] });
  network.say('sceneStalled', A);
  assert.equal(interiors.loadingInside, false, 'stalled download');
  network.say('sceneRefused', A, 'refused');
  assert.equal(interiors.loadingInside, false, 'refused content');
  await serve(A, 1);
  assert.equal(interiors.loadingInside, true, 'building');
  await copies[0].makeInside();
  assert.equal(interiors.loadingInside, true, 'ready but not yet drawn');
  network.say('blockGone', A);
  assert.equal(interiors.loadingInside, false, 'block gone');
});

test('an answer that comes when its program is gone changes nothing and what it made is freed', async () => {
  const { world, network, entities, copies, said, list, serve, tick } = page();
  list(A);
  await serve(A, 1);
  const [copy] = copies;
  assert.ok(copy.recorded, 'the record is there before anything of the program is started');
  assert.equal(copy.starting, 'starting', 'and so is its interior');
  // The visit ends and no node lists the block any more, all while its outside and its inside are being made.
  network.say('sceneGone', A);
  assert.equal(entities.programs.has(A), false, 'ending a visit cancels a pending build immediately');
  network.say('blockGone', A);
  tick();
  assert.deepEqual([entities.programs.size, copy.stopped, said.at(-1)], [0, 1, 'none']);
  const lines = said.length;
  copy.drawOutside(1);
  await copy.makeInside();
  tick();
  assert.deepEqual([copy.disposed, entities.programs.size, world.interiors.list(), world.outsides.list(), said.length], [1, 0, [], [], lines]);
});

test('an answer that comes when its program was replaced changes nothing of the one that is there', async () => {
  const { world, network, entities, copies, list, serve, tick, seen } = page();
  list(A);
  await serve(A, 1);
  // Another version in the same record, and then the same block again in a new one.
  await serve(A, 2);
  assert.equal(copies[1].recorded, copies[0].recorded);
  network.say('sceneGone', A);
  network.say('blockGone', A);
  tick();
  list(A);
  await serve(A, 3);
  const { recorded } = copies[2];
  assert.notEqual(recorded, copies[0].recorded);
  for (const copy of copies.slice(0, 2)) {
    copy.drawOutside(1);
    await copy.makeInside();
    tick();
    assert.deepEqual([copy.stopped, copy.disposed], [1, 1]);
    assert.deepEqual(seen(A), { record: recorded, inside: 'starting', outside: undefined });
    assert.deepEqual([recorded.outside, recorded.inside, recorded.copy.built], ['making', undefined, false]);
  }
  copies[2].drawOutside(3);
  await copies[2].makeInside();
  tick();
  assert.deepEqual(seen(A), { record: recorded, inside: 'ready', outside: 3 });
  assert.deepEqual([recorded.inside, recorded.copy.built, world.programs.list()[0].running], [true, true, version(3)]);
  assert.deepEqual([copies[2].stopped, copies[2].disposed, entities.programs.size], [0, 0, 1]);
});

test('starting the next interior frees the finished one first, even if its visit is still open', async () => {
  const { world, copies, list, serve, seen } = page();
  list(A);
  list(B, 'd1'.padEnd(64, '0'));
  await serve(A, 1);
  copies[0].drawOutside(3);
  await copies[0].makeInside();
  await serve(B, 2);
  assert.equal(copies[0].disposed, 1);
  assert.equal(seen(A).outside, 3);
  assert.deepEqual(world.interiors.list().map(one => one.host), [B]);
  await serve(A, 3);
  assert.equal(copies[1].stopped, 1);
  assert.deepEqual(world.interiors.list().map(one => one.host), [A]);
});

test('one step back stops an unfinished scene and a return during that visit retries even before the first outside', async () => {
  const { world, copies, list, serve, player, seen, tick } = page();
  list(A);
  await serve(A, 1);
  player.pivot.z = -1.01;
  tick();
  assert.equal(copies[0].stopped, 1);
  assert.equal(seen(A).inside, undefined);
  assert.equal(world.programs.list()[0].door, true);
  copies[0].drawOutside(10);
  await copies[0].makeInside();
  tick();
  assert.equal(copies[0].disposed, 1);
  assert.equal(seen(A).outside, undefined);
  assert.equal(copies.length, 1);
  player.pivot.z = -1;
  tick();
  for (let n = 0; n < 20 && copies.length === 1; n++) await turn();
  assert.equal(copies.length, 2);
  copies[1].drawOutside(20);
  await copies[1].makeInside();
  assert.equal(seen(A).outside, 20);
  assert.equal(seen(A).inside, 'ready');
});

test('a completed scene lasts five seconds after leaving its visit', async () => {
  const { world, network, copies, list, serve, seen } = page();
  list(A);
  await serve(A, 1);
  await copies[0].makeInside();
  network.say('visitsChanged', new Map());
  network.say('sceneGone', A);
  world.interiors.postLateUpdate(4.9);
  assert.equal(seen(A).inside, 'ready');
  world.interiors.postLateUpdate(.11);
  assert.equal(seen(A).inside, undefined);
  assert.equal(copies[0].disposed, 1);
});

test('a block that changes hands while its program is being started does not keep the interior begun for the owner before', async () => {
  const { world, network, copies, list, tick } = page();
  list(A);
  network.say('sceneKnown', A, { manifest: version(1), size: [8, 4, 8], main: 'main.js', files: [{ path: 'main.js', blob: 'blob' }], blobs: ['blob'] });
  network.say('sceneComplete', A);
  assert.equal(copies.length, 0, 'the sandbox is still being loaded');
  list(A, 'd1'.padEnd(64, '0'));
  for (let wait = 0; wait < 50 && copies.length < 1; wait += 1) await turn();
  assert.equal(copies.length, 1);
  tick();
  assert.deepEqual([world.interiors.list(), copies[0].stopped], [[], 1]);
});

test('a block that is walked past has its outside made alone, and its inside is started once the visitor is at its door', async () => {
  const { world, copies, alone, player, list, name, tick, seen } = page(new THREE.Vector3(4, 1, -20));
  // Along the block, at a walk.
  player.body.velocity.set(8.7, 0, 0);
  list(A);
  await name(A, 1);
  assert.deepEqual([alone.length, alone[0].backend, copies.length], [1, 'webgpu', 0], 'one sandbox, for the outside alone');
  alone[0].answer({ outside: drawn(5), inside: true });
  for (let wait = 0; wait < 20; wait += 1) await turn();
  tick();
  const { record } = seen(A);
  assert.deepEqual([seen(A).inside, seen(A).outside, record.inside, world.programs.list()[0].door], [undefined, 5, true, true]);
  // Past its wall, a metre from it, and on along it.
  player.pivot.set(4, 1, -1);
  tick();
  assert.equal(copies.length, 0, 'nothing is started for a block that is walked past');
  // Towards it.
  player.body.velocity.set(0, 0, 3);
  tick();
  for (let wait = 0; wait < 20 && copies.length < 1; wait += 1) await turn();
  assert.deepEqual([copies.length, world.programs.list()[0].door, seen(A).inside], [1, false, 'starting']);
  // What the copy's outside answers is not drawn: the one made alone is.
  copies[0].drawOutside(9);
  await copies[0].makeInside();
  tick();
  assert.deepEqual([seen(A).inside, seen(A).outside, alone.length], ['ready', 5, 1]);
});

test('a visitor who stands still near a block has its inside started, and one farther away does not', async () => {
  const { world, copies, alone, player, list, name, tick, seen } = page(new THREE.Vector3(4, 1, -6));
  list(A);
  await name(A, 1);
  alone[0].answer({ outside: drawn(5), inside: true });
  for (let wait = 0; wait < 20; wait += 1) await turn();
  tick();
  assert.deepEqual([copies.length, world.programs.list()[0].door], [0, true], 'six metres away');
  player.pivot.set(4, 1, -1);
  tick();
  player.pivot.set(4, 1, -3);
  for (let wait = 0; wait < 20; wait += 1) await turn();
  assert.deepEqual([copies.length, world.programs.list()[0].door], [0, true], 'stepped back while the sandbox waited');
  player.pivot.set(4, 1, -1);
  tick();
  for (let wait = 0; wait < 20 && copies.length < 1; wait += 1) await turn();
  assert.deepEqual([copies.length, seen(A).inside], [1, 'starting'], 'one metre away');
});

test('a program without an inside leaves no sandbox, and its inside is never waited for', async () => {
  const { world, copies, alone, player, list, name, tick, seen } = page(new THREE.Vector3(4, 1, -20));
  list(A);
  await name(A, 1);
  alone[0].answer({ outside: drawn(5), inside: false });
  for (let wait = 0; wait < 20; wait += 1) await turn();
  player.pivot.set(4, 1, 4);
  tick();
  for (let wait = 0; wait < 20; wait += 1) await turn();
  assert.deepEqual([copies.length, seen(A).outside, seen(A).record.inside, world.programs.list()[0].door], [0, 5, false, false]);
  assert.equal(world.programs.closed(world.entities.blocks.get(A)), null, 'and its wall lets the visitor in');
});

test('an inside that waits at the door is of its version: one named meanwhile is what is started, once its outside is made', async () => {
  const { network, copies, alone, player, list, name, tick, seen } = page(new THREE.Vector3(4, 1, -20));
  list(A);
  await name(A, 1);
  alone[0].answer({ outside: drawn(5), inside: true });
  for (let wait = 0; wait < 20; wait += 1) await turn();
  // Another version is named before the visitor is at the door: the inside that waited is the old one's.
  await name(A, 2);
  assert.equal(alone.length, 2);
  player.pivot.set(4, 1, -1);
  tick();
  for (let wait = 0; wait < 20; wait += 1) await turn();
  assert.equal(copies.length, 0, 'the old version is not started, and the new one has no outside yet');
  alone[1].answer({ outside: drawn(7), inside: true });
  for (let wait = 0; wait < 20 && copies.length < 1; wait += 1) await turn();
  assert.deepEqual([copies.length, seen(A).outside], [1, 7]);
  network.say('sceneGone', A);
  tick();
});
