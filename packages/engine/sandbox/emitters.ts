// A block's emitters, on the page's GPU: particles the program starts, each once.
//
// An `emitter` item (./wire.ts) is a ring of `capacity` slots in the block's own buffers and a spawn,
// a step that sets up one new particle. An `emit` item says how many particles to start and what they
// carry. Before a picture of the interior, ./compute.ts takes from each emitter here what waits and
// runs its spawn once for each particle, each at a slot of its own, after the calls of
// world.compute() that came before the emit (./compute.ts holds an emit behind them) and before the
// picture's steps. Nothing is read back: the program never learns the slots.
//
// ONE COMPUTE NODE FOR EACH EMITTER, built when the item comes and compiled in the background as a
// list's steps are (three's compileComputeAsync), so that no picture stalls on it. Emits that come
// meanwhile wait. Its kernel is the page's own TSL around the author's tables:
//   1. A lane is one particle of this picture. Lanes past the picture's total return at once: the
//      total is the node's `count`, and three tests it at the top of the kernel and works the
//      dispatch out again when it changes, with no new pipeline (three r187, ComputeNode and
//      WebGPUBackend compute; apps/web/tests/runtime/compute.mjs holds that true).
//   2. The emits of the picture lie in `rows`, a storage buffer of the page's: for each, a header
//      (first, n, 0, 0) and the `params` vec4s it carried, where `first` is how many particles the
//      emits before it started in this picture. A search of six turns over the headers finds the emit
//      of the lane (MAX_EMITS is 64); headers past those used hold a first that no lane reaches.
//   3. `nth` is the lane less its emit's first, and its slot is (base + lane) modulo capacity, where
//      `base` is a uniform of the page's: the slot after the last one given out. Within one picture
//      the particles are at most `births`, which is at most capacity, so no slot is given twice.
//   4. The author's tables are built by ./nodes.ts with `instanceIndex` bound to the slot and the
//      four operations of a spawn to the emit's row. rand(k) is the page's own integer hash of the
//      particle's serial and of k. The serial is how many the emitter started before it, modulo 2^32:
//      `first`, a uniform of the page's (the serial of the picture's first particle), and the lane.
//   5. Every value is computed into a variable first and then all are written at the slot, as a
//      step's are (./compute.ts).
//
// EACH PICTURE an emitter that is compiled lets go of the emits that waited more than
// EMIT_MAX_AGE_MS (a throw is for its moment: nobody inside, or a hidden tab, should not burst on
// return). An emit that came while the emitter was being compiled waits from when it was compiled,
// so that a slow compiler loses nothing; one that came before that began (nobody inside) waits from
// when it came. Then it takes the emits at the head in order, whole, while they are at most
// MAX_EMITS and their particles at most `births`. What does not fit waits for the next picture. It writes their
// rows and its base, sets the count, moves its head and serial on, and is dispatched once. An emit is
// used up as it is taken, so a picture drawn again starts nothing again; an emitter with nothing to
// start costs nothing, neither an upload nor a dispatch. A page of WebGL 2 compiles and runs none of
// it, and what waits is let go as it ages.
//
// What the gate reserved for each emitter held, births x (the cost of its spawn + EMIT_WORK), is
// `reserved`, which the steps and calls of a picture do not use (./compute.ts run).
//
// An emitter whose spawn cannot be built or compiled is reported as a failed material is, starts
// nothing, and lets every later emit go. A buffer it reads or writes that is dropped takes it with it;
// a uniform it reads that is made anew builds it again, and it starts nothing until that is compiled.
import * as THREE from 'three/webgpu';
import { Fn, float, instanceIndex, int, select, storage, uint, uniform, wgslFn } from 'three/tsl';
import { buildNode, shared, type Alive, type Spawn } from './nodes';
import { EMIT_MAX_AGE_MS, MAX_EMITS, type Item, type ReportKind } from './wire';

type EmitterItem = Extract<Item, { k: 'emitter' }>;
type EmitItem = Extract<Item, { k: 'emit' }>;
// three's TSL is typed for code written by hand; here its nodes are made from what an item names.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** The first of a header that holds no emit: more than any lane. */
const NO_EMIT = 1e30;

