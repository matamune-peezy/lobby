// One spatial index for drawing and picking. Everything is in world coordinates.
// A cell's width is the side of its ordinary cube. Its loose box reaches a full
// width from the centre on each axis. Siblings overlap, but each item lives in
// just one of them. A child and all its contents fit in the parent's loose box.

import { Box3, Vector3, type Frustum, type Ray } from 'three';

const MIN_WIDTH = 4;
const BUCKET = 16;
const AXES = ['x', 'y', 'z'] as const;

/** A stage handle keeps one of these per instance, independent of its slot in a draw buffer. */
export interface SpatialHandle {
  move(bounds: Box3): void;
  remove(): void;
}

interface Entry<T> {
  item: T;
  box: Box3;
  width: number;
  cell?: Cell<T>;
}

class Cell<T> {
  readonly box: Box3;
  readonly entries = new Set<Entry<T>>();
  readonly children: (Cell<T> | undefined)[] = [];
  parent?: Cell<T>;
  slot = 0;
  split = false;

  readonly center: Vector3;
  readonly width: number;

  constructor(center: Vector3, width: number) {
    this.center = center;
    this.width = width;
    this.box = new Box3(center.clone().subScalar(width), center.clone().addScalar(width));
  }

  /** A three-bit address, with the high side of each axis taking its bit. */
  side(box: Box3): number {
    const { min, max } = box;
    return Number(min.x + max.x >= 2 * this.center.x)
      | Number(min.y + max.y >= 2 * this.center.y) << 1
      | Number(min.z + max.z >= 2 * this.center.z) << 2;
  }

  includesCenter(box: Box3): boolean {
    return AXES.every(axis => Math.abs(box.min[axis] + box.max[axis] - 2 * this.center[axis]) <= this.width);
  }

  offset(side: number, step: number): Vector3 {
    return new Vector3(
      this.center.x + (side & 1 ? step : -step),
      this.center.y + (side & 2 ? step : -step),
      this.center.z + (side & 4 ? step : -step),
    );
  }

  attach(slot: number, child: Cell<T>): void {
    this.split = true;
    this.children[slot] = child;
    child.parent = this;
    child.slot = slot;
  }
}

