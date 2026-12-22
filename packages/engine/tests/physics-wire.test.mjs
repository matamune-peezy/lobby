// Rule 13 of ../sandbox/wire.ts, without a browser: what a program's copy says is solid
// (../sandbox/inside/remote.js), what the gate (../sandbox/checks.ts, with the real ../sandbox/ops.ts)
// hands on, takes off or refuses of solids, belts, pushes and the ask for PhysX, and `world.push` of 'mv'
// (../sandbox/inside/mv.js). Run it with `node --test packages/engine/tests/physics-wire.test.mjs`. The
// host's copy loading PhysX is in ./hostside-physics.test.mjs, and a visitor's behind the real wall, with
// what the page's mirror (../sandbox/mirror.ts) keeps as its solids, in apps/web/tests/runtime/physics.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { OBJ, LIMITS, MAX_BELT_SPEED, MAX_PUSH_SPEED, MAX_PUSHES_A_SECOND } = wire;

globalThis.self ??= globalThis;
await import('../sandbox/kit/tsl.js');
await import('../sandbox/inside/mv.js');
await import('../sandbox/inside/remote.js');
const THREE = await import('three');
/** The tables of ../sandbox/wire.ts as the worker is handed them (../sandbox/inside/assemble.ts). */
const WIRE = {
  ...wire.APP_TABLES, ATTRIBUTE_NAME: wire.ATTRIBUTE_NAME.source,
  ...Object.fromEntries(['FOG', 'LIGHT', 'MAT', 'MAT_COLORS', 'MAT_MAPS', 'MAT_NODES', 'MAT_NUMBERS', 'MAX_ANISOTROPY', 'MAX_ATTRIBUTES', 'MAX_DROP_IDS', 'MAX_ENV_OBJECTS', 'MAX_ITEMS', 'MAX_LOGS_A_SECOND', 'MAX_ONCE_WAITING', 'MAX_STATE_ATTRS', 'MAX_TEXT_CHARS', 'MAX_UNIFORM_COUNT', 'OBJ', 'SHADOW', 'TEX_CHANNELS', 'TICK', 'UNI_SIZE', 'WORLD_NUMBERS'].map((name) => [name, wire[name]])),
};

/** A program's copy as far as drawing goes: its 'mv', and `sync()`, which gives the messages its writer sends at the end of a frame. */
function copy({ dynamic = null, role = 'visitor' } = {}) {
  const made = self.__mv_mv(THREE, { files: new Map(), flush() {}, role, wire: wire.APP_TABLES, log() {}, isStep: () => false });
  const sent = [];
  const remote = self.__mv_remote(THREE, self.__mv_tsl, WIRE, {
    limits: LIMITS, size: [32, 32, 32], send: (message) => sent.push(message), log() {}, now: () => performance.now(),
    mv: made.state, scene: made.mv.scene, solidity: { dynamic },
  });
  return { ...made, sync: () => (remote.sync(1), sent.splice(0)) };
}
const objs = (messages) => messages.filter((m) => m.t === 'make').flatMap((m) => m.items).filter((i) => i.k === 'obj');
const named = (messages) => Object.fromEntries(objs(messages).map((o) => [o.name, o]));
const solid = (obj) => (obj.flags & OBJ.SOLID) !== 0;

/** The real gate before one sandbox: `up` is what the sandbox posts, `take` the page's next frame and what it was handed, `down` what came down to the sandbox. */
function gate({ role = 'visitor', limits = {}, physics, now = () => 0 } = {}) {
  const down = [];
  const port = { onmessage: null, postMessage: (m, transfer) => down.push({ m, transfer }), close() {} };
  const batches = [], ended = [];
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, physics === undefined ? ops : { ...ops, physics }, now);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size: [32, 32, 32], limits: { ...LIMITS, ...limits }, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32), api: 1 } });
  const up = (data) => port.onmessage({ data, ports: [] });
  const take = () => {
    tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const out = batches.splice(0);
    return {
      items: out.flatMap((b) => b.items), states: out.map((b) => b.state).filter(Boolean),
      reports: out.flatMap((b) => b.reports), ended: ended.length > 0,
    };
  };
  return { up, take, down, ended, enter: () => tell({ t: 'enter', host: 'h' }), leave: () => tell({ t: 'leave', host: 'h' }), make: (items) => (up({ t: 'make', items }), take()) };
}

