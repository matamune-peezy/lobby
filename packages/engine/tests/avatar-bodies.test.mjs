import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location ??= { search: '' };
const { Avatar } = await import('../extras/avatar/Avatar.ts');
const { compileAvatar, unpackAvatar } = await import('../extras/avatar/AvatarDesign.ts');
const { bodySample } = await import('../extras/avatar/AvatarBodies.ts');
const { BODIES, JOINTS, createRig, measure } = await import('../extras/avatar/AvatarSkeleton.ts');
const { Pose } = await import('../extras/avatar/AvatarPose.ts');
const { quadrupedPose } = await import('../extras/avatar/AvatarMotion.ts');
const { bakePoses, sampleRows, CYCLE } = await import('../extras/avatar/AvatarBake.ts');
const { paintPortrait } = await import('../extras/avatar/AvatarPortrait.ts');
const { avatarFormat, starterAvatar } = await import('../extras/avatar/AvatarKit.ts');

test('legacy drawings keep their original bytes and both plans round-trip to matching portraits', () => {
  const parts = [['head', '#123456', 'box', 0, 0, 0, 100, 200, 300]];
  const legacy = compileAvatar(parts);
  assert.deepEqual([...Buffer.from(legacy.code, 'base64')], [1, 4, 0, 18, 52, 86, 0, 0, 0, 20, 40, 60]);
  assert.equal(legacy.code, compileAvatar({ body: 'humanoid', parts }).code);
  const codes = new Set();
  for (let i = 0; i < 32; i++) {
    const d = compileAvatar(bodySample(i)), remote = unpackAvatar(d.code);
    codes.add(d.code);
    assert.equal(d.body, i % 4 === 1 ? 'quadruped' : 'humanoid');
    assert.ok(avatarFormat.includes(d.body));
    assert.equal(d.body, remote.body);
    assert.equal(d.legless, i % 4 === 2);
    assert.equal(d.legless, remote.legless);
    assert.equal(d.code, remote.code);
    assert.ok(d.scale.equals(remote.scale));
    assert.ok(d.bytes <= 900 && d.triangles <= 500);
    const local = new Uint8ClampedArray(64 * 64 * 4), peer = local.slice();
    paintPortrait(d, 0, 64, local);
    paintPortrait(remote, 0, 64, peer);
    assert.ok(local.some(n => n > 0));
    assert.deepEqual(local, peer);
  }
  assert.equal(codes.size, 32);
});

test('scales, body IDs, part budgets and joint names are validated for local and incoming drawings', () => {
  const sample = bodySample(1);
  for (const scale of [[49, 100, 100], [100, 151, 100], [99.5, 90, 90], [50, 50], null]) {
    assert.throws(() => compileAvatar({ ...sample, scale }), /scale/);
  }
  assert.throws(() => compileAvatar({ ...sample, body: 'unknown' }), /body/);
  assert.throws(() => compileAvatar({ ...sample, parts: [['tail6', '#000000', 'gem', 0, 0, 0, 10, 10, 10]] }), /joint/);
  assert.throws(() => compileAvatar({ ...sample, body: 'humanoid', scale: [100, 150, 100] }), /rest pose/);
  const packed = Buffer.from(compileAvatar(sample).code, 'base64');
  for (const [offset, value] of [[0, 3], [1, 2], [2, 49], [3, 151], [4, 0], [5, 17]]) {
    const bad = Buffer.from(packed);
    bad[offset] = value;
    assert.equal(unpackAvatar(bad.toString('base64')), undefined);
  }
  const triangle = ['head', '#336699', 'triangle', 0, 0, 0, 10, 0, 0, 0, 10, 0];
  const gem = ['hips', '#336699', 'gem', 0, 0, 0, 50, 50, 50];
  const parts = [...Array(60).fill(triangle), ...Array(5).fill(gem)];
  const full = compileAvatar({ ...sample, parts });
  assert.equal(full.bytes, 900);
  assert.equal(unpackAvatar(full.code).code, full.code);
  assert.throws(() => compileAvatar({ ...sample, parts: [...parts, gem] }), /900/);
  const larger = compileAvatar({ ...sample, parts: Array(63).fill(gem) });
  assert.equal(unpackAvatar(larger.code).triangles, 504);
});

