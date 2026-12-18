// A node is a part of what an entity looks like: it has a place under its parent, and may have nodes under it.
//
// There are three layers. An ENTITY (../entities) is a thing in the world: a person, a block. Its NODES are what it
// is made of, and go where it goes and leave when it leaves. The STAGE (../systems/ClientStage) owns the scenes, and
// once a tick, right before the picture, it brings up to date the nodes that changed (`clean`).
//
// So whoever moves a node or changes what it shows only writes to it, as often as they like. Nothing is worked out
// until the stage cleans, then once, and for nothing that did not change. `matrixWorld` is as of the last clean.
//
// A kind of node says what it does with the world in three methods: `mount` when it comes into it, `commit` when it
// moved or was marked with `setDirty`, and `unmount` when it goes. Only `mount` and `unmount` may take and give up
// what others hold for it.

import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { TrackedVector3 } from '../extras/world/TrackedVector3';
import type { World } from '../World';
import type { Root } from './Root';

/** What every node of one tree has in common while it is in the world. */
export interface NodeContext {
  world: World;
  root: Root;
}

/** What the pointer did to a node, as its handler is handed it (../systems/ClientPointer). */
export interface NodePointerEvent {
  readonly type: 'pointerdown' | 'pointerup' | 'pointerenter' | 'pointerleave';
  /** Down and up go on to what the node is in, until a handler calls this. Enter and leave go to each node alone. */
  stopPropagation(): void;
}

export type NodePointerHandler = (event: NodePointerEvent) => void;

export interface NodeData {
  /** A node that is not active is not in the world, and nothing under it is. */
  active?: boolean;
  position?: readonly [x: number, y: number, z: number];
  rotation?: readonly [x: number, y: number, z: number];
  scale?: readonly [x: number, y: number, z: number];
}

export class Node {
  parent: Node | null = null;
  readonly children: Node[] = [];
  /** Set while the node is in the world. */
  ctx: NodeContext | null = null;

  /** Where it is under its parent. `rotation` and `quaternion` are the same turn, and either may be written. */
  readonly position = new TrackedVector3();
  readonly rotation = new Euler(0, 0, 0, 'YXZ');
  readonly quaternion = new Quaternion();
  readonly scale = new TrackedVector3(1, 1, 1);
  readonly matrixWorld = new Matrix4();
  readonly #matrix = new Matrix4();

  /**
   * What the pointer calls (../systems/ClientPointer), on a box of a panel: when it is pressed on this node or on one
   * in it, lifted after such a press, and when it comes over this node or leaves it. Null for none.
   */
  onPointerDown: NodePointerHandler | null = null;
  onPointerUp: NodePointerHandler | null = null;
  onPointerEnter: NodePointerHandler | null = null;
  onPointerLeave: NodePointerHandler | null = null;

  #active: boolean;
  /** Whether it waits to be cleaned, and whether that is because its place under its parent changed. */
  #dirty = false;
  #moved = true;

  constructor({ active = true, position, rotation, scale }: NodeData = {}) {
    this.#active = active;
    if (position) this.position.set(...position);
    if (rotation) this.quaternion.setFromEuler(this.rotation.set(...rotation));
    if (scale) this.scale.set(...scale);
    const moved = () => {
      this.#moved = true;
      this.setDirty();
    };
    this.position._onChange(moved);
    this.scale._onChange(moved);
    this.rotation._onChange(() => {
      this.quaternion.setFromEuler(this.rotation, false);
      moved();
    });
    this.quaternion._onChange(() => {
      this.rotation.setFromQuaternion(this.quaternion, undefined, false);
      moved();
    });
  }

  /** It came into the world, and its parent before it. Its `matrixWorld` is right. */
  protected mount(): void {}
  /** It or a node above it moved, or it was marked with `setDirty`. Called in the stage's clean. */
  protected commit(_moved: boolean): void {}
  /** It leaves the world, and everything under it has left. */
  protected unmount(): void {}

  get mounted(): boolean {
    return this.ctx !== null;
  }

  get active(): boolean {
    return this.#active;
  }

  set active(active: boolean) {
    if (active === this.#active) return;
    this.#active = active;
    if (!active) this.leave();
    else if (this.parent?.ctx) this.enter(this.parent.ctx);
  }

  /** Puts a node under this one, and takes it from where it was. */
  add(node: Node): this {
    node.parent?.remove(node);
    node.parent = this;
    this.children.push(node);
    if (this.ctx) node.enter(this.ctx);
    return this;
  }

  remove(node: Node): this {
    const at = this.children.indexOf(node);
    if (at < 0) return this;
    node.leave();
    node.parent = null;
    this.children.splice(at, 1);
    return this;
  }

  /** Has the stage call `commit` before the next picture. Outside the world there is nothing to bring up to date. */
  setDirty(): void {
    if (!this.ctx || this.#dirty) return;
    this.#dirty = true;
    this.ctx.world.stage.dirtyNodes.add(this);
  }

  /** For the stage: brings this node up to date, and first whatever is dirty above it, since a parent's move is also its own. */
  clean(): void {
    while (this.#dirty) {
      let top: Node = this;
      for (let above = this.parent; above; above = above.parent) if (above.#dirty) top = above;
      top.#refresh(false);
    }
  }

  #refresh(carried: boolean): void {
    if (!this.ctx) return;
    const moved = carried || this.#moved;
    this.#dirty = false;
    if (moved) this.#place();
    this.commit(moved);
    if (moved) for (const child of this.children) child.#refresh(true);
  }

  #place(): void {
    this.#moved = false;
    this.#matrix.compose(this.position as Vector3, this.quaternion, this.scale as Vector3);
    if (this.parent) this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.#matrix);
    else this.matrixWorld.copy(this.#matrix);
  }

  /** Into the world, from the top down. */
  protected enter(ctx: NodeContext): void {
    if (!this.#active || this.ctx) return;
    this.ctx = ctx;
    this.#place();
    this.mount();
    for (const child of this.children) child.enter(ctx);
  }

  /** And out of it, from the bottom up. */
  protected leave(): void {
    if (!this.ctx) return;
    for (const child of this.children) child.leave();
    this.unmount();
    this.ctx = null;
    this.#dirty = false;
  }
}
