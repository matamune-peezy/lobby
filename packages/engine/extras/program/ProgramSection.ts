// The section: what one copy of a block's program says with each packet that carries its visitor's pose.
// That is the few facts it tells about its visitor, and where the things are that it moves (SHARED THINGS in
// packages/engine/program.d.ts). It goes from each visitor straight to the others in the block and to its host, and
// from the host to its visitors, eight times a second, by `setSection` and `peerSection` of ../../systems/Network.
//
// A section is a HEAD, which this file writes and reads, and a BODY, which the program's runtime writes and
// reads (../../sandbox/inside/things.js) and which is passed on here as it came. Little-endian:
//
//     u8 0      a section that begins with anything else is dropped: a later way to write one
//     u32       the block: the first four bytes of its host's key, as they stand there
//     u32       the epoch: the run of the host half that the copy is welcomed to
//     f64       the moment the body is of: the sender's clock at the tick it answered, in milliseconds
//     the body  at most `MAX_VISITOR_BODY_BYTES` from a visitor, `MAX_HALF_BODY_BYTES` from the host. Or
//               nothing: the sender has nothing to say, but its copy runs. The host takes a thing from
//               whoever has it and shows no sign of that for a while (../host/HostProgramJudge).
//
// The time is the tick's and not the packet's: things are moved at another pace than packets go, and drawn
// by the packet's time they would jerk. A visitor's clock here is the one its poses are stamped with, so
// that what they move is drawn at the same moment as they are.
//
// WHEN IT IS NEWS. A section goes with a visitor's poses, and those go once a second while the visitor stands
// still. One that says something new holds that off. One that says what the last did, but for the time, goes
// as seldom (`saysTheSame`): nobody learns anything from it but that the copy runs.
//
// WHO IS BELIEVED. The network hands on a section of every peer that is joined, whoever it is. Whoever hears
// one here looks whether the head names the block and the epoch they are in, and whether the sender is
// somebody the block's host let in (its roster; at the host, who is welcomed). Else it is dropped.
//
// WHAT A PROGRAM IS TOLD OF CLOCKS. Nothing: a clock could tell one machine from another. The times that go
// down to a program are those of a `Sender`, which are exact between two sections of one sender, and
// otherwise begin at whatever time it is on the program's own.

import { MAX_COUNTER, isTime } from './ProgramFrames';
import type { ThingEntry } from './ProgramFrames';

/** The bytes before a section's body. */
export const SECTION_HEAD_BYTES = 17;

/** The most bytes of a body, one packet's worth: from a visitor, a person and what of their things moves, and from the host what moves of its own (`MAX_VISITOR_BODY_BYTES` and `MAX_HOST_BODY_BYTES` of ../../sandbox/wire). What does not fit takes turns. */
export const MAX_VISITOR_BODY_BYTES = 226;
export const MAX_HALF_BODY_BYTES = 864;

/** How many sections of one sender wait at the most until the program is told of them: the latest ones. */
export const SECTIONS_KEPT = 4;

/** How often a host sends its visitors a section, in milliseconds, whatever its poses say of themselves. */
export const HALF_SECTION_MS = 125;

/** What a section says. `body` is a stranger's bytes. */
export interface Section {
  epoch: number;
  time: number;
  body: Uint8Array;
}

/** The first four bytes of a key in hex, or undefined if the text does not begin with them. */
function blockOf(host: string): number[] | undefined {
  if (!/^[0-9a-f]{8}/.test(host)) return undefined;
  return [0, 2, 4, 6].map((at) => parseInt(host.slice(at, at + 2), 16));
}

/** The bytes of a section for the block of the peer with the key `host` in hex. Undefined for what could not be read again. */
export function writeSection(host: string, { epoch, time, body }: Section): Uint8Array | undefined {
  const block = blockOf(host);
  if (block === undefined || !Number.isInteger(epoch) || epoch < 1 || epoch > MAX_COUNTER || !isTime(time) || body.length > MAX_HALF_BODY_BYTES) return undefined;
  const out = new Uint8Array(SECTION_HEAD_BYTES + body.length);
  const view = new DataView(out.buffer);
  out.set(block, 1);
  view.setUint32(5, epoch, true);
  view.setFloat64(9, time, true);
  out.set(body, SECTION_HEAD_BYTES);
  return out;
}

