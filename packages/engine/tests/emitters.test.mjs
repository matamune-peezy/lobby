// Emitters: what the kit (../sandbox/kit/tsl.js) makes of `emitter()` of 'mv', what a sandbox sends of
// one (../sandbox/inside/remote.js), what the host's copy gives (../sandbox/hostside/child.mjs), and what
// the gate (../sandbox/checks.ts, with the real ../sandbox/ops.ts) hands on, refuses or lets go,
// hostile sandboxes among them. The page's half is run on a real GPU in apps/web/tests/runtime.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import './resolve-ts.mjs';
import { EMITS_AT_THE_HOST } from './hostile-programs.mjs';
import { results, run, stopAll, written } from './hostside.mjs';

const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { EMIT_WORK, MAX_EMITS } = wire;
globalThis.self ??= globalThis;
await import('../sandbox/kit/tsl.js');
const kit = globalThis.self.__mv_tsl;
const { instancedArray, Fn, If, instanceIndex, vec3, vec4, float, uniform, positionWorld } = kit.exports;

after(stopAll);

/** An emitter as a program makes it, and what the kit keeps of it for remote.js (none in the host's copy). */
function make(capacity, params, spawn, options, host = false) {
  const kept = [];
  const handle = kit.emitter(capacity, params, spawn, options, host ? null : (rec) => kept.push(rec));
  return { handle, rec: kept[0] };
}

/** The ids a step's handles cross with, as ../sandbox/inside/remote.js gives them. */
function ids() {
  const of = new Map();
  return { of, ctx: { tex: () => 1, uni: (h) => 100 + (of.has(h) ? of.get(h) : (of.set(h, of.size), of.size - 1)), buf: (h) => (of.has(h) ? of.get(h) : (of.set(h, of.size + 1), of.size)) } };
}

/** The real gate before one visitor's sandbox, as ./compute.test.mjs has it: `send` posts a make, `take` is the page's next frame. */
function gate(limits = {}, { now = () => 0 } = {}) {
  const port = { onmessage: null, postMessage() {}, close() {} };
  const batches = [], ended = [];
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, ops, now);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role: 'visitor', main: 'main.js', files: [], size: [32, 32, 32], limits: { ...wire.LIMITS, ...limits }, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  const send = (items) => port.onmessage({ data: { t: 'make', items }, ports: [] });
  const take = () => {
    tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const out = batches.splice(0);
    return { items: out.flatMap((b) => b.items), reports: out.flatMap((b) => b.reports.map((r) => r.message)), kinds: out.flatMap((b) => b.reports.map((r) => r.kind)) };
  };
  return { ended, send, take, make: (items) => (send(items), take()) };
}
const buf = (id, type, count) => ({ k: 'buf', id, type, count, value: new Float32Array(count * wire.UNI_SIZE[type]) });
const at = (o, more = {}) => ({ o, ...more });
/** A table that writes its own element of buffer `b` with what it read there. */
const own = (b = 1) => [at('instanceIndex'), at('buffer', { a: [0], r: b })];
/** A hand-made emitter item whose spawn writes `writes` (buffer, table). */
const emitterItem = (writes, { id = 1, capacity = 10, births = 10, params = 1 } = {}) => ({ k: 'emitter', id, capacity, births, params, spawn: { count: births, writes: writes.map(([b, table]) => ({ buf: b, table })) } });
const emit = (id, n, per = 1, fill = (e, k) => e * 100 + k) => {
  const v = new Float32Array(n.length * per * 4);
  for (let e = 0; e < n.length; e += 1) for (let k = 0; k < per * 4; k += 1) v[e * per * 4 + k] = fill(e, k);
  return { k: 'emit', id, n, v };
};

test('the kit keeps to the numbers of the wire', () => {
  assert.deepEqual({ ...kit.EMITS }, { MAX_EMITS: wire.MAX_EMITS, MAX_EMIT_PARAMS: wire.MAX_EMIT_PARAMS, MAX_EMIT_RANDOMS: wire.MAX_EMIT_RANDOMS });
  // `emitter` is of 'mv', not of 'three/tsl'.
  assert.equal(kit.exports.emitter, undefined);
});