/** A box, its material and what draws it: the three items a program sends for one mesh. */
function box(id, { flags = OBJ.VISIBLE | OBJ.SOLID, belt = null, kind = 'mesh', triangles = 12, count = 1 } = {}) {
  const geom = { k: 'geom', id, attrs: { position: { a: new Float32Array(triangles * 9), n: 3, norm: false, inst: false } }, index: null, range: null, sphere: [0, 0, 0, 1] };
  if (kind === 'inst') geom.attrs.instanceMatrix = { a: new Float32Array(16 * count), n: 16, norm: false, inst: true };
  return [
    geom,
    { k: 'mat', id, name: 'm', type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: {} },
    { k: 'obj', id, name: `box ${id}`, kind, geom: id, mat: id, slot: id, flags, order: 0, count, belt },
  ];
}

test('a program draws solid meshes unless it says otherwise', () => {
  const { mv, sync } = copy();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardMaterial();
  const add = (name, object, parent = mv.scene) => ((object.name = name), parent.add(object), object);
  add('plain', new THREE.Mesh(geometry, material));
  add('hidden', new THREE.Mesh(geometry, material)).visible = false;
  add('many', new THREE.InstancedMesh(geometry, material, 4));
  add('passable', new THREE.Mesh(geometry, material)).userData.passable = true;
  const said = add('said', new THREE.Group());
  said.userData.solid = true;
  add('under said', new THREE.Mesh(geometry, material), said);
  const passableHere = add('passable under said', new THREE.Mesh(geometry, material), said);
  passableHere.userData.passable = true;
  const ghost = add('passable group', new THREE.Group());
  ghost.userData.passable = true;
  add('solid in passable', new THREE.Mesh(geometry, material), ghost).userData.solid = true;
  add('dots', new THREE.Points(geometry, new THREE.PointsMaterial()));
  add('line', new THREE.Line(geometry, new THREE.LineBasicMaterial()), said);
  const skinned = add('skinned', new THREE.SkinnedMesh(geometry, material));
  skinned.bind(new THREE.Skeleton([]));
  const o = named(sync());
  const solids = Object.keys(o).filter((name) => solid(o[name])).sort();
  assert.deepEqual(solids, ['hidden', 'many', 'plain', 'solid in passable', 'under said']);
  // Hidden is solid as the program says, and visible as it is not: the page keeps a solid only while it is seen.
  assert.equal(o.hidden.flags & OBJ.VISIBLE, 0);
});

test('what is bound to a moving body is not solid, unless it says so, and changes as it is bound', () => {
  const bound = new Set();
  const { mv, sync } = copy({ dynamic: (o) => bound.has(o) || bound.has(o.parent) });
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const crate = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  const lid = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  const raft = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  crate.name = 'crate'; lid.name = 'lid'; raft.name = 'raft';
  raft.userData.solid = true;
  crate.add(lid);
  mv.scene.add(crate, raft);
  bound.add(crate).add(raft);
  let o = named(sync());
  assert.deepEqual([solid(o.crate), solid(o.lid), solid(o.raft)], [false, false, true]);
  bound.delete(crate);
  o = named(sync());
  assert.deepEqual([solid(o.crate), solid(o.lid)], [true, true], 'let go of, it is sent again as solid');
  // A question that throws is taken for not bound.
  const { mv: other, sync: otherSync } = copy({ dynamic: () => { throw new Error('no'); } });
  other.scene.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
  assert.equal(solid(objs(otherSync())[0]), true);
});

test('a belt goes with a solid object, held to its speed, and none with one that is not solid', () => {
  const { mv, sync } = copy();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const make = (name, belt, passable = false) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    mesh.name = name;
    mesh.userData.belt = belt;
    if (passable) mesh.userData.passable = true;
    mv.scene.add(mesh);
    return mesh;
  };
  const fast = make('fast', [50, 1, -50]);
  make('still', [0, 0, 0]);
  make('wrong', [1, 2]);
  make('nan', [NaN, 2, 3]);
  make('ghost', [1, 2, 3], true);
  let o = named(sync());
  assert.deepEqual(o.fast.belt, [MAX_BELT_SPEED, 1, -MAX_BELT_SPEED]);
  assert.deepEqual([o.still.belt, o.wrong.belt, o.ghost.belt], [null, null, null]);
  assert.deepEqual(o.nan.belt, [0, 2, 3]);
  // A belt that changes sends the object again, and one that stays does not.
  fast.userData.belt = [1, 0, 0];
  o = named(sync());
  assert.deepEqual(Object.keys(o), ['fast']);
  assert.deepEqual(o.fast.belt, [1, 0, 0]);
  assert.deepEqual(objs(sync()), []);
});

