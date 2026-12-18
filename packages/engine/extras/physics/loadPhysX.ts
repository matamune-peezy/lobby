// PhysX, once for a whole realm: the page's thread, a worker, or a Node process. What simulates with it (the page's
// world in ../../systems/ClientPhysics) makes scenes of its own from what is loaded here, and they share the module,
// its foundation and its `PxPhysics`, and the meshes cooked from them (./cooking).
//
// The bindings are `physx-js-webidl` (MIT, over PhysX 5, BSD-3): an ES module that makes the module when it is
// called, and the .wasm beside it. In a browser the module finds its .wasm by itself, by its own address, which the
// page's bundler keeps beside it (apps/web/vite.config.ts). In Node it is built for the web alone and refuses to start
// where it sees Node, so it is handed the bytes of its .wasm and does not see Node for as long as it takes to look:
// the first part of its start, which runs before the call returns. Nothing else runs in that while.
//
// Loading takes the download of the two files (about 2 MB compressed) and the compile of the .wasm. Whoever needs it
// first begins it, and everybody gets the same promise: begin it as early as possible.

import type PhysXModule from 'physx-js-webidl';

/** The PhysX module as it is used here: its classes, its enums and its top-level functions, and the helpers of the bindings that its types leave out. */
export type PhysX = typeof PhysXModule &
  typeof PhysXModule.PxTopLevelFunctions & {
    wrapPointer<T>(pointer: number, kind: new (...args: never[]) => T): T;
    getPointer(object: unknown): number;
  };

/** What is shared by everything in this realm that simulates. */
export interface PhysXRealm {
  P: PhysX;
  /** The one `PxPhysics` of the realm, which makes scenes, actors, shapes and materials. */
  sdk: PhysXModule.PxPhysics;
  /** The units PhysX was made for: metres, and 10 m/s for something that moves fast, as people do. */
  scale: PhysXModule.PxTolerancesScale;
  /** When the load began and when it was done, in milliseconds on the clock of `performance.now()`. */
  began: number;
  ready: number;
}

let loading: Promise<PhysXRealm> | undefined;

/** PhysX for this realm: begins to load it the first time it is called, and every call gets the same promise. A load that fails may be begun again. */
export function loadPhysX(): Promise<PhysXRealm> {
  loading ??= begin().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

async function begin(): Promise<PhysXRealm> {
  const began = performance.now();
  const { default: make } = await import('physx-js-webidl');
  const P = (await (isNode() ? makeInNode(make) : (make as unknown as (options: object) => Promise<PhysX>)({}))) as PhysX;
  const foundation = P.CreateFoundation(P.PHYSICS_VERSION, new P.PxDefaultAllocator(), new P.PxDefaultErrorCallback());
  const scale = new P.PxTolerancesScale();
  scale.length = 1;
  scale.speed = 10;
  const sdk = P.CreatePhysics(P.PHYSICS_VERSION, foundation, scale);
  return { P, sdk, scale, began, ready: performance.now() };
}

/** Whether this realm is Node's own thread or worker, and not a browser's. */
function isNode(): boolean {
  // By Node's own name for itself, which no page has: a test may well give Node a window of its own.
  const realm = globalThis as { process?: { versions?: { node?: string }; release?: { name?: string } } };
  return typeof realm.process?.versions?.node === 'string' && realm.process.release?.name === 'node';
}

/**
 * Makes the module in Node: reads its .wasm from beside its .mjs, and hides Node from it while it looks where it
 * runs (the top of this file). The names of Node's own modules are put together here so that the page's bundler,
 * which never comes here, does not try to bundle them.
 */
async function makeInNode(make: unknown): Promise<PhysX> {
  const [fs, module] = ['node:fs/promises', 'node:module'];
  const { readFile } = (await import(/* @vite-ignore */ fs)) as typeof import('node:fs/promises');
  const { createRequire } = (await import(/* @vite-ignore */ module)) as typeof import('node:module');
  const script = createRequire(import.meta.url).resolve('physx-js-webidl');
  const wasmBinary = await readFile(script.replace(/\.mjs$/, '.wasm'));
  const realm = globalThis as { process?: unknown; WorkerGlobalScope?: unknown };
  const process = Object.getOwnPropertyDescriptor(realm, 'process');
  Object.defineProperty(realm, 'process', { value: undefined, configurable: true, writable: true });
  realm.WorkerGlobalScope = function WorkerGlobalScope() {};
  try {
    return (make as (options: object) => Promise<PhysX>)({ wasmBinary });
  } finally {
    delete realm.WorkerGlobalScope;
    if (process) Object.defineProperty(realm, 'process', process);
  }
}