test('the kit packs the params first fit, traces the spawn once with its four nodes, and packs each emit as the params are', () => {
  const pos = instancedArray(100, 'vec4'), vel = instancedArray(100, 'vec3');
  let calls = 0;
  const { handle, rec } = make(100, { at: 'vec3', kind: 'float', dir: 'vec2', strength: 'float', tint: 'vec3' }, ({ at: from, kind, dir, strength, tint, nth, count, rand }) => {
    calls += 1;
    pos.element(instanceIndex).assign(vec4(from, kind));
    vel.element(instanceIndex).assign(vec3(dir, strength).add(tint).mul(rand()).add(rand()).add(nth.div(count)));
  });
  assert.equal(calls, 1);
  assert.equal(handle.capacity, 100);
  assert.equal(handle.births, 100);
  assert.ok(Object.isFrozen(handle));
  // at and kind fill vec4 0; dir and strength vec4 1; tint does not fit beside them and starts vec4 2.
  assert.equal(rec.params, 3);
  assert.equal(rec.births, 100);
  const { of, ctx } = ids();
  const spawn = kit.step(rec.spawn, ctx);
  assert.equal(spawn.count, 100);
  assert.deepEqual(spawn.writes.map((w) => w.buf), [of.get(pos), of.get(vel)]);
  const reads = (table) => table.filter((e) => e.o === 'swizzle' && table[e.a[0]].o === 'emitParam').map((e) => `${table[e.a[0]].v[0]}.${e.s}`).sort();
  assert.deepEqual(reads(spawn.writes[0].table), ['0.w', '0.xyz']);
  assert.deepEqual(reads(spawn.writes[1].table), ['1.xy', '1.z', '2.xyz']);
  const velTable = spawn.writes[1].table;
  assert.deepEqual(velTable.filter((e) => e.o === 'emitRandom').map((e) => e.v[0]).sort(), [0, 1]);
  assert.equal(velTable.filter((e) => e.o === 'emitNth' || e.o === 'emitCount').length, 2);
  // Spawn tables, which no other table may be.
  for (const w of spawn.writes) {
    assert.equal(ops.checkTable(w.table, wire.LIMITS, () => true, 'spawn'), null);
    assert.match(ops.checkTable(w.table, wire.LIMITS, () => true, 'compute'), /may only be used in a spawn table/);
  }
  // Each emit is params x 4 numbers, laid out as the params were packed; a name left out is 0.
  assert.equal(handle.emit(5, { at: [1, 2, 3], kind: 4, dir: { isVector2: true, x: 5, y: 6 }, strength: 7, tint: { isColor: true, r: 8, g: 9, b: 10 } }), true);
  assert.equal(handle.emit(2.9), true);
  assert.equal(handle.emit(3, { strength: 1e40, kind: undefined }), true);
  assert.deepEqual(rec.n, [5, 2, 3]);
  assert.deepEqual([...rec.v.subarray(0, 36)], [1, 2, 3, 4, 5, 6, 7, 0, 8, 9, 10, 0, ...Array(12).fill(0), 0, 0, 0, 0, 0, 0, 1e30, 0, 0, 0, 0, 0].map(Math.fround));
});

test('an emitter without params carries nothing, and rand() is one number wherever its node is used', () => {
  const a = instancedArray(8, 'float'), b = instancedArray(8, 'float');
  const { handle, rec } = make(8, {}, ({ rand }) => {
    const r = rand();
    a.element(instanceIndex).assign(r);
    b.element(instanceIndex).assign(r.mul(2));
  });
  assert.equal(rec.params, 0);
  assert.equal(handle.emit(3), true);
  assert.equal(rec.v.length, 0);
  const { ctx } = ids();
  const spawn = kit.step(rec.spawn, ctx);
  for (const w of spawn.writes) assert.deepEqual(w.table.filter((e) => e.o === 'emitRandom').map((e) => e.v[0]), [0]);
});

test('the kit refuses an emitter that breaks a rule, where the program made it', () => {
  const pos = instancedArray(10, 'vec3'), small = instancedArray(4, 'float');
  const spawn = () => { pos.element(instanceIndex).assign(vec3(1)); };
  const refused = [
    [() => make(11, {}, spawn), 'more slots than a buffer'],
    [() => make(0, {}, spawn), 'capacity as a whole number'],
    [() => make(2.5, {}, spawn), 'capacity as a whole number'],
    [() => make(10, [], spawn), 'params as an object'],
    [() => make(10, {}, 'spawn'), 'spawn as a function'],
    [() => make(10, { nth: 'float' }, spawn), 'not nth, count, rand'],
    [() => make(10, { rand: 'float' }, spawn), 'not nth, count, rand'],
    [() => make(10, { '1a': 'float' }, spawn), 'a letter'],
    [() => make(10, { a: 'mat4' }, spawn), "'float', 'vec2'"],
    [() => make(10, { a: 'vec4', b: 'vec4', c: 'vec4', d: 'vec4', e: 'float' }, spawn), 'at most 16 numbers'],
    [() => make(10, { a: 'vec3', b: 'vec3', c: 'vec3', d: 'vec3', e: 'vec2' }, spawn), 'does not fit'],
    [() => make(10, {}, ({ rand }) => { for (let k = 0; k < 33; k += 1) rand(); spawn(); }), 'at most 32 times'],
    [() => make(10, {}, () => {}), 'wrote no buffer'],
    [() => make(10, {}, () => { spawn(); return 1; }), 'returns nothing'],
    [() => make(10, {}, () => { pos.element(3).assign(vec3(1)); }), 'own instanceIndex'],
    [() => make(10, {}, spawn, { births: 11 }), 'from 1 to its capacity'],
    [() => make(10, {}, spawn, { births: 0 }), 'from 1 to its capacity'],
    [() => make(10, {}, spawn, { rate: 3 }), 'births alone'],
    [() => make(5, {}, () => { small.element(instanceIndex).assign(1); pos.element(instanceIndex).assign(vec3(1)); }), 'more slots than a buffer'],
    [() => Fn(() => { make(10, {}, spawn); pos.element(instanceIndex).assign(vec3(1)); })(), 'outside an Fn'],
  ];
  for (const [f, said] of refused) assert.throws(f, (e) => e instanceof TypeError && e.message.includes(said), said);
  // A mistake of the emitter's own is said as of 'mv', with a name as the program wrote it; one of the TSL in its spawn as of 'three/tsl'.
  assert.throws(() => make(10, {}, 'spawn'), (e) => e.message.startsWith('mv: emitter() takes its spawn'));
  assert.throws(() => make(10, { '1a': 'float' }, spawn), (e) => e.message.startsWith('mv: ') && e.message.includes('got `1a`'));
  assert.throws(() => make(10, {}, () => { pos.element(3).assign(vec3(1)); }), (e) => e.message.startsWith('three/tsl: '));

  // A buffer is written by one emitter at most, until that one is disposed.
  const first = make(10, {}, spawn);
  assert.throws(() => make(10, {}, spawn), /written by another emitter/);
  first.handle.dispose();
  first.handle.dispose();
  assert.ok(make(10, {}, spawn).handle);

  // A spawn that throws leaves nothing behind: the next statement outside an Fn is refused, and an Fn is traced as before.
  const other = instancedArray(10, 'float');
  assert.throws(() => make(10, {}, () => { other.element(instanceIndex).assign(1); throw new Error('mine'); }), /mine/);
  assert.throws(() => If(true, () => {}), /inside of an Fn/);
  assert.ok(make(10, {}, () => { other.element(instanceIndex).assign(2); }).handle);
});

