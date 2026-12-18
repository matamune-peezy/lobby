// Compute steps and storage buffers: what the kit (../sandbox/kit/tsl.js) records of three's statements,
// and what the gate (../sandbox/checks.ts, with the real ../sandbox/ops.ts) hands on or refuses. Run on a
// real GPU in apps/web/tests/runtime/compute.mjs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import './resolve-ts.mjs';

const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { createComputing } = await import('../sandbox/compute.ts');
const { MAX_COMPUTE_STEPS, MAX_ONCE_WAITING } = wire;
globalThis.self ??= globalThis;
await import('../sandbox/kit/tsl.js');
const kit = globalThis.self.__mv_tsl;
const { instancedArray, Fn, instanceIndex, deltaTime, vec3, float, If, Loop, uniform, positionWorld, sin } = kit.exports;

/** The ids a step's handles cross with, as ../sandbox/inside/remote.js gives them. */
function ids() {
  const of = new Map();
  return { of, ctx: { tex: () => 1, uni: (h) => 100 + (of.has(h) ? of.get(h) : (of.set(h, of.size), of.size - 1)), buf: (h) => (of.has(h) ? of.get(h) : (of.set(h, of.size + 1), of.size)) } };
}

/** The real gate before one visitor's sandbox: `make(items)` and what it handed on and reported. `with` is what the gate is given of ./ops.ts. */
function gate(limits = {}, { with: given = ops, now = () => 0 } = {}) {
  const port = { onmessage: null, postMessage() {}, close() {} };
  const batches = [], ended = [];
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, given, now);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role: 'visitor', main: 'main.js', files: [], size: [32, 32, 32], limits: { ...wire.LIMITS, ...limits }, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  const send = (items) => port.onmessage({ data: { t: 'make', items }, ports: [] });
  const take = () => {
    tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const out = batches.splice(0);
    return { items: out.flatMap((b) => b.items), reports: out.flatMap((b) => b.reports.map((r) => r.message)) };
  };
  /**
   * `send` posts a make. The first after `take` (or the start) is handed on at once, as the page asked for it; those after it
   * wait, as the frames of a program do before a picture, until `take`, which is the page's next frame.
   */
  return { ended, send, take, make: (items) => (send(items), take()) };
}
const buf = (id, type, count) => ({ k: 'buf', id, type, count, value: new Float32Array(count * wire.UNI_SIZE[type]) });

test('the kit records statements as expressions: variables, If and parts of an element', () => {
  const pos = instancedArray(64, 'vec3'), vel = instancedArray(64, 'vec3');
  const g = uniform(9.8);
  const step = Fn(() => {
    const p = pos.element(instanceIndex), v = vel.element(instanceIndex);
    v.y.subAssign(g.mul(deltaTime));
    p.addAssign(v.mul(deltaTime));
    If(p.y.lessThan(0), () => { p.y.assign(0); v.y.assign(v.y.negate()); }).Else(() => { v.x.mulAssign(0.99); });
    const sum = float(0).toVar();
    Loop(4, ({ i }) => { sum.addAssign(pos.element(i).x); });
    v.z.assign(sum);
  })().compute(64);
  assert.ok(kit.isStep(step));
  const { of, ctx } = ids();
  const wrote = kit.step(step, ctx);
  assert.equal(wrote.count, 64);
  // Written in the order first written: vel, then pos. Each is one table whose last entry is the value.
  assert.deepEqual(wrote.writes.map((w) => w.buf), [of.get(vel), of.get(pos)]);
  for (const w of wrote.writes) assert.equal(ops.checkTable(w.table, wire.LIMITS, () => true, 'compute'), null);
  // The position's last assignment was under an If; the velocity's was of one part.
  assert.deepEqual(wrote.writes.map((w) => w.table.at(-1).o), ['vec3', 'select']);
  // The position moved by the velocity as it was after the gravity: the read of vel in pos's table is under the sub.
  const posTable = wrote.writes[1].table;
  assert.ok(posTable.some((e) => e.o === 'deltaTime'));
  assert.equal(kit.steps(step).length, 2);
  // Four unrolled reads of other elements.
  assert.equal(wrote.writes[0].table.filter((e) => e.o === 'buffer' && wrote.writes[0].table[e.a[0]].o === 'const').length, 4);
});

test('the kit refuses what is not a step, by name', () => {
  const pos = instancedArray(8, 'vec3');
  const refused = [
    [() => Fn(() => { pos.element(3).assign(vec3(1)); })(), 'own instanceIndex'],
    [() => pos.element(instanceIndex).assign(1), 'inside of an Fn'],
    [() => Fn(() => { pos.element(instanceIndex).assign(vec3(1)); })().compute(9), 'more often'],
    [() => Fn(() => { Loop(instanceIndex, () => {}); })(), 'WGSL'],
    [() => Fn(() => { pos.element(instanceIndex).assign(vec3(1)); return 1; })(), 'returns nothing'],
    [() => Fn(() => {})(), 'wrote no buffer'],
    [() => sin(pos), '.element(i)'],
    [() => instancedArray([1, 2], 'vec3'), '3 numbers for each'],
    [() => Fn(() => { pos.element(instanceIndex).w.assign(1); })(), 'parts'],
    [() => If(true, () => {}), 'inside of an Fn'],
  ];
  for (const [f, said] of refused) assert.throws(f, (e) => e.message.includes(said), said);
  // Outside an Fn a variable is the value itself, so code written for three still reads.
  const two = float(2);
  assert.equal(two.toVar(), two);
});

