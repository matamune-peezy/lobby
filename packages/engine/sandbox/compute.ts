// A block's storage buffers and compute steps, on the page's GPU.
//
// A `buf` item becomes a storage buffer of three's, which the compute steps write and the surfaces
// read (op `buffer`, ./nodes.ts). A `compute` item becomes one compute node of three's for each step,
// and ./scene.ts runs them before each picture of the interior, and only then. The tables of a step
// are built by ./nodes.ts from the page's own three/tsl, as a material's are: no text of a program
// becomes shader source here.
//
// A VEC3 BUFFER lies on the GPU as a vec4 for each value, the fourth number unused. WGSL lays an
// array of vec3 out with 16 bytes for each, and three pads a buffer of three numbers a value on its
// first upload by changing the attribute's itemSize and array under it, but on a later upload it pads
// whatever array it holds as if it were still the unpadded one (three r187, WebGPUAttributeUtils
// updateAttribute). So the page pads it itself, once, and a table reads `.xyz` of the element.
//
// A STEP's tables all read the buffers as they were before the step. The gate lets a step read a
// buffer it writes only at the element it writes (./ops.ts tableBuffers), so each invocation computes
// every value it writes into a variable of its own first and only then writes them all: what one
// invocation reads is never what it or another has written in the same step. Steps one after another
// are dispatches one after another, and WebGPU makes each see what those before it wrote.
//
// A LIST is what one `compute` item sends: `once`, run once, and `steps`, run at every picture from
// then on in place of the steps before, or none (`null`), and the steps before go on. A list is built
// when it comes and compiled in the background (three's compileComputeAsync), so stepping in or a new
// list stalls no picture; it waits in `waiting` until it is compiled, and the steps before go on running
// meanwhile. Lists run in the order they came. A picture takes the lists at the head of `waiting` that
// are compiled, as many as hold together (their once steps, and the steps that run after the last one
// taken, at most `MAX_COMPUTE_STEPS` steps to run once and `computeWork`, by the `work` the gate wrote
// into each step), and of the first that does not hold, the calls of world.compute() that hold before
// the steps that run then; the steps of one call run in one picture. The first list is always taken,
// since the gate held its once steps and the steps after them to one picture. So what waits (after a
// slow first compile, or while nobody was inside) is caught up with, a picture's worth at a time. A list
// still being compiled is waited for, with every list after it, and the steps before it go on.
//
// A BUFFER'S NEW CONTENTS (`write`) wait for the calls that came before them and read or write that
// buffer, and are written right after those ran (three uploads them before the next dispatch that uses
// the buffer, so the steps after are in a compute pass of their own). The gate hands on contents and
// calls in the order the program wrote and called, but for contents a buffer was given again before the
// page took the batch, which take the place of those that waited (../checks.ts push): a call that waited
// in the gate reads the newer ones, also those a later frame of the program gave. A buffer that is dropped takes with
// it the calls that use it and have not run, and the steps of every picture of a list that use it; the
// sandbox keeps a buffer a call uses for a while after the call (./inside/remote.js), so that is rare,
// and it is reported.
//
// WAITING is kept short, whether anything runs or not. A list with nothing left to run once that keeps
// the steps there are is let go, and so is one with steps of its own that is followed by another that
// has its own and is compiled (compiled or not while nothing compiles, as `prepare` was never called): a
// picture would take both and run only the second's steps. Beyond `MAX_WAITING` steps to run once (as
// many as one batch of the gate brings, and a picture's more, so that a batch does not crowd out the
// lists before it, which are compiled by then) the oldest calls are let go; that is reported at most
// once a second, from the first `prepare` on (a page of WebGL 2 runs no compute steps and is told
// nothing). The newest list's calls are never let go, and neither are those of the last list compiled
// before one still being compiled (which the next picture takes) nor those of a list still being
// compiled, unless four times as many wait: a flood leaves the next picture something to run. So at most
// `4 * MAX_WAITING` steps to run once wait, and about twice as many lists, also while nobody is inside
// and on a page that never compiles.
//
// EMITTERS (./emitters.ts) start particles the program asked for, each once. Each holds back, for as
// long as it is held, the work the gate reserved for it: the calls and the lists of a picture are held to
// `computeWork` less that. Its spawns are dispatched after the picture's calls and before its steps, in
// the same compute pass, so a particle is moved in the picture it starts in. In a picture whose first
// call does not fit beside the emitters (it was let through before an emitter came) they start nothing,
// and what waits starts in the next. An emit comes after the calls of world.compute() the program made
// before it, and is held, as a buffer's new contents are, behind the last list that still has calls to
// run (at most `MAX_EMITS` of each emitter, the newest), and handed to the emitters in the picture that
// runs that list's last call. Its quarter of a second (EMIT_MAX_AGE_MS) counts from when it came, or, if
// it came while that list was being compiled, from when the list was compiled.
//
// A list that cannot be built (an author's type error, caught by ./nodes.ts or by three as it writes the
// shader, or by the driver as it compiles it) is reported as a failed material is, and runs nothing: the
// block draws without it, and the steps before it stop as they would have (if it had steps of its own).
import * as THREE from 'three/webgpu';
import { Fn, float, instanceIndex, storage, vec2, vec3, vec4 } from 'three/tsl';
import { createEmitters } from './emitters';
import { buildNode, shared, type Alive, type BufferHandle } from './nodes';
import { LIMITS, MAX_COMPUTE_STEPS, MAX_EMITS, MAX_ONCE_WAITING, UNI_SIZE, computeWorkOf, type ComputeStep, type Item, type ReportKind, type UniType } from './wire';

