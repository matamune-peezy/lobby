// The doors of a block whose walls are solid: how near one somebody on the street walks into it, and
// where somebody stands who leaves by one. Everything here is in the block's frame: metres, the origin in the
// middle of the box's floor, the axes the world's. ../../systems/ClientInteriors moves the person by these.
//
// Somebody walks into a door when the point of their feet is no higher than DOOR_FEET, across the door's width,
// and from just within its wall to their radius and DOOR_REACH out from it, pressed against the wall as they are:
// that place is the door's trigger in ../../systems/ClientPhysics.

import type { Door } from '../../sandbox/control';
import type { Point } from '../world/boxes';

/** How much farther than their radius from a door's wall the middle of somebody's body may be and still walk into it, in metres. A wall stops them at their radius. */
export const DOOR_REACH = 0.08;
/** How far from a door's wall whoever leaves by it stands, in metres: farther than a door reaches, so that nobody walks straight back in. */
export const DOOR_STEP = 1;
/** How high somebody's feet may be off the ground and still walk into a door, in metres: a door stands on the ground. */
export const DOOR_FEET = 0.5;

/** Where somebody stands and which way they face, in the block's frame: `yaw` to the left of -Z. */
export interface Spot {
  x: number;
  z: number;
  yaw: number;
}

/** The axis a wall stands across, which way it faces out of the box, and which way somebody faces who walks out through it. */
const WALLS = [
  { axis: 'x', out: 1, yaw: -Math.PI / 2 },
  { axis: 'x', out: -1, yaw: Math.PI / 2 },
  { axis: 'z', out: 1, yaw: Math.PI },
  { axis: 'z', out: -1, yaw: 0 },
] as const;

/** Where somebody stands who leaves by `door`: on the street in front of its middle, facing away from the box. */
export function outsideDoor({ face, at }: Door, size: Point): Spot {
  const { axis, out, yaw } = WALLS[face];
  const away = out * (size[axis] / 2 + DOOR_STEP);
  return axis === 'x' ? { x: away, z: at, yaw } : { x: at, z: away, yaw };
}

/** The door of `doors` nearest to `feet`, by the middle of its opening, or -1 if there is none. */
export function nearestDoor(doors: readonly Door[], feet: Point, size: Point): number {
  let nearest = -1;
  let best = Infinity;
  doors.forEach((door, k) => {
    const { x, z } = outsideDoor(door, size);
    const far = Math.hypot(x - feet.x, z - feet.z);
    if (far < best) [nearest, best] = [k, far];
  });
  return nearest;
}

/** Where somebody stands who leaves a box by no door: on the street in front of the wall nearest to `feet`, facing away from it. */
export function outsideNearest(feet: Point, size: Point): Spot {
  const half = { x: size.x / 2, z: size.z / 2 };
  const along = (axis: 'x' | 'z') => Math.min(half[axis], Math.max(-half[axis], feet[axis]));
  const face = [half.x - feet.x, feet.x + half.x, half.z - feet.z, feet.z + half.z].reduce((best, gap, k, all) => (gap < all[best] ? k : best), 0);
  const { axis, out, yaw } = WALLS[face];
  const away = out * (half[axis] + DOOR_STEP);
  return axis === 'x' ? { x: away, z: along('z'), yaw } : { x: along('x'), z: away, yaw };
}
