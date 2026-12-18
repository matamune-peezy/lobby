// The page half of compute steps (packages/engine/sandbox/compute.ts), driven through scene.ts and mirror.ts
// with items as the gate hands them on, on the real three and a real GPU. compute.mjs drives it and judges.
// `check` runs steps and reads what they wrote back through a material that draws it; `measure` times
// steps of the work LIMITS.computeWork allows; `emitters` starts particles and reads the buffers back;
// `measureEmitters` times eight emitters starting all they may.
import * as THREE from 'three/webgpu';
import { createInteriorScene } from 'mv-engine/sandbox/scene.ts';
import { createMirror } from 'mv-engine/sandbox/mirror.ts';
import { buildMaterial, buildUniform } from 'mv-engine/sandbox/materials.ts';
import { checkTable, tableCost } from 'mv-engine/sandbox/ops.ts';
import { BUILDABLE } from 'mv-engine/sandbox/nodes.ts';
import { EMIT_WORK, LIMITS } from 'mv-engine/sandbox/wire.ts';
import { int } from 'three/tsl';

const errors = [];
for (const level of ['error', 'warn']) { const was = console[level].bind(console); console[level] = (...a) => { errors.push(a.map(String).join(' ').slice(0, 300)); was(...a); }; }
const reports = [];
const report = (kind, about, message) => reports.push(`${kind} ${about}: ${message}`);

const W = 64, H = 16;
const renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('gpu'), antialias: false });
await renderer.init();
renderer.setSize(W, H, false);
const rt = new THREE.RenderTarget(W, H);
const scene = createInteriorScene(renderer, report);
const mirror = createMirror({ buildMaterial, buildUniform, special: scene.special, other: (i) => scene.other(i), report });
scene.attach(mirror);

// A table as the kit writes it: entries {o, a, v, r}.
const T = (...e) => e;
const ii = { o: 'instanceIndex' };
const live = new Set(['buf:1', 'buf:2', 'buf:3', 'buf:4']);
const check = (t, use) => { const why = checkTable(t, LIMITS, (k, id) => live.has(`${k}:${id}`), use); if (why) throw new Error(`${use} table refused: ${why}`); return t; };

// buf 1: vec3 (i, 0, 0); buf 2: float 0; buf 3: vec2 0; buf 4: float 0.
const v3 = new Float32Array(12); for (let i = 0; i < 4; i++) v3[i * 3] = i;
const items = [
  { k: 'buf', id: 1, type: 'vec3', count: 4, value: v3 },
  { k: 'buf', id: 2, type: 'float', count: 4, value: new Float32Array(4) },
  { k: 'buf', id: 3, type: 'vec2', count: 4, value: new Float32Array(8) },
  { k: 'buf', id: 4, type: 'float', count: 4, value: new Float32Array(4) },
];
mirror.apply(items);
const ONCE = [{ count: 4, writes: [{ buf: 1, table: check(T(ii, { o: 'buffer', a: [0], r: 1 }, { o: 'const3', v: [0, 10, 0] }, { o: 'add', a: [1, 2] }), 'compute') }] }];
const STEPS = [
  // In place: z of buf 1 and buf 2 go up by one each picture, from what they were before the step.
  { count: 4, writes: [
    { buf: 1, table: check(T(ii, { o: 'buffer', a: [0], r: 1 }, { o: 'const3', v: [0, 0, 1] }, { o: 'add', a: [1, 2] }), 'compute') },
    { buf: 2, table: check(T(ii, { o: 'buffer', a: [0], r: 2 }, { o: 'const', v: [1] }, { o: 'add', a: [1, 2] }), 'compute') },
  ] },
  // The next step sees what the one before wrote: buf 3 = vec2(buf 2) (a float into a vec2: both). buf 4 += deltaTime.
  { count: 4, writes: [
    { buf: 3, table: check(T(ii, { o: 'buffer', a: [0], r: 2 }), 'compute') },
    { buf: 4, table: check(T(ii, { o: 'buffer', a: [0], r: 4 }, { o: 'deltaTime' }, { o: 'add', a: [1, 2] }), 'compute') },
  ] },
];
mirror.apply([{ k: 'compute', once: ONCE, steps: STEPS }]);