test('the gate hands on solids and their belts, and holds the belts to their speed', () => {
  const g = gate();
  const { items, reports, ended } = g.make([...box(1, { belt: [1, -2, 3] }), ...box(2, { belt: [40, 0, Number.NaN] }), ...box(3, { flags: OBJ.VISIBLE, belt: [1, 1, 1] })]);
  assert.equal(ended, false);
  const o = Object.fromEntries(items.filter((i) => i.k === 'obj').map((i) => [i.id, i]));
  assert.deepEqual([o[1].belt, o[2].belt, o[3].belt], [[1, -2, 3], [MAX_BELT_SPEED, 0, 0], null]);
  assert.deepEqual([solid(o[1]), solid(o[2]), solid(o[3])], [true, true, false]);
  assert.deepEqual(reports.map((r) => r.kind), ['clamped', 'clamped']);
});

test('the gate takes SOLID off what nobody stands on, and off what would pass the limits, which is drawn all the same', () => {
  // A line and an object of the environment are not solid.
  let g = gate();
  const line = box(1);
  line[2] = { ...line[2], kind: 'line' };
  line[1] = { ...line[1], type: 'line' };
  let seen = g.make([...line, ...box(2, { flags: OBJ.VISIBLE | OBJ.SOLID | OBJ.ENV })]);
  assert.equal(seen.ended, false);
  assert.deepEqual(seen.items.filter((i) => i.k === 'obj').map((i) => solid(i)), [false, false]);
  assert.deepEqual(seen.reports.map((r) => r.kind), ['not-mirrored', 'not-mirrored']);

  // Instances count one each against the solids, and triangles against theirs.
  g = gate({ limits: { solids: 9, solidTriangles: 100 } });
  seen = g.make([...box(1, { kind: 'inst', count: 8, triangles: 2 }), ...box(2, { count: 1, triangles: 2 }), ...box(3)]);
  let o = seen.items.filter((i) => i.k === 'obj');
  assert.deepEqual(o.map((i) => solid(i)), [true, true, false]);
  assert.deepEqual(seen.reports.map((r) => r.kind), ['limit']);
  assert.match(seen.reports[0].message, /10 solids, over the limit of 9/);
  // What is dropped makes room again.
  seen = g.make([{ k: 'drop', what: 'obj', ids: [1] }, box(3)[2]]);
  assert.equal(solid(seen.items.find((i) => i.k === 'obj')), true);
  // Too many triangles, likewise.
  seen = g.make(box(4, { triangles: 100 }));
  assert.equal(solid(seen.items.find((i) => i.k === 'obj')), false);
  assert.match(seen.reports[0].message, /solid triangles, over the limit of 100/);
  // A geometry sent again that would make the solids' triangles too many is dropped.
  seen = g.make([box(3, { triangles: 99 })[0]]);
  assert.equal(seen.items.length, 0);
  assert.match(seen.reports[0].message, /geometry 3 sent again would make \d+ solid triangles/);
  assert.equal(g.take().ended, false);
});

test('a belt of the wrong shape ends the sandbox', () => {
  for (const belt of [[1, 2], 'fast', [1, 2, '3'], { 0: 1, 1: 2, 2: 3 }]) {
    const g = gate();
    assert.equal(g.make(box(1, { belt })).ended, true, JSON.stringify(belt));
    assert.match(g.ended[0].message, /belt/);
  }
});