function extent(box: Box3): number {
  const { min, max } = box;
  const width = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  if (box.isEmpty() || !Number.isFinite(width) ||
      AXES.some(axis => Math.max(Math.abs(min[axis]), Math.abs(max[axis])) > Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Invalid world bounds');
  }
  return width;
}

/** Queries are synchronous. Collect changes to the tree until after a query returns. */
export class LooseOctree<T> {
  #root?: Cell<T>;
  #size = 0;

  get size(): number { return this.#size; }

  /** Copies the box. The caller can reuse it as soon as this returns. */
  insert(item: T, bounds: Box3): SpatialHandle {
    const entry: Entry<T> = { item, box: bounds.clone(), width: extent(bounds) };
    this.#place(entry);
    this.#size++;
    return {
      move: next => {
        const cell = entry.cell;
        if (!cell) return;
        entry.width = extent(next);
        entry.box.copy(next);
        // Motion within the loose box is cheap. Descend again after a large shrink.
        if (cell.box.containsBox(next) && (!cell.split || entry.width > cell.width / 2)) return;
        this.#detach(cell, entry);
        this.#place(entry);
      },
      remove: () => {
        if (!entry.cell) return;
        this.#detach(entry.cell, entry);
        entry.cell = undefined;
        this.#size--;
      },
    };
  }

  #place(entry: Entry<T>): void {
    const { box, width } = entry;
    let cell = this.#root ??= new Cell<T>(box.getCenter(new Vector3()).round(), 64);
    // Grow towards the newcomer. The previous root becomes the opposite
    // child, so all existing handles stay valid even after a teleport.
    while (width > cell.width || !cell.includesCenter(box)) {
      const side = cell.side(box);
      const parent = new Cell<T>(cell.offset(side, cell.width / 2), cell.width * 2);
      parent.attach(side ^ 7, cell);
      this.#root = cell = parent;
    }
    this.#put(cell, entry);
  }

  #put(cell: Cell<T>, entry: Entry<T>): void {
    const { box, width } = entry;
    // Pack sparse areas into small leaves. Each step keeps the centre in
    // the ordinary cube and the whole item inside its loose box.
    while (cell.split && width <= cell.width / 2) {
      const side = cell.side(box);
      let child = cell.children[side];
      if (!child) {
        child = new Cell<T>(cell.offset(side, cell.width / 4), cell.width / 2);
        cell.attach(side, child);
      }
      cell = child;
    }
    cell.entries.add(entry);
    entry.cell = cell;
    if (!cell.split && cell.entries.size > BUCKET && cell.width > MIN_WIDTH) {
      cell.split = true;
      for (const existing of cell.entries) {
        // A moving item can still fit in the loose fringe of this cell.
        if (existing.width > cell.width / 2 || !cell.includesCenter(existing.box)) continue;
        cell.entries.delete(existing);
        this.#put(cell, existing);
      }
    }
  }

  #detach(cell: Cell<T>, entry: Entry<T>): void {
    cell.entries.delete(entry);
    while (cell.parent && !cell.entries.size && !cell.children.some(Boolean)) {
      cell.parent.children[cell.slot] = undefined;
      cell = cell.parent;
    }
    // Drop empty ancestors after the last distant item goes away.
    while (this.#root && !this.#root.entries.size) {
      const children = this.#root.children.filter(Boolean);
      if (children.length > 1) break;
      this.#root = children[0];
      if (this.#root) this.#root.parent = undefined;
    }
  }

  #query(cell: Cell<T>, overlaps: (box: Box3) => boolean, visit: (item: T) => void): void {
    if (!overlaps(cell.box)) return;
    for (const entry of cell.entries) if (overlaps(entry.box)) visit(entry.item);
    for (const child of cell.children) if (child) this.#query(child, overlaps, visit);
  }

  /** Visit every item whose own bounds pass the camera's plane tests. */
  visible(frustum: Frustum, visit: (item: T) => void): void {
    if (this.#root) this.#visible(this.#root, frustum, visit, false);
  }

  #visible(cell: Cell<T>, frustum: Frustum, visit: (item: T) => void, inside: boolean): void {
    if (!inside) {
      // Project the loose cube onto each plane normal. A wholly visible
      // subtree needs no more plane tests, even for individual instances.
      inside = true;
      for (const plane of frustum.planes) {
        const { x, y, z } = plane.normal;
        const reach = cell.width * (Math.abs(x) + Math.abs(y) + Math.abs(z));
        const distance = plane.distanceToPoint(cell.center);
        if (distance < -reach) return;
        if (distance < reach) inside = false;
      }
    }
    for (const entry of cell.entries) if (inside || frustum.intersectsBox(entry.box)) visit(entry.item);
    for (const child of cell.children) if (child) this.#visible(child, frustum, visit, inside);
  }

  /** Broad phase for a unit ray. Visit candidates in tree order, with the
   * inclusive interval to test against the instance's geometry. A ray that
   * starts inside a box can hit geometry before it meets the box's exit. */
  raycast(ray: Ray, near: number, far: number, visit: (item: T, enter: number, exit: number) => void): void {
    if (!this.#root || !(near >= 0 && far >= near) || !Number.isFinite(near)) return;
    const { origin, direction } = ray;
    const lengthSq = direction.lengthSq();
    if (!(lengthSq > 0) || !Number.isFinite(lengthSq) || AXES.some(axis => !Number.isFinite(origin[axis]))) return;
    let enter = near, exit = far;
    const overlaps = (box: Box3) => {
      enter = near;
      exit = far;
      for (const axis of AXES) {
        const d = direction[axis], o = origin[axis];
        const lo = box.min[axis], hi = box.max[axis];
        if (d === 0) {
          if (o < lo || o > hi) return false;
        } else {
          const a = (lo - o) / d, b = (hi - o) / d;
          enter = Math.max(enter, Math.min(a, b));
          exit = Math.min(exit, Math.max(a, b));
          if (enter > exit) return false;
        }
      }
      return true;
    };
    this.#query(this.#root, overlaps, item => visit(item, enter, exit));
  }
}
