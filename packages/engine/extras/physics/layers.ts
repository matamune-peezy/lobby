// What a shape in the page's PhysX world is, and so whom it meets (../../systems/ClientPhysics). A shape is of one
// layer, and says which layers it meets: two shapes touch only if each is of a layer the other meets. A question
// (a ray, a sweep) names the layers it is asked of, and meets the shapes of those alone.

export const Layers = {
  /** What stops people: the ground, a closed block, the walls of an enclosed one, the solid things of an inside. */
  environment: 1,
  /** The box of every block, open or closed, which keeps a camera on one side of it. It stops nobody. */
  block: 2,
  /** A person's body. No question meets it unless it names it. */
  player: 4,
  /** The door of an enclosed block, which nothing stops at and only somebody's feet set off. */
  door: 8,
  /** The point of a person's feet, which meets doors and nothing else. */
  feet: 16,
} as const;

/** What a shape of each layer meets. */
export const MEETS: Record<number, number> = {
  [Layers.environment]: Layers.player,
  [Layers.block]: 0,
  [Layers.player]: Layers.environment,
  [Layers.door]: Layers.feet,
  [Layers.feet]: Layers.door,
};
