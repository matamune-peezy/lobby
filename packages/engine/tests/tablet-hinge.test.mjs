import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TabletHinge } from '../ui/TabletHinge.ts';

for (const portrait of [false, true]) {
  const axis = portrait ? 'horizontal' : 'vertical';
  test(`${axis} hinge resists the lift, seats flat and transfers the stop to the grip`, () => {
    const hinge = new TabletHinge();
    hinge.advance(220, portrait);
    assert.equal(hinge.angle, 0);
    let previous = 0, stop;
    for (let ms = 230; ms <= 1200; ms += 10) {
      hinge.advance(ms, portrait);
      assert.ok(hinge.angle >= previous && hinge.angle <= Math.PI);
      assert.ok(Math.abs(hinge.wrist) < .04);
      if (ms === 530) assert.ok(Math.abs(hinge.angle - Math.PI / 2) < .25);
      if (hinge.angle === Math.PI) stop ??= ms;
      if (ms === stop + 30) assert.ok(hinge.wrist < -.005);
      previous = hinge.angle;
    }
    assert.ok(stop > 700 && stop < 1000);
    assert.ok(Math.abs(hinge.wrist) < .001);
  });

  test(`${axis} hinge reaches the same pose across frame rates and dropped frames`, () => {
    for (const ms of [350, 515, 750, 875, 1030]) {
      const once = new TabletHinge();
      once.advance(ms, portrait);
      for (const fps of [15, 30, 60, 144]) {
        const hinge = new TabletHinge();
        for (let t = 0; t < ms; t += 1000 / fps) hinge.advance(t, portrait);
        hinge.advance(ms, portrait);
        assert.equal(hinge.angle, once.angle);
        assert.equal(hinge.wrist, once.wrist);
      }
    }
  });
}

test('reopening clears momentum and skipped motion is already at rest', () => {
  const hinge = new TabletHinge();
  hinge.advance(410, false);
  hinge.reset();
  hinge.advance(200, true);
  assert.equal(hinge.angle, 0);
  assert.equal(hinge.wrist, 0);
  hinge.advance(500, true);
  assert.ok(hinge.angle > 0);
  hinge.advance(Infinity, true);
  assert.equal(hinge.angle, Math.PI);
  assert.equal(hinge.wrist, 0);
});