test('the gate hands on buffers and steps that keep to the rules', () => {
  const one = gate();
  const pos = instancedArray(100, 'vec4');
  const step = Fn(() => { const p = pos.element(instanceIndex); p.assign(p.add(vec3(0, 1, 0).mul(deltaTime).xyzz)); })().compute(100);
  const { ctx } = ids();
  const wrote = kit.step(step, ctx);
  const seen = one.make([buf(1, 'vec4', 100), { k: 'compute', steps: [wrote], once: [wrote] }]);
  assert.deepEqual(seen.reports, []);
  assert.deepEqual(seen.items.map((i) => i.k), ['buf', 'compute']);
  assert.equal(seen.items[1].steps.length, 1);
  assert.equal(seen.items[1].once.length, 1);
  // A material may read the buffer, as a surface.
  const mat = { k: 'mat', id: 1, name: 'm', type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: { colorNode: [{ o: 'instanceIndex' }, { o: 'buffer', a: [0], r: 1 }, { o: 'swizzle', a: [1], s: 'xyz' }] } };
  assert.deepEqual(one.make([mat]).reports, []);
  // Dropping the buffer takes the material and the steps with it.
  const dropped = one.make([{ k: 'drop', what: 'buf', ids: [1] }]);
  assert.deepEqual(dropped.items.filter((i) => i.k === 'drop').map((i) => i.what).sort(), ['buf', 'mat']);
  assert.deepEqual(dropped.items.find((i) => i.k === 'compute'), { k: 'compute', steps: [], once: [] });
  assert.equal(one.ended.length, 0);
});

test('the gate refuses steps that race, overrun or draw, and buffers over the limits', () => {
  const at = (o, more = {}) => ({ o, ...more });
  const own = [at('instanceIndex'), at('buffer', { a: [0], r: 1 })];
  const other = [at('const', { v: [3] }), at('buffer', { a: [0], r: 1 })];
  const write = (table, b = 1) => ({ buf: b, table });
  const cases = [
    [{ count: 10, writes: [write(other)] }, 'another element than its own'],
    [{ count: 10, writes: [write(own), write(other, 2)] }, 'another element than its own'],
    [{ count: 101, writes: [write(own)] }, 'holds 100'],
    [{ count: 10, writes: [write(own, 3)] }, 'not there'],
    [{ count: 10, writes: [write(own), write(own)] }, 'twice'],
    [{ count: 10, writes: [write([at('positionWorld')])] }, 'no pixel'],
    [{ count: 10, writes: [write([at('uv', { v: [0] })])] }, 'no pixel'],
    [{ count: 10, writes: [write([at('cameraPosition')])] }, 'no pixel'],
    [{ count: 10, writes: [write([at('mirror', { v: [0, 1] })])] }, 'surface'],
    [{ count: 10, writes: [] }, 'from 1 to'],
  ];
  for (const [step, said] of cases) {
    const one = gate();
    const seen = one.make([buf(1, 'vec4', 100), buf(2, 'float', 100), { k: 'compute', steps: [step], once: [] }]);
    assert.ok(seen.reports.some((r) => r.includes(said)), `${said}: ${seen.reports}`);
    assert.deepEqual(seen.items.find((i) => i.k === 'compute'), { k: 'compute', steps: [], once: [] });
    assert.equal(one.ended.length, 0);
  }
  // Reading another element of a buffer the step does not write is what neighbours are for.
  const fine = gate().make([buf(1, 'vec4', 100), buf(2, 'vec4', 100), { k: 'compute', steps: [{ count: 100, writes: [write(other, 2)] }], once: [] }]);
  assert.deepEqual(fine.reports, []);
  // The work of one picture: each list costs 100 x (2 + 1), and both may run in one.
  const dear = gate({ computeWork: 500 }).make([buf(1, 'vec4', 100), { k: 'compute', steps: [{ count: 100, writes: [write(own)] }], once: [{ count: 100, writes: [write(own)] }] }]);
  assert.ok(dear.reports.some((r) => r.includes('over the limit of 500')), String(dear.reports));
  // Buffers: their count, their number, and a second sending of another shape.
  const big = gate().make([buf(1, 'float', wire.MAX_BUFFER_COUNT + 1)]);
  assert.ok(big.reports.some((r) => r.includes('a buffer may hold')));
  const many = gate({ buffers: 2 }).make([buf(1, 'float', 4), buf(2, 'float', 4), buf(3, 'float', 4)]);
  assert.ok(many.reports.some((r) => r.includes('limit of 2')));
  const reshaped = gate();
  reshaped.make([buf(1, 'float', 4)]);
  assert.ok(reshaped.make([buf(1, 'vec2', 4)]).reports.some((r) => r.includes('another type or count')));
  // Malformed shapes end the sandbox, as every item's do.
  const bent = gate();
  bent.make([{ k: 'compute', steps: 'all', once: [] }]);
  assert.equal(bent.ended[0]?.why, 'protocol');
});

// ---- steps to run once that wait ----

/** A step that writes its own element of buffer 1: count x (2 + 1) of a picture's work. */
const ownTable = [{ o: 'instanceIndex' }, { o: 'buffer', a: [0], r: 1 }];
const step = (count) => ({ count, writes: [{ buf: 1, table: ownTable }] });
/** The compute items a batch holds, by the counts of their steps (null: the steps there are go on), and how many steps each call gave. */
const computes = (seen) => seen.items.filter((i) => i.k === 'compute').map((i) => ({ steps: i.steps && i.steps.map((s) => s.count), once: i.once.map((s) => s.count), calls: i.calls }));
/** How many steps a report says were let go. */
const said = (text) => Number(/(\d+) (?:compute )?steps? to run once/.exec(text)?.[1] ?? 0);