test('emit gives false and starts nothing for no count, past 64 a frame, after dispose and in the host\'s copy, and throws for wrong values', () => {
  const pos = instancedArray(5000, 'vec3');
  const { handle, rec } = make(5000, { at: 'vec3', s: 'float' }, ({ at: from, s }) => { pos.element(instanceIndex).assign(from.mul(s)); });
  assert.equal(handle.births, 4096);
  assert.equal(handle.emit(0), false);
  assert.equal(handle.emit(0.9), false);
  assert.equal(handle.emit(-3), false);
  assert.equal(handle.emit(NaN), false);
  assert.equal(rec.n.length, 0);
  assert.equal(handle.emit(Infinity), true);
  assert.equal(handle.emit(1e9), true);
  assert.deepEqual(rec.n, [4096, 4096]);
  for (let k = 2; k < MAX_EMITS; k += 1) assert.equal(handle.emit(1), true);
  assert.equal(handle.emit(1), false);
  assert.equal(rec.n.length, MAX_EMITS);
  // What ../sandbox/inside/remote.js does at the end of a frame makes room again.
  rec.n.length = 0;
  assert.equal(handle.emit(1), true);

  const wrong = [
    [() => handle.emit('3'), 'as a number'],
    [() => handle.emit(1, { at: [1, 2] }), 'an array of 3 numbers'],
    [() => handle.emit(1, { at: 1 }), 'an array of 3 numbers'],
    [() => handle.emit(1, { s: [1] }), 'a number'],
    [() => handle.emit(1, { s: NaN }), 'finite'],
    [() => handle.emit(1, { at: [1, Infinity, 3] }), 'finite'],
    [() => handle.emit(1, { speed: 1 }), 'mv: emit(): `speed` is not one of the emitter\'s params (at, s)'],
    [() => handle.emit(1, 7), 'as an object'],
  ];
  for (const [f, said] of wrong) assert.throws(f, (e) => e.message.includes(said), said);
  assert.equal(rec.n.length, 1);

  handle.dispose();
  assert.equal(rec.live, false);
  assert.equal(rec.n.length, 0);
  assert.equal(handle.emit(1), false);

  // The host's copy: traced the same, its mistakes thrown the same, and nothing started.
  const at2 = instancedArray(8, 'vec3');
  const host = make(8, { at: 'vec3' }, ({ at: from }) => { at2.element(instanceIndex).assign(from); }, undefined, true);
  assert.equal(host.rec, undefined);
  assert.equal(host.handle.emit(3, { at: [1, 2, 3] }), false);
  assert.throws(() => host.handle.emit(3, { nope: 1 }), /not one of/);
});

/** remote.js of a sandbox, with the state of mv.js and what it sends and logs. */
async function sandbox() {
  const THREE = await import('three');
  new Function(readFileSync(new URL('../sandbox/inside/remote.js', import.meta.url), 'utf8'))();
  const sent = [], logs = [];
  const mv = { world: {}, computeOnce: [], items: [], transfer: [], envVersion: 0, hold: null, emitters: [] };
  const remote = globalThis.self.__mv_remote(THREE, kit, wire, { limits: wire.LIMITS, size: [32, 32, 32], send: (m) => sent.push(m), log: (level, text) => logs.push([level, text]), mv, scene: new THREE.Scene(), now: () => 0 });
  const emitter = (capacity, params, spawn, options) => kit.emitter(capacity, params, spawn, options, (rec) => mv.emitters.push(rec));
  return { remote, mv, logs, emitter, made: () => sent.splice(0).filter((m) => m.t === 'make').flatMap((m) => m.items) };
}

