// Animations, as code.
//
// An animation is a function that writes a pose (pose.ts) for a moment in time. There are no
// clips or keyframe files: to add an animation, write a function and put it in `animations`.
// Because it only names joints of the shared skeleton, it works on any avatar.
//
// An animation that sets every joint is a whole-body one (idle, walk, run). One that sets only
// some, a wave say, can be layered over whatever the body is doing: the rest keeps moving.
//
// A walk is computed from its phase, how far through a stride the avatar is, so the feet keep to the
// distance covered at any speed.

import type { Pose } from './AvatarPose';
import { groundPose } from './AvatarGait';

/** What an animation is told about the moment it is posing. */
export interface Motion {
  /** Seconds since the animation started (for a layer) or since the avatar appeared. */
  time: number;
  /** How far through its stride the avatar is, in whole strides: it rises by one for each two steps taken, including when walking backwards. */
  phase: number;
  /** How fast the avatar is moving over the ground, in metres per second, and how much of that is forwards and to its right. */
  speed: number;
  forward: number;
  strafe: number;
  /** A number that differs between avatars, for telling them apart in time: nobody breathes in step. */
  seed: number;
}

export type Animation = (pose: Pose, motion: Motion) => void;

const idle: Animation = (pose, motion) => groundPose(pose, { ...motion, speed: 0, forward: 0, strafe: 0 }, 0);
const walk: Animation = (pose, motion) => groundPose(pose, motion, 0);
const run: Animation = (pose, motion) => groundPose(pose, motion, 1);

/** An example of a layer: it sets only the right arm, so it plays over standing, walking or running. */
const wave: Animation = (pose, { time }) => {
  pose.set('rightUpperArm', 0, 0.2, 0.55 + 0.08 * Math.sin(time * 9));
  pose.set('rightLowerArm', 0, 0, 0.9 + 0.45 * Math.sin(time * 9));
  pose.set('rightHand', 0, 0, 0.15 * Math.sin(time * 9 + 1));
};

/** Every animation, by name. Add one here and any avatar can play it. */
export const animations: Record<string, Animation> = { idle, walk, run, wave };
