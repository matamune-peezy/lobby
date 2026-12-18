// What has happened for good in a block: the list its host half adds to (`history` of packages/engine/program.d.ts),
// as the block's host keeps it, and how far each visitor is in it.
//
// The list is kept here and sent from here, so whoever comes late is given all of it without the program
// having a part in it. For each visitor the host keeps one thing, how far in the list they are, and sends
// from there on: somebody who has just come, a slow link and somebody who plays along are all the same
// loop, and nothing comes twice or is left out. A list that is emptied begins anew as the next ROUND. Every
// visitor is told the round after each welcome, also while there is nothing in it: their copy may still have
// entries of a round that is over, from before its link went or the host was started anew. So the rounds of a
// run begin with a number of chance (../../systems/HostPrograms.ts).
//
// Nothing here reaches a world, a network or a clock: every time is handed in, in milliseconds.
//
// THE PACE. What the history takes of a visitor's link comes out of the same allowance as everything else a
// program says. So it has a pace of its own below that (`PAST_FRAMES_A_SECOND`, `PAST_BYTES_A_SECOND`), and
// no more of it is on the way than `PAST_AHEAD_BYTES` that the visitor has not said they have (the `seen`
// frame, which they send for every `SEEN_EVERY_BYTES`): on a slow link, events and the word of whose a thing
// is wait behind that much and not behind the whole list. The link carries `LINK_BYTES_A_SECOND` (shared/proto,
// `PROGRAM_BYTES_PER_S`), and the whole history reaches somebody who has just come in about four seconds.
// All the visitors together are sent no more than `PAST_ALL_BYTES_A_SECOND`, whoever came first first: so a
// crowd that comes in at one moment to a long history waits, and the host's upload does not jump.

import { MAX_COUNTER, MAX_ENTRY_BYTES, MAX_PAST_BYTES, PAST_HEAD } from '../program/ProgramFrames';
import { Allowance, utf8Length } from './HostProgramRules';

/** The most bytes of entries one history holds: their JSON in UTF-8, each counted with one byte more for its length, as the runtime in the half counts them. */
export const PAST_MOST_BYTES = 256 * 1024;

/** How many bytes of program the link to a visitor carries in a second (shared/proto, `PROGRAM_BYTES_PER_S`). */
export const LINK_BYTES_A_SECOND = 64 * 1024;

/**
 * How many frames and bytes of the history one visitor is sent in a second, and, after a pause, at once: three
 * quarters of the link's bytes, and as many frames as those need. The link carries sixty messages a second
 * whatever its bytes, and events go on them too.
 */
export const PAST_FRAMES_A_SECOND = 16;
export const PAST_BYTES_A_SECOND = 48 * 1024;

/** How many bytes of frames may be on the way to a visitor that they have not said they have: half a second of the link. */
export const PAST_AHEAD_BYTES = 32 * 1024;

/**
 * How many bytes of the history a host sends all its visitors together in a second, and at once after a pause: so
 * that many who come in at one moment to a long history wait their turn, and a home's upload is not filled with it.
 * Who came first is sent first. Somebody alone is sent it at their own pace, which is below this.
 */
export const PAST_ALL_BYTES_A_SECOND = 128 * 1024;

/** How old an entry is when it counts as late, in milliseconds. */
export const LATE_MS = 1_000;

/** One entry: its JSON, how many bytes that is, and when it was added. */
interface Entry {
  json: string;
  bytes: number;
  at: number;
}

/** What one `past` frame says, but for the epoch, and how many bytes that frame has. */
export interface Piece {
  round: number;
  from: number;
  late: boolean;
  list: string[];
  bytes: number;
}