test('the gate joins calls of world.compute that wait as far as one picture holds them, and says what each call gave', () => {
  // Frames of a program before the page takes a batch (the buffers go at once): joined while they fit, in the order they came.
  const one = gate({ computeWork: 500 });
  one.send([buf(1, 'vec4', 1000)]);
  one.send([{ k: 'compute', steps: [], once: [step(100)] }]);
  one.send([{ k: 'compute', steps: null, once: [step(30), step(30)] }]);
  one.send([{ k: 'compute', steps: [step(5)], once: [step(50)] }]);
  const joined = one.take();
  assert.deepEqual(joined.reports, []);
  assert.deepEqual(computes(joined), [{ steps: [], once: [100, 30, 30], calls: [1, 2] }, { steps: [5], once: [50], calls: [1] }]);
  // Each step is handed on with what it costs of a picture's work.
  assert.deepEqual(joined.items.filter((i) => i.k === 'compute').map((i) => [...i.once, ...i.steps].map((s) => s.work)), [[300, 90, 90], [150, 15]]);

  // A change of the steps of every picture alone, after once steps it would be too dear with, keeps them apart too.
  one.send([{ k: 'compute', steps: null, once: [step(150)] }]);
  one.send([{ k: 'compute', steps: [step(40)], once: [] }]);
  assert.deepEqual(computes(one.take()), [{ steps: null, once: [150], calls: [1] }, { steps: [40], once: [], calls: [] }]);
  // A call that keeps the steps there are takes the place of a change with nothing to run once, and its steps run after the call.
  one.send([{ k: 'compute', steps: [step(20)], once: [] }]);
  one.send([{ k: 'compute', steps: null, once: [step(60)] }]);
  assert.deepEqual(computes(one.take()), [{ steps: [20], once: [60], calls: [1] }]);
  // Calls that keep the steps are held to a picture with the steps there are: (100 + 60 + 20) x 3 > 500.
  one.send([{ k: 'compute', steps: null, once: [step(100)] }]);
  one.send([{ k: 'compute', steps: null, once: [step(60)] }]);
  assert.deepEqual(computes(one.take()), [{ steps: null, once: [100], calls: [1] }, { steps: null, once: [60], calls: [1] }]);

  // Several calls of world.compute in one frame come as one item each, the last with the frame's new steps (../sandbox/inside/remote.js).
  const calls = gate({ computeWork: 500 }).make([buf(1, 'vec4', 1000), ...[100, 99, 98].map((n, k) => ({ k: 'compute', steps: k === 2 ? [step(10)] : null, once: [step(n)] }))]);
  assert.deepEqual(calls.reports, []);
  assert.deepEqual(computes(calls), [{ steps: null, once: [100], calls: [1] }, { steps: null, once: [99], calls: [1] }, { steps: [10], once: [98], calls: [1] }]);

  // No more than MAX_COMPUTE_STEPS steps to run once are joined into one item.
  const cheap = gate();
  cheap.send([buf(1, 'vec4', 1000)]);
  for (let k = 0; k <= MAX_COMPUTE_STEPS; k += 1) cheap.send([{ k: 'compute', steps: null, once: [step(k + 1)] }]);
  assert.deepEqual(computes(cheap.take()).map((c) => c.calls), [Array(MAX_COMPUTE_STEPS).fill(1), [1]]);

  // A step to run once that alone is over the work of a picture is still refused; steps of every picture that keep to the rules are not.
  const dear = gate({ computeWork: 200 }).make([buf(1, 'vec4', 1000), { k: 'compute', steps: [step(10)], once: [step(100)] }, { k: 'compute', steps: null, once: [step(100)] }]);
  assert.equal(dear.reports.filter((r) => r.includes('to run once are refused') && r.includes('over the limit of 200')).length, 2, String(dear.reports));
  assert.deepEqual(computes(dear), [{ steps: [10], once: [], calls: [] }]);

  // Dropping a buffer takes the waiting calls that use it out of every item, and says so; an older item left with nothing to run once goes.
  const two = gate({ computeWork: 500 });
  two.send([buf(1, 'vec4', 1000), buf(2, 'vec4', 1000)]);
  const other = { count: 100, writes: [{ buf: 2, table: [{ o: 'instanceIndex' }, { o: 'buffer', a: [0], r: 2 }] }] };
  two.send([{ k: 'compute', steps: [], once: [other] }]);
  two.send([{ k: 'compute', steps: [], once: [step(20), other] }]);
  two.send([{ k: 'compute', steps: [step(5)], once: [step(10), step(10)] }]);
  two.send([{ k: 'drop', what: 'buf', ids: [2] }]);
  const after = two.take();
  assert.deepEqual(after.reports, ['3 compute steps to run once were let go: buffer 2, which they use, was dropped before the page took them']);
  assert.deepEqual(computes(after), [{ steps: [5], once: [10, 10], calls: [2] }]);
  for (const g of [one, cheap, two]) assert.equal(g.ended.length, 0);
});

test('past MAX_ONCE_WAITING steps to run once that wait for the page the gate lets the oldest go, and says so at most once a second', () => {
  let clock = 0;
  const many = gate({ computeWork: 3000 }, { now: () => clock });
  many.send([buf(1, 'vec4', 1000)]);
  // Each costs about the whole of a picture, so none is joined to another. The oldest has steps of its own, which go on in the next.
  many.send([{ k: 'compute', steps: [step(1)], once: [step(999)] }]);
  for (let k = 1; k <= MAX_ONCE_WAITING; k += 1) many.send([{ k: 'compute', steps: null, once: [step(990 - k)] }]);
  const crowded = many.take();
  assert.deepEqual(crowded.reports, [`1 compute step to run once was let go: the oldest first, as more than ${MAX_ONCE_WAITING} waited for the page`]);
  const left = computes(crowded);
  assert.equal(left.length, MAX_ONCE_WAITING);
  assert.deepEqual([left[0], left.at(-1).once[0]], [{ steps: [1], once: [989], calls: [1] }, 990 - MAX_ONCE_WAITING]);
  // Said again once a second has gone, with how often it was not said.
  for (let k = 0; k <= MAX_ONCE_WAITING; k += 1) many.send([{ k: 'compute', steps: null, once: [step(900 - k)] }]);
  assert.equal(many.take().reports.length, 0);
  clock = 1500;
  for (let k = 0; k <= MAX_ONCE_WAITING; k += 1) many.send([{ k: 'compute', steps: null, once: [step(900 - k)] }]);
  assert.deepEqual(many.take().reports, [`1 compute step to run once was let go: the oldest first, as more than ${MAX_ONCE_WAITING} waited for the page (and 1 more since the last report)`]);
  assert.equal(many.ended.length, 0);
});

