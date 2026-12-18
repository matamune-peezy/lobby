// Whether the visitor is at the door of a block: what ../../systems/ClientPrograms asks before it gets a block's
// inside ready.
//
// Getting an inside ready costs the page's thread long frames however it is spread (the warm pass in
// ../../sandbox/scene), and nobody sees an inside before they step in. So it is got ready only for a block the
// visitor means to go into, and never for one they only walk past, however near. They mean to go in when
//
// - they are in its box already, as somebody who arrives there is;
// - the way they are going takes them into its box within HEADING_S, at the speed they go;
// - they stand still within DOORSTEP_M of it.
//
// Somebody who walks or sprints along a lane or an avenue meets none of these. Blocks stand at least 10 m apart
// and 12 m from the middle of an avenue, so the visitor is at the door of one block at a time, and
// on an avenue's road (more than 3 m from any block) only by going towards one.

import { outside, ray } from '../world/boxes';
import type { Box, Point } from '../world/boxes';

/** How near a block's box somebody who stands still has to be for it to count, in metres. */
export const DOORSTEP_M = 4;

/** Slower than this is standing still, in metres a second. */
export const STILL = 0.5;

/** How far ahead along the way somebody is going their being in a box counts already, in seconds. */
export const HEADING_S = 2;

/**
 * How far from the box `at` is, in metres, if somebody there who moves with `velocity` is at the box's door, and
 * undefined if they are not (the top of this file). 0 in the box. `at` is a point of them, such as the one the
 * camera turns about; the box stands on the ground unless its corner says otherwise.
 */
export function atDoor(box: Box, at: Point, velocity: Point): number | undefined {
  const away = Math.max(0, outside(at, 0, box));
  if (away === 0) return 0;
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (speed < STILL) return away <= DOORSTEP_M ? away : undefined;
  const direction = { x: velocity.x / speed, y: velocity.y / speed, z: velocity.z / speed };
  return ray(at, direction, speed * HEADING_S, box) === undefined ? undefined : away;
}