type BufItem = Extract<Item, { k: 'buf' }>;
type ComputeItem = Extract<Item, { k: 'compute' }>;
type EmitterItem = Extract<Item, { k: 'emitter' }>;
type EmitItem = Extract<Item, { k: 'emit' }>;
// three's TSL is typed for code written by hand; here its nodes are made from a type named by the item.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** A storage buffer of the page: what a table reads and writes, and how its contents are replaced and freed. */
export interface GpuBuffer {
  readonly handle: BufferHandle;
  /** Writes new contents, which three hands to the GPU before the next picture or step that reads them. */
  write(value: Float32Array): void;
  dispose(): void;
}

/** The most steps to run once that wait in all lists: as many as one batch of the gate brings, and one picture's more. */
const MAX_WAITING = MAX_ONCE_WAITING + MAX_COMPUTE_STEPS;

/** The numbers each value takes on the GPU: a vec3 takes four. */
const GPU_SIZE: Readonly<Record<UniType, number>> = { float: 1, vec2: 2, vec3: 4, vec4: 4 };

/** A value converted to a buffer's type by three's own conversions: a float fills every component, a longer vector gives its first ones, and a vec2 is given z = 0 (and w = 1 in a vec4). */
const CONVERT: Readonly<Record<UniType, (value: THREE.Node) => THREE.Node>> = {
  float: (v) => float(v as Any), vec2: (v) => vec2(v as Any), vec3: (v) => vec3(v as Any), vec4: (v) => vec4(v as Any),
};

/** The buffer of a `buf` item, holding its value. */
export function buildBuffer(item: BufItem): GpuBuffer {
  const type = item.type, count = Math.max(1, Math.floor(item.count)), size = UNI_SIZE[type], gpu = GPU_SIZE[type];
  const attribute = new THREE.StorageBufferAttribute(new Float32Array(count * gpu), gpu);
  // three's storage node reads the vec4 as it lies; a vec3 is read as the first three of it.
  const node = storage(attribute, gpu === 4 ? 'vec4' : type, count) as Any;
  const lay = (value: Float32Array): void => {
    const into = attribute.array as Float32Array;
    if (gpu === size) into.set(value.length > into.length ? value.subarray(0, into.length) : value);
    else for (let i = 0; i < count && i * 3 + 2 < value.length; i++) { into[i * 4] = value[i * 3]; into[i * 4 + 1] = value[i * 3 + 1]; into[i * 4 + 2] = value[i * 3 + 2]; }
    attribute.needsUpdate = true;
  };
  lay(item.value);
  const handle: BufferHandle = {
    type, count,
    read: (index) => type === 'vec3' ? node.element(index).xyz : node.element(index),
    write: (index, value) => { node.element(index).assign(type === 'vec3' ? vec4(CONVERT.vec3(value) as Any, 0) : CONVERT[type](value)); },
  };
  return { handle, write: lay, dispose: () => attribute.dispose() };
}

