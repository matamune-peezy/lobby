// How a person gets about, as weights that ease: an avatar is never in one pose and then in another.
//
// A pose says where somebody's feet are and nothing of how they got there, so whoever has them above the
// ground is in the air, whether they jump, fall or fly.

import { MathUtils } from 'three';

/** How fast the weights follow, per second. */
const EASE = 12;
/** Feet no higher than this stand on something: the height of a step, in metres. */
const STEP = 0.1;

const ease = (weight: number, on: boolean, delta: number): number => {
  const eased = MathUtils.damp(weight, Number(on), EASE, delta);
  // It would never quite arrive, and a pose of no weight is not worth working out.
  return Math.abs(Number(on) - eased) < 0.001 ? Number(on) : eased;
};

export class Locomotion {
  /** How much the body hangs from its head: 0 on its feet, 1 gliding over the ground or in the air. */
  floating = 0;
  /** How much of it is in the air. */
  airborne = 0;
  /** A short launch from the floor, as opposed to sustained flight. */
  jump = 0;
  private grounded = false;
  private sinceLaunch = Infinity;

  /**
   * Takes the weights on by `delta` seconds, or all the way if that is Infinity. `gliding` is whether they
   * go along without walking, and `above` how far the feet are from the ground, in metres.
   */
  advance(delta: number, gliding: boolean, above: number, rise = 0): void {
    const air = above > STEP;
    // Peers send poses, not jump events. Look for a takeoff and let it
    // dissolve into a glide if the person continues flying.
    this.sinceLaunch += delta;
    if (this.grounded && air && !gliding && rise > 3 && Number.isFinite(delta)) this.sinceLaunch = 0;
    this.grounded = !gliding && !air;
    this.floating = ease(this.floating, gliding || air, delta);
    this.airborne = ease(this.airborne, air, delta);
    this.jump = ease(this.jump, !gliding && this.sinceLaunch < 0.9 && this.airborne > 0, delta);
  }
}
