// Where a point is with a box: how far outside it, and where a ray meets its sides. What stops whom is PhysX's
// (../../systems/ClientPhysics); this is the arithmetic of the rules that go by a point rather than by a body: when
// the picture changes as somebody goes through a side (../../systems/ClientInteriors), whether they are at a block's
// door (../block/Doorstep), and who stands in a block that closes. Everything here is in metres, a box lies along
// the axes of the world, and a direction is of length 1.

/** Three numbers along the axes of the world. */
export interface Point {
  x: number;
  y: number;
  z: number;
}

/** A box: its lowest corner and its sides. One whose corner has no height stands on the ground, as a block does. */
export interface Box {
  min: { x: number; y?: number; z: number };
  size: Point;
}

const AXES = ['x', 'y', 'z'] as const;

/** Distances smaller than this are none: what is left over when one place is worked out in two ways. */
const NOTHING = 1e-6;

/** A distance, or none where it is as good as none. */
const settle = (distance: number): number => (Math.abs(distance) < NOTHING ? 0 : distance);

/** How far `at` is beside the box, along x or along z, whichever is more: 0 on a wall, less than 0 over the box's footprint. */
const aside = (at: Point, { min, size }: Box): number => Math.max(min.x - at.x, at.x - min.x - size.x, min.z - at.z, at.z - min.z - size.z);

/** How far something `height` tall that stands at `at` is above the box or below it: 0 on its top, less than 0 level with any of it. */
const apart = (at: Point, height: number, { min: { y = 0 }, size }: Box): number => settle(Math.max(at.y - y - size.y, y - at.y - height));

/** How far something `height` tall, of no width, that stands at `at` is outside the box, along the axis on which it is farthest out: less than 0 inside. */
export const outside = (at: Point, height: number, box: Box): number => Math.max(aside(at, box), apart(at, height, box));

/** How far a ray goes from `from` along `direction` until it meets a side of the box, from without or from within, if it does within `distance`. */
export function ray(from: Point, direction: Point, distance: number, box: Box): number | undefined {
  const way = cross(from, direction, box);
  if (!way) return undefined;
  const met = way.enter < 0 ? way.leave : way.enter;
  return met < distance ? met : undefined;
}

/**
 * How far it is from `from` along `direction` into the box and out of it again, less than 0 for what lies behind.
 * Undefined if the way does not lead through it, or only touches it.
 */
function cross(from: Point, direction: Point, { min, size }: Box): { enter: number; leave: number } | undefined {
  let enter = -Infinity;
  let leave = Infinity;
  for (const one of AXES) {
    const corner = min[one] ?? 0;
    const low = settle(corner - from[one]);
    const high = settle(corner + size[one] - from[one]);
    if (direction[one] === 0) {
      if (low >= 0 || high <= 0) return undefined;
      continue;
    }
    const [near, far] = direction[one] > 0 ? [low, high] : [high, low];
    enter = Math.max(enter, near / direction[one]);
    leave = Math.min(leave, far / direction[one]);
  }
  return enter < leave && leave > 0 ? { enter, leave } : undefined;
}
