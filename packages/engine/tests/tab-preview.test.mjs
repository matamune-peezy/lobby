// The pictures a tab takes of the block it hosts (../extras/tab/TabPreview.ts): which views, and what preview.json may
// ask for. The pictures themselves need a browser and are taken in apps/web/tests/own-block.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { MAX_VIEWS, askedViews, standardViews } = await import('../extras/tab/TabPreview.ts');

const bytes = (value) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const inBox = ([x, y, z], [sx, sy, sz]) => Math.abs(x) < sx / 2 && Math.abs(z) < sz / 2 && y > 0 && y < sy;

test('every block is pictured from the street before its door, from just inside it, and from above, looking at it', () => {
  const size = [12, 6, 20];
  for (const [side, out] of [['+z', [0, 1]], ['-z', [0, -1]], ['+x', [1, 0]], ['-x', [-1, 0]]]) {
    const views = standardViews(size, side);
    assert.deepEqual([...views.keys()], ['outside', 'inside', 'overhead']);
    const [ox, , oz] = views.get('outside');
    assert.ok(!inBox(views.get('outside'), size) && ox * out[0] + oz * out[1] > 0, `${side}: the street is on the door's side`);
    assert.ok(inBox(views.get('inside'), size), `${side}: the inside is in the box`);
    const overhead = views.get('overhead');
    assert.ok(overhead[1] > size[1] && overhead[4] < -20, `${side}: from above, looking down`);
    for (const [name, [x, , z, yaw]] of views) {
      // Each looks towards the middle: the way it faces and the way to the middle are less than 90 degrees apart.
      const radians = (yaw * Math.PI) / 180;
      const facing = [-Math.sin(radians), -Math.cos(radians)];
      assert.ok(facing[0] * -x + facing[1] * -z > 0, `${side} ${name}: it looks away from the block`);
    }
  }
});

test('preview.json adds the views it names, and says what is wrong with the rest', () => {
  assert.deepEqual(askedViews(undefined), { views: new Map(), wrong: [] });
  const { views, wrong } = askedViews(bytes({ views: { bar: { from: [2, 1.6, 3], at: [0, 1.6, 3], fov: 50 }, 'up-high': { from: [0, 10, 0], at: [0, 0, -1] } } }));
  assert.deepEqual(wrong, []);
  assert.deepEqual([...views.keys()], ['bar', 'up-high']);
  const [x, y, z, yaw, pitch, fov] = views.get('bar');
  assert.deepEqual([x, y, z, Math.round(yaw), Math.round(pitch), fov], [2, 1.6, 3, 90, 0, 50]);
  assert.equal(views.get('up-high')[5], 70);
  assert.ok(views.get('up-high')[4] < -80);

  assert.match(askedViews(bytes('{')).wrong[0], /^preview\.json: /);
  assert.deepEqual(askedViews(bytes([])).wrong, ['preview.json: it holds no object "views"']);
  const bad = askedViews(bytes({ views: { Big: {}, inside: { from: [0, 0, 0], at: [1, 0, 0] }, a: { from: [0, 0], at: [1, 0, 0] }, b: { from: [0, 0, 0], at: [1, 0, 0], fov: 200 } } }));
  assert.equal(bad.views.size, 0);
  assert.equal(bad.wrong.length, 4);
  const many = Object.fromEntries(Array.from({ length: MAX_VIEWS + 2 }, (_, n) => [`v${n}`, { from: [0, 1, 0], at: [0, 1, -1] }]));
  const capped = askedViews(bytes({ views: many }));
  assert.equal(capped.views.size, MAX_VIEWS);
  assert.equal(capped.wrong.length, 2);
});