/** What a section says if it is one for the block of the peer with the key `host`, with a body of at most `most` bytes. Undefined for any other bytes: it never throws, and what it gives shares no memory with them. */
export function readSection(bytes: Uint8Array, host: string, most: number): Section | undefined {
  const block = blockOf(host);
  if (block === undefined || bytes.length < SECTION_HEAD_BYTES || bytes.length > SECTION_HEAD_BYTES + most) return undefined;
  if (bytes[0] !== 0 || block.some((byte, at) => bytes[1 + at] !== byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const epoch = view.getUint32(5, true);
  const time = view.getFloat64(9, true);
  return epoch === 0 || !isTime(time) ? undefined : { epoch, time, body: new Uint8Array(bytes.subarray(SECTION_HEAD_BYTES)) };
}

/** Whether two sections, as `writeSection` writes them, say the same: each byte is, but for those of the time. */
export function saysTheSame(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at] || (at >= 9 && at < SECTION_HEAD_BYTES));
}

/** What a program is told of one sender in a tick (`Near` of ../../sandbox/wire). */
export interface Near {
  from: number;
  moment: number;
  got: { time: number; body: Uint8Array }[];
}

/** How far from now a moment is believed to be, in milliseconds. What comes straight from a sender and what comes by way of the host can be ahead of each other, though not by much. */
const OFF_MS = 1_000;

/**
 * One sender of sections as a program hears of it: what came since the program was last told, and the
 * sender's clock as the program is told it.
 *
 * Every `now` is a clock of the caller's that begins at 0 with the program's run. The first section of a
 * sender is told to be of the moment it came at, on that clock, and every later one as much later as the
 * sender says. If that is older than the one before or far ahead of now, the sender's clock was set, or the
 * first said what had been true for long: then it is taken to begin anew the same way. So what a program is
 * told always goes forward, never far ahead of its own clock.
 */
export class Sender {
  /** The sender's clock less what the program is told. Undefined before the first section. */
  #base: number | undefined;
  /** The moment of the last section on the sender's clock, and as told; and as told, that of the last before it began anew, if it ever did. */
  #last = -Infinity;
  #told: number;
  #before = -Infinity;
  #got: { time: number; body: Uint8Array }[] = [];
  /** The body of the last section, and whether the one before it said the same. */
  #body: Uint8Array | undefined;
  #rests = false;

  /** Nothing is told to be of `after` or before it. For a sender who was forgotten and comes again, that is the latest they were `told` with. */
  constructor(after = -Infinity) {
    this.#told = after;
  }

  /** The latest moment a program was told of this sender. */
  get told(): number {
    return this.#told;
  }

  /** Whether the last section said what the one before it did. Then the next may be a second away, as poses are of somebody who stands still. */
  get rests(): boolean {
    return this.#rests;
  }

  /** A section came. Says whether it is of another tick than the last: the same one goes with every pose until the copy has answered another. */
  heard({ time, body }: Section, now: number): boolean {
    if (time === this.#last) return false;
    const before = this.#body;
    this.#rests = before?.length === body.length && before.every((byte, at) => byte === body[at]);
    this.#body = body;
    if (this.#base === undefined || time < this.#last || time - this.#base > now + OFF_MS) {
      this.#base = time - Math.max(now, this.#told + 1);
      this.#before = this.#told;
    }
    this.#last = time;
    this.#told = time - this.#base;
    if (body.length > 0) this.#got.push({ time: this.#told, body });
    if (this.#got.length > SECTIONS_KEPT) this.#got.shift();
    return true;
  }

  /**
   * A moment of the sender's clock, which came by way of the host, as the program is told it. If it is far from
   * now, that clock was set since the last section, or it is of long ago: then it is now, and later than
   * everything that came. To be too late does little harm, since the next section is later still. Where a thing
   * rests is said once, and would be passed over if it seemed older than what came before it.
   */
  at(time: number, now: number): number {
    const latest = Math.max(now, this.#told + 1);
    const told = this.#base === undefined ? latest : time - this.#base;
    return Math.abs(told - latest) > OFF_MS ? latest : Math.max(told, this.#before + 1);
  }

  /** What the program is told in this tick: `moment` is the one the sender is shown at, on the sender's clock. Undefined before the first section. What came is told once. */
  near(from: number, moment: number): Near | undefined {
    if (this.#base === undefined) return undefined;
    const got = this.#got;
    this.#got = [];
    return { from, moment: moment - this.#base, got };
  }
}

/**
 * When each word of the host about a thing was, as a program is told it. The words about one thing come in the
 * order they were said, but the moment in each is on the clock of whoever had it then, which may have been
 * set back or is not known here yet. A program takes the later word and the later place, so each word is told
 * to be later than the one before it, and the same word again to be as late as it was.
 */
export class Words {
  readonly #last = new Map<number, { turn: number; time: number; told: number }>();

  /** The moment to tell of this word, which would be `moment` by the clock of the thing's owner. */
  at({ index, turn, time }: ThingEntry, moment: number): number {
    const last = this.#last.get(index);
    if (last?.turn === turn && last.time === time) return last.told;
    const told = last ? Math.max(moment, last.told + 1) : moment;
    this.#last.set(index, { turn, time, told });
    return told;
  }
}
