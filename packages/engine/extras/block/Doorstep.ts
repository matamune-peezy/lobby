// The page asks for a block's program within a metre of its box (ClientOptions in
// packages/network/client-web). A visit can outlast the approach, so check again
// before starting an inside, including after a wait for the sandbox.

import { ray } from '../world/boxes';
import type { Box, Point } from '../world/boxes';

export const DOORSTEP_M = 1;

/** Slower than this is standing still, in metres a second. */
export const STILL = 0.5;

/** Distance from the visitor's feet to the nearest point of the box, including corners and the roof. */
export function distanceToBlock({ min, size }: Box, feet: Point): number {
  const floor = min.y ?? 0;
  return Math.hypot(
    Math.max(min.x - feet.x, feet.x - min.x - size.x, 0),
    Math.max(floor - feet.y, feet.y - floor - size.y, 0),
    Math.max(min.z - feet.z, feet.z - min.z - size.z, 0),
  );
}

/** Inside, or close to the wall and stopped or heading in. Walking along it or away does not count. */
export function atDoor(box: Box, feet: Point, velocity: Point): number | undefined {
  const away = distanceToBlock(box, feet);
  if (away > DOORSTEP_M) return undefined;
  if (away === 0) return 0;
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (speed < STILL) return away;
  const direction = { x: velocity.x / speed, y: velocity.y / speed, z: velocity.z / speed };
  // A horizontal ray on the ground only grazes the floor. Test it at the middle of the wall.
  const from = !direction.y && feet.y === (box.min.y ?? 0) ? { ...feet, y: feet.y + box.size.y / 2 } : feet;
  return ray(from, direction, Infinity, box) === undefined ? undefined : away;
}