/**
 * The page's hash of a particle's serial and of a number of its own for each rand() call: a PCG hash of
 * their exclusive or, of which the top 24 bits make a float from 0 to 1, 1 left out.
 */
const random = wgslFn(`fn mvEmitRandom(serial: u32, salt: u32) -> f32 {
  let s = (serial ^ salt) * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return f32(((w >> 22u) ^ w) >> 8u) / 16777216.0;
}`) as unknown as (serial: THREE.Node, salt: THREE.Node) => THREE.Node;

/** What ./compute.ts hands each picture: the emitters' work held back from its steps, and the nodes to dispatch. */
export interface Emitters {
  /** An `emitter` item that passed the gate: made, or made anew in place of the one of its id. */
  set(item: EmitterItem): void;
  /**
   * An `emit` item that passed the gate: its emits wait for a picture, from `since` (milliseconds, by
   * default now). One for an emitter not there is let go.
   */
  emit(item: EmitItem, since?: number): void;
  /** Emitter `id` is dropped: it starts nothing more. */
  drop(id: number): void;
  /** Buffer `id` is going: an emitter that reads or writes it goes with it. */
  forgetBuffer(id: number): void;
  /** Uniform `id` was made anew: an emitter that reads it is built again with the new one. */
  uniformReplaced(id: number): void;
  /** Starts compiling the emitters built since. Cheap when none were. */
  prepare(renderer: THREE.WebGPURenderer): void;
  /** The work of one picture the gate keeps for the emitters held, which the steps and calls do not use. */
  readonly reserved: number;
  /** The nodes to dispatch before this picture's steps, with their rows, base and count written; what they start is used up. */
  take(): THREE.ComputeNode[];
  dispose(): void;
}

/** What the emitters are given: the clock, and how ./compute.ts tells a pipeline three found broken. */
export interface EmittersOptions {
  /** Milliseconds. */
  now: () => number;
  broken: (renderer: THREE.WebGPURenderer, node: THREE.ComputeNode) => boolean;
}

interface Waiting { n: number; v: Float32Array; at: number }

interface Held {
  item: EmitterItem;
  /** The vec4s of one row: its header and its params. */
  stride: number;
  rows: THREE.StorageBufferAttribute;
  base: Any;
  /** The serial of the first particle a picture starts, a uniform. */
  first: Any;
  /** The rows written last, whose headers must be cleared when fewer are. */
  used: number;
  node: THREE.ComputeNode | null;
  /** The node three is compiling, and nodes to free once it is done. */
  compiling: THREE.ComputeNode | null;
  dead: THREE.ComputeNode[];
  /** What its spawn reads or writes. */
  bufs: Set<number>;
  unis: Set<number>;
  /** built: not compiled yet; ready; failed or gone: starts nothing, and its nodes are freed (once three is done with them). */
  state: 'built' | 'ready' | 'failed' | 'gone';
  queue: Waiting[];
  /** When its node began to be compiled, and when it was compiled (Infinity before): see `age`. */
  compiledFrom: number;
  readyAt: number;
  /** The next slot to give out, and the serial of the next particle. */
  head: number;
  serial: number;
}

