import type { ToGate } from 'mv-engine/sandbox/wire';

/**
 * Has this gate hold every sandbox to the rules of a block's host. The page opens visitors' sandboxes alone, and at
 * `mv-host` the same rules run in Node (packages/engine/sandbox/hostside/gate-thread.ts): this is how a test tries them
 * in a browser. Put it around a gate before the sandboxes have it.
 */
export function hostGate(gate: Worker): Worker {
  const post = gate.postMessage.bind(gate) as (message: ToGate, moved: Transferable[]) => void;
  const asHost = (message: ToGate, moved: Transferable[] = []): void => post(message.t === 'open' ? { ...message, start: { ...message.start, role: 'host' } } : message, moved);
  gate.postMessage = asHost as Worker['postMessage'];
  return gate;
}