test('a sandbox sends an emitter after what its spawn uses, its emits after the compute items, keeps its buffers while it lives and drops it when disposed', async () => {
  const { remote, mv, emitter, made } = await sandbox();
  const pos = instancedArray(64, 'vec4'), vel = instancedArray(64, 'vec4');
  const g = uniform(2);
  const spout = emitter(64, { at: 'vec3' }, ({ at: from, rand }) => {
    pos.element(instanceIndex).assign(vec4(from, 1));
    vel.element(instanceIndex).assign(vec4(rand(), g, 0, 0));
  }, { births: 32 });
  remote.sync(0);
  const first = made().filter((i) => i.k !== 'world');
  assert.deepEqual(first.map((i) => i.k), ['buf', 'buf', 'uni', 'emitter']);
  const item = first.at(-1);
  assert.deepEqual([item.capacity, item.births, item.params, item.spawn.count], [64, 32, 1, 32]);

  const step = Fn(() => { pos.element(instanceIndex).addAssign(vel.element(instanceIndex)); })().compute(64);
  mv.computeOnce.push([step]);
  spout.emit(10, { at: [1, 2, 3] });
  spout.emit(100);
  remote.sync(1);
  const second = made();
  assert.deepEqual(second.map((i) => i.k), ['compute', 'emit']);
  assert.deepEqual(second[1].n, [10, 32]);
  assert.deepEqual([...second[1].v], [1, 2, 3, 0, 0, 0, 0, 0]);
  assert.equal(mv.emitters[0].n.length, 0);

  // The gate takes all of it from an honest sandbox and reports nothing.
  const one = gate();
  const seen = one.make([...first, ...second]);
  assert.deepEqual(seen.reports, []);
  assert.equal(one.ended.length, 0);
  assert.deepEqual(seen.items.map((i) => i.k), ['buf', 'buf', 'uni', 'emitter', 'compute', 'emit']);

  // Nothing draws with the buffers and no step of every picture uses them: the emitter keeps them, frame after frame.
  for (let n = 2; n < 400; n += 1) remote.sync(n);
  assert.ok(!made().some((i) => i.k === 'drop'));
  // An emit of a frame goes with that frame and once.
  spout.emit(1);
  remote.sync(400);
  assert.deepEqual(made().filter((i) => i.k === 'emit').map((i) => i.n), [[1]]);
  remote.sync(401);
  assert.deepEqual(made().filter((i) => i.k === 'emit'), []);

  // Disposed: its emits that wait go with it, and its drop goes before the buffers and the uniform that nothing uses now.
  spout.emit(5);
  spout.dispose();
  remote.sync(402);
  assert.deepEqual(made().map((i) => [i.k, i.what]), [['drop', 'emitter'], ['drop', 'uni'], ['drop', 'buf']]);
  assert.equal(mv.emitters.length, 0);
});

test('a frame that disposes an emitter may make another on its buffer, one past the eight that were held, or set steps that need its work', async () => {
  const { remote, mv, emitter, made } = await sandbox();
  const one = gate();
  const pass = (n) => { remote.sync(n); return one.make(made()); };
  const kinds = (seen) => seen.items.filter((i) => (i.k === 'drop' && i.what === 'emitter') || i.k === 'emitter' || i.k === 'emit').map((i) => (i.k === 'drop' ? `drop ${i.what}` : i.k));
  const pos = instancedArray(64, 'vec4');
  const spawn = () => { pos.element(instanceIndex).assign(vec4(1)); };
  const first = emitter(64, {}, spawn);
  assert.deepEqual(pass(0).reports, []);
  // The same buffer, in the frame the first is disposed in: the drop goes first, and the new one is held and starts.
  first.dispose();
  const second = emitter(64, {}, spawn);
  assert.equal(second.emit(3), true);
  const replaced = pass(1);
  assert.deepEqual(replaced.reports, []);
  assert.deepEqual(kinds(replaced), ['drop emitter', 'emitter', 'emit']);

  // Eight held; one disposed and another made in one frame.
  const more = [];
  for (let k = 0; k < 7; k += 1) {
    const b = instancedArray(8, 'float');
    more.push(emitter(8, {}, () => { b.element(instanceIndex).assign(1); }));
  }
  assert.deepEqual(pass(2).reports, []);
  more[3].dispose();
  const other = instancedArray(8, 'float');
  const ninth = emitter(8, {}, () => { other.element(instanceIndex).assign(2); });
  assert.equal(ninth.emit(1), true);
  const swapped = pass(3);
  assert.deepEqual(swapped.reports, []);
  assert.deepEqual(kinds(swapped), ['drop emitter', 'emitter', 'emit']);
  assert.equal(one.ended.length, 0);

  // Steps that fit only without the emitter, set in the frame it is disposed in.
  const s = await sandbox();
  const heavy = instancedArray(1024, 'float'), moved = instancedArray(1024, 'float');
  const spout = s.emitter(1024, {}, ({ rand }) => { heavy.element(instanceIndex).assign(rand()); });
  const step = Fn(() => { moved.element(instanceIndex).assign(moved.element(instanceIndex).add(1)); })().compute(1024);
  const { ctx } = ids();
  const cost = (written) => written.writes.reduce((sum, w) => sum + ops.tableCost(w.table), 0);
  const spawned = kit.step(s.mv.emitters[0].spawn, ctx), stepped = kit.step(step, ctx);
  const spawnWork = spawned.count * (cost(spawned) + EMIT_WORK), stepWork = stepped.count * (cost(stepped) + 1);
  const tight = gate({ computeWork: spawnWork + stepWork - 1 });
  s.remote.sync(0);
  assert.deepEqual(tight.make(s.made()).reports, []);
  spout.dispose();
  s.mv.world.compute = [step];
  s.remote.sync(1);
  const set = tight.make(s.made());
  assert.deepEqual(set.reports, []);
  assert.deepEqual(set.items.filter((i) => i.k === 'compute').map((i) => i.steps.length), [1]);
  assert.equal(tight.ended.length, 0);
});

