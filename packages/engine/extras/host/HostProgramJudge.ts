// Whose a thing is. A block's program declares things that are in one place for everybody (SHARED THINGS in
// packages/engine/program.d.ts), and each is moved by one copy at a time: the host half's, or that of the visitor
// who took it. Two can take one thing in one moment, so somebody has to say who was first. That is the
// `Judge`, at the block's host, and nothing else decides it: a copy that takes a thing only guesses until
// it is told.
//
// For each thing the judge keeps its OWNER (a visitor's number, or 0 for the host half), its TURN (how many
// times the owner changed) and its SPOT (the last place that came in a frame, and so arrived for certain,
// with the moment it is of). Where a thing is while it moves goes with the poses, which the judge does not
// read. This file reaches no world, no network and no clock: ../../systems/HostPrograms.ts hands it what was claimed,
// by whom and when, in milliseconds, and tells everybody what changed.
//
// THE RULES
//
// - Everything begins with the host half, at turn 0, with no spot: it stands where it was declared.
// - A visitor who takes a thing has it if they stand inside, have fewer than `HELD_MOST` things, and
//   nobody else had a hand in it since the turn they name: their turn is the latest, or every change since
//   was their own doing (they took it, gave it and took it again before they heard of any of it). Else
//   somebody was first: nothing changes, and the one who asked is told so.
// - The host half has whatever it takes, always.
// - Who gives a thing that is theirs hands it to the host half as it is, its speed with it.
// - Who says that their thing has come to rest says where: the spot is new and the owner is not. It has no
//   speed, whatever the program left standing there.
// - Whoever is gone (out of the box, or their copy or link is) and whoever was silent for `SILENT_MS` loses
//   what they had to the host half at once. Whoever stands still and moves nothing is heard of once a second
//   alone, and is given `SILENT_AT_REST_MS`. There is no spot then: the thing is where each copy saw it
//   last, standing still, until the host half says where it rests, which it does for everything it gets.
//
// A speed is held to `SPEED_MOST` along each axis, and one that is no number is none. The rest of a spot is
// passed on unread.

import { CLAIM, MAX_COUNTER, MAX_SPOT_BYTES, MIN_SPOT_BYTES, SPOT_SPEED_BYTES } from '../program/ProgramFrames';
import type { ClaimFrame, ThingEntry } from '../program/ProgramFrames';

/** How many things one visitor has at a time, at the most. */
export const HELD_MOST = 16;

/** How long the owner of a thing may be silent until they lose it, in milliseconds. */
export const SILENT_MS = 2_000;
/**
 * The same for an owner who said nothing new when last heard of, and so may be heard of once a second. Four of their
 * packets may be lost in a row: where one in ten is, five are once in a day of standing still. What they have does not move,
 * so it hurts little if it waits for them longer.
 */
export const SILENT_AT_REST_MS = 6_000;

/** The greatest speed a thing is handed on with along each axis, in metres a second. */
export const SPEED_MOST = 100;

/** One thing as the judge keeps it. */
interface Kept {
  /** How many bytes its spot has. */
  readonly bytes: number;
  owner: number;
  turn: number;
  /** Whose doing the latest changes of the owner were, in a row (0: the host's), and the turn before the first of them. */
  by: number;
  since: number;
  /** The last spot that came, or no bytes, and the moment it is of, on the owner's clock. */
  spot: Uint8Array;
  time: number;
}

/**
 * What came of a claim: `changed`, so everybody is told of the thing; `refused`, so the one who asked is
 * told of it, and nobody else; `nothing`, because it was about something they do not have any more, of
 * which they have been told or are being told.
 */
export type Verdict = 'changed' | 'refused' | 'nothing';

const NOWHERE = new Uint8Array();

/** Decides whose each thing is, in one run of a host half (the top of this file). */
export class Judge {
  readonly #things: Kept[];
  /** How long each visitor who has something may stay silent: until then, by the host's clock. */
  readonly #until = new Map<number, number>();

