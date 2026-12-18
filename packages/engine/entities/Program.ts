// The program that a block's host serves, as this page has it: the version that is whole here and what came of
// it, the copy of it that runs, and the inside that is drawn of that copy.
//
// It is an entity of its own and no part of the block (./Block), because it outlives what it came with: a new
// version takes the place of the one before, its interior is kept for a while after the visit, and for a moment
// it is there without its block, when no node lists that any more. It is in `world.entities.programs` from when
// a version is whole until neither a version nor an interior is left. It is there before anything of it is
// started, and an answer that comes once it has moved on, or is there no more, changes nothing (`run`, and
// `HeldInterior.wanted`).
//
// Nothing is decided here. ../systems/ClientPrograms makes it, says what of it runs and when, and takes it away;
// ../systems/ClientInteriors has its interior. What the block looks like from the street is not here either:
// ../systems/ClientOutsides keeps that, and is told what it is.

import { Entity } from './Entity';
import type { WholeProgram } from '../systems/ClientContent';
import type { HeldInterior } from '../systems/ClientInteriors';
import type { Copy, Door, OutsideState, Waits } from '../systems/ClientPrograms';

/** The program of the block one host hosts, whose `id` is that host. */
export class Program extends Entity {
  /** The version whose files are whole, with its files. Undefined once the scene is gone: the program then stands only for the interior that lingers. */
  version: WholeProgram | undefined;
  /** The name of the scene the host names now, whether or not its files are whole; undefined while it names none. */
  named: string | undefined;

  // What these say is in `ProgramInfo` (../systems/ClientPrograms).
  outside: OutsideState = 'waiting';
  waits: Waits | undefined;
  vertices = 0;
  triangles = 0;
  from: 'cache' | 'sandbox' | undefined;
  inside: boolean | undefined;

  /** Why the inside of this version is not started until the next visit, if it is not: the guard skips its owner, its outside took too long here a while ago, or the sandbox did not load. */
  barred: 'skipped' | 'slow' | 'broken' | undefined;

  /** What starts the inside of this version once the visitor is at the block's door, while it waits for that. */
  door: Door | undefined;

  /** The copy whose inside runs or is being started, and what is drawn of it: both from when ../systems/ClientInteriors is handed the interior until it drops it. */
  copy: Copy | undefined;
  heldInterior: HeldInterior | undefined;

  /**
   * Counts what was begun for this host. Everything that is waited for remembers the count it was
   * begun under, and an answer that comes back under an older one changes nothing that is shown.
   */
  run = 0;

  get host(): string {
    return this.id;
  }
}