/** What the mirror hands the scene: the block's compute lists, kept, compiled and run. */
export interface Computing {
  /** A `compute` item that passed the gate. */
  set(item: ComputeItem): void;
  /** New contents for buffer `id`, which is `buffer`: written now, or after the calls that came before and use it (see A BUFFER'S NEW CONTENTS, above). */
  write(id: number, buffer: GpuBuffer, value: Float32Array): void;
  /** Buffer `id` is going: no step that reads or writes it runs again. */
  forgetBuffer(id: number): void;
  /** Uniform `id` was made anew: every list and emitter that reads it is built again with the new one. */
  uniformReplaced(id: number): void;
  /** An `emitter` item that passed the gate, an `emit` item, and the drop of an emitter (./emitters.ts). */
  emitter(item: EmitterItem): void;
  emit(item: EmitItem): void;
  dropEmitter(id: number): void;
  /** Starts compiling whatever came since. Cheap when nothing did: call it every frame the interior is held. */
  prepare(renderer: THREE.WebGPURenderer): void;
  /** Runs, before a picture of the interior, the once steps that are due, the emitters' spawns and the steps of every picture. */
  run(renderer: THREE.WebGPURenderer): void;
  dispose(): void;
}

/** New contents of a buffer that wait for calls before them. */
interface Write { id: number; buffer: GpuBuffer; value: Float32Array }

/** An emit that waits for calls before it, and when it came (milliseconds). */
interface Held { item: EmitItem; at: number }

/** One compute item, built. */
interface List {
  once: ComputeStep[];
  /** The steps of every picture from this list on, or null: those before go on. */
  steps: ComputeStep[] | null;
  /** How many of `once` each call of world.compute() gave, in order: a call's steps run in one picture. */
  calls: number[];
  /** The buffers each call's steps read or write. */
  callBufs: Set<number>[];
  /** The steps of `once`, and the calls, that ran or were let go. */
  next: number;
  call: number;
  /** What `steps` cost of one picture's work, as the gate wrote it. */
  stepsWork: number;
  onceNodes: THREE.ComputeNode[];
  stepNodes: THREE.ComputeNode[];
  /** Nodes of calls taken out of it, freed with it. */
  dead: THREE.ComputeNode[];
  /** What `steps` read or write, and what all its tables read of uniforms, to know when it must go or be built again. */
  stepBufs: Set<number>;
  unis: Set<number>;
  /** Buffer contents that came after it and wait for its calls. */
  after: Write[];
  /** Emits that came after its calls, or after emits held here, and wait for them. */
  emits: Held[];
  /** When three began to compile it, and when it was done (Infinity before): an emit's wait counts from then. */
  compiledFrom: number;
  readyAt: number;
  /** built: not compiled yet; ready; failed or gone: runs nothing, and its nodes are freed (once three is done with them). */
  state: 'built' | 'ready' | 'failed' | 'gone';
  /** True while three compiles it. */
  compiling: boolean;
}

/**
 * Whether three found the compute pipeline of `node` broken as it made it. three says so on the
 * console and keeps the broken pipeline, which would spoil every compute pass it is in; the flag is
 * on three's own data for the pipeline (WebGPUPipelineUtils createComputePipeline). If three has
 * changed and that is not where it was, this says no, and a broken pipeline shows as GPU errors.
 */
export function broken(renderer: THREE.WebGPURenderer, node: THREE.ComputeNode): boolean {
  const pipelines = (renderer as unknown as { _pipelines?: { get(node: object): { pipeline?: object } } })._pipelines;
  const backend = renderer.backend as unknown as { get?(object: object): { error?: boolean } };
  const pipeline = pipelines?.get(node)?.pipeline;
  return pipeline !== undefined && typeof backend.get === 'function' && backend.get(pipeline).error === true;
}

/** What the lists of one block are held to, and the clock reports are paced by. */
export interface ComputingOptions {
  /** The work of one picture, as the gate holds the block's lists to it (`LIMITS.computeWork`, with which the page's gate runs). */
  computeWork?: number;
  /** Milliseconds. */
  now?: () => number;
}