test('the gate checks the steps of every picture of a frame once, as only its last call carries them', () => {
  let checks = 0;
  const counting = { ...ops, checkTable: (...args) => ((checks += 1), ops.checkTable(...args)) };
  const g = gate({}, { with: counting });
  g.make([buf(1, 'vec4', 1000)]);
  const steps = Array.from({ length: MAX_COMPUTE_STEPS }, (_, k) => step(k + 1));
  checks = 0;
  const seen = g.make(Array.from({ length: MAX_ONCE_WAITING }, (_, k) => ({ k: 'compute', steps: k === MAX_ONCE_WAITING - 1 ? steps : null, once: [step(1)] })));
  assert.equal(checks, MAX_COMPUTE_STEPS + MAX_ONCE_WAITING);
  assert.deepEqual(computes(seen).map((c) => [c.steps?.length ?? null, c.once.length]), [[null, 16], [null, 16], [null, 16], [MAX_COMPUTE_STEPS, 16]]);
  assert.equal(g.ended.length, 0);
});

/** A step that copies buffer 1 into buffer 2, `count` of them: it reads 1. */
const copy = (count) => ({ count, writes: [{ buf: 2, table: ownTable }] });
/** New contents of buffer `id`, told apart by their first number. */
const contents = (id, n) => ({ ...buf(id, 'vec4', 1000), value: new Float32Array(4000).fill(n) });
/** A batch's buffers and calls in the order they came, as `buf1:2` (buffer 1 with 2) and `once(16)`; buffer 3 with -1 is left out. */
const order = (seen) => seen.items.filter((i) => (i.k === 'buf' && !(i.id === 3 && i.value[0] === -1)) || (i.k === 'compute' && i.once.length > 0)).map((i) => (i.k === 'buf' ? `buf${i.id}:${i.value[0]}` : `once(${i.once.map((s) => s.count)})`));

test('the gate keeps a buffer\'s contents before the calls that use them, and contents a later frame gives take the place of those that wait', () => {
  /** The gate with buffers 1 to 3 taken, whose next make is handed on at once: the makes after it wait for `take`, as frames of a program do. */
  const made = () => {
    const g = gate();
    g.make([contents(1, 1), contents(2, 0), contents(3, 0)]);
    g.send([contents(3, -1)]);
    return { ...g, take: () => { const seen = g.take(); g.send([contents(3, -1)]); return seen; } };
  };
  // Contents that wait and a call that reads them, then new contents in a later frame before the page takes the batch: the new
  // ones take the place of the old, before the call, which reads them. Nothing more waits than the buffer's one copy.
  const one = made();
  one.send([contents(1, 5), { k: 'compute', steps: null, once: [copy(16)] }]);
  one.send([contents(1, 2)]);
  assert.deepEqual(order(one.take()), ['buf1:2', 'once(16)']);
  // With no call between, the newer contents take the place of the older.
  one.send([contents(1, 5)]);
  one.send([contents(1, 6), { k: 'compute', steps: null, once: [copy(16)] }]);
  assert.deepEqual(order(one.take()), ['buf1:6', 'once(16)']);
  // A call is not joined to an earlier one when contents of a buffer the earlier uses came between.
  const two = made();
  two.send([{ k: 'compute', steps: null, once: [copy(16)] }]);
  two.send([contents(1, 2), { k: 'compute', steps: null, once: [copy(15)] }]);
  assert.deepEqual(order(two.take()), ['once(16)', 'buf1:2', 'once(15)']);
  // Contents of another buffer do not keep them apart.
  two.send([{ k: 'compute', steps: null, once: [copy(16)] }]);
  two.send([contents(3, 2), { k: 'compute', steps: null, once: [copy(15)] }]);
  assert.deepEqual(order(two.take()), ['buf3:2', 'once(16,15)']);
  // Something waiting replaced (here the steps of every picture, twice) puts the batch in order of need: contents and calls keep theirs.
  const three = made();
  three.send([{ k: 'compute', steps: null, once: [copy(16)] }]);
  three.send([contents(1, 2), { k: 'compute', steps: [step(4)], once: [] }]);
  three.send([{ k: 'compute', steps: [step(5)], once: [] }]);
  const sorted = three.take();
  assert.deepEqual(order(sorted), ['once(16)', 'buf1:2']);
  assert.deepEqual(computes(sorted).at(-1), { steps: [5], once: [], calls: [] });
  // A dropped buffer takes its contents that wait, and the calls that use it.
  const four = made();
  four.send([contents(1, 5), { k: 'compute', steps: null, once: [step(16)] }, contents(1, 6)]);
  four.send([{ k: 'drop', what: 'buf', ids: [1] }]);
  const dropped = four.take();
  assert.deepEqual(order(dropped), []);
  assert.deepEqual(dropped.reports, ['1 compute step to run once was let go: buffer 1, which they use, was dropped before the page took them']);
  for (const g of [one, two, three, four]) assert.equal(g.ended.length, 0);
});

test('while the page takes no batch, a buffer\'s contents wait once, the newest, before the newest calls', () => {
  const g = gate();
  g.make([contents(1, 0), contents(2, 0)]);
  g.send([contents(3, -1)]);
  // A program that writes buffer 1 and calls a copy of it, 3000 frames over, with every 100th frame's contents not read.
  const frames = [];
  for (let n = 1; n <= 3000; n += 1) frames.push(contents(1, n), ...(n % 100 === 0 ? [] : [{ k: 'compute', steps: null, once: [copy(n % 16 + 1)] }]));
  for (let from = 0; from < frames.length; from += 1000) g.send(frames.slice(from, from + 1000));
  const seen = g.take();
  const got = order(seen);
  // The buffer waits once, with the last frame's contents, where it first waited: before every call, which all read those.
  assert.deepEqual(got.filter((x) => x.startsWith('buf')), ['buf1:3000']);
  assert.equal(got[0], 'buf1:3000');
  // Of the calls the newest wait, joined as far as one picture holds them, and the oldest beyond MAX_ONCE_WAITING went a joined item at a time.
  const calls = got.slice(1).map((x) => x.slice(5, -1).split(',').map(Number));
  assert.ok(calls.length <= MAX_ONCE_WAITING / MAX_COMPUTE_STEPS + 1, `${calls.length}`);
  const steps = calls.flat();
  assert.ok(steps.length > MAX_ONCE_WAITING - MAX_COMPUTE_STEPS && steps.length <= MAX_ONCE_WAITING, `${steps.length}`);
  // In order, to the last frame's call (frame 2999 copies 2999 % 16 + 1).
  const newest = [];
  for (let n = 2999; newest.length < steps.length; n -= 1) if (n % 100 !== 0) newest.unshift(n % 16 + 1);
  assert.deepEqual(steps, newest);
  assert.ok(seen.reports.length > 0 && seen.reports.every((r) => /let go: the oldest first/.test(r)), seen.reports.join(' | '));
  assert.equal(g.ended.length, 0);
});