/** The emitters of one block, built with `alive`. `report` takes what failed, for the author. */
export function createEmitters(alive: Alive, report: (kind: ReportKind, about: number, message: string) => void, options: EmittersOptions): Emitters {
  const held = new Map<number, Held>();
  let disposed = false;

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

  /** The compute node of an emitter's spawn, around the author's tables (see ONE COMPUTE NODE, above). Throws an Error for the author if a table cannot be built. */
  function build(one: Held): THREE.ComputeNode {
    const { item, stride } = one;
    const rows = (storage(one.rows, 'vec4', MAX_EMITS * stride) as Any).toReadOnly();
    const lane = float(instanceIndex);
    // The last row whose first particle is at or before this lane: six turns for 64 rows.
    let at: Any = int(0);
    for (let turn = MAX_EMITS / 2; turn >= 1; turn /= 2) {
      const next = at.add(turn);
      at = (select(rows.element(next.mul(stride)).x.lessThanEqual(lane), next, at) as Any).uniformFlow().toVar();
    }
    const row = at.mul(stride).toVar();
    const header = rows.element(row).toVar();
    const nth = lane.sub(header.x).toVar();
    const serial = one.first.add(instanceIndex).toVar();
    const slot = one.base.add(instanceIndex).mod(uint(item.capacity)).toVar();
    const spawn: Spawn = {
      slot, nth, count: header.y,
      param: (j) => {
        if (j >= item.params) throw new Error(`it reads vec4 ${j} of what an emit carries, and its emits carry ${item.params}`);
        return rows.element(row.add(1 + j));
      },
      random: (k) => (random(serial, uint(Math.imul(k, 0x9e3779b9) >>> 0)) as Any).toVar(),
    };
    const bufs = new Set<number>(), unis = new Set<number>();
    const seen: Alive = {
      ...alive, spawn,
      buf: (id) => { bufs.add(id); return alive.buf(id); },
      uni: (id) => { unis.add(id); return alive.uni(id); },
    };
    const nodes = shared();
    const writes = item.spawn.writes.map(({ buf, table }) => {
      const buffer = alive.buf(buf);
      if (buffer === undefined) throw new Error(`its spawn writes buffer ${buf}, which is not there`);
      bufs.add(buf);
      try {
        return { buffer, value: buildNode(table, seen, 'spawn', nodes) };
      } catch (error) {
        throw new Error(`its spawn's write to buffer ${buf}: ${message(error)}`);
      }
    });
    const kernel = Fn(() => {
      const values = writes.map(({ value }) => (value as Any).toVar());
      writes.forEach(({ buffer }, k) => buffer.write(slot, values[k]));
    });
    one.bufs = bufs;
    one.unis = unis;
    return (kernel() as Any).compute(item.births) as THREE.ComputeNode;
  }

  /** Builds the emitter's node anew: it starts nothing until that is compiled. One that cannot be built is reported and fails. */
  function rebuild(one: Held): void {
    if (one.node !== null) one.dead.push(one.node);
    one.node = null;
    one.compiledFrom = Infinity;
    one.readyAt = Infinity;
    try {
      one.node = build(one);
      one.state = 'built';
    } catch (error) {
      report('material-failed', 0, `emitter ${one.item.id}: ${message(error)}`);
      one.state = 'failed';
      one.queue = [];
    }
    if (one.compiling === null) freeDead(one);
  }

  function freeDead(one: Held): void {
    for (const node of one.dead.splice(0)) node.dispose();
  }

  /** Lets an emitter go. One that three is compiling is freed when three is done with it. */
  function retire(one: Held): void {
    one.state = 'gone';
    one.queue = [];
    if (one.compiling === null) free(one);
  }

  function free(one: Held): void {
    if (one.node !== null) one.dead.push(one.node);
    one.node = null;
    freeDead(one);
    one.rows.dispose();
  }

  function compile(renderer: THREE.WebGPURenderer, one: Held): void {
    const node = one.node!;
    one.compiling = node;
    one.compiledFrom = options.now();
    const settle = (failure: string | null): void => {
      one.compiling = null;
      if (one.state === 'gone' || disposed) { one.state = 'gone'; free(one); return; }
      freeDead(one);
      // Built again while three compiled it: the new node is compiled at the next prepare.
      if (one.node !== node) return;
      if (failure === null) { one.state = 'ready'; one.readyAt = options.now(); return; }
      report('material-failed', 0, `emitter ${one.item.id}: ${failure}`);
      one.state = 'failed';
      one.queue = [];
      one.dead.push(node);
      one.node = null;
      freeDead(one);
    };
    renderer.compileComputeAsync(node).then(
      () => settle(options.broken(renderer, node) ? 'the GPU could not compile its spawn (the console says why)' : null),
      (error: unknown) => settle(message(error)),
    );
  }

  /**
   * Lets go of the emits that waited too long: from when they came, or from when the emitter was
   * compiled if they came while it was being compiled (and not at all until then). They came in order,
   * so the oldest are at the head.
   */
  function age(one: Held, now: number): void {
    let old = 0;
    while (old < one.queue.length) {
      const { at } = one.queue[old];
      if (now - (at >= one.compiledFrom ? Math.max(at, one.readyAt) : at) <= EMIT_MAX_AGE_MS) break;
      old += 1;
    }
    if (old > 0) one.queue.splice(0, old);
  }

  function remove(id: number): void {
    const one = held.get(id);
    if (one === undefined) return;
    held.delete(id);
    retire(one);
  }

  return {
    set(item) {
      if (disposed) return;
      remove(item.id);
      const stride = 1 + item.params;
      const rows = new THREE.StorageBufferAttribute(new Float32Array(MAX_EMITS * stride * 4), 4);
      const data = rows.array as Float32Array;
      for (let r = 0; r < MAX_EMITS; r += 1) data[r * stride * 4] = NO_EMIT;
      const one: Held = {
        item, stride, rows, base: uniform(0, 'uint'), first: uniform(0, 'uint'), used: MAX_EMITS, node: null, compiling: null, dead: [],
        // What it writes, so that one that cannot be built still goes with a buffer it names.
        bufs: new Set(item.spawn.writes.map(({ buf }) => buf)), unis: new Set(), state: 'built', queue: [], compiledFrom: Infinity, readyAt: Infinity, head: 0, serial: 0,
      };
      held.set(item.id, one);
      rebuild(one);
    },

    emit(item, since) {
      const one = held.get(item.id);
      if (disposed || one === undefined || one.state === 'failed' || one.state === 'gone') return;
      const now = options.now(), at = Math.min(now, since ?? now), size = one.item.params * 4, births = one.item.births;
      age(one, now);
      item.n.forEach((n, e) => {
        // The gate cut it to 1..births already; an emit that never fits would hold up those behind it.
        one.queue.push({ n: Math.min(births, Math.max(1, Math.floor(n))), v: item.v.slice(e * size, (e + 1) * size), at });
      });
      if (one.queue.length > MAX_EMITS) one.queue.splice(0, one.queue.length - MAX_EMITS);
    },

    drop(id) {
      remove(id);
    },

    forgetBuffer(id) {
      for (const [key, one] of [...held]) if (one.bufs.has(id)) remove(key);
    },

    uniformReplaced(id) {
      if (disposed) return;
      for (const one of held.values()) if (one.unis.has(id) && (one.state === 'built' || one.state === 'ready')) rebuild(one);
    },

    prepare(renderer) {
      if (disposed) return;
      for (const one of held.values()) if (one.state === 'built' && one.compiling === null && one.node !== null) compile(renderer, one);
    },

    get reserved() {
      let sum = 0;
      for (const one of held.values()) sum += one.item.spawn.work ?? 0;
      return sum;
    },

    take() {
      const due: THREE.ComputeNode[] = [];
      if (disposed) return due;
      const now = options.now();
      for (const one of held.values()) {
        if (one.state !== 'ready' || one.node === null) continue;
        age(one, now);
        const { stride, queue } = one, { births, capacity } = one.item, data = one.rows.array as Float32Array;
        let total = 0, rows = 0;
        while (rows < MAX_EMITS && rows < queue.length && total + queue[rows].n <= births) {
          const { n, v } = queue[rows], at = rows * stride * 4;
          data[at] = total;
          data[at + 1] = n;
          data[at + 2] = 0;
          data[at + 3] = 0;
          data.set(v, at + 4);
          total += n;
          rows += 1;
        }
        if (rows === 0) continue;
        for (let r = rows; r < one.used; r += 1) data[r * stride * 4] = NO_EMIT;
        one.used = rows;
        queue.splice(0, rows);
        one.rows.needsUpdate = true;
        one.base.value = one.head;
        one.first.value = one.serial;
        (one.node as unknown as { count: number }).count = total;
        one.head = (one.head + total) % capacity;
        one.serial = (one.serial + total) >>> 0;
        due.push(one.node);
      }
      return due;
    },

    dispose() {
      if (disposed) return;
      for (const id of [...held.keys()]) remove(id);
      disposed = true;
    },
  };
}
