// What a host's transport (../extras/transport/NodeTransport.ts) asks of the WebRTC library, and what it must not ask: the library can
// crash the whole process on a report it makes while its connection is being closed. That happens once in
// some ten thousand links, so it is not waited for here. Instead the library is replaced by itself with a
// connection that writes down what is asked of it, and what is asked is held to what is known to be safe.
//
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const RECORDING = 'mv-test:recording';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node-datachannel' && context.parentURL?.endsWith('/extras/transport/NodeTransport.ts')) {
      return { url: `${RECORDING}?${nextResolve(specifier, context).url}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith(RECORDING)) return nextLoad(url, context);
    const source = `
      import * as library from ${JSON.stringify(url.slice(RECORDING.length + 1))};
      export const { cleanup } = library;
      export const asked = new Set();
      export const made = [];
      export const setSctpSettings = (settings) => { made.push(settings); library.setSctpSettings(settings); };
      export class PeerConnection extends library.PeerConnection {
        constructor(...given) { super(...given); made.push('connection'); }
      }
      for (const name of Object.getOwnPropertyNames(library.PeerConnection.prototype).filter((name) => /^on[A-Z]/.test(name))) {
        Object.defineProperty(PeerConnection.prototype, name, { value(...given) { asked.add(name); return library.PeerConnection.prototype[name].apply(this, given); } });
      }
      globalThis.mvAsked = asked;
      globalThis.mvMade = made;
    `;
    return { format: 'module', source, shortCircuit: true };
  },
});

const { createNodeTransport } = await import('../extras/transport/NodeTransport.ts');

test('the library is asked for the three reports that are listened to, and for no other', async () => {
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  transport.start(new Proxy({}, { get: () => () => {} }), { blobLowMark: 65_536 });
  transport.openLink('a'.repeat(64), true);
  assert.deepEqual(transport.links(), { open: 0, opening: 1 });
  await transport.close();
  assert.deepEqual([...globalThis.mvAsked].sort(), ['onDataChannel', 'onLocalCandidate', 'onStateChange']);
});

test('the library is told how links send before the first connection is made', async () => {
  globalThis.mvMade.length = 0;
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  await transport.close();
  assert.deepEqual(globalThis.mvMade.slice(0, 2), [{ maxBurst: 64, initialCongestionWindow: 32, minRetransmitTimeout: 1000 }, 'connection']);
});