/** remote.js of a sandbox, with `mv` and what it sends and logs; `clock` is its clock. */
async function sandbox(clock = { now: 0 }) {
  const THREE = await import('three');
  new Function(readFileSync(new URL('../sandbox/inside/remote.js', import.meta.url), 'utf8'))();
  const sent = [], logs = [];
  const mv = { world: {}, computeOnce: [], items: [], transfer: [], envVersion: 0, hold: null };
  const remote = globalThis.self.__mv_remote(THREE, kit, wire, { limits: wire.LIMITS, size: [32, 32, 32], send: (m) => sent.push(m), log: (level, text) => logs.push([level, text]), mv, scene: new THREE.Scene(), now: () => clock.now });
  return { THREE, remote, mv, sent, logs, made: () => sent.splice(0).filter((m) => m.t === 'make').flatMap((m) => m.items) };
}

test('the sandbox sends the steps of each call of world.compute as an item of its own, and a new list with the last', async () => {
  const { remote, mv, made } = await sandbox();
  const a = instancedArray(10, 'float');
  const s1 = Fn(() => { a.element(instanceIndex).assign(1); })().compute(10);
  const s2 = Fn(() => { a.element(instanceIndex).assign(2); })().compute(5);
  const shape = (items) => items.filter((i) => i.k === 'compute').map((i) => [i.steps && i.steps.map((s) => s.count), i.once.map((s) => s.count)]);
  mv.world.compute = [s1];
  mv.computeOnce.push([s1, s2], [s2]);
  remote.sync(0);
  assert.deepEqual(shape(made()), [[null, [10, 5]], [[10], [5]]]);
  // Nothing new: nothing sent. Calls alone keep the steps there are. A new list alone: one item with nothing to run once.
  remote.sync(0);
  assert.equal(made().length, 0);
  mv.computeOnce.push([s1], [s2]);
  remote.sync(0);
  assert.deepEqual(shape(made()), [[null, [10]], [null, [5]]]);
  mv.world.compute = [s2];
  remote.sync(0);
  assert.deepEqual(shape(made()), [[[5], []]]);
  // New contents of a buffer go before the frame's calls.
  a.value.array.fill(3);
  a.value.needsUpdate = true;
  mv.computeOnce.push([s1]);
  remote.sync(0);
  assert.deepEqual(made().map((i) => i.k), ['buf', 'compute']);
});

test('the sandbox keeps a buffer that only a call of world.compute uses for HOLD_FRAMES frames after the call', async () => {
  const { remote, mv, made } = await sandbox();
  const pos = instancedArray(16, 'float');
  const start = instancedArray(new Float32Array(16).fill(5), 'float');
  mv.world.compute = [Fn(() => { pos.element(instanceIndex).addAssign(1); })().compute(16)];
  remote.sync(1);
  made();
  mv.computeOnce.push([Fn(() => { pos.element(instanceIndex).assign(start.element(instanceIndex)); })().compute(16)]);
  remote.sync(2);
  const sent = made();
  const id = sent.find((i) => i.k === 'buf').id;
  const dropped = (items) => items.some((i) => i.k === 'drop' && i.what === 'buf' && i.ids.includes(id));
  // Frames that answer no tick do not count.
  for (let k = 0; k < 400; k += 1) remote.sync(0);
  for (let n = 3; n < 2 + 300; n += 1) {
    remote.sync(n);
    assert.ok(!dropped(made()), `dropped at frame ${n}`);
  }
  remote.sync(302);
  assert.ok(dropped(made()));
});

test('a program that calls world.compute in a loop is told the oldest calls went, at most once a second, and is not ended for a flood of items', async () => {
  const clock = { now: 0 };
  const { remote, mv, logs, made } = await sandbox(clock);
  const a = instancedArray(10, 'float');
  const steps = [1, 2, 3].map((n) => Fn(() => { a.element(instanceIndex).assign(n); })().compute(10));
  const once = (items) => items.filter((i) => i.k === 'compute').map((i) => i.once.length);

  // 20,000 calls in one frame: the newest MAX_ONCE_WAITING go, the rest are said to have gone, and the gate ends nothing.
  for (let k = 0; k < 20_000; k += 1) mv.computeOnce.push([steps[k % 3]]);
  remote.sync(0);
  const flood = made();
  assert.deepEqual(once(flood), Array(MAX_ONCE_WAITING).fill(1));
  assert.deepEqual(logs.splice(0).map(([level, text]) => [level, text.includes(`${20_000 - MAX_ONCE_WAITING} compute steps to run once`)]), [[2, true]]);
  const g = gate();
  const taken = g.make(flood);
  assert.equal(g.ended.length, 0);
  assert.equal(taken.items.filter((i) => i.k === 'compute').reduce((n, i) => n + i.once.length, 0), MAX_ONCE_WAITING);

  // Calls go whole: the newest that fit, then none older than one that does not. The newest alone goes however long it is, for the gate to refuse.
  // What goes within a second of the last time it was said is said with the next.
  mv.computeOnce.push([steps[0]], Array(MAX_ONCE_WAITING - 1).fill(steps[1]), [steps[2], steps[2]]);
  remote.sync(0);
  assert.deepEqual(once(made()), [2]);
  assert.equal(logs.length, 0);
  clock.now = 1000;
  mv.computeOnce.push([steps[0]], Array(MAX_ONCE_WAITING + 1).fill(steps[1]));
  remote.sync(0);
  assert.deepEqual(once(made()), [MAX_ONCE_WAITING + 1]);
  assert.deepEqual(logs.splice(0).map(([, text]) => text.includes(`${MAX_ONCE_WAITING + 1} compute steps to run once, of 3 calls`)), [true]);
  // At most what may wait, nothing is said.
  clock.now = 3000;
  mv.computeOnce.push(Array(MAX_ONCE_WAITING - 1).fill(steps[0]), [steps[1]]);
  remote.sync(0);
  assert.deepEqual(once(made()), [MAX_ONCE_WAITING - 1, 1]);
  assert.deepEqual(logs, []);
});

