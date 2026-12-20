import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

const { look, small, detailed, outfits } = await import('../extras/avatar/AvatarAnime.ts');
const { AvatarDetail } = await import('../extras/avatar/AvatarDetail.ts');
const { JOINTS } = await import('../extras/avatar/AvatarSkeleton.ts');
const { DESIGN_BYTES, TRIANGLES } = await import('../extras/avatar/AvatarDesign.ts');

test('the wardrobe fits one skeleton and every outfit has a bounded crowd mesh', () => {
  const codes = new Set();
  for (let i = 0; i < 32; i++) {
    const recipe = look(i);
    codes.add(small(recipe).code);
    for (const outfit of outfits) {
      const dressed = look(i, outfit);
      assert.deepEqual(dressed, { ...recipe, outfit });
      const design = small(dressed);
      assert.ok(design.bytes <= DESIGN_BYTES);
      assert.ok(design.triangles <= TRIANGLES);
    }
    const g = detailed(recipe);
    assert.ok(g.index.count / 3 <= 16000);
    assert.equal(g.groups.length, 0);
    for (const a of Object.values(g.attributes)) assert.ok(a.array.every(Number.isFinite));
    const { skinIndex, skinWeight, position } = g.attributes;
    assert.ok(g.index.array.every((i) => i < position.count));
    const used = new Set();
    for (let j = 0; j < position.count; j++) {
      assert.equal(skinWeight.getX(j) + skinWeight.getY(j), 1);
      if (skinWeight.getX(j)) used.add(skinIndex.getX(j));
      if (skinWeight.getY(j)) used.add(skinIndex.getY(j));
    }
    assert.deepEqual(used, new Set(JOINTS.keys()));
  }
  assert.equal(codes.size, 32);
});

test('coat variants have different crowd uploads and identical close geometry', () => {
  const a = look(5),
    b = look(37);
  assert.notEqual(small(a).code, small(b).code);
  const first = detailed(a),
    second = detailed(b);
  assert.ok(first.attributes.surface.array.includes(-1));
  for (const [key, attr] of Object.entries(first.attributes)) {
    assert.deepEqual(second.attributes[key].array, attr.array);
  }
});

test('only one new close mesh per frame, shared by recipe, bounded and released on exit', () => {
  const detail = new AvatarDetail();
  const eye = new THREE.Vector3();
  let made = 0,
    released = 0;
  const person = (index, distance) => {
    const design = small(look(index));
    detail.recipes.set(design, {
      template: index,
      coat: 0xffffff,
      build() {
        made++;
        const g = new THREE.BufferGeometry();
        g.addEventListener('dispose', () => released++);
        return g;
      },
    });
    return {
      design,
      object: { position: new THREE.Vector3(0, 0, distance), visible: true },
      useGeometry(g) {
        this.geometry = g ?? this.design.geometry;
      },
    };
  };
  const draw = (people, showcase = false) => {
    for (const avatar of people) detail.consider(avatar, eye, showcase);
    detail.draw(eye, undefined, showcase);
  };
  const twins = [person(0, 2), person(0, 3)];
  draw(twins);
  assert.equal(made, 1);
  assert.equal(detail.count, 2);
  assert.equal(twins[0].geometry, twins[1].geometry);
  const lineup = Array.from({ length: 32 }, (_, i) => person(i, 12));
  draw(lineup);
  assert.equal(detail.count, 0);
  assert.equal(twins[0].geometry, twins[0].design.geometry);
  for (let i = 1; i < 32; i++) {
    draw(lineup, true);
    assert.equal(made, i + 1);
  }
  assert.equal(detail.count, 32);
  lineup.forEach((avatar, i) => (avatar.object.position.z = 4 - i / 10));
  draw(lineup);
  assert.equal(detail.count, 8);
  assert.equal(lineup[0].geometry, lineup[0].design.geometry);
  assert.notEqual(lineup[31].geometry, lineup[31].design.geometry);
  for (let i = 32; i < 52; i++) draw([person(i, 2)]);
  assert.equal(released, made - 40);
  detail.dispose();
  assert.equal(made, released);
  assert.equal(detail.count, 0);
});
