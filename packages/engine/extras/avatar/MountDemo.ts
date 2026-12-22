// `?mountdemo` in the address: made-up people around the start, to see mounts by as others ride them. Nothing of them goes
// over the network. They are told of as peers are: a pose eight times a second, and the packed bytes of a mount.
import * as THREE from 'three';
import type { World } from '../../World';
import { compileAvatar } from './AvatarDesign';
import { EYE_HEIGHT } from './AvatarSkeleton';
import { rearedEye } from './Mount';
import { compileMount, unpackMount } from './MountDesign';
import { motorbike } from './MountKit';

const EVERY_MS = 125;
const looks = [
  { hair: '#ffd27a', cloth: '#5a2f63', cut: 'long', coat: 'tunic' }, { hair: '#e8ecf5', cloth: '#273a34', cut: 'crop', eyes: 'calm' },
  { hair: '#2b2a3a', cloth: '#a33b3b', cut: 'bob', coat: 'mantle' }, { hair: '#5fc7b5', cloth: '#30343f', cut: 'twins' }, undefined,
];
/** Where somebody is `t` seconds on, from the middle of it all: x, z, the way they face, and how far the front of their mount is up. */
type Way = (t: number) => [number, number, number, number?];
const { smoothstep } = THREE.MathUtils;
const round = (radius: number, speed: number, turned = 0): Way => (t) => {
  const angle = (speed / radius) * t;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius, Math.PI - angle + turned];
};
const ways: [Way, boolean][] = [
  [round(17, 14), true],
  // One long slide, its front to the inside.
  [round(9, 10, -0.7), true],
  // Off and up on the back wheel, hard on the brakes and up on the front one, a while with a foot down, and back.
  [(t) => {
    const cycle = t % 14, back = cycle >= 7, s = cycle % 7;
    const gone = s < 2 ? 3.5 * s * s : s < 3 ? 14 + 14 * (s - 2) : Math.min(40.25, 28 + 14 * Math.min(s - 3, 1.75) - 4 * Math.min(s - 3, 1.75) ** 2);
    const rear = 0.75 * smoothstep(s, 0.9, 1.4) * (1 - smoothstep(s, 2.7, 3)) - 0.5 * smoothstep(s, 3.3, 3.7) * (1 - smoothstep(s, 4.3, 4.7));
    return [back ? 24 : 21, back ? gone - 26 : 14 - gone, back ? Math.PI : 0, rear];
  }, true],
  [round(5, 1.4), false],
  // A bare ghost, wide round everybody.
  [round(30, 19), true],
];

export function startMountDemo(world: World): (delta: number) => void {
  const { entities, avatars, graphics } = world;
  const { x, z } = graphics.rig.position;
  if (!avatars.worn) avatars.wear(compileAvatar({ body: 'humanoid', look: {}, parts: [] }));
  const { code } = compileMount(motorbike.look);
  const turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const people = ways.map(([way, rides], i) => {
    const peer = `de${i}`.padEnd(32, '0');
    entities.peerJoined(peer, `${i}c`.repeat(32));
    const { avatar } = entities.people.get(peer)!;
    if (looks[i]) avatar.wear(compileAvatar({ body: 'humanoid', look: looks[i], parts: [] }));
    const design = rides ? unpackMount(code) : undefined;
    world.mounts.put(avatar, design);
    return { peer, way, design, sent: 0 };
  });
  return () => {
    const now = performance.now();
    for (const one of people) {
      if (now - one.sent < EVERY_MS) continue;
      one.sent = now;
      const t = now / 1000, [px, pz, yaw, rear = 0] = one.way(t), [ax, az] = one.way(t - 0.02), [bx, bz] = one.way(t + 0.02);
      const [height, behind] = one.design ? rearedEye(one.design, rear) : [EYE_HEIGHT, 0];
      const pose = new Float32Array(29);
      pose.set([x + px, 0, z - 14 + pz, (bx - ax) / 0.04, 0, (bz - az) / 0.04, x + px + Math.sin(yaw) * behind, height, z - 14 + pz + Math.cos(yaw) * behind]);
      turn.setFromAxisAngle(up, yaw).toArray(pose, 9);
      entities.peerPose(one.peer, pose, now, EVERY_MS);
    }
  };
}