test('a number the kit cut to 1e30 is what the gate takes as 1e30, and is not said again at every frame', async () => {
  const { remote, emitter, made } = await sandbox();
  const one = gate();
  const p = instancedArray(8, 'vec2');
  const spout = emitter(8, { s: 'vec2' }, ({ s }) => { p.element(instanceIndex).assign(s); });
  for (let n = 0; n < 3; n += 1) {
    assert.equal(spout.emit(1, { s: [1e35, -1e35] }), true);
    remote.sync(n);
    const seen = one.make(made());
    assert.deepEqual(seen.reports, []);
    const handed = seen.items.find((i) => i.k === 'emit');
    assert.deepEqual([...handed.v], [Math.fround(1e30), -Math.fround(1e30), 0, 0]);
  }
  assert.equal(one.ended.length, 0);
});

test('emits that wait at the gate go after the calls of world.compute() made before them, also when both are joined', () => {
  const one = gate();
  one.make([buf(1, 'float', 10), buf(2, 'float', 10), emitterItem([[1, own(1)]], { id: 1, params: 0 })]);
  const call = () => ({ k: 'compute', steps: null, once: [{ count: 10, writes: [{ buf: 2, table: own(2) }] }] });
  // The first make after a frame is handed on at once; the two after it wait, and their calls are joined, and so are their emits.
  one.send([call(), emit(1, [1], 0)]);
  one.send([call(), emit(1, [2], 0)]);
  one.send([call(), emit(1, [3], 0)]);
  const seen = one.take();
  const order = seen.items.filter((i) => i.k === 'compute' || i.k === 'emit').map((i) => (i.k === 'emit' ? `emit ${i.n}` : `compute ${i.calls.length}`));
  assert.deepEqual(order, ['compute 1', 'emit 1', 'compute 2', 'emit 2,3']);
  assert.deepEqual(seen.reports, []);
});

test('the gate hands on an emitter that keeps to the rules, with births x (the cost of its spawn + EMIT_WORK) of work', () => {
  const pos = instancedArray(100, 'vec3');
  const { rec } = make(100, { at: 'vec3' }, ({ at: from, rand }) => { pos.element(instanceIndex).assign(from.add(rand())); }, { births: 40 });
  const { ctx } = ids();
  const spawn = kit.step(rec.spawn, ctx);
  const cost = spawn.writes.reduce((sum, w) => sum + ops.tableCost(w.table), 0);
  const one = gate();
  const seen = one.make([buf(1, 'vec3', 100), { k: 'emitter', id: 1, capacity: 100, births: 40, params: 1, spawn }]);
  assert.deepEqual(seen.reports, []);
  const handed = seen.items.find((i) => i.k === 'emitter');
  assert.equal(handed.spawn.work, 40 * (cost + EMIT_WORK));
  assert.equal(one.ended.length, 0);
});

test('the gate refuses an emitter whose spawn races, overruns, draws or reads past its params, and ends a sandbox for one of the wrong shape', () => {
  const other = [at('const', { v: [3] }), at('buffer', { a: [0], r: 1 })];
  const cases = [
    [emitterItem([[1, other]]), 'another element than its own'],
    [emitterItem([[1, own()], [2, other]]), 'another element than its own'],
    [emitterItem([[3, own(3)]], { capacity: 50, births: 5 }), 'buffer 3, which its spawn writes, holds 5'],
    [emitterItem([[3, own(3)]], { capacity: 5, births: 10 }), 'starts 10 in a picture and has 5 slots'],
    [emitterItem([[1, own()]], { capacity: wire.MAX_BUFFER_COUNT + 1 }), 'a buffer may hold'],
    [emitterItem([[9, own(9)]]), 'not there'],
    [emitterItem([[1, [at('positionWorld')]]]), 'is not in a spawn table'],
    [emitterItem([[1, [at('cameraPosition')]]]), 'is not in a spawn table'],
    [emitterItem([[1, [at('emitParam', { v: [1] })]]], { params: 1 }), 'reads vec4 1 of what an emit carries, and its emits carry 1'],
    [emitterItem([[1, [at('emitParam', { v: [0] })]]], { params: 0 }), 'its emits carry 0'],
    [emitterItem([[1, own()], [1, own()]]), 'twice'],
  ];
  for (const [item, said] of cases) {
    const one = gate();
    const seen = one.make([buf(1, 'vec4', 100), buf(2, 'float', 100), buf(3, 'float', 5), item, emit(1, [3], item.params)]);
    assert.ok(seen.reports.some((r) => r.includes(said)), `${said}: ${seen.reports}`);
    // Not held, and its emits are let go without a word.
    assert.deepEqual(seen.items.filter((i) => i.k === 'emitter' || i.k === 'emit'), [], said);
    assert.equal(one.ended.length, 0);
  }
  const shapes = [
    { ...emitterItem([[1, own()]]), capacity: 2.5 },
    { ...emitterItem([[1, own()]]), births: 0 },
    { ...emitterItem([[1, own()]]), params: 5 },
    { ...emitterItem([[1, own()]]), spawn: { count: 9, writes: [{ buf: 1, table: own() }] } },
    { ...emitterItem([[1, own()]]), spawn: { count: 10, writes: [{ buf: 1, table: own() }], work: 1 } },
    { ...emitterItem([[1, own()]]), extra: 1 },
  ];
  for (const item of shapes) {
    const one = gate();
    one.make([buf(1, 'vec4', 100), item]);
    assert.equal(one.ended.length, 1, JSON.stringify(item));
  }
});

