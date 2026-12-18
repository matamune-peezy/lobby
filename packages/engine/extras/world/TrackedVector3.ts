// A vector that says when it is written to, as three's quaternions and Euler angles do by themselves. Every method
// of three's vector writes through x, y and z, so it is enough to watch those.

import { Vector3 } from 'three';

type Stored = Record<'_x' | '_y' | '_z', number>;

export class TrackedVector3 extends Vector3 {
  #changed: (() => void) | undefined;

  /** Has `changed` called after every write. A `set` is one write. */
  _onChange(changed: () => void): this {
    this.#changed = changed;
    return this;
  }

  override set(x: number, y: number, z: number): this {
    const stored = this as unknown as Stored;
    stored._x = x;
    stored._y = y;
    stored._z = z;
    this.#changed?.();
    return this;
  }

  override copy(from: { x: number; y: number; z: number }): this {
    return this.set(from.x, from.y, from.z);
  }

  static {
    for (const axis of ['x', 'y', 'z'] as const) {
      Object.defineProperty(this.prototype, axis, {
        get(this: Stored) {
          return this[`_${axis}`];
        },
        set(this: TrackedVector3 & Stored, value: number) {
          this[`_${axis}`] = value;
          // Three's own constructor writes here before this class has its fields.
          if (#changed in this) this.#changed?.();
        },
      });
    }
  }
}
