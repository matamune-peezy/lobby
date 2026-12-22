// Each body occupies a range of rows in one shared table of joint transforms.
// All rows are in body space, independent of the person's place and yaw.
import * as THREE from 'three/webgpu';
import { groundPose, runWeight } from './AvatarGait';
import { FloatMotion } from './AvatarFloat';
import { Pose } from './AvatarPose';
import { quadrupedPose, GAITS } from './AvatarMotion';
import { createRig, EYE_HEIGHT, JOINT, JOINTS, measure, type Body } from './AvatarSkeleton';

const FRAMES = 48;
export const CYCLE = Math.PI * 2 / 1.65;
// Keep the four directions in one shared texture. Each has the same three
// speeds at the same phases, so the crowd shader still reads only two rows.
const speeds = [1.6, 3, 6];
const directions = [[1, 0], [-1, 0], [0, -1], [0, 1]];
const ground = directions.flatMap(([f, s]) => speeds.map(speed => ({ speed, forward: f * speed, strafe: s * speed })));
const airStart = 1 + ground.length;
const clips = [{ speed: 0, forward: 0, strafe: 0 }, ...ground,
  ...[0, 6, 0, 6].map(speed => ({ speed, forward: speed, strafe: 0 }))];
const forward = new THREE.Vector3(0, 0, -1), right = new THREE.Vector3(1, 0, 0);

export function bakePoses(): THREE.DataTexture {
  const rig = createRig(measure());
  const width = JOINTS.length * 4;
  const total = clips.length + GAITS.length;
  const data = new Float32Array(width * 4 * FRAMES * total);
  const pose = new Pose(), wrap = new Pose();
  const rotation = new THREE.Quaternion(), identity = new THREE.Quaternion();
  const head = new THREE.Vector3();
  for (const [index, clip] of clips.entries()) {
    const velocity = new THREE.Vector3(0, 0, -clip.speed);
    const float = new FloatMotion(rig.measure);
    const high = index >= airStart + 2;
    const motion = { ...clip, time: 0, phase: 0, seed: 0 };
    function sample(out: Pose, time: number, delta: number) {
      out.reset();
      motion.time = time;
      if (index < airStart) groundPose(out, motion, runWeight(clip.speed));
      else float.pose(out, motion, velocity, forward, right, high ? 3 : EYE_HEIGHT, delta, high ? 1 : 0);
    }
    // Settle the hanging limbs, then crossfade the non-periodic sways into a loop.
    sample(pose, 0, 1);
    for (let f = 0; f < FRAMES; f++) {
      motion.phase = f / FRAMES;
      sample(pose, motion.phase * CYCLE, 0);
      sample(wrap, (motion.phase - 1) * CYCLE, 0);
      pose.blend(wrap, motion.phase).apply(rig);
      // As in a live float, anchor the head above the feet and take the bank
      // out of its rotation. Grounded strides already have their own bob.
      if (index >= airStart) {
        const { chest, neck, head: skull, hips } = rig.bones;
        chest.getWorldQuaternion(rotation).invert();
        neck.quaternion.slerpQuaternions(identity, rotation, 0.4);
        skull.quaternion.copy(neck.quaternion).invert().multiply(rotation);
        skull.getWorldPosition(head);
        hips.position.sub(head).add(rig.measure.joints[JOINT.head]);
      }
      rig.root.updateMatrixWorld(true);
      rig.skeleton.update();
      data.set(rig.skeleton.boneMatrices!, (index * FRAMES + f) * width * 4);
    }
  }
  rig.skeleton.dispose();
  const animal = createRig(measure('quadruped'));
  let row = clips.length * FRAMES;
  for (const gait of GAITS) {
    for (let f = 0; f < FRAMES; f++) {
      quadrupedPose(pose, gait, f / FRAMES).apply(animal);
      animal.root.updateMatrixWorld(true);
      animal.skeleton.update();
      data.set(animal.skeleton.boneMatrices!, row++ * width * 4);
    }
  }
  animal.skeleton.dispose();
  const texture = new THREE.DataTexture(data, width, FRAMES * total, THREE.RGBAFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

/** Two rows and a weight. Gaits share the same stride. Drifting limbs follow a
 * separate clock so two people moving together can be at different poses. */
export function sampleRows(out: THREE.Vector3, time: number, stride: number, speed: number, floating: boolean,
  high: boolean, body: Body = 'humanoid', forward = speed, strafe = 0) {
  const cycle = time / CYCLE;
  const sway = Math.floor((cycle - Math.floor(cycle)) * FRAMES);
  const step = Math.floor((stride - Math.floor(stride)) * FRAMES);
  if (body !== 'humanoid') {
    const start = clips.length * FRAMES;
    const air = start + 2 * FRAMES + sway;
    if (high) return out.set(air, air, 0);
    return out.set(start + sway, start + FRAMES + step, THREE.MathUtils.smoothstep(speed, 0.1, 1));
  }
  if (floating) {
    const a = (airStart + (high ? 2 : 0)) * FRAMES + sway;
    return out.set(a, a + FRAMES, Math.min(1, speed / 6));
  }
  const direction = Math.abs(strafe) > Math.abs(forward) ? (strafe < 0 ? 2 : 3) : (forward < 0 ? 1 : 0);
  const walk = (1 + direction * speeds.length) * FRAMES + step;
  const jog = walk + FRAMES;
  if (speed < 0.82) return out.set(sway, walk, THREE.MathUtils.smoothstep(speed, 0.04, 0.82));
  if (speed < speeds[1]) return out.set(walk, jog, THREE.MathUtils.smoothstep(speed, 1.8, speeds[1]));
  return out.set(jog, jog + FRAMES, THREE.MathUtils.smoothstep(speed, speeds[1], speeds[2]));
}