// A plane over the whole view. Column c (of 4) shows: r = (buf1[c].z + buf2[c]) / 255, g = buf3[c].y / 255, b = (20 buf1[c].x + buf1[c].y) / 255.
// Its position reads buf 1 too (times 0), so the vertex stage reads a storage buffer.
const color = check(T(
  { o: 'screenUV' }, { o: 'swizzle', a: [0], s: 'x' }, { o: 'const', v: [4] }, { o: 'mul', a: [1, 2] }, // 3: column
  { o: 'buffer', a: [3], r: 1 }, { o: 'buffer', a: [3], r: 2 }, { o: 'buffer', a: [3], r: 3 }, // 4,5,6
  { o: 'swizzle', a: [4], s: 'z' }, { o: 'add', a: [7, 5] }, // 8: r*255
  { o: 'swizzle', a: [6], s: 'y' }, // 9: g*255
  { o: 'swizzle', a: [4], s: 'x' }, { o: 'const', v: [20] }, { o: 'mul', a: [10, 11] }, { o: 'swizzle', a: [4], s: 'y' }, { o: 'add', a: [12, 13] }, // 14: b*255
  { o: 'vec3', a: [8, 9, 14] }, { o: 'const', v: [1 / 255] }, { o: 'mul', a: [15, 16] },
), 'surface');
const position = check(T({ o: 'positionLocal' }, { o: 'const', v: [0] }, { o: 'buffer', a: [1], r: 1 }, { o: 'mul', a: [2, 1] }, { o: 'add', a: [0, 3] }), 'surface');
mirror.apply([
  { k: 'geom', id: 1, attrs: { position: { a: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), n: 3, norm: false } }, index: new Uint16Array([0, 1, 2, 0, 2, 3]), range: null, sphere: [0, 0, 0, Infinity] },
  { k: 'mat', id: 1, name: 'm', type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: { colorNode: color, positionNode: position } },
  { k: 'obj', id: 1, name: 'plane', kind: 'mesh', geom: 1, mat: 1, slot: 0, flags: 1 | 8, order: 0, count: 1 },
]);
const I = new THREE.Matrix4().makeScale(10, 10, 1).elements;
mirror.applyState({ slots: new Uint32Array([0]), m: new Float32Array(I), inst: new Uint32Array(0), im: new Float32Array(0), vis: new Uint32Array(0), uni: new Uint32Array(0), uv: new Float32Array(0), attrs: [] });

const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 100);
camera.position.set(0, 0, 2); camera.updateMatrixWorld(true);
scene.enter();

const frame = () => new Promise((r) => requestAnimationFrame(r));
let pictures = 0;
async function picture() { renderer.setRenderTarget(rt); await scene.render(camera); renderer.setRenderTarget(null); pictures++; }
const lin = (s) => { const c = s / 255; return 255 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); };
async function columns() {
  const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
  return [0, 1, 2, 3].map((c) => { const at = (Math.floor(H / 2) * W + Math.floor((c + 0.5) * W / 4)) * 4; return [lin(px[at]), lin(px[at + 1]), lin(px[at + 2])].map((x) => Math.round(x * 10) / 10); });
}

