// The node at the top of an entity's tree. The entity makes it, moves it and takes it away.

import { Node, type NodeData } from './Node';
import type { World } from '../World';

/** Which picture an entity is in: that of the street, that of the inside of the visitor's block, or neither. */
export type Picture = 'street' | 'inside' | 'none';

export class Root extends Node {
  readonly #world: World;
  #picture: Picture = 'street';

  /** It is in the world from here on, unless `data` has it inactive: then from when it is made active. */
  constructor(world: World, data?: NodeData) {
    super(data);
    this.#world = world;
    this.enter({ world, root: this });
  }

  override get active(): boolean {
    return super.active;
  }

  override set active(active: boolean) {
    super.active = active;
    if (active) this.enter({ world: this.#world, root: this });
  }

  /** `ClientStage.gather` says it, for what stands under this node as for the entity's avatar. */
  get picture(): Picture {
    return this.#picture;
  }

  set picture(picture: Picture) {
    if (picture === this.#picture) return;
    this.#picture = picture;
    this.#world.panels?.changed();
  }

  /** Takes the whole tree out of the world, with the entity. */
  destroy(): void {
    this.leave();
  }
}
