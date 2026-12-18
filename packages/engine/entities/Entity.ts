// An entity is one thing that stands in the world and comes and goes by itself: a person, a block, the program
// of a block. It keeps all that is known of that thing in one place. ../systems/ClientEntities has them all, and
// whoever asks after one finds it there.

import type { World } from '../World';

export class Entity {
  /** The world this entity stands in. */
  readonly world: World;

  /** What it is found by among the entities of its kind. */
  readonly id: string;

  constructor(world: World, id: string) {
    this.world = world;
    this.id = id;
  }
}