/** How far one visitor is in the history, and what paces what they are sent of it: made anew with each of their welcomes. */
export class Reader {
  /** The round they were last sent something of, -1 before the first, and how many entries of it they were sent. */
  #round = -1;
  #count = 0;
  /** The frames they have not said they have: up to where each goes, and how many bytes it has. */
  #ahead: { round: number; count: number; bytes: number }[] = [];
  /** What paces them. */
  #frames = new Allowance(PAST_FRAMES_A_SECOND, PAST_FRAMES_A_SECOND);
  #bytes = new Allowance(PAST_BYTES_A_SECOND, PAST_BYTES_A_SECOND);

  /** From which entry of `round` they are to be sent on. */
  from(round: number): number {
    return round === this.#round ? this.#count : 0;
  }

  /** Whether there is anything to tell them of a round with `length` entries: an entry they were not sent, or the round itself. */
  needs(round: number, length: number): boolean {
    return round !== this.#round || this.#count < length;
  }

  /** Whether one more frame of this many bytes may go now. */
  allows(bytes: number, now: number): boolean {
    return this.#ahead.reduce((sum, one) => sum + one.bytes, bytes) <= PAST_AHEAD_BYTES && this.#frames.has(1, now) && this.#bytes.has(bytes, now);
  }

  /** The piece went out. */
  went(piece: Piece, now: number): void {
    this.#frames.take(1, now);
    this.#bytes.take(piece.bytes, now);
    this.#round = piece.round;
    this.#count = piece.from + piece.list.length;
    this.#ahead.push({ round: piece.round, count: this.#count, bytes: piece.bytes });
  }

  /** They say that they have the first `count` entries of `round`, and so everything before. */
  seen(round: number, count: number): void {
    this.#ahead = this.#ahead.filter((one) => one.round > round || (one.round === round && one.count > count));
  }
}

/** The history of one run of a host half. */
export class Past {
  #round: number;
  #list: Entry[] = [];
  #bytes = 0;

  /** `round` is the number of the first round. */
  constructor(round = 0) {
    this.#round = round;
  }

  /** How many entries there are, and the round they are of. */
  get length(): number {
    return this.#list.length;
  }
  get round(): number {
    return this.#round;
  }

  /** Empties the list: the next round begins. */
  clear(): void {
    this.#round = Math.min(this.#round + 1, MAX_COUNTER);
    this.#list = [];
    this.#bytes = 0;
  }

  /**
   * Adds an entry, the JSON a host half wrote. The runtime in the half holds itself to the same limits, so
   * one that is refused here comes from a child that is not that runtime any more. Says whether it was added.
   */
  add(json: string, now: number): boolean {
    // Half a surrogate pair cannot be sent as UTF-8; JSON has an escape for it.
    if (typeof json !== 'string' || json.length > MAX_ENTRY_BYTES || /\p{Surrogate}/u.test(json)) return false;
    const bytes = utf8Length(json);
    if (bytes === 0 || bytes > MAX_ENTRY_BYTES || this.#bytes + bytes + 1 > PAST_MOST_BYTES) return false;
    this.#list.push({ json, bytes, at: now });
    this.#bytes += bytes + 1;
    return true;
  }

  /**
   * What the next frame to this visitor says: from where they are, as many entries as one frame holds that
   * are all late or all not. Undefined if they have everything, or if their pace lets nothing go now. It
   * counts as sent only once `Reader.went` is told so.
   */
  next(reader: Reader, now: number): Piece | undefined {
    if (!reader.needs(this.#round, this.#list.length)) return undefined;
    const from = reader.from(this.#round);
    const late = from < this.#list.length && now - this.#list[from]!.at > LATE_MS;
    const list: string[] = [];
    let bytes = PAST_HEAD;
    for (let at = from; at < this.#list.length; at += 1) {
      const entry = this.#list[at]!;
      if (bytes + 1 + entry.bytes > MAX_PAST_BYTES || now - entry.at > LATE_MS !== late) break;
      list.push(entry.json);
      bytes += 1 + entry.bytes;
    }
    return reader.allows(bytes, now) ? { round: this.#round, from, late, list, bytes } : undefined;
  }
}