async function checkSteps() {
  const out = { buildable: ['buffer', 'deltaTime'].every((n) => BUILDABLE.includes(n)) };
  // Until the steps are compiled nothing runs: then K pictures each add one.
  let first = null;
  for (let i = 0; i < 300; i++) { await frame(); await picture(); const c = await columns(); if (c[0][1] > 0) { first = { picture: pictures, columns: c }; break; } }
  out.first = first;
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) { await frame(); await picture(); }
  out.after20 = await columns();
  out.seconds20 = (performance.now() - t0) / 1000;
  // Replace buf 2's contents: all 100. The steps go on from there.
  mirror.apply([{ k: 'buf', id: 2, type: 'float', count: 4, value: new Float32Array([100, 100, 100, 100]) }]);
  await frame(); await picture();
  out.afterReplace = await columns();
  // The wgsl op in a compute table: a loop that adds its input four times, into buf 2. Then z of buf 1 stands still.
  const GOOD = 'fn f(a: f32) -> f32 { var s = 0.0; for (var k = 0; k < 4; k++) { s += a; } return s; }';
  mirror.apply([{ k: 'compute', once: [], steps: [{ count: 4, writes: [{ buf: 2, table: check(T({ o: 'const', v: [1] }, { o: 'wgsl', a: [0], w: GOOD }), 'compute') }] }] }]);
  for (let i = 0; i < 30; i++) { await frame(); await picture(); }
  out.afterWgsl = await columns();
  // A text the gate passes and the compiler refuses (a vec3 returned as an f32): reported, nothing runs, and the picture stays.
  const BAD = 'fn f(a: f32) -> f32 { return a + vec3f(1.0); }';
  mirror.apply([{ k: 'compute', once: [], steps: STEPS }]);
  for (let i = 0; i < 5; i++) { await frame(); await picture(); }
  const n = reports.length;
  mirror.apply([{ k: 'compute', once: [], steps: [{ count: 4, writes: [{ buf: 2, table: check(T({ o: 'const', v: [1] }, { o: 'wgsl', a: [0], w: BAD }), 'compute') }] }] }]);
  for (let i = 0; i < 60; i++) { await frame(); await picture(); }
  out.beforeBroken = out.afterWgsl;
  const a1 = await columns(); for (let i = 0; i < 5; i++) { await frame(); await picture(); }
  out.brokenStill = JSON.stringify(a1) === JSON.stringify(await columns());
  out.reportsBroken = reports.slice(n);
  // A table that names a buffer that is not there (the gate would not let it by): reported as it comes, nothing runs.
  const m = reports.length;
  mirror.apply([{ k: 'compute', once: [], steps: [{ count: 4, writes: [{ buf: 2, table: T(ii, { o: 'buffer', a: [0], r: 9 }) }] }] }]);
  out.reportsMissing = reports.slice(m);
  // The good steps again, then buf 4 read back by deltaTime: put buf 4 in the red of each column instead (a new material).
  mirror.apply([{ k: 'buf', id: 4, type: 'float', count: 4, value: new Float32Array(4) }, { k: 'compute', once: [], steps: STEPS }]);
  const dcolor = check(T({ o: 'screenUV' }, { o: 'swizzle', a: [0], s: 'x' }, { o: 'const', v: [4] }, { o: 'mul', a: [1, 2] }, { o: 'buffer', a: [3], r: 4 }, { o: 'const', v: [100 / 255] }, { o: 'mul', a: [4, 5] }, { o: 'vec3', a: [6] }), 'surface');
  mirror.apply([{ k: 'mat', id: 1, name: 'm', type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: { colorNode: dcolor } }]);
  for (let i = 0; i < 200; i++) { await frame(); await picture(); if ((await columns())[0][0] > 0) break; }
  const t1 = performance.now();
  const before = (await columns())[0][0];
  for (let i = 0; i < 30; i++) { await frame(); await picture(); }
  out.delta = { seconds: (performance.now() - t1) / 1000, sumTimes100: (await columns())[0][0] - before };
  // Three lists with steps to run once that come before one picture, as the gate hands on what it does not join: buf 4 = 0.5,
  // then + 0.5, then x 2. They run in the order they came, as many in one picture as hold together: red 200 at last (any
  // other order ends elsewhere), and on the way only 50 or 100.
  const set4 = (...e) => ({ k: 'compute', steps: [], once: [{ count: 4, writes: [{ buf: 4, table: check(T(...e), 'compute') }] }] });
  // The steps of every picture stop first (they add deltaTime to buf 4), so that what changes after is the lists' doing.
  mirror.apply([{ k: 'compute', steps: [], once: [] }]);
  for (let i = 0; i < 10; i++) { await frame(); await picture(); }
  out.queuedBefore = (await columns())[0][0];
  mirror.apply([
    set4({ o: 'const', v: [0.5] }),
    set4(ii, { o: 'buffer', a: [0], r: 4 }, { o: 'const', v: [0.5] }, { o: 'add', a: [1, 2] }),
    set4(ii, { o: 'buffer', a: [0], r: 4 }, { o: 'const', v: [2] }, { o: 'mul', a: [1, 2] }),
  ]);
  out.queued = [];
  for (let i = 0; i < 300; i++) {
    await frame(); await picture();
    const red = (await columns())[0][0];
    if (out.queued.at(-1) !== red) out.queued.push(red);
    if (Math.abs(red - 200) < 1.5) break;
  }
  for (let i = 0; i < 5; i++) { await frame(); await picture(); }
  out.queuedAfter = (await columns())[0][0];
  // New contents of buf 4 that come after a list that sets it and before one that doubles it (and keeps the steps there
  // are) are written right after the first: 0.5, then 0.3, then x 2, red 30 at most on the way and 60 at last. Written as
  // they came they would show 50 or end at 100.
  mirror.apply([set4({ o: 'const', v: [0.5] })]);
  mirror.apply([{ k: 'buf', id: 4, type: 'float', count: 4, value: new Float32Array(4).fill(0.3) }]);
  mirror.apply([{ ...set4(ii, { o: 'buffer', a: [0], r: 4 }, { o: 'const', v: [2] }, { o: 'mul', a: [1, 2] }), steps: null }]);
  out.between = [];
  for (let i = 0; i < 300; i++) {
    await frame(); await picture();
    const red = (await columns())[0][0];
    if (out.between.at(-1) !== red) out.between.push(red);
    if (Math.abs(red - 60) < 1.5) break;
  }
  for (let i = 0; i < 5; i++) { await frame(); await picture(); }
  out.betweenAfter = (await columns())[0][0];
  // Dropping a buffer the steps use stops them, and the gate would send an empty list after.
  mirror.apply([{ k: 'drop', what: 'mat', ids: [1] }, { k: 'drop', what: 'buf', ids: [1] }, { k: 'compute', once: [], steps: [] }]);
  for (let i = 0; i < 3; i++) { await frame(); await picture(); }
  scene.leave(); scene.dispose(); mirror.dispose();
  out.reports = reports; out.errors = errors;
  return out;
}

// ---- measure ----

const measured = [];
let scene2, mirror2;
const camera2 = new THREE.PerspectiveCamera(60, 4, 0.1, 100); camera2.position.set(0, 0, 2); camera2.updateMatrixWorld(true);
async function picture2() { renderer.setRenderTarget(rt); await scene2.render(camera2); renderer.setRenderTarget(null); }
const sync = () => renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);
async function timed(pics) { await sync(); const t = performance.now(); for (let i = 0; i < pics; i++) await picture2(); await sync(); return (performance.now() - t) / pics; }

