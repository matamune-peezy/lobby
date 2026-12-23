import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { JOINTS, JOINT } = await import('../extras/avatar/AvatarSkeleton.ts');
const { Pose } = await import('../extras/avatar/AvatarPose.ts');
const { sector } = await import('../ui/EmoteWheel.ts');
const { loadEmotes, unpackEmote } = await import('../extras/avatar/EmoteDesign.ts');
const { stock, starterEmotes } = await import('../extras/avatar/EmoteKit.ts');
const source = readFileSync(new URL('../sandbox/inside/emotes.js', import.meta.url), 'utf8');
const bake = new Function(source + '\nreturn bakeEmotes;')();
const sample = starterEmotes.replace('/*', '').replace('*/', '');
const compile = code => loadEmotes(bake(code, JOINTS));

test('eight directions from north clockwise and a centre where nothing is chosen', () => {
  for (let i = 0; i < 8; i++) {
    const theta = i * Math.PI / 4;
    assert.equal(sector(80 * Math.sin(theta), -80 * Math.cos(theta)), i);
  }
  assert.equal(sector(9, 10), -1);
});

test('the example round trips and interpolates without disturbing the legs', () => {
  assert.equal(compile(starterEmotes).size, 0);
  const clip = compile(sample).get(3);
  assert.ok(clip.fullBody && clip.loop);
  const pose = new Pose();
  for (let i = 0; i <= 120; i++) {
    const t = i / 60;
    clip.animate(pose.reset(), t);
    const sway = Math.sin(t * Math.PI * 2);
    assert.ok(Math.abs(pose.hips.x - 0.12 * sway) < 0.003);
    assert.ok(Math.abs(pose.rotations[JOINT.spine * 4 + 2] - Math.sin(0.2 * sway)) < 0.008);
    assert.ok(!pose.has('leftUpperLeg'));
  }
});

test('all built-in gestures give finite rotations on the shared skeleton', () => {
  const pose = new Pose();
  assert.deepEqual(stock.map(clip => clip.id), [1, 2, 3, 4, 5, 6, 7, 8, 17, 18]);
  for (const clip of stock) for (let n = 0; n <= 30; n++) {
    clip.animate(pose.reset(), clip.duration * n / 30);
    assert.ok(pose.rotations.every(Number.isFinite));
    assert.ok(JOINTS.some(joint => pose.has(joint)));
  }
});

test('a bad save rejects duplicate slots, excess motion, changing joints and nonfinite values', () => {
  assert.throws(() => compile(sample + sample), /slot/);
  assert.throws(() => compile(sample.replace('spine', 'tail')), /Unknown joint/);
  assert.throws(() => compile(sample.replace('0.4 * sway', 'NaN')), /invalid rotation/);
  assert.throws(() => compile(sample.replace('0.12 * sway', '0.8')), /hip offset/);
  assert.throws(() => compile(sample.replace('pose.moveHips', 'if (t > 0) pose.moveHips')), /same joints/);
  assert.throws(() => compile(sample.replace('duration: 2', 'duration: 10').replace('Math.PI * 2', 'Math.PI * 19')), /4096/);
});

test('the peer decoder bounds every track and rejects corrupt clips', () => {
  const { bytes } = compile(sample).get(3);
  for (const bad of [bytes.subarray(0, 3), bytes.subarray(0, -1), new Uint8Array(4097),
    bytes.with(0, 2), bytes.with(1, 4), bytes.with(4, 255), bytes.with(5, 1), bytes.with(6, 2), bytes.with(13, 0)]) {
    assert.throws(() => unpackEmote(bad), /Invalid emote/);
  }
});