test('the four operations of an emit are refused anywhere but a spawn', () => {
  for (const o of ['emitParam', 'emitNth', 'emitCount', 'emitRandom']) {
    const entry = o === 'emitParam' || o === 'emitRandom' ? at(o, { v: [0] }) : at(o);
    const one = gate();
    const steps = one.make([buf(1, 'float', 10), { k: 'compute', steps: [{ count: 10, writes: [{ buf: 1, table: [entry] }] }], once: [] }]);
    assert.ok(steps.reports.some((r) => r.includes('may only be used in a spawn table, and this is a compute table')), `${o}: ${steps.reports}`);
    const mat = { k: 'mat', id: 1, name: 'm', type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: { colorNode: [entry, at('vec3', { a: [0, 0, 0] })] } };
    const surface = one.make([mat]);
    assert.ok(surface.reports.some((r) => r.includes('may only be used in a spawn table, and this is a surface table')), `${o}: ${surface.reports}`);
    assert.equal(one.ended.length, 0);
  }
});

test('a buffer is written by one emitter held, and a block holds at most limits.emitters', () => {
  const one = gate();
  const bufs = Array.from({ length: 10 }, (_, k) => buf(k + 1, 'float', 10));
  assert.deepEqual(one.make([...bufs, emitterItem([[1, own(1)]], { id: 1, params: 0 })]).reports, []);
  const twice = one.make([emitterItem([[2, own(2)], [1, own(1)]], { id: 2, params: 0 })]);
  assert.ok(twice.reports.some((r) => r.includes('which emitter 1 writes')), twice.reports.join(' | '));
  // Reading a buffer another emitter writes is not writing it.
  const reads = [at('instanceIndex'), at('buffer', { a: [0], r: 1 }), at('buffer', { a: [0], r: 2 }), at('add', { a: [1, 2] })];
  assert.deepEqual(one.make([emitterItem([[2, reads]], { id: 2, params: 0 })]).reports, []);
  // An id that is held is not taken again.
  const again = one.make([emitterItem([[3, own(3)]], { id: 2, params: 0 })]);
  assert.ok(again.reports.some((r) => r.includes('an emitter of this id is held')), again.reports.join(' | '));
  for (let k = 3; k <= wire.LIMITS.emitters; k += 1) assert.deepEqual(one.make([emitterItem([[k, own(k)]], { id: k, params: 0 })]).reports, [], `emitter ${k}`);
  const ninth = one.make([emitterItem([[9, own(9)]], { id: 9, params: 0 })]);
  assert.deepEqual(ninth.kinds, ['limit']);
  assert.match(ninth.reports[0], /one more than the limit of 8/);
  // One dropped makes room.
  const freed = one.make([{ k: 'drop', what: 'emitter', ids: [3] }, emitterItem([[9, own(9)]], { id: 9, params: 0 })]);
  assert.deepEqual(freed.reports, []);
  assert.deepEqual(freed.items.map((i) => i.k), ['drop', 'emitter']);
  assert.equal(one.ended.length, 0);
});

test('what an emitter keeps of every picture\'s work is decided up front: beside the steps, and the steps beside it', () => {
  // A table of cost 4: its own element, read and handed back. 100 elements.
  const step = (count = 100) => ({ count, writes: [{ buf: 1, table: own() }] });
  const cost = ops.tableCost(own());
  const stepWork = 100 * (cost + 1);
  const emitterWork = 100 * (cost + EMIT_WORK);
  const limits = { computeWork: stepWork + emitterWork };
  const one = gate(limits);
  assert.deepEqual(one.make([buf(1, 'float', 100), buf(2, 'float', 100), { k: 'compute', steps: [step()], once: [] }]).reports, []);
  // It fits beside the steps exactly. A second, of one more element, does not.
  assert.deepEqual(one.make([emitterItem([[2, own(2)]], { id: 1, capacity: 100, births: 100, params: 0 })]).reports, []);
  const more = one.make([buf(3, 'float', 100), emitterItem([[3, own(3)]], { id: 2, capacity: 100, births: 1, params: 0 })]);
  assert.ok(more.reports.some((r) => r.includes('emitter 2 is refused') && r.includes('over the limit')), more.reports.join(' | '));
  // A step to run once of one element does not fit beside the steps and the emitter; nor do steps of one element more, and then none run.
  const once = one.make([{ k: 'compute', steps: null, once: [step(1)] }]);
  assert.ok(once.reports.some((r) => r.includes('to run once are refused')), once.reports.join(' | '));
  const steps = one.make([{ k: 'compute', steps: [step(), { count: 1, writes: [{ buf: 3, table: own(3) }] }], once: [] }]);
  assert.ok(steps.reports.some((r) => r.includes('of which the emitters held keep')), steps.reports.join(' | '));
  // With no steps, the picture has room for an emitter of the work the steps had, and no more.
  const second = one.make([emitterItem([[3, own(3)]], { id: 2, capacity: 100, births: Math.floor(stepWork / (cost + EMIT_WORK)), params: 0 })]);
  assert.deepEqual(second.reports, []);
  const third = one.make([buf(4, 'float', 100), emitterItem([[4, own(4)]], { id: 3, capacity: 100, births: 1, params: 0 })]);
  assert.ok(third.reports.some((r) => r.includes('emitter 3 is refused')));
  // An emitter dropped gives its work back: the steps fit again.
  assert.deepEqual(one.make([{ k: 'drop', what: 'emitter', ids: [1] }, { k: 'compute', steps: [step()], once: [] }]).reports, []);
  assert.equal(one.ended.length, 0);
});