/** A table that reads its own element of buffer 1 (vec4) and puts `body` on it: `body(at, push)` adds entries and returns the last. */
function table(body) {
  const t = [{ o: 'instanceIndex' }, { o: 'buffer', a: [0], r: 1 }];
  const push = (e) => (t.push(e), t.length - 1);
  const last = body(1, push);
  if (t[last].o !== 'vec4') push({ o: 'vec4', a: [last] });
  return t;
}
const KINDS = {
  wgsl: () => table((at, push) => push({ o: 'wgsl', a: [at], w: 'fn spin(p: vec4f) -> vec4f { var c = p; for (var i = 0; i < 400; i++) { c = sin(c * 1.01 + vec4f(0.1)); } return c; }' })),
  arithmetic: (n) => table((at, push) => { let x = at; const k = push({ o: 'const4', v: [1.0001, 0.9999, 1.0002, 0.9998] }), c = push({ o: 'const4', v: [0.001, 0.002, 0.003, 0.004] }); for (let i = 0; i < n / 2; i++) { x = push({ o: 'mul', a: [x, k] }); x = push({ o: 'add', a: [x, c] }); } return x; }),
  sines: (n) => table((at, push) => { let x = at; for (let i = 0; i < n / 2; i++) x = push({ o: 'sin', a: [x] }); return x; }),
  hashes: (n) => table((at, push) => { let x = push({ o: 'swizzle', a: [at], s: 'x' }); for (let i = 0; i < n / 7; i++) { const h = push({ o: 'hash', a: [x] }); x = push({ o: 'add', a: [x, h] }); } return x; }),
  noise: (n) => table((at, push) => { let x = push({ o: 'swizzle', a: [at], s: 'xyz' }); let s = null; for (let i = 0; i < n / 257; i++) { const v = push({ o: 'mx_noise_float', a: [x] }); s = s === null ? v : push({ o: 'add', a: [s, v] }); } return s; }),
};


async function measure() {
  scene2 = createInteriorScene(renderer, (k, a, m) => measured.push(`${k}: ${m}`));
  mirror2 = createMirror({ buildMaterial, buildUniform, special: scene2.special, other: (i) => scene2.other(i), report: (k, a, m) => measured.push(`${k}: ${m}`) });
  scene2.attach(mirror2);
  scene2.enter();
  const out = { adapter: renderer.backend.adapter?.info ? `${renderer.backend.adapter.info.vendor} ${renderer.backend.adapter.info.architecture}` : '?', rows: [] };
  for (let i = 0; i < 20; i++) { await frame(); await picture2(); }
  const base = await timed(60);
  out.emptyMs = +base.toFixed(3);
  let id = 1;
  for (const [kind, make] of Object.entries(KINDS)) {
    for (const [count, cost] of kind === 'wgsl' ? [[1 << 16, 0], [1 << 20, 0]] : [[1 << 20, 64], [1 << 18, 256], [1 << 16, 1024]]) {
      const t = make(cost);
      const why = checkTable(t, LIMITS, () => true, 'compute');
      if (why) { out.rows.push({ kind, count, refused: why }); continue; }
      const c = tableCost(t), work = count * (c + 1);
      id += 1;
      mirror2.apply([{ k: 'buf', id, type: 'vec4', count, value: new Float32Array(count * 4).fill(0.5) }, { k: 'drop', what: 'buf', ids: [id - 1] }]);
      for (const e of t) if (e.r === 1) e.r = id;
      mirror2.apply([{ k: 'compute', steps: [{ count, writes: [{ buf: id, table: t }] }], once: [] }]);
      for (let i = 0; i < 90; i++) { await frame(); await picture2(); }
      for (let i = 0; i < 30; i++) await picture2();
      const ms = await timed(40) - base;
      out.rows.push({ kind, count, cost: c, work, ms: +ms.toFixed(3), msPer2pow26: +(ms * (1 << 26) / work).toFixed(2) });
      mirror2.apply([{ k: 'compute', steps: [], once: [] }]);
    }
  }
  out.reports = measured.slice(0, 10);
  scene2.leave(); scene2.dispose(); mirror2.dispose();
  return out;
}

// ---- emitters ----
//
// Emitters (packages/engine/sandbox/emitters.ts) through the mirror and the scene, as the gate hands them on. What
// a spawn wrote is read back from the buffers themselves, which the page may do and a program cannot.

/** The GPU buffer behind buffer `id` of a mirror: the storage node under the element its handle reads. */
const attributeOf = (mirror, id) => mirror.alive.buf(id).read(int(0)).node.value;
/** What buffer `id` holds on the GPU, or zeros while nothing that uses it ran (three makes its GPU buffer then). */
async function readBuffer(mirror, id) {
  const attribute = attributeOf(mirror, id);
  if (renderer.backend.get(attribute).buffer === undefined) return new Float32Array(attribute.array.length);
  return new Float32Array(await renderer.getArrayBufferAsync(attribute));
}

/** Counts the pipelines and shader modules the device makes from now on: a recompile makes both. */
function countCompiles() {
  const device = renderer.backend.device, counts = { pipelines: 0, modules: 0 };
  for (const name of ['createComputePipeline', 'createComputePipelineAsync', 'createRenderPipeline', 'createRenderPipelineAsync']) {
    const was = device[name].bind(device);
    device[name] = (...a) => { counts.pipelines++; return was(...a); };
  }
  const module = device.createShaderModule.bind(device);
  device.createShaderModule = (...a) => { counts.modules++; return module(...a); };
  return counts;
}