  /** `states` is how many bytes the state of each thing takes, in the order they were declared, and `now` the host's clock. */
  constructor(states: number[], now: number) {
    this.#things = states.map((state) => ({ bytes: MIN_SPOT_BYTES + state, owner: 0, turn: 0, by: 0, since: 0, spot: NOWHERE, time: now }));
    if (this.#things.some((thing) => !(thing.bytes >= MIN_SPOT_BYTES && thing.bytes <= MAX_SPOT_BYTES))) throw new RangeError('a thing with more state than a spot holds');
  }

  /**
   * `from` claims something of a thing: a visitor by their number, who stands inside the box or not, or the
   * host half as 0. `now` is the host's clock, and `claim.time` that of whoever claims.
   */
  claim(from: number, claim: Pick<ClaimFrame, 'what' | 'index' | 'turn' | 'time' | 'spot'>, inside: boolean, now: number): Verdict {
    const thing = this.#things[claim.index];
    if (thing === undefined || claim.spot.length !== thing.bytes) return 'nothing';
    // Whether nobody but they had a hand in it since the turn they name.
    const current = claim.turn === thing.turn || (thing.by === from && claim.turn >= thing.since && claim.turn < thing.turn);
    const theirs = thing.owner === from;
    if (claim.what === CLAIM.TAKE) {
      if (from !== 0 && !theirs && !(current && inside && this.#held(from) < HELD_MOST && thing.turn < MAX_COUNTER)) return 'refused';
      // Taking what they have already says only where it is.
      if (!theirs) this.#pass(thing, from, from);
    } else if (!theirs || !current) return 'nothing';
    else if (claim.what === CLAIM.GIVE && from !== 0) this.#pass(thing, 0, from);
    thing.spot = held(claim.spot, claim.what === CLAIM.REST ? 0 : SPEED_MOST);
    // What a visitor gave is the host half's from now on, and so is the clock its moment is told by.
    thing.time = thing.owner === from ? claim.time : now;
    if (from !== 0) this.heard(from, now);
    return 'changed';
  }

  /** A visitor's copy was heard of: it runs. `rests` is whether it said nothing new. What it was given before is not cut short. */
  heard(from: number, now: number, rests = false): void {
    this.#until.set(from, Math.max(this.#until.get(from) ?? -Infinity, now + (rests ? SILENT_AT_REST_MS : SILENT_MS)));
  }

  /** A visitor is gone, or stands outside the box: what they had is the host half's. Gives which things that were. */
  gone(from: number, now: number): number[] {
    this.#until.delete(from);
    const lost: number[] = [];
    this.#things.forEach((thing, index) => {
      if (from === 0 || thing.owner !== from) return;
      this.#pass(thing, 0, 0);
      thing.spot = NOWHERE;
      thing.time = now;
      lost.push(index);
    });
    return lost;
  }

  /** Whoever has something and was not heard of for as long as they may be silent is as good as gone. Gives which things they had. */
  silent(now: number): number[] {
    const owners = new Set(this.#things.map((thing) => thing.owner).filter((owner) => owner !== 0));
    return [...owners].filter((owner) => now > (this.#until.get(owner) ?? -Infinity)).flatMap((owner) => this.gone(owner, now));
  }

  /** What there is to say of the thing at `index`. */
  entry(index: number, refused = false): ThingEntry {
    const { owner, turn, time, spot } = this.#things[index]!;
    return { index, refused, owner, turn, time, spot };
  }

  /** How many things there are. */
  get size(): number {
    return this.#things.length;
  }

  #held(from: number): number {
    return this.#things.filter((thing) => thing.owner === from).length;
  }

  /** The thing is `owner`'s from now on, by the doing of `by`. A count that has reached the most a frame can say stays there. */
  #pass(thing: Kept, owner: number, by: number): void {
    if (thing.by !== by) {
      thing.by = by;
      thing.since = thing.turn;
    }
    thing.turn = Math.min(thing.turn + 1, MAX_COUNTER);
    thing.owner = owner;
  }
}

/** A spot with its speed held to `most` along each axis. */
function held(spot: Uint8Array, most: number): Uint8Array {
  const out = new Uint8Array(spot);
  const view = new DataView(out.buffer);
  for (let at = out.length - SPOT_SPEED_BYTES; at < out.length; at += 4) {
    const speed = view.getFloat32(at, true);
    view.setFloat32(at, Number.isFinite(speed) ? Math.min(most, Math.max(-most, speed)) + 0 : 0, true);
  }
  return out;
}
