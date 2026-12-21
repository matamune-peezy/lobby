// The street's mirror and its lamps: what is drawn twice in one geometry, what is written to the GPU, and where lamps
// stand. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import './resolve-ts.mjs';

const { reflected } = await import('../extras/block/ClientShapeGeometry.ts');
const { StageGeometry } = await import('../extras/block/ClientStageGeometry.ts');
const { createLamps, lampsAround } = await import('../extras/world/lamps.ts');
const { ClientGraphics } = await import('../systems/ClientGraphics.ts');

test('a shape is drawn with its reflection, whose triangles face outwards once turned over', () => {
  for (const template of [new T.BoxGeometry(), new T.CylinderGeometry(1, .5, 1, 8), new T.BoxGeometry().toNonIndexed()]) {
    const { attributes: { position, normal, side }, index } = reflected(template);
    const corners = template.index?.count ?? template.attributes.position.count;
    assert.equal(index.count, 2 * corners);
    const at = (i) => new T.Vector3().fromBufferAttribute(position, i).multiply(new T.Vector3(1, side.getX(i), 1));
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k));
      const below = i >= corners;
      for (const k of [a, b, c]) assert.equal(side.getX(k), below ? -1 : 1);
      const face = at(b).sub(at(a)).cross(at(c).sub(at(a)));
      const out = new T.Vector3().fromBufferAttribute(normal, a).multiply(new T.Vector3(1, side.getX(a), 1));
      if (face.length() > 1e-6) assert.ok(face.dot(out) > 0, `triangle ${i / 3} faces inwards`);
    }
  }
});

function street() {
  const meshes = new Set();
  const geometry = new StageGeometry({ add: (o) => meshes.add(o), remove: (o) => meshes.delete(o) }, new T.MeshBasicMaterial());
  const view = new T.PerspectiveCamera(60, 1, .05, 2000);
  view.position.y = 2;
  const put = (x, y, z) => geometry.instance(`${x},${y},${z}`, 0, { kind: 0, finish: 0, colour: 0, values: [0, 0, 0, 1, 1, 1] },
    new T.Vector3(x, y, z), new T.Box3(new T.Vector3(-500, 0, -500), new T.Vector3(500, 100, 500)), true, { start: 0, end: 1 });
  const look = (pitch, yaw = 0) => {
    view.rotation.set(pitch, yaw, 0, 'YXZ');
    view.updateMatrixWorld();
    geometry.update(view, false);
    return [...meshes][0];
  };
  return { geometry, put, look };
}

test('looking down, what the ground mirrors from above the picture is drawn, and only while it mirrors', () => {
  const { geometry, put, look } = street();
  put(0, 1, -20);
  put(0, 20, -20);
  assert.equal(look(-.5).count, 2, 'the high one shows in the ground alone');
  put(0, 80, -80);
  assert.equal(look(-.5).count, 3);
  put(0, 95, -95);
  assert.equal(look(-.5).count, 3, 'too far off for the ground to mirror');
  geometry.mirrors = false;
  const mesh = look(-.5);
  assert.equal(mesh.count, 1);
  assert.equal(mesh.geometry.drawRange.count, mesh.geometry.index.count / 2);
  geometry.mirrors = true;
  assert.equal(look(-.5).count, 3);
  assert.equal(mesh.geometry.drawRange.count, Infinity);
});

test('the camera alone writes nothing anew while the same instances are in view', () => {
  const { put, look } = street();
  const handle = put(0, 1, -20);
  put(60, 1, 0);
  const { version } = look(0).instanceMatrix;
  assert.equal(look(.01).instanceMatrix.version, version);
  handle.move(new T.Vector3(1, 1, -20), new T.Box3(new T.Vector3(-500, 0, -500), new T.Vector3(500, 100, 500)));
  const moved = look(.01).instanceMatrix;
  assert.ok(moved.version > version);
  assert.equal(moved.array[12], 1);
  // Another one in the same place of the buffer.
  const other = look(0, -Math.PI / 2).instanceMatrix;
  assert.equal(other.array[12], 60);
});

test('lamps stand on both curbs every 32 m, off the crossings, and by the margin of an area', () => {
  const pairs = (list) => list.flatMap((v, i) => (i % 2 ? [] : [[v, list[i + 1]]]));
  const open = pairs(lampsAround(0, 0, [], 60));
  assert.deepEqual(open.filter(([x, z]) => Math.abs(x) === 9).map(String).sort(), ['-9,-32', '-9,32', '9,-32', '9,32']);
  assert.equal(open.length, 8);
  assert.equal(new Set(open.map(String)).size, open.length);
  assert.ok(pairs(lampsAround(1000, -700, [], 240)).every(([x, z]) => Math.hypot(x - 1000, z + 700) <= 240));
});

test('the lamps are picked anew only when the camera has gone some way or the mirror changes', () => {
  const lamps = createLamps(), none = [];
  lamps.follow(0, 0, none);
  const { place } = lamps.mesh.geometry.attributes, { version } = place, count = lamps.mesh.geometry.instanceCount;
  assert.ok(count > 40 && count < 256, `${count} lamps`);
  lamps.follow(10, 10, none);
  assert.equal(place.version, version);
  lamps.follow(40, 0, none);
  assert.ok(place.version > version);
  lamps.mirrors = false;
  lamps.follow(40, 0, none);
  assert.ok(lamps.mesh.geometry.instanceCount < count / 2);
  assert.equal(lamps.mesh.geometry.drawRange.count, lamps.mesh.geometry.index.count / 2);
});

test('buildings are mirrored by themselves with WebGPU and a mouse alone, and as the graphics quality says', () => {
  const was = globalThis.matchMedia;
  try {
    for (const [backend, touch, auto] of [['webgpu', false, true], ['webgpu', true, false], ['webgl2', false, false]]) {
      globalThis.matchMedia = () => ({ matches: touch });
      const graphics = new ClientGraphics({});
      graphics.backend = backend;
      assert.equal(graphics.mirrors, auto, `${backend} ${touch}`);
      graphics.setQuality('high');
      assert.equal(graphics.mirrors, true);
      graphics.setQuality('low');
      assert.equal(graphics.mirrors, false);
    }
  } finally {
    globalThis.matchMedia = was;
  }
});