async function emitters() {
  const said = [], out = {};
  const report3 = (k, a, m) => said.push(`${k} ${a}: ${m}`);
  const scene3 = createInteriorScene(renderer, report3);
  const mirror3 = createMirror({ buildMaterial, buildUniform, special: scene3.special, other: (i) => scene3.other(i), report: report3 });
  scene3.attach(mirror3);
  scene3.enter();
  const camera3 = new THREE.PerspectiveCamera(60, 4, 0.1, 100); camera3.position.set(0, 0, 2); camera3.updateMatrixWorld(true);
  const pic = async () => { renderer.setRenderTarget(rt); await scene3.render(camera3); renderer.setRenderTarget(null); };
  const all = new Set(['buf:1', 'buf:2', 'buf:3', 'buf:4', 'buf:5', 'buf:6', 'buf:7', 'uni:1']);
  const spawnTable = (...e) => { const t = T(...e); const why = checkTable(t, LIMITS, (k, id) => all.has(`${k}:${id}`), 'spawn'); if (why) throw new Error(`spawn table refused: ${why}`); return t; };
  const emitterOf = (id, capacity, births, params, writes) => ({ k: 'emitter', id, capacity, births, params, spawn: { count: births, writes, work: births * (writes.reduce((s, w) => s + tableCost(w.table), 0) + EMIT_WORK) } });

  // Emitter 1, of 1,500 slots and 1,024 births a picture, carries one vec4 (its x a tag). Buffer 1 (vec4) at the slot gets
  // (tag, nth, count, rand 0), buffer 2 (vec2) gets (instanceIndex, rand 1).
  const CAP = 1500, BIRTHS = 1024;
  const zero = () => [{ k: 'buf', id: 1, type: 'vec4', count: CAP, value: new Float32Array(CAP * 4) }, { k: 'buf', id: 2, type: 'vec2', count: CAP, value: new Float32Array(CAP * 2) }];
  mirror3.apply(zero());
  const A = spawnTable({ o: 'emitParam', v: [0] }, { o: 'swizzle', a: [0], s: 'x' }, { o: 'emitNth' }, { o: 'emitCount' }, { o: 'emitRandom', v: [0] }, { o: 'vec4', a: [1, 2, 3, 4] });
  const B = spawnTable({ o: 'instanceIndex' }, { o: 'float', a: [0] }, { o: 'emitRandom', v: [1] }, { o: 'vec2', a: [1, 2] });
  mirror3.apply([emitterOf(1, CAP, BIRTHS, 1, [{ buf: 1, table: A }, { buf: 2, table: B }])]);
  const emit = (id, n, tags) => ({ k: 'emit', id, n, v: new Float32Array(tags.flatMap((t) => [t, 0, 0, 0])) });

  // Until it is compiled its emits wait: emit one tagged 9 each picture until one shows. Those that started took
  // the first slots, so the head is how many did.
  let head = -1, waited = 0;
  for (; waited < 600 && head < 0; waited++) {
    mirror3.apply([emit(1, [1], [9])]);
    await frame(); await pic();
    const b = await readBuffer(mirror3, 1);
    let n = 0; for (let s = 0; s < CAP; s++) if (b[s * 4] === 9) n++;
    if (n > 0) head = n;
  }
  out.compiledAfter = waited; out.head = head;
  if (head < 0) { out.reports = said; return out; }
  mirror3.apply(zero());
  const compiles = countCompiles();
  const calls = () => renderer.info.compute.calls;

  /** The slots of the buffers by tag: for each, the slots in order with (nth, count, rand 0, instanceIndex, rand 1). */
  async function slots() {
    const b1 = await readBuffer(mirror3, 1), b2 = await readBuffer(mirror3, 2), by = new Map();
    for (let s = 0; s < CAP; s++) {
      const tag = b1[s * 4];
      if (tag === 0) continue;
      if (!by.has(tag)) by.set(tag, []);
      by.get(tag).push({ slot: s, nth: b1[s * 4 + 1], count: b1[s * 4 + 2], r0: b1[s * 4 + 3], index: b2[s * 2], r1: b2[s * 2 + 1] });
    }
    return by;
  }
  /** Whether the particles of `tag` lie at the slots from `from` on, in order of nth, `n` of them, each with its own slot as instanceIndex. */
  function lies(by, tag, from, n, count = n) {
    const got = by.get(tag) ?? [];
    if (got.length !== n) return `${got.length} slots, expected ${n}`;
    const bySlot = new Map(got.map((p) => [p.slot, p]));
    for (let j = 0; j < n; j++) {
      const p = bySlot.get((from + j) % CAP);
      if (!p) return `slot ${(from + j) % CAP} (nth ${j}) was not written`;
      if (p.nth !== j || p.count !== count || p.index !== p.slot) return `slot ${p.slot}: nth ${p.nth}, count ${p.count}, instanceIndex ${p.index}; expected nth ${j}, count ${count}, instanceIndex ${p.slot}`;
      if (!(p.r0 >= 0 && p.r0 < 1 && p.r1 >= 0 && p.r1 < 1)) return `slot ${p.slot}: rand ${p.r0}, ${p.r1} not from 0 to 1`;
    }
    return null;
  }

  // One emit of 1,000: exactly 1,000 slots from the head. Then another of 1,000, which comes round the ring.
  mirror3.apply([emit(1, [1000], [1])]);
  await frame(); await pic();
  let by = await slots();
  out.one = lies(by, 1, head, 1000);
  const r0 = (by.get(1) ?? []).map((p) => p.r0), r1 = (by.get(1) ?? []).map((p) => p.r1);
  out.rand = { mean: r0.reduce((a, b) => a + b, 0) / Math.max(1, r0.length), distinct: new Set(r0).size, sameAsSecond: r0.filter((x, k) => x === r1[k]).length };
  const firstRand = new Map((by.get(1) ?? []).map((p) => [p.nth, p.r0]));
  mirror3.apply([emit(1, [1000], [2])]);
  await frame(); await pic();
  by = await slots();
  out.wrap = lies(by, 2, head + 1000, 1000);
  out.wrapLeft = (by.get(1) ?? []).length;
  out.wrapRandSame = (by.get(2) ?? []).filter((p) => firstRand.get(p.nth) === p.r0).length;
  head = (head + 2000) % CAP;

  // A picture drawn again starts nothing again, and an emitter with nothing to start dispatches nothing.
  const before = JSON.stringify([...by]);
  const c0 = calls();
  for (let i = 0; i < 3; i++) { await frame(); await pic(); }
  out.idleCalls = calls() - c0;
  out.again = JSON.stringify([...(await slots())]) === before;

  // Two frames' emits before one picture: both start, in order. Then 64 emits in one item, of 1 to 5 each: the search finds each.
  mirror3.apply(zero());
  mirror3.apply([emit(1, [100], [3])]);
  mirror3.apply([emit(1, [50], [4])]);
  await frame(); await pic();
  by = await slots();
  out.two = lies(by, 3, head, 100) ?? lies(by, 4, head + 100, 50);
  head = (head + 150) % CAP;
  const sizes = Array.from({ length: 64 }, (_, k) => (k % 5) + 1), tags = sizes.map((_, k) => 10 + k);
  mirror3.apply(zero());
  mirror3.apply([emit(1, sizes, tags)]);
  await frame(); await pic();
  by = await slots();
  out.many = null;
  for (let k = 0, at = head; k < 64 && out.many === null; at += sizes[k], k++) { const why = lies(by, tags[k], at, sizes[k]); if (why) out.many = `emit ${k}: ${why}`; }
  head = (head + sizes.reduce((a, b) => a + b, 0)) % CAP;

  // More than `births` in one picture: what does not fit waits for the next.
  mirror3.apply(zero());
  mirror3.apply([emit(1, [600], [5]), emit(1, [600], [6])]);
  await frame(); await pic();
  by = await slots();
  out.birthsFirst = [(by.get(5) ?? []).length, (by.get(6) ?? []).length];
  await frame(); await pic();
  by = await slots();
  out.birthsThen = [(by.get(5) ?? []).length, (by.get(6) ?? []).length];
  out.births = lies(by, 5, head, 600) ?? lies(by, 6, head + 600, 600);
  head = (head + 1200) % CAP;

  // An emit that waited more than a quarter of a second for a picture is let go.
  mirror3.apply(zero());
  mirror3.apply([emit(1, [10], [7])]);
  await new Promise((r) => setTimeout(r, 300));
  const c1 = calls();
  await frame(); await pic();
  out.oldCalls = calls() - c1;
  out.old = (await slots()).get(7)?.length ?? 0;
  // ...and one that waited less is not.
  mirror3.apply([emit(1, [10], [7])]);
  await new Promise((r) => setTimeout(r, 120));
  await frame(); await pic();
  out.young = lies(await slots(), 7, head, 10);
  head = (head + 10) % CAP;
  out.compiles = { ...compiles };

  // Dropped: its emits start nothing.
  mirror3.apply([{ k: 'drop', what: 'emitter', ids: [1] }, emit(1, [10], [8])]);
  const c2 = calls();
  await frame(); await pic();
  out.dropped = [(await slots()).get(8)?.length ?? 0, calls() - c2];

  // Emitter 2 reads uniform 1 into buffer 3 (float): made anew with 7 in place of 5, it is built again and starts with 7.
  // Then buffer 3 is dropped: the emitter goes with it.
  mirror3.apply([{ k: 'uni', id: 1, type: 'float', count: 1, value: new Float32Array([5]) }, { k: 'buf', id: 3, type: 'float', count: 64, value: new Float32Array(64) }]);
  mirror3.apply([emitterOf(2, 64, 64, 0, [{ buf: 3, table: spawnTable({ o: 'uniform', r: 1 }) }])]);
  const firstOf3 = async (value, make) => {
    for (let i = 0; i < 600; i++) { if (make) mirror3.apply([{ k: 'emit', id: 2, n: [64], v: new Float32Array(0) }]); await frame(); await pic(); if ((await readBuffer(mirror3, 3))[0] === value) return i; }
    return -1;
  };
  out.uniform = [await firstOf3(5, true)];
  mirror3.apply([{ k: 'uni', id: 1, type: 'float', count: 1, value: new Float32Array([7]) }]);
  out.uniform.push(await firstOf3(7, true));
  mirror3.apply([{ k: 'drop', what: 'buf', ids: [3] }, { k: 'buf', id: 3, type: 'float', count: 64, value: new Float32Array(64) }, { k: 'emit', id: 2, n: [64], v: new Float32Array(0) }]);
  const c3 = calls();
  for (let i = 0; i < 3; i++) { await frame(); await pic(); }
  out.afterBufferDrop = calls() - c3;

  // A spawn the GPU's compiler refuses is reported, and its emits start nothing.
  const n0 = said.length;
  const BAD = 'fn f(a: f32) -> f32 { return a + vec3f(1.0); }';
  mirror3.apply([{ k: 'buf', id: 4, type: 'float', count: 64, value: new Float32Array(64) }]);
  mirror3.apply([emitterOf(3, 64, 64, 0, [{ buf: 4, table: spawnTable({ o: 'const', v: [1] }, { o: 'wgsl', a: [0], w: BAD }) }])]);
  for (let i = 0; i < 120 && said.length === n0; i++) { mirror3.apply([{ k: 'emit', id: 3, n: [64], v: new Float32Array(0) }]); await frame(); await pic(); }
  out.brokenReports = said.slice(n0);
  mirror3.apply([{ k: 'emit', id: 3, n: [64], v: new Float32Array(0) }]);
  const c4 = calls();
  await frame(); await pic();
  out.brokenCalls = calls() - c4;

  // A frame that calls world.compute() and then emits: the emit waits for the call. Emitter 4's spawn doubles buffer 5 at
  // the slot and adds one; the call sets it to 1,000. In that order every slot ends 2,001, and the other way round 1,000.
  mirror3.apply([{ k: 'buf', id: 5, type: 'float', count: 8, value: new Float32Array(8) }]);
  const twice = spawnTable({ o: 'instanceIndex' }, { o: 'buffer', a: [0], r: 5 }, { o: 'const', v: [2] }, { o: 'mul', a: [1, 2] }, { o: 'const', v: [1] }, { o: 'add', a: [3, 4] });
  mirror3.apply([emitterOf(4, 8, 8, 0, [{ buf: 5, table: twice }])]);
  for (let i = 0; i < 600 && (await readBuffer(mirror3, 5))[0] === 0; i++) { mirror3.apply([{ k: 'emit', id: 4, n: [8], v: new Float32Array(0) }]); await frame(); await pic(); }
  await new Promise((r) => setTimeout(r, 300));
  await frame(); await pic();
  const set = { count: 8, writes: [{ buf: 5, table: T({ o: 'const', v: [1000] }) }], work: 16 };
  mirror3.apply([{ k: 'compute', steps: null, once: [set], calls: [1] }, { k: 'emit', id: 4, n: [8], v: new Float32Array(0) }]);
  for (let i = 0; i < 30; i++) { await frame(); await pic(); }
  out.order = [...(await readBuffer(mirror3, 5))];

  // A compiler slower than a quarter of a second: an emit made while emitter 5 is being compiled starts once it is.
  mirror3.apply([{ k: 'buf', id: 6, type: 'float', count: 8, value: new Float32Array(8) }]);
  const compileAsync = renderer.compileComputeAsync.bind(renderer);
  renderer.compileComputeAsync = async (node) => { await new Promise((r) => setTimeout(r, 600)); return compileAsync(node); };
  mirror3.apply([emitterOf(5, 8, 8, 0, [{ buf: 6, table: spawnTable({ o: 'const', v: [7] }) }])]);
  await frame(); await pic();
  mirror3.apply([{ k: 'emit', id: 5, n: [8], v: new Float32Array(0) }]);
  const slowFrom = performance.now();
  out.slow = -1;
  for (let i = 0; i < 300 && out.slow < 0; i++) { await frame(); await pic(); if ((await readBuffer(mirror3, 6))[0] === 7) out.slow = Math.round(performance.now() - slowFrom); }
  renderer.compileComputeAsync = compileAsync;

  // rand() of a particle is its own over the emitter's life: after 2^24 more particles a slot holds another number. Emitter
  // 6 starts 2^20 a picture into 2^20 slots, so every emit fills the same slots in the same order.
  const SLOTS = 1 << 20;
  mirror3.apply([{ k: 'buf', id: 7, type: 'float', count: SLOTS, value: new Float32Array(SLOTS) }]);
  mirror3.apply([emitterOf(6, SLOTS, SLOTS, 0, [{ buf: 7, table: spawnTable({ o: 'emitRandom', v: [0] }) }])]);
  const big = () => ({ k: 'emit', id: 6, n: [SLOTS], v: new Float32Array(0) });
  for (let i = 0; i < 600 && (await readBuffer(mirror3, 7))[0] === 0; i++) { mirror3.apply([big()]); await frame(); await pic(); }
  // What waited while it was compiled is let go, so that what comes next is all that starts.
  await new Promise((r) => setTimeout(r, 300));
  await frame(); await pic();
  const before16 = await readBuffer(mirror3, 7);
  for (let i = 0; i < 16; i++) { mirror3.apply([big()]); await frame(); await pic(); }
  const after16 = await readBuffer(mirror3, 7);
  let same = 0;
  for (let k = 0; k < SLOTS; k++) if (before16[k] === after16[k]) same++;
  out.serial = { same, nonzero: after16.some((x) => x !== 0) };

  scene3.leave(); scene3.dispose(); mirror3.dispose();
  out.reports = said.filter((x) => !out.brokenReports.includes(x));
  out.errors = errors.slice();
  return out;
}

