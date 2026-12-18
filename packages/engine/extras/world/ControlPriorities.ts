/** Who has the person's keys and their view first (`ClientControls.bind` in ../../systems/ClientControls): the highest. */
export const ControlPriorities = {
  /** The person at the page, and what the page itself does with a key. */
  PLAYER: 0,
  /** The drawing of the ground for one's own block, only while it goes on. */
  PLACING: 1,
  /** The local tablet, only while open. */
  TABLET: 2,
  /** A program keeps its camera while the tablet is open. */
  PROGRAM: 3,
  /** The pointer on a panel (../../systems/ClientPointer): a press a panel takes is nobody else's, not even the program's. */
  POINTER: 4,
} as const;