test('the sandbox worker is handed every table of the wire that remote.js reads', () => {
  const assembled = readFileSync(new URL('../sandbox/inside/assemble.ts', import.meta.url), 'utf8');
  const from = assembled.indexOf('const WIRE = {');
  const handed = new Set([...assembled.slice(from, assembled.indexOf('};', from)).matchAll(/\b([A-Z][A-Z0-9_]+)\b/g)].map((m) => m[1]));
  for (const name of Object.keys(wire.APP_TABLES)) handed.add(name);
  const remote = readFileSync(new URL('../sandbox/inside/remote.js', import.meta.url), 'utf8');
  const read = new Set([...remote.matchAll(/\bWIRE\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]));
  for (const m of remote.matchAll(/const \{([^}]*)\} = WIRE\b/g)) for (const name of m[1].split(',')) read.add(name.trim());
  assert.ok(read.has('MAX_ONCE_WAITING'));
  assert.deepEqual([...read].filter((name) => !handed.has(name)), []);
});

/**
 * The page's compute lists (../sandbox/compute.ts) before a renderer that compiles and runs nothing. A
 * compile that is the `n`th ends `compileIn(n)` frames after the one it began in, and `pictures` holds,
 * for each frame, the counts of the steps it ran, in order, and `w<id>` where buffer `id` was given new
 * contents. `frame(items, inside)` is one frame of the page: the compiles that are done end, the items
 * come (`buf`, its drop and `compute`, as ../sandbox/mirror.ts takes them), and the lists are prepared,
 * and run if somebody is inside. Steps that write nothing are told apart by their counts.
 */
async function page({ compileIn = () => 1, computeWork, now = () => 0 } = {}) {
  const { buildBuffer } = await import('../sandbox/compute.ts');
  const reports = [], pictures = [], pending = [], bufs = new Map();
  let compiles = 0, at = 0;
  const alive = { buf: (id) => bufs.get(id)?.handle, uni: () => undefined, tex: () => undefined, deltaTime: () => kit.exports.float(0) };
  const lists = createComputing(alive, (kind, about, message) => reports.push(message), { computeWork, now });
  const renderer = {
    compileComputeAsync() {
      compiles += 1;
      const due = at + compileIn(compiles);
      return new Promise((resolve) => pending.push({ due, resolve }));
    },
    compute(nodes) { pictures.at(-1).push(...nodes.map((n) => n.count)); },
  };
  return {
    lists, reports, pictures,
    get compiles() { return compiles; },
    /** `inside` false: nobody is inside, and nothing runs; 'never': nothing is prepared either, as on a page of WebGL 2. */
    async frame(items = [], inside = true) {
      for (const p of pending.splice(0)) if (p.due <= at) p.resolve(); else pending.push(p);
      await new Promise((resolve) => setTimeout(resolve, 0));
      pictures.push([]);
      for (const item of items) {
        if (item.k === 'compute') lists.set(item);
        else if (item.k === 'buf' && bufs.has(item.id)) lists.write(item.id, bufs.get(item.id), item.value);
        else if (item.k === 'buf') {
          const made = buildBuffer(item);
          bufs.set(item.id, { ...made, write: (value) => { pictures.at(-1).push(`w${item.id}`); made.write(value); } });
        } else if (item.k === 'drop' && item.what === 'buf') {
          for (const id of item.ids) { lists.forgetBuffer(id); bufs.get(id)?.dispose(); bufs.delete(id); }
        }
      }
      if (inside !== 'never') lists.prepare(renderer);
      if (inside === true) lists.run(renderer);
      at += 1;
    },
  };
}
/** A step of the page that writes nothing: `count` tells it apart, and `work` is what it costs. */
const bare = (count, work = 0) => ({ count, writes: [], work });

test('the page catches up with calls that waited, a picture at a time, in order', async () => {
  const EVERY = 7;
  const call = (n) => ({ k: 'compute', steps: n === 0 ? [bare(EVERY)] : null, once: [bare(1000 + n)] });
  /** The calls each picture ran, and how many pictures late each was. */
  const late = (pictures, from) => pictures.slice(from).flatMap((ran, k) => ran.filter((n) => n >= 1000).map((n) => from + k - (n - 1000)));

  // The first compile takes five pictures: what waited then runs in one, and every call after it a picture late, as compiles are.
  const slow = await page({ compileIn: (n) => (n === 1 ? 5 : 1) });
  for (let n = 0; n < 30; n += 1) await slow.frame([call(n)]);
  assert.deepEqual(slow.pictures.slice(0, 5), [[], [], [], [], []]);
  assert.deepEqual(slow.pictures[5], [1000, 1001, 1002, 1003, 1004, EVERY]);
  assert.deepEqual(late(slow.pictures, 6), Array(24).fill(1));
  assert.deepEqual(slow.reports, []);

  // 300 frames with nobody inside: the oldest beyond what may wait go, said once; then a picture's worth at a time until it caught up.
  const away = await page();
  for (let n = 0; n < 300; n += 1) await away.frame([call(n)], false);
  for (let n = 300; n < 330; n += 1) await away.frame([call(n)]);
  const ran = away.pictures.flat().filter((n) => n >= 1000);
  assert.deepEqual(ran, [...ran].sort((x, y) => x - y));
  assert.ok(away.pictures.slice(300).every((p) => p.filter((n) => n >= 1000).length <= MAX_COMPUTE_STEPS && p.at(-1) === EVERY));
  assert.deepEqual(late(away.pictures, 320), Array(10).fill(1));
  assert.equal(away.reports.length, 1);
  assert.match(away.reports[0], /let go, the oldest calls first/);
  // What waited for the inside was the newest: the oldest that ran was the oldest that could wait as the first picture's call came.
  assert.equal(ran[0], 1000 + 301 - (MAX_ONCE_WAITING + MAX_COMPUTE_STEPS));
});

