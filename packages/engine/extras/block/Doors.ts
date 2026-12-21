// Enclosed blocks have a destination inside and a return point on the street.
// Positions are in metres from the middle of the block's floor.

import type { Door } from '../../sandbox/control';
import type { Point } from '../world/boxes';
import { DOORSTEP_M } from './Doorstep';

export const DOOR_STEP = 1;
const DOOR_FEET = 0.5;

/** The last step through a side, in world coordinates. Use requested motion even
 * when the wall has stopped the body. Ignore shallow glances and corner grazes. */
export function entryDirection(feet: Point, size: Point, requested: Point): { x: number; z: number } | undefined {
  if (Math.abs(feet.y) > DOOR_FEET) return;
  const x = Math.abs(feet.x) - size.x / 2;
  const z = Math.abs(feet.z) - size.z / 2;
  const inward = Math.max(0.05, 0.4 * Math.hypot(requested.x, requested.z));
  if (x >= 0 && x <= DOORSTEP_M && z <= 0 && Math.sign(feet.x) * requested.x < -inward) {
    return { x: -Math.sign(feet.x), z: 0 };
  }
  if (z >= 0 && z <= DOORSTEP_M && x <= 0 && Math.sign(feet.z) * requested.z < -inward) {
    return { x: 0, z: -Math.sign(feet.z) };
  }
}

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
    const { axis, out } = WALLS[door.face];
    const wall = out * size[axis] / 2;
    const [x, z] = axis === 'x' ? [wall, door.at] : [door.at, wall];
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