test('emits: an unknown emitter\'s are let go, counts are cut to births, numbers that are none are 0 and said, a wrong length ends the sandbox', () => {
  const one = gate();
  assert.deepEqual(one.make([buf(1, 'vec4', 100), emitterItem([[1, own()]], { id: 1, capacity: 100, births: 50, params: 1 })]).reports, []);
  const unknown = one.make([emit(7, [3], 2)]);
  assert.deepEqual([unknown.items, unknown.reports], [[], []]);
  const v = new Float32Array([1, NaN, Infinity, -Infinity, 1e35, -1e35, 2, 3]);
  const seen = one.make([{ k: 'emit', id: 1, n: [10, 2 ** 31], v }]);
  const handed = seen.items.find((i) => i.k === 'emit');
  assert.deepEqual(handed.n, [10, 50]);
  assert.deepEqual([...handed.v], [1, 0, 0, 0, 1e30, -1e30, 2, 3].map(Math.fround));
  assert.equal(seen.reports.length, 1);
  assert.match(seen.reports[0], /1 count was cut to its births, 50; 3 numbers were no finite number and are 0; 2 numbers were past \+-1e30/);
  assert.deepEqual(seen.kinds, ['clamped']);
  assert.equal(one.ended.length, 0);

  for (const bad of [
    { k: 'emit', id: 1, n: [1], v: new Float32Array(3) },
    { k: 'emit', id: 1, n: [], v: new Float32Array(0) },
    { k: 'emit', id: 1, n: Array(MAX_EMITS + 1).fill(1), v: new Float32Array((MAX_EMITS + 1) * 4) },
    { k: 'emit', id: 1, n: [0], v: new Float32Array(4) },
    { k: 'emit', id: 1, n: [1.5], v: new Float32Array(4) },
    { k: 'emit', id: 1, n: [1], v: new Float64Array(4) },
    { k: 'emit', id: 1, n: [1], v: [0, 0, 0, 0] },
    { k: 'emit', id: 0, n: [1], v: new Float32Array(4) },
  ]) {
    const g = gate();
    g.make([buf(1, 'vec4', 100), emitterItem([[1, own()]], { id: 1, capacity: 100, births: 50, params: 1 }), bad]);
    assert.equal(g.ended.length, 1, JSON.stringify(bad, (k, x) => (ArrayBuffer.isView(x) ? `${x.constructor.name}(${x.length})` : x)));
  }
});

test('emits that wait are joined in order, the newest 64 kept, and the letting go said at most once a second', () => {
  const clock = { now: 0 };
  const one = gate({}, { now: () => clock.now });
  one.make([buf(1, 'vec4', 100), emitterItem([[1, own()]], { id: 1, capacity: 100, births: 100, params: 1 })]);
  // The first make after a frame is handed on at once; the three after it wait, and are joined: 90 emits, of which 64 are kept.
  const tagged = (from, count) => emit(1, Array(count).fill(1), 1, (e) => from + e);
  one.send([tagged(0, 30)]);
  one.send([tagged(1000, 30)]);
  one.send([tagged(2000, 30)]);
  one.send([tagged(3000, 30)]);
  const seen = one.take();
  const emits = seen.items.filter((i) => i.k === 'emit');
  assert.deepEqual(emits.map((i) => i.n.length), [30, 64]);
  const firsts = (item) => Array.from({ length: item.n.length }, (_, e) => item.v[e * 4]);
  assert.deepEqual(firsts(emits[1]), [...Array.from({ length: 4 }, (_, e) => 1026 + e), ...Array.from({ length: 30 }, (_, e) => 2000 + e), ...Array.from({ length: 30 }, (_, e) => 3000 + e)]);
  assert.equal(seen.reports.filter((r) => /26 emits of emitter 1 were let go, the oldest first/.test(r)).length, 1);
  // A flood: 300 makes of 64 emits each within the second, which all wait, since the page took a batch at its last frame.
  // What waits stays 64, the newest, and the letting go is said again only after a second.
  one.send([tagged(0, 1)]);
  for (let k = 0; k < 300; k += 1) one.send([tagged(k * 100, 64)]);
  const flood = one.take();
  const kept = flood.items.filter((i) => i.k === 'emit');
  assert.deepEqual(kept.map((i) => i.n.length), [64]);
  assert.deepEqual(firsts(kept[0]), Array.from({ length: 64 }, (_, e) => 29900 + e));
  assert.deepEqual(flood.reports, []);
  clock.now = 1500;
  one.send([tagged(0, 1)]);
  one.send([tagged(0, 64)]);
  one.send([tagged(0, 1)]);
  const later = one.take();
  assert.equal(later.reports.length, 1);
  assert.match(later.reports[0], /1 emit of emitter 1 was let go.*\(and 19137 more since the last report\)/);
  assert.deepEqual(later.items.filter((i) => i.k === 'emit').map((i) => i.n.length), [64]);
  assert.equal(one.ended.length, 0);
});