test('the page puts in one picture what holds together, and never splits a call', async () => {
  // Two lists, each within a picture's work of 100 with its own steps (the gate's rule); together they are not.
  const one = await page({ computeWork: 100 });
  await one.frame([
    { k: 'compute', steps: [bare(100, 10)], once: [1, 2, 3, 4].map((n) => bare(n, 20)), calls: [2, 2] },
    { k: 'compute', steps: [bare(200, 10)], once: [bare(5, 5), bare(6, 5), bare(7, 5)], calls: [1, 2] },
  ]);
  await one.frame();
  await one.frame();
  await one.frame();
  // The first list whole (80 + 10), then of the second the call that holds before the first's steps (+ 5); its other call and its steps after.
  assert.deepEqual(one.pictures, [[], [1, 2, 3, 4, 5, 100], [6, 7, 200], [200]]);

  // At most MAX_COMPUTE_STEPS steps to run once a picture: whole calls of the next list fill the rest.
  const two = await page();
  const ten = (from, steps) => ({ k: 'compute', steps: [bare(steps)], once: Array.from({ length: 10 }, (_, k) => bare(from + k)), calls: Array(10).fill(1) });
  await two.frame([ten(1, 100), ten(11, 200)]);
  await two.frame();
  await two.frame();
  const counts = Array.from({ length: 20 }, (_, k) => k + 1);
  assert.deepEqual(two.pictures, [[], [...counts.slice(0, 16), 100], [...counts.slice(16), 200]]);
  assert.deepEqual([...one.reports, ...two.reports], []);
});

test('the page runs the steps of every picture and the newest compiled list while others are still being compiled', async () => {
  // A new list each frame, each compiled in three: from the third picture on the steps run, those of the newest compiled.
  const changing = await page({ compileIn: () => 3 });
  for (let n = 0; n < 20; n += 1) await changing.frame([{ k: 'compute', steps: [bare(100 + n)], once: [] }]);
  assert.deepEqual(changing.pictures.slice(3), Array.from({ length: 17 }, (_, k) => [100 + k]));

  // A flood of 64 calls a frame, as the gate hands them on (four lists of sixteen), each compiled in three: from the third
  // picture on sixteen run a picture, the oldest that are left, and the steps of every picture never stop. What was let go
  // is said at most once a second, and the last of it after the flood ends too.
  let clock = 0;
  const flood = await page({ compileIn: () => 3, now: () => clock });
  for (let n = 0; n < 20; n += 1) {
    const lists = [0, 1, 2, 3].map((k) => ({ k: 'compute', steps: n === 0 && k === 3 ? [bare(7)] : null, once: Array.from({ length: MAX_COMPUTE_STEPS }, (_, j) => bare(1000 + 64 * n + 16 * k + j)), calls: Array(MAX_COMPUTE_STEPS).fill(1) }));
    await flood.frame(lists);
  }
  assert.ok(flood.pictures.slice(4).every((p) => p.length === MAX_COMPUTE_STEPS + 1 && p.at(-1) === 7), JSON.stringify(flood.pictures.slice(3).map((p) => p.length)));
  const ran = flood.pictures.flat().filter((n) => n >= 1000);
  assert.deepEqual(ran, [...ran].sort((x, y) => x - y));
  assert.equal(flood.reports.length, 1);
  for (let n = 0; n < 30; n += 1) await flood.frame();
  clock = 1000;
  await flood.frame();
  assert.equal(flood.reports.length, 2);
  const told = flood.reports.reduce((sum, text) => sum + said(text), 0);
  assert.equal(flood.pictures.flat().filter((n) => n >= 1000).length + told, 20 * 64);
});

test('a page that never compiles keeps few lists and says nothing of what it lets go', async () => {
  // A new list of steps of every picture each frame, and a call with it every other frame: what waits stays short.
  for (const calls of [0, 1, 16]) {
    const never = await page();
    for (let n = 0; n < 2000; n += 1) await never.frame([{ k: 'compute', steps: [bare(100 + n)], once: n % 2 ? Array.from({ length: calls }, (_, k) => bare(k)) : [] }], 'never');
    assert.deepEqual(never.reports, [], `${calls}`);
    assert.equal(never.compiles, 0);
    // Once something prepares, what waited is compiled, a list at a time: few.
    await never.frame([], false);
    assert.ok(never.compiles <= 2 * 4 * (MAX_ONCE_WAITING + MAX_COMPUTE_STEPS) / Math.max(1, calls) + 2, `${calls}: ${never.compiles}`);
    if (calls === 0) assert.equal(never.compiles, 1);
    // And from then on what is let go is said.
    assert.equal(never.reports.length, calls === 0 ? 0 : 1, `${calls}: ${never.reports}`);
  }
});

/**
 * A program's frames through the real remote.js, gate and page (as e2e of a block, without a GPU).
 * `program(n, mv)` is the program's frame `n`, and `compileIn` how long the page's compiles take. Each
 * frame answers a tick, and the page takes a batch each frame.
 */
async function chain(program, { frames = 120, compileIn } = {}) {
  const { remote, mv, sent, logs } = await sandbox();
  const port = { onmessage: null, postMessage() {}, close() {} };
  const batches = [], ended = [];
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, ops, () => 0);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role: 'visitor', main: 'main.js', files: [], size: [32, 32, 32], limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  const shown = await page({ compileIn });
  const gateReports = [];
  for (let n = 0; n < frames; n += 1) {
    program(n, mv);
    remote.sync(n + 1);
    for (const m of sent.splice(0)) if (m.t === 'make') port.onmessage({ data: m, ports: [] });
    tell({ t: 'frame', n, entered: null, f: new Float32Array(wire.TICK.LENGTH) });
    const taken = batches.splice(0);
    for (const b of taken) gateReports.push(...b.reports.map((r) => r.message));
    await shown.frame(taken.flatMap((b) => b.items));
  }
  return { pictures: shown.pictures, reports: shown.reports, gateReports, logs, ended };
}