test('a compact humanoid look is optional and leaves room for custom geometry', async () => {
  const { styles } = await import('../extras/avatar/AvatarLook.ts');
  assert.deepEqual(BODIES, ['humanoid', 'quadruped']);
  const starter = JSON.parse(starterAvatar);
  assert.equal('look' in starter, false);
  assert.equal(Buffer.from(compileAvatar(starter).code, 'base64')[0], 1);
  const base = { body: 'humanoid', parts: [], look: {} };
  const compact = compileAvatar(base);
  assert.equal(compact.bytes, 30);
  assert.equal(unpackAvatar(compact.code).code, compact.code);
  for (const cut of styles.cut) for (const coat of styles.coat) for (const legs of styles.legs) {
    const d = compileAvatar({ ...base, look: { cut, coat, legs } });
    assert.ok(d.triangles <= 492);
    const skin = d.geometry.attributes.skinIndex;
    assert.equal(Array.from({ length: skin.count }, (_, i) => skin.getX(i)).some(j => j >= 11), legs !== 'none');
    assert.ok(d.geometry.attributes.normal.array.every(Number.isFinite));
    d.geometry.dispose();
  }
  for (const look of [null, [], { skin: '#fee' }, { cut: 0 }, { legs: 'tail' }, { typo: 'sweep' }]) {
    assert.throws(() => compileAvatar({ ...base, look }));
  }
  assert.throws(() => compileAvatar({ ...base, body: 'quadruped' }), /humanoid/);
  const bytes = Buffer.from(compact.code, 'base64');
  for (let i = 0; i < bytes.length; i++) assert.equal(unpackAvatar(bytes.subarray(0, i).toString('base64')), undefined);
  for (const offset of [1, 26, 27, 28, 29]) {
    const bad = Buffer.from(bytes);
    bad[offset] = 255;
    assert.equal(unpackAvatar(bad.toString('base64')), undefined);
  }
  const extra = ['head', '#aa7733', 'gem', 0, 0, 0, 65, 45, 20];
  const decorated = compileAvatar({ ...base, parts: Array(10).fill(extra) });
  assert.equal(unpackAvatar(decorated.code).triangles, compact.triangles + 80);
  const oval = ['head', '#aa7733', 'oval', 0, 0, 0, 65, 45, 20, 32, 16];
  assert.throws(() => compileAvatar({ ...base, parts: Array(5).fill(oval) }), /5000/);
});

test('the new gaits use the same poses and joint ordering in the live rig and shared table', () => {
  const texture = bakePoses();
  const { data, width } = texture.image;
  const pose = new Pose();
  const occupied = new Set();
  const body = 'quadruped';
  const rig = createRig(measure(body));
  assert.equal(rig.skeleton.bones.length, 17);
  assert.deepEqual(rig.skeleton.bones.map(b => b.name), JOINTS);
  for (const [gait, speed, air] of [['rest', 0, false], ['move', 1.6, false], ['air', 0, true]]) {
    const rows = sampleRows(new THREE.Vector3(), CYCLE / 4, 0.25, speed, true, air, body);
    const row = rows.z ? rows.y : rows.x;
    assert.ok(!occupied.has(row));
    occupied.add(row);
    quadrupedPose(pose, gait, 0.25).apply(rig);
    rig.root.updateMatrixWorld(true);
    rig.skeleton.update();
    const offset = row * width * 4;
    assert.ok(rig.skeleton.boneMatrices.every((v, i) => Math.abs(data[offset + i] - v) < 1e-5));
  }
  rig.skeleton.dispose();
  texture.dispose();
});

test('local and remote wearers can change body plan and return to a ghost', () => {
  const input = { position: new THREE.Vector3(), left: null, right: null,
    head: { position: new THREE.Vector3(0, 1.6, 0), rotation: new THREE.Quaternion() } };
  for (const remote of [false, true]) {
    const a = new Avatar('abba', 0, remote);
    for (const i of [1, 2, 3, 0, 1]) {
      const design = compileAvatar(bodySample(i));
      a.wear(design);
      a.drive(input, 0.1, true);
      const mesh = a.object.children.find(c => c.isSkinnedMesh);
      assert.ok(mesh.scale.equals(design.scale));
      assert.equal(mesh.skeleton.bones.length, 17);
      mesh.skeleton.update();
      assert.ok(mesh.skeleton.boneMatrices.every(Number.isFinite));
      if (remote) {
        a.batch(10, false);
        a.drive(input, 0.1, true);
        assert.equal(a.rigged, false);
        a.batch(3, false);
        a.drive(input, 0.1, true);
        assert.ok(a.rigged);
      }
    }
    a.wear();
    a.drive(input, 0.1, false);
    assert.ok(a.ghost);
    a.dispose();
  }
});