test('the gate hands on pushes while the visitor is inside, held to their speed, added together and at most so many a second', () => {
  let clock = 0;
  const g = gate({ now: () => clock });
  // Outside: dropped without a word.
  let seen = g.make([{ k: 'push', v: [1, 2, 3] }]);
  assert.deepEqual([seen.items, seen.reports, seen.ended], [[], [], false]);
  g.enter();
  seen = g.make([{ k: 'push', v: [1, 2, 3] }, { k: 'push', v: [100, 0, -1] }]);
  assert.deepEqual(seen.items, [{ k: 'push', v: [1 + MAX_PUSH_SPEED, 2, 2] }]);
  assert.deepEqual(seen.reports.map((r) => r.kind), ['clamped']);
  // More than the limit in one second: the rest is dropped and said once.
  const many = Array.from({ length: MAX_PUSHES_A_SECOND + 5 }, () => ({ k: 'push', v: [0, 1, 0] }));
  seen = g.make(many);
  assert.deepEqual(seen.items, [{ k: 'push', v: [0, MAX_PUSHES_A_SECOND - 2, 0] }]);
  assert.deepEqual(seen.reports.map((r) => r.kind), ['limit']);
  clock += 1001;
  seen = g.make([{ k: 'push', v: [0, 1, 0] }]);
  assert.deepEqual(seen.items, [{ k: 'push', v: [0, 1, 0] }]);
  g.leave();
  assert.deepEqual(g.make([{ k: 'push', v: [0, 1, 0] }]).items, []);
  assert.equal(g.take().ended, false);
});

test('a push of the wrong shape, or any from the host\'s copy, ends the sandbox', () => {
  for (const item of [{ k: 'push', v: [1, 2] }, { k: 'push', v: 'up' }, { k: 'push' }, { k: 'push', v: [1, 2, 3], w: 1 }]) {
    const g = gate();
    g.enter();
    assert.equal(g.make([item]).ended, true, JSON.stringify(item));
    assert.equal(g.ended[0].why, 'protocol');
  }
  const host = gate({ role: 'host' });
  assert.equal(host.make([{ k: 'push', v: [0, 1, 0] }]).ended, true);
  assert.match(host.ended[0].message, /pushes its visitor/);
});

test('the gate answers the ask for PhysX once, with copies of what it loaded once, and a second ask ends the sandbox', async () => {
  let loads = 0;
  const glue = new TextEncoder().encode('export default async function () {}');
  const wasm = Uint8Array.of(0, 97, 115, 109);
  const physics = async () => (loads++, { glue, wasm });
  // Two sandboxes of the one gate.
  const down = [];
  const ports = [1, 2].map(() => ({ onmessage: null, postMessage: (m, transfer) => down.push({ m, transfer }), close() {} }));
  const ended = [];
  const scope = { onmessage: null, postMessage: (m) => { if (m.t !== 'batch') ended.push(m); } };
  runGate(scope, { ...ops, physics }, () => 0);
  ports.forEach((port, at) => scope.onmessage({ data: { t: 'open', host: `h${at}`, opening: 1, port, start: { t: 'start', role: 'visitor', main: 'main.js', files: [], size: [8, 8, 8], limits: LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32), api: 1 } } }));
  for (const port of ports) port.onmessage({ data: { t: 'physics' }, ports: [] });
  await new Promise((done) => setTimeout(done, 0));
  const answers = down.filter(({ m }) => m.t === 'physics');
  assert.equal(loads, 1);
  assert.equal(answers.length, 2);
  for (const { m, transfer } of answers) {
    assert.deepEqual([m.glue, m.wasm, m.failed], [glue, wasm, '']);
    assert.notEqual(m.glue.buffer, glue.buffer, 'a copy, so the gate keeps its own');
    assert.deepEqual(transfer, [m.glue.buffer, m.wasm.buffer]);
  }
  assert.notEqual(answers[0].m.wasm.buffer, answers[1].m.wasm.buffer);
  // Asking again is a breach.
  ports[0].onmessage({ data: { t: 'physics' }, ports: [] });
  assert.equal(ended.length, 1);
  assert.match(ended[0].message ?? JSON.stringify(ended[0]), /second time/);
  // A field too many is one too.
  const g = gate({ physics });
  g.up({ t: 'physics', please: true });
  assert.equal(g.ended.length, 1);
});

test('the gate says why there is no PhysX, and loads it again for the next one to ask after it failed', async () => {
  let tries = 0;
  const physics = async () => {
    tries++;
    if (tries === 1) throw new Error('the network is down');
    return { glue: Uint8Array.of(1), wasm: Uint8Array.of(2) };
  };
  const first = gate({ physics });
  first.up({ t: 'physics' });
  await new Promise((done) => setTimeout(done, 0));
  assert.deepEqual(first.down.map(({ m }) => m).filter((m) => m.t === 'physics'), [{ t: 'physics', glue: null, wasm: null, failed: 'PhysX could not be had: the network is down' }]);
  const none = gate();
  none.up({ t: 'physics' });
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(none.down.find(({ m }) => m.t === 'physics').m.failed, 'there is no PhysX here');
});