/** A program that sets `world.compute = [move]` (a step of 7) and calls `world.compute(reset)` (a step of 16) as `calls(frame)` says. */
function resetting(calls) {
  const a = instancedArray(16, 'float');
  const move = Fn(() => { a.element(instanceIndex).addAssign(1); })().compute(7);
  const reset = Fn(() => { a.element(instanceIndex).assign(0); })().compute(16);
  return (n, mv) => {
    if (n === 0) mv.world.compute = [move];
    for (let k = 0; k < calls(n); k += 1) mv.computeOnce.push([reset]);
  };
}

test('a block that calls world.compute many times a frame runs sixteen of them a picture and the steps of every picture each picture', async () => {
  for (const calls of [1, 16, 17, 49, 64]) {
    const seen = await chain(resetting(() => calls));
    const once = seen.pictures.map((p) => p.filter((n) => n === 16).length);
    assert.deepEqual(seen.pictures[0], [], `${calls}`);
    // The steps of every picture, set in the first frame, start after its calls (sixteen a picture, or fewer where the oldest
    // were let go), and from then on run each picture.
    const from = seen.pictures.findIndex((p) => p.includes(7));
    assert.ok(from >= 1 && from <= Math.ceil(calls / MAX_COMPUTE_STEPS), `${calls}: ${from}`);
    assert.ok(seen.pictures.slice(from).every((p) => p.at(-1) === 7 && p.filter((n) => n === 7).length === 1), `${calls}: ${JSON.stringify(seen.pictures.slice(0, 5))}`);
    assert.deepEqual(once.slice(1), Array(119).fill(Math.min(calls, MAX_COMPUTE_STEPS)), `${calls}`);
    // Only what the page cannot catch up with is let go, once more than may wait waited, and that is said once (the clock stands still here).
    assert.equal(seen.reports.length, calls > MAX_COMPUTE_STEPS ? 1 : 0, `${calls}: ${seen.reports}`);
    assert.deepEqual([seen.logs.length, seen.ended.length, seen.gateReports.length], [0, 0, 0], `${calls}`);
  }
  // Forty calls in each of two frames: caught up with at sixteen a picture, and nothing let go.
  const burst = await chain(resetting((n) => (n < 2 ? 40 : 0)), { frames: 8 });
  assert.deepEqual(burst.pictures.map((p) => p.filter((n) => n === 16).length), [0, 16, 16, 16, 16, 16, 0, 0]);
  assert.deepEqual(burst.reports, []);
  // Filled once, then the steps of every picture: the fill runs before them, in the first picture.
  const fountain = await chain(resetting((n) => (n === 0 ? 1 : 0)), { frames: 4 });
  assert.deepEqual(fountain.pictures, [[], [16, 7], [7], [7]]);
});

test('a frame\'s new steps of every picture start after its last call of world.compute', async () => {
  const a = instancedArray(8192, 'float');
  const step = (n) => Fn(() => { a.element(instanceIndex).addAssign(1); })().compute(n);
  const A = step(100), B = step(200);
  const seen = await chain((n, mv) => {
    if (n === 0) mv.world.compute = [A];
    if (n === 3) { mv.world.compute = [B]; for (let c = 0; c < 20; c += 1) mv.computeOnce.push([step(1000 + c)]); }
  }, { frames: 7 });
  const calls = (from, to) => Array.from({ length: to - from }, (_, k) => 1000 + from + k);
  assert.deepEqual(seen.pictures.slice(3), [[100], [...calls(0, 16), 100], [...calls(16, 20), 200], [200]]);
});

test('a buffer that only a call of world.compute reads stays until the call ran, and new contents wait for the calls before them', async () => {
  // A start for the steps of every picture, and later a reset from it: both run, and the steps go on.
  const fill = (start) => {
    const pos = instancedArray(16, 'float');
    const from = instancedArray(new Float32Array(16).fill(5), 'float');
    const move = Fn(() => { pos.element(instanceIndex).addAssign(1); })().compute(7);
    const reset = Fn(() => { pos.element(instanceIndex).assign(from.element(instanceIndex)); })().compute(16);
    return (n, mv) => {
      if (n === 0) mv.world.compute = [move];
      if (n === start) mv.computeOnce.push([reset]);
    };
  };
  const seed = await chain(fill(0), { frames: 8, compileIn: () => 3 });
  assert.deepEqual(seed.pictures, [[], [], [], [16, 7], [7], [7], [7], [7]]);
  const reset = await chain(fill(5), { frames: 10 });
  assert.deepEqual(reset.pictures, [[], [7], [7], [7], [7], [7], [16, 7], [7], [7], [7]]);
  assert.deepEqual([...seed.reports, ...reset.reports, ...seed.gateReports, ...reset.gateReports], []);

  // A compile that takes longer than the sandbox keeps the buffer: the call goes, and that is said, and the steps of every picture still start.
  const slow = await chain(fill(0), { frames: 320, compileIn: () => 310 });
  assert.deepEqual(slow.pictures.slice(309, 312), [[], [7], [7]]);
  assert.ok(!slow.pictures.flat().includes(16));
  assert.deepEqual(slow.reports.map(said), [1]);
  assert.match(slow.reports[0], /was dropped before they ran/);

  // Cleared by a call, then given new contents a frame later: those are written after the call ran.
  const write = (n, mv, pos, zero) => {
    if (n === 5) mv.computeOnce.push([zero]);
    if (n === 6) { pos.value.array.fill(9); pos.value.needsUpdate = true; }
  };
  const pos = instancedArray(16, 'float');
  const move = Fn(() => { pos.element(instanceIndex).addAssign(1); })().compute(7);
  const zero = Fn(() => { pos.element(instanceIndex).assign(0); })().compute(16);
  const later = await chain((n, mv) => { if (n === 0) mv.world.compute = [move]; write(n, mv, pos, zero); }, { frames: 8 });
  assert.deepEqual(later.pictures.slice(5), [[7], [16, 'w1', 7], [7]]);
  // In the same frame the new contents come first.
  const same = await chain((n, mv) => {
    if (n === 0) mv.world.compute = [move];
    if (n === 5) { pos.value.array.fill(9); pos.value.needsUpdate = true; mv.computeOnce.push([zero]); }
  }, { frames: 8 });
  assert.deepEqual(same.pictures.slice(5), [['w1', 7], [16, 7], [7]]);
});