/** The lists of one block, built with `alive`. `report` takes what failed, for the author. */
export function createComputing(alive: Alive, report: (kind: ReportKind, about: number, message: string) => void, options: ComputingOptions = {}): Computing {
  const computeWork = options.computeWork ?? LIMITS.computeWork;
  const now = options.now ?? (() => performance.now());
  /** The list whose steps run at every picture: its once steps have run. Never one that keeps the steps before. */
  let running: List | null = null;
  /** Lists that came since, in order: those at the head, once compiled, run their once steps and the last one's steps with its own replace `running`'s. */
  let waiting: List[] = [];
  let disposed = false;
  /** Steps to run once that were let go since that was last reported, as too many waited and as a buffer they use went, and when it was. */
  let letGo = 0;
  let lost = 0;
  let toldAt = -Infinity;
  /** Whether `prepare` was called: before, nothing compiles, and what is let go is not said yet. */
  let prepared = false;
  const emitters = createEmitters(alive, report, { now, broken });

  const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

  /** The compute node of one step: every write's value is computed first, then all are written. The buffers it uses go into `into`. */
  function buildStep(step: ComputeStep, n: number, which: string, into: Set<number>, seen: Alive): THREE.ComputeNode {
    const nodes = shared();
    const writes = step.writes.map(({ buf, table }) => {
      const buffer = alive.buf(buf);
      if (buffer === undefined) throw new Error(`${which} step ${n} writes buffer ${buf}, which is not there`);
      into.add(buf);
      try {
        return { buffer, value: buildNode(table, seen, 'compute', nodes) };
      } catch (error) {
        throw new Error(`${which} step ${n}, its write to buffer ${buf}: ${message(error)}`);
      }
    });
    const kernel = Fn(() => {
      const values = writes.map(({ value }) => (value as Any).toVar());
      writes.forEach(({ buffer }, k) => buffer.write(instanceIndex, values[k]));
    });
    return (kernel() as Any).compute(step.count) as THREE.ComputeNode;
  }

  /** A list of what an item sent, with nothing built. */
  function blank(once: ComputeStep[], steps: ComputeStep[] | null, calls: number[], state: List['state']): List {
    return {
      once, steps, calls, callBufs: calls.map(() => new Set()), next: 0, call: 0, stepsWork: state === 'failed' ? 0 : computeWorkOf(steps ?? []),
      onceNodes: [], stepNodes: [], dead: [], stepBufs: new Set(), unis: new Set(), after: [], emits: [], compiledFrom: Infinity, readyAt: Infinity, state, compiling: false,
    };
  }

  /** A list built from what an item sent. Throws an Error for the author if a table cannot be built. */
  function build(once: ComputeStep[], steps: ComputeStep[] | null, calls: number[]): List {
    const list = blank(once, steps, calls, 'built');
    const reading = (bufs: Set<number>): Alive => ({
      ...alive,
      buf: (id) => { bufs.add(id); return alive.buf(id); },
      uni: (id) => { list.unis.add(id); return alive.uni(id); },
    });
    try {
      let n = 0;
      calls.forEach((size, call) => {
        const bufs = list.callBufs[call];
        for (const end = n + size; n < end; n += 1) list.onceNodes.push(buildStep(once[n], n, 'once', bufs, reading(bufs)));
      });
      list.stepNodes = (steps ?? []).map((step, k) => buildStep(step, k, 'every picture\'s', list.stepBufs, reading(list.stepBufs)));
    } catch (error) {
      free(list);
      throw error;
    }
    return list;
  }

  /** A list built from what an item sent, or one that failed and runs nothing. Without `calls`, `once` is one call. */
  function made(once: ComputeStep[], steps: ComputeStep[] | null, calls?: number[]): List {
    const sizes = calls ?? (once.length > 0 ? [once.length] : []);
    try {
      return build(once, steps, sizes);
    } catch (error) {
      report('material-failed', 0, `compute: ${message(error)}`);
      return blank(once, steps, sizes, 'failed');
    }
  }

  function free(list: List): void {
    for (const node of [...list.onceNodes, ...list.stepNodes, ...list.dead]) node.dispose();
    list.onceNodes = [];
    list.stepNodes = [];
    list.dead = [];
  }

  /** Lets a list go. One that three is compiling is freed when three is done with it. */
  function retire(list: List): void {
    list.state = 'gone';
    if (!list.compiling) free(list);
  }

  function compile(renderer: THREE.WebGPURenderer, list: List): void {
    const nodes = [...list.onceNodes, ...list.stepNodes];
    list.compiledFrom = now();
    if (nodes.length === 0) { list.state = 'ready'; list.readyAt = list.compiledFrom; return; }
    list.compiling = true;
    const settle = (failure: string | null): void => {
      list.compiling = false;
      if (list.state === 'gone' || disposed) { list.state = 'gone'; free(list); return; }
      for (const node of list.dead.splice(0)) node.dispose();
      if (failure === null) { list.state = 'ready'; list.readyAt = now(); return; }
      report('material-failed', 0, `compute: ${failure}`);
      list.state = 'failed';
      free(list);
    };
    renderer.compileComputeAsync(nodes).then(
      () => settle(nodes.some((node) => broken(renderer, node)) ? 'the GPU could not compile a step (the console says why)' : null),
      (error: unknown) => settle(message(error)),
    );
  }

  /** Steps to run once that a list still has, to run or to let go: none once it failed or was let go. */
  const left = (list: List): number => list.state === 'built' || list.state === 'ready' ? list.once.length - list.next : 0;
  /** Whether a call of the list that is still to run uses buffer `id`. */
  const uses = (list: List, id: number): boolean => left(list) > 0 && list.callBufs.slice(list.call).some((bufs) => bufs.has(id));

  /** Puts new contents after a list's calls, in place of contents of the same buffer that waited there: nothing runs between them. */
  function attach(list: List, write: Write): void {
    list.after = list.after.filter((one) => one.id !== write.id);
    list.after.push(write);
  }

  function release(writes: readonly Write[]): void {
    for (const { buffer, value } of writes) buffer.write(value);
  }

  /** Whether emits wait behind a list: it has calls still to run, or emits wait there already, which those after them follow. */
  const holds = (list: List): boolean => left(list) > 0 || list.emits.length > 0;

  /** Holds an emit behind a list's calls: at most `MAX_EMITS` of one emitter wait there, the newest. */
  function holdEmit(list: List, held: Held): void {
    list.emits.push(held);
    let kept = 0;
    for (let k = list.emits.length - 1; k >= 0; k -= 1) {
      const { item, at } = list.emits[k];
      if (item.id !== held.item.id) continue;
      const room = MAX_EMITS - kept;
      if (room <= 0) list.emits.splice(k, 1);
      else if (item.n.length > room) {
        const size = item.v.length / item.n.length, from = item.n.length - room;
        list.emits[k] = { item: { ...item, n: item.n.slice(from), v: item.v.slice(from * size) }, at };
      }
      kept += Math.min(item.n.length, Math.max(0, room));
    }
  }

  /** Hands the emits that waited for a list's calls to the emitters, each waiting from when it came or from when the list was compiled. */
  function releaseEmits(list: List): void {
    for (const { item, at } of list.emits.splice(0)) emitters.emit(item, at >= list.compiledFrom ? Math.max(at, list.readyAt) : at);
  }

  /** Takes list `k` out of `waiting`. What waited for it waits for the list before it that still has calls to run, or is written and handed on now. */
  function remove(k: number): void {
    const [list] = waiting.splice(k, 1);
    if (k > 0) for (const write of list.after) attach(waiting[k - 1], write);
    else release(list.after);
    list.after = [];
    let before = k - 1;
    while (before >= 0 && !holds(waiting[before])) before -= 1;
    if (before >= 0) for (const held of list.emits.splice(0)) holdEmit(waiting[before], held);
    else releaseEmits(list);
    retire(list);
  }

  /** Reports what was let go since it was last reported, at most once a second. */
  function tell(): void {
    if (!prepared || (letGo === 0 && lost === 0) || now() - toldAt < 1000) return;
    const steps = (n: number): string => `${n} step${n === 1 ? '' : 's'} to run once ${n === 1 ? 'was' : 'were'} let go`;
    if (letGo > 0) report('material-refused', 0, `compute: ${steps(letGo)}, the oldest calls first: more than ${MAX_WAITING} waited for a picture of the inside (said at most once a second)`);
    if (lost > 0) report('material-refused', 0, `compute: ${steps(lost)}: a buffer they read or write was dropped before they ran (said at most once a second)`);
    letGo = 0;
    lost = 0;
    toldAt = now();
  }

  /** Lets go of what waits and would never run or change nothing, and of the oldest calls beyond `MAX_WAITING` steps to run once (see WAITING, above). */
  function tidy(): void {
    let steps = 0;
    for (const list of waiting) steps += left(list);
    for (let k = 0; steps > MAX_WAITING && k < waiting.length - 1; k += 1) {
      const list = waiting[k];
      if (steps <= 4 * MAX_WAITING && (list.state === 'built' || (list.state === 'ready' && waiting[k + 1].state === 'built'))) break;
      while (steps > MAX_WAITING && left(list) > 0) {
        const size = list.calls[list.call];
        list.call += 1;
        list.next += size;
        steps -= size;
        letGo += size;
      }
    }
    for (let k = waiting.length - 1; k >= 0; k -= 1) {
      const list = waiting[k], next = waiting[k + 1];
      if (left(list) > 0) continue;
      if (list.steps === null || (next !== undefined && next.steps !== null && (next.state !== 'built' || !prepared))) remove(k);
    }
    tell();
  }

  return {
    set(item) {
      if (disposed) return;
      waiting.push(made(item.once, item.steps, item.calls));
      tidy();
    },

    write(id, buffer, value) {
      if (!disposed) {
        for (let k = waiting.length - 1; k >= 0; k -= 1) {
          const list = waiting[k];
          if (uses(list, id) || list.after.some((one) => one.id === id)) return attach(list, { id, buffer, value });
        }
      }
      buffer.write(value);
    },

    forgetBuffer(id) {
      emitters.forgetBuffer(id);
      if (running?.stepBufs.has(id)) { retire(running); running = null; }
      for (const list of waiting) {
        list.after = list.after.filter((one) => one.id !== id);
        if (list.state !== 'built' && list.state !== 'ready') continue;
        // The calls that use it and are still to run go; the others stay, and so do the steps of every picture that do not use it.
        for (let call = list.call, from = list.next; call < list.calls.length;) {
          const size = list.calls[call];
          if (!list.callBufs[call].has(id)) { call += 1; from += size; continue; }
          list.dead.push(...list.onceNodes.splice(from, size));
          list.once = list.once.slice(0, from).concat(list.once.slice(from + size));
          list.calls.splice(call, 1);
          list.callBufs.splice(call, 1);
          lost += size;
        }
        if (list.stepBufs.has(id)) {
          list.dead.push(...list.stepNodes);
          list.stepNodes = [];
          list.steps = [];
          list.stepsWork = 0;
          list.stepBufs = new Set();
        }
        if (!list.compiling) for (const node of list.dead.splice(0)) node.dispose();
      }
      tidy();
    },

    uniformReplaced(id) {
      if (disposed) return;
      emitters.uniformReplaced(id);
      waiting = waiting.map((list) => {
        if (!list.unis.has(id) || list.state === 'failed' || list.state === 'gone') return list;
        retire(list);
        const remade = made(list.once.slice(list.next), list.steps, list.calls.slice(list.call));
        remade.after = list.after;
        remade.emits = list.emits;
        list.after = [];
        list.emits = [];
        return remade;
      });
      // The running steps go on with the uniform they have until they are built again; their once steps ran already.
      // A list that waits with steps of its own replaces them anyway.
      if (running?.unis.has(id) && !waiting.some((list) => list.steps !== null)) waiting.push(made([], running.steps ?? []));
    },

    emitter(item) { emitters.set(item); },
    emit(item) {
      if (disposed) return;
      // After the calls made before it: it waits behind the last list with calls still to run, if any does, or with emits that wait.
      for (let k = waiting.length - 1; k >= 0; k -= 1) if (holds(waiting[k])) return holdEmit(waiting[k], { item, at: now() });
      emitters.emit(item);
    },
    dropEmitter(id) {
      emitters.drop(id);
      // Its emits that wait go with it: its id may be given to another emitter.
      for (const list of waiting) list.emits = list.emits.filter((held) => held.item.id !== id);
    },

    prepare(renderer) {
      if (disposed) return;
      prepared = true;
      emitters.prepare(renderer);
      for (const list of waiting) if (list.state === 'built' && !list.compiling) compile(renderer, list);
      tell();
    },

    run(renderer) {
      if (disposed) return;
      // The lists at the head that are compiled and hold together, in order, and of the first that does
      // not the calls that hold before the steps that run then (see LIST, above). A list being compiled is
      // 'built' until three is done; one that failed or was let go runs nothing, and if it had steps of its
      // own the steps before it stop there. The contents that waited for a list are written right after
      // it, and what comes after in another compute pass.
      const passes: { nodes: THREE.ComputeNode[]; writes: Write[] }[] = [{ nodes: [], writes: [] }];
      const then = (list: List): void => {
        if (list.after.length === 0) return;
        passes[passes.length - 1].writes.push(...list.after.splice(0));
        passes.push({ nodes: [], writes: [] });
      };
      const due = (nodes: readonly THREE.ComputeNode[]): void => { passes[passes.length - 1].nodes.push(...nodes); };
      // What the emitters held keep for themselves is not the lists' (see EMITTERS, above).
      const budget = computeWork - emitters.reserved;
      let taken = 0, once = 0, work = 0, ran = false;
      /** The list whose steps run after the once steps of this picture. */
      let steps = running;
      for (const list of waiting) {
        if (list.state === 'built') break;
        if (list.state !== 'ready') {
          taken += 1;
          if (list.steps !== null) steps = null;
          then(list);
          releaseEmits(list);
          continue;
        }
        const more = list.once.length - list.next;
        const moreWork = computeWorkOf(list.once.slice(list.next));
        const stepsWork = list.steps === null ? steps?.stepsWork ?? 0 : list.stepsWork;
        if (!ran || (once + more <= MAX_COMPUTE_STEPS && work + moreWork + stepsWork <= budget)) {
          due(list.onceNodes.slice(list.next));
          list.next = list.once.length;
          list.call = list.calls.length;
          once += more;
          work += moreWork;
          ran = true;
          taken += 1;
          if (list.steps !== null) steps = list;
          then(list);
          releaseEmits(list);
          continue;
        }
        for (const before = steps?.stepsWork ?? 0; list.call < list.calls.length; list.call += 1) {
          const size = list.calls[list.call];
          const callWork = computeWorkOf(list.once.slice(list.next, list.next + size));
          if (once + size > MAX_COMPUTE_STEPS || work + callWork + before > budget) break;
          due(list.onceNodes.slice(list.next, list.next + size));
          list.next += size;
          once += size;
          work += callWork;
        }
        if (list.call === list.calls.length) releaseEmits(list);
        break;
      }
      const done = waiting.splice(0, taken).filter((list) => list !== steps);
      if (running && running !== steps) done.push(running);
      running = steps;
      // The spawns after the calls and before the steps: a particle started is moved in this picture. The
      // first list is taken whatever it costs, and the gate held its calls to the emitters there were when
      // they came; one made since may not fit beside them, and then the spawns wait for the next picture.
      if (work + (running?.stepsWork ?? 0) <= budget) due(emitters.take());
      if (running) due(running.stepNodes);
      let pass = 0;
      try {
        for (; pass < passes.length; pass += 1) {
          if (passes[pass].nodes.length > 0) renderer.compute(passes[pass].nodes);
          release(passes[pass].writes);
        }
      } catch (error) {
        // Compiled ahead, so three is not expected to throw here; if it does, the steps stop and the page goes on.
        report('material-failed', 0, `compute: ${message(error)}`);
        for (const { writes } of passes.slice(pass)) release(writes);
        if (running) done.push(running);
        running = null;
      }
      // What ran is in the GPU's queue already: the nodes can go. Of the list that stays, only its once steps can.
      for (const list of done) retire(list);
      if (running && running.onceNodes.length > 0) {
        for (const node of running.onceNodes) node.dispose();
        running.onceNodes = [];
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      emitters.dispose();
      if (running) retire(running);
      for (const list of waiting) retire(list);
      running = null;
      waiting = [];
    },
  };
}