test('world.push of a visitor\'s copy goes up held to its speed, at most so many a second, and does nothing at the host', () => {
  const { mv, state, control } = copy();
  state.items.length = 0;
  mv.world.push([0, 1, 0]);
  assert.deepEqual(state.items, [], 'nothing while the visitor is outside');
  control.enter();
  mv.world.push([1, 2, 3]);
  mv.world.push([100, -100, 0]);
  assert.deepEqual(state.items, [{ k: 'push', v: [1, 2, 3] }, { k: 'push', v: [MAX_PUSH_SPEED, -MAX_PUSH_SPEED, 0] }]);
  for (const wrong of [[1, 2], 'up', [1, Number.NaN, 3], [1, 2, Infinity], null]) assert.throws(() => mv.world.push(wrong), TypeError, JSON.stringify(wrong));
  for (let k = 0; k < MAX_PUSHES_A_SECOND * 2; k++) mv.world.push([0, 1, 0]);
  assert.equal(state.items.length, MAX_PUSHES_A_SECOND);
  const host = copy({ role: 'host' });
  host.control.enter();
  host.state.items.length = 0;
  host.mv.world.push([0, 1, 0]);
  assert.deepEqual(host.state.items, []);
});

test('a block whose api is newer than a copy takes one that says none for has its block.json packed with it, and every copy reads it', async () => {
  const { readFileSync } = await import('node:fs');
  const folder = await import('../extras/host/HostFolder.ts');
  const client = await import('../wasm/mv_client_web.js');
  client.initSync({ module: readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)) });
  assert.equal(folder.API_UNSAID, wire.DEFAULT_API, 'the host and the copies take a program that says nothing for the same version');
  const format = folder.createBlockFormat((...given) => client.packProgram(...given));
  const encode = (value) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
  const load = (said) => format.load(new Map([[folder.BLOCK_FILE, encode(said)], ['main.js', encode('// main')]]));
  const filesOf = (reading) => reading.files.map((path) => [path, path === folder.BLOCK_FILE ? encode(reading.said) : encode('// main')]);
  // A block that says no api, or the one taken when none is said, is packed as its files say.
  for (const said of [{ size: [6, 4, 6] }, { size: [6, 4, 6], api: wire.DEFAULT_API }]) {
    const reading = load(said);
    assert.deepEqual([reading.errors, reading.files], [[], ['main.js']]);
    assert.equal(wire.programApi(filesOf({ ...reading, said })), wire.DEFAULT_API);
  }
  if (folder.PROGRAM_API <= wire.DEFAULT_API) return;
  const said = { size: [6, 4, 6], api: folder.PROGRAM_API };
  const reading = load(said);
  assert.deepEqual([reading.errors, reading.files], [[], ['main.js', folder.BLOCK_FILE]]);
  assert.equal(wire.programApi(filesOf({ ...reading, said })), folder.PROGRAM_API);
});

test('what a copy takes a program for: the api its block.json says, else the one for none', () => {
  const encode = (text) => new TextEncoder().encode(text);
  const of = (text, path = 'block.json') => wire.programApi([['main.js', encode('//')], [path, encode(text)]]);
  // One a copy does not take for none, to tell what it read from what it took.
  const said = wire.DEFAULT_API + 1;
  assert.equal(of(`{"size":[1,1,1],"api":${said}}`), said);
  for (const text of ['{"api":0}', '{"api":2.5}', `{"api":"${said}"}`, '{}', 'null', `[${said}]`, 'not json', '{"api":1e300}']) assert.equal(of(text), wire.DEFAULT_API, text);
  assert.equal(of(`{"api":${said}}`, 'other.json'), wire.DEFAULT_API);
  assert.equal(wire.programApi([['block.json', Uint8Array.of(0x7b, 0xff, 0x7d)]]), wire.DEFAULT_API);
  assert.equal(wire.programApi([]), wire.DEFAULT_API);
});
