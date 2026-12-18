import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, checkShapes } from '../wasm/mv_mesh_web.js';
import '../sandbox/inside/writer.js';
const { MeshBuilder } = globalThis.__mv_writer;
import { readShapes } from '../extras/block/ExteriorShapes.ts';

initSync({ module: readFileSync(new URL('../wasm/mv_mesh_web_bg.wasm', import.meta.url)) });
const size = [20, 32, 20];

test('the writer, binary check and reader agree on all five shapes', () => {
  const made = new MeshBuilder()
    .box(0, 1, 0,20, 2, 20,0x244080,'matte')
    .beam([-5, 3, 0], [5, 15, 0], 1, 1,0x334455,'metal')
    .cylinder([2, 0, 3], [2, 10, 3], 2, 0,0xabcdef,'glass')
    .ellipsoid([-2, 9, 2], [2, 4, 1],0x007788,'emissive')
    .extrusion([[-4, 1], [3, -4], [1, 3]], 1, 12,0x855411,'windows')
    .finish();
  const bytes = new Uint8Array(made.buffer);
  const { shapes, triangles } = readShapes(bytes, size);
  assert.deepEqual(shapes.map(s => [s.kind, s.finish]), [[0,0],[1,1],[2,2],[3,3],[4,4]]);
  assert.equal(triangles, 12 + 12 + 32 + 288 + 8);
  assert.equal(shapes[2].colour, 0xabcdef);
  assert.deepEqual(shapes[4].values, [1,12,-4,1,3,-4,1,3]);
  assert.equal(checkShapes(bytes, ...size), triangles);
});

test('a forged record is refused independently of the writer', () => {
  const made = new MeshBuilder().box(0,1,0,1,1,1,0,'matte').finish();
  const bytes = new Uint8Array(made.buffer);
  assert.throws(() => readShapes(bytes, [20, 32.01, 20]));
  for (const i of [0,1,5,9,13]) {
    const bad = bytes.slice();
    bad[i] = 127;
    assert.throws(() => readShapes(bad, size));
  }
  assert.throws(() => readShapes(bytes.subarray(0, -1), size));
  const excess = new Uint8Array(513 * bytes.length);
  for (let i = 0; i < 513; i++) excess.set(bytes, i * bytes.length);
  assert.throws(() => readShapes(excess, size));
});
