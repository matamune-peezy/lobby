// Alternate body plans reuse the humanoid matrix slots. Both the live rig and
// the crowd texture sample these same periodic motions, in turns.
import type { Pose } from './AvatarPose';
import { SIDES, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg } from './AvatarSkeleton';

export const GAITS = ['rest', 'move', 'air'] as const;
export type Gait = typeof GAITS[number];

export function quadrupedPose(pose: Pose, gait: Gait, phase: number): Pose {
  pose.reset();
  const t = phase * Math.PI * 2;
  const wave = Math.sin(t), sway = Math.cos(t);
  const moving = gait === 'move', flying = gait === 'air';
  // Diagonal pairs trot together. Flex the lower joint on the return
  // swing and counter-rotate the paw so its sole meets the ground flat.
  const swing = moving ? 0.53 * wave : flying ? 0.12 * wave : 0;
  const dip = moving ? 0.61 * (Math.cos(swing) - 1) : 0;
  pose.moveHips(0, dip + (flying ? 0.05 * wave : 0), 0);
  pose.set('neck', moving ? 0.07 * Math.cos(2 * t) : 0.04 * wave, 0.07 * sway);
  for (const side of SIDES) {
    const fore = swing * side + (flying ? 0.82 : 0);
    const hind = -fore;
    const knee = moving ? 0.58 * Math.max(0, side * sway) : flying ? 0.38 : 0;
    const hock = moving ? 0.58 * Math.max(0, -side * sway) : flying ? 0.38 : 0;
    pose.set(upperArm(side), fore + knee / 2).set(lowerArm(side), -knee).set(hand(side), knee / 2 - fore);
    pose.set(upperLeg(side), hind - hock / 2).set(lowerLeg(side), hock).set(foot(side), -hock / 2 - hind);
  }
  return pose;
}
