// The numbers and names the fetcher copies from the wire between a program and its world
// (packages/engine/sandbox/wire.ts), which the host cannot import, as it is built without a browser's types,
// are the wire's own.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WIRE_NUMBERS } from '../src/fetcher.ts';

const wire = await import('../../../packages/engine/sandbox/wire.ts');

test('every number and name the fetcher copies is the wire\'s', () => {
  for (const [name, copied] of Object.entries(WIRE_NUMBERS)) {
    assert.ok(name in wire, `the wire has no ${name}`);
    if (copied instanceof RegExp) assert.equal(copied.source, wire[name].source, name);
    else assert.deepEqual(copied, wire[name], name);
  }
});
