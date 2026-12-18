// The gate: a worker of the page's own between every sandbox and the page (./wire.ts has the picture).
//
// It speaks `ToGate` and `FromGate` with the main thread, which made it and believes it, and `Down`
// and `Up` with each sandbox over the port it is handed, which it believes in nothing. Every check of
// the wire is made here, on every message, before anything reaches the main thread: ./checks.ts holds
// them all and the account, ./ops.ts says what a node table may hold, and ./rule.ts is the rule the
// mesh of a block's outside is held to. This file only joins the three in a worker's scope, so that
// the tests can run the same checks with a table of their own.
//
// The rule is WASM and takes a moment to load. The worker does not wait for it at its top level,
// where the messages that come meanwhile could be lost: they are kept and handed to the gate in the
// order they came (`afterLoading` in ./rule.ts).
//
// PhysX is two files of the engine's own dependency. The gate has them when the first sandbox asks for
// them (the wire's rule 14), once, and gives each sandbox copies: a sandbox has no network and no origin
// to fetch from. Both are fetched from beside the page, as bytes: the gate is a worker, and the policy of
// a built page's files lets a worker fetch them but run no script of them. The dev server would answer a
// fetch of the JavaScript module with a module of its own making instead of the file, so there it comes as
// its text, in a part of the gate of its own that is loaded only then.
//
//   new Worker(new URL('./gate.ts', import.meta.url), { type: 'module' })

import { runGate } from './checks';
import type { GateScope } from './checks';
import { OPS, checkTable, tableBuffers, tableCost, tableTextures } from './ops';
import { afterLoading, place } from './rule';
import glueUrl from 'physx-js-webidl/physx-js-webidl.mjs?url';
import wasmUrl from 'physx-js-webidl/physx-js-webidl.wasm?url';

/** PhysX's JavaScript module and its WebAssembly, from the page's own origin. */
async function physics(): Promise<{ glue: Uint8Array; wasm: Uint8Array }> {
  const fetched = async (url: string) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  };
  const glue = import.meta.env.DEV
    ? import('physx-js-webidl/physx-js-webidl.mjs?raw').then(({ default: text }) => new TextEncoder().encode(text))
    : fetched(glueUrl);
  const [text, wasm] = await Promise.all([glue, fetched(wasmUrl)]);
  return { glue: text, wasm };
}

const scope = self as unknown as GateScope;
afterLoading(scope, () => runGate(scope, { OPS, checkTable, tableCost, tableTextures, tableBuffers, place, physics }));