/** 8 emitters of 4,096 births each, each starting 4,096 particles in every picture, timed against pictures that start none. */
async function measureEmitters() {
  const said = [];
  const report4 = (k, a, m) => said.push(`${k} ${a}: ${m}`);
  const scene4 = createInteriorScene(renderer, report4);
  const mirror4 = createMirror({ buildMaterial, buildUniform, special: scene4.special, other: (i) => scene4.other(i), report: report4 });
  scene4.attach(mirror4);
  scene4.enter();
  const camera4 = new THREE.PerspectiveCamera(60, 4, 0.1, 100); camera4.position.set(0, 0, 2); camera4.updateMatrixWorld(true);
  const pic = async () => { renderer.setRenderTarget(rt); await scene4.render(camera4); renderer.setRenderTarget(null); };
  const COUNT = 8, CAP = 65536, BIRTHS = 4096;
  // A drop as a fountain throws it: where it starts (params 0, xyz) and its speed, three rand() calls apart (params 0, w).
  const table = T(
    { o: 'emitParam', v: [0] }, { o: 'swizzle', a: [0], s: 'xyz' }, { o: 'swizzle', a: [0], s: 'w' }, // 1 from, 2 speed
    { o: 'emitRandom', v: [0] }, { o: 'emitRandom', v: [1] }, { o: 'emitRandom', v: [2] }, { o: 'const', v: [0.5] }, // 3,4,5,6
    { o: 'sub', a: [3, 6] }, { o: 'sub', a: [5, 6] }, { o: 'vec3', a: [7, 4, 8] }, { o: 'mul', a: [9, 2] }, // 10 velocity
    { o: 'emitNth' }, { o: 'emitCount' }, { o: 'div', a: [11, 12] }, // 13 how far through its emit
    { o: 'mul', a: [10, 13] }, { o: 'add', a: [1, 14] }, { o: 'vec4', a: [15, 13] },
  );
  const why = checkTable(table, LIMITS, () => true, 'spawn');
  if (why) return { refused: why };
  const cost = tableCost(table), work = BIRTHS * (cost + EMIT_WORK);
  const items = [];
  for (let e = 1; e <= COUNT; e++) {
    items.push({ k: 'buf', id: e, type: 'vec4', count: CAP, value: new Float32Array(CAP * 4) });
    items.push({ k: 'emitter', id: e, capacity: CAP, births: BIRTHS, params: 1, spawn: { count: BIRTHS, writes: [{ buf: e, table: table.map((x) => ({ ...x })) }], work } });
  }
  mirror4.apply(items);
  const emits = (n) => Array.from({ length: n }, (_, k) => ({ k: 'emit', id: k + 1, n: [BIRTHS], v: new Float32Array([0, 0.5, 0, 7]) }));
  // Until every one has started something, all are compiled.
  for (let i = 0; i < 900; i++) {
    mirror4.apply(emits(COUNT));
    await frame(); await pic();
    let all = true;
    for (let e = 1; e <= COUNT && all; e++) all = (await readBuffer(mirror4, e))[1] !== 0;
    if (all) break;
  }
  // What waited while they were compiled starts a picture at a time: drawn until none is left.
  for (let i = 0; i < 30; i++) { await frame(); await pic(); }
  const sync = () => renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);
  let dispatches = 0;
  const dispatch = renderer.backend.compute.bind(renderer.backend);
  renderer.backend.compute = (...a) => { dispatches++; return dispatch(...a); };
  /** Milliseconds a picture, and the dispatches a picture, with `n` emitters starting `BIRTHS` each in every picture. */
  async function timedEmits(n, pics) {
    await sync();
    const t = performance.now(), d = dispatches;
    for (let i = 0; i < pics; i++) { if (n > 0) mirror4.apply(emits(n)); await pic(); }
    await sync();
    return [(performance.now() - t) / pics, (dispatches - d) / pics];
  }
  const rows = [];
  for (let round = 0; round < 3; round++) {
    const [none, callsNone] = await timedEmits(0, 60), [one, callsOne] = await timedEmits(1, 60), [eight, callsEight] = await timedEmits(COUNT, 60);
    rows.push({ none: +none.toFixed(3), one: +(one - none).toFixed(3), eight: +(eight - none).toFixed(3), dispatches: [callsNone, callsOne, callsEight] });
  }
  renderer.backend.compute = dispatch;
  scene4.leave(); scene4.dispose(); mirror4.dispose();
  return { adapter: renderer.backend.adapter?.info ? `${renderer.backend.adapter.info.vendor} ${renderer.backend.adapter.info.architecture}` : '?', cost, work, reserved: COUNT * work, computeWork: LIMITS.computeWork, rows, reports: said.slice(0, 10) };
}

window.api = { check: checkSteps, measure, emitters, measureEmitters };