test('a dropped buffer takes the emitters that use it and their emits; a dropped emitter takes its emits and gives back its work', () => {
  const one = gate();
  const reads = [at('instanceIndex'), at('buffer', { a: [0], r: 2 }), at('swizzle', { a: [1], s: 'x' }), at('vec4', { a: [2, 2, 2, 2] })];
  one.make([buf(1, 'vec4', 100), buf(2, 'vec4', 100), emitterItem([[1, reads]], { id: 1, capacity: 100, births: 100, params: 0 })]);
  one.send([emit(1, [5], 0)]);
  one.send([emit(1, [6], 0)]);
  one.send([{ k: 'drop', what: 'buf', ids: [2] }]);
  const seen = one.take();
  assert.deepEqual(seen.items.filter((i) => i.k !== 'drop').map((i) => [i.k, i.n]), [['emit', [5]]]);
  assert.deepEqual(seen.items.filter((i) => i.k === 'drop').map((i) => [i.what, i.ids]), [['emitter', [1]], ['buf', [2]]]);
  assert.ok(seen.reports.some((r) => r.includes('emitter 1 writes or reads buffer 2, which was dropped, and is gone with it')), seen.reports.join(' | '));
  // Its emits after the drop are let go without a word, and its id may be given again.
  const after = one.make([emit(1, [1], 0), buf(2, 'vec4', 100), emitterItem([[1, own()]], { id: 1, capacity: 100, births: 100, params: 0 })]);
  assert.deepEqual(after.reports, []);
  assert.deepEqual(after.items.map((i) => i.k), ['buf', 'emitter']);
  // A drop of the emitter by the sandbox takes the emits that wait (the page took a batch at its last frame, so these wait for the next).
  one.send([emit(1, [2], 0)]);
  one.send([emit(1, [3], 0)]);
  one.send([{ k: 'drop', what: 'emitter', ids: [1] }]);
  const dropped = one.take();
  assert.deepEqual(dropped.items.map((i) => [i.k, i.n ?? i.ids]), [['drop', [1]]]);
  assert.deepEqual(dropped.reports, []);
  assert.equal(one.ended.length, 0);
});

test('hostile emitters: giant counts and floods of emits are cut and let go, an emitter on a buffer of another block is refused, and none ends the gate', () => {
  const one = gate();
  one.make([buf(1, 'float', 4096), emitterItem([[1, own()]], { id: 1, capacity: 4096, births: 4096, params: 4 })]);
  // Another block's buffer is an id this sandbox does not hold.
  const neighbour = one.make([emitterItem([[77, own(77)]], { id: 2, capacity: 10, births: 10, params: 0 })]);
  assert.ok(neighbour.reports.some((r) => r.includes('buffer 77, which is not there')));
  // Giant counts, the most emits of the most numbers, in many makes: what the page is handed stays MAX_EMITS emits of at most births.
  one.send([emit(1, [1], 4)]);
  for (let k = 0; k < 200; k += 1) one.send([emit(1, Array(MAX_EMITS).fill(2 ** 31), 4, () => NaN)]);
  const seen = one.take();
  const emits = seen.items.filter((i) => i.k === 'emit');
  assert.deepEqual(emits.map((i) => i.n.length), [1, MAX_EMITS]);
  assert.ok(emits[1].n.every((n) => n === 4096));
  assert.ok(emits[1].v.every((x) => x === 0));
  assert.equal(emits[1].v.length, MAX_EMITS * 16);
  // Each make's numbers are said (as a make's clamped numbers of any kind are); the gate's own bound holds the reports that wait.
  assert.ok(seen.kinds.every((kind) => kind === 'clamped' || kind === 'material-refused'), seen.kinds.join());
  assert.equal(one.ended.length, 0);
});

test('the host\'s copy of a program makes emitters as a visitor\'s does, throws for the same mistakes, and its emits give false', async () => {
  const one = run(written(EMITS_AT_THE_HOST));
  await one.built();
  await one.until(() => Object.keys(results(one)).length > 0, 20_000, 'results');
  const got = results(one);
  assert.equal(got.isHost, true);
  assert.deepEqual([got.capacity, got.births, got.emitted, got.loop, got.after], [16, 16, false, 0, false]);
  assert.match(got.none, /must be finite numbers/);
  assert.match(got.wrong, /not one of the emitter's params/);
  assert.match(got.second, /written by another emitter/);
  assert.equal(one.of('ended').length, 0);
});
