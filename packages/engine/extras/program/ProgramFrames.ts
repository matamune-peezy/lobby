// The frames of a block's program: what is inside the payload of the wire protocol's program
// message, between a block's host and one visitor of it.
//
// The protocol carries that payload and does not read it (`PeerReliable::Program` in `shared/proto`).
// It gives this format three things to lean on: a payload arrives whole or not at all, payloads
// arrive in the order they were sent, and the receiver knows which peer sent each one. So a frame
// holds no length of its own, no sequence number and no sender, and one payload is exactly one frame.
//
// One link can carry two visits at once: each of two peers can host a block that the other visits.
// So a frame must say which of the receiver's two programs it is for, and for every kind but one the
// kind says it. `join`, `part`, `claim` and `seen` are only ever sent by a visitor's end, so they are
// for the receiver's host half. `welcome`, `state`, `roster`, `things` and `past` are only ever sent by
// a block's host, so they are for the receiver's copy of the sender's block. `send` goes both ways, so
// it alone carries a byte, `to`, that says which.
//
// This file is the whole format, and someone could write the other end from this comment alone. The
// module turns a frame into bytes (`encode`) and bytes into a frame (`decode`), and judges nothing
// else: not whether the sender may send that kind (`SENDER` says who may), not whether a session or
// an epoch is the current one, and not what the JSON says. It imports nothing, and it runs unchanged
// in a browser and in Node.
//
// # The layout
//
// Byte 0 is the id. Every integer is unsigned and little-endian. Nothing is padded or aligned.
//
//     id  name     sender   after the id byte                                  whole frame, in bytes
//     0   join     visitor  u32 session, 32 bytes program                      37
//     1   welcome  host     u32 session, u32 epoch, u32 you, state             14 to 12301
//     2   send     either   u8 to, u32 epoch, u8 n, n bytes name, data         8 to 4135
//     3   state    host     u32 epoch, u32 rev, patch                          10 to 16384
//     4   roster   host     u32 epoch, u16 g, g times (u32 number),            7 + 4 g + 36 k,
//                           then k times (u32 number, 32 bytes key)            at most 16384
//     5   part     visitor  u32 session                                        5
//     6   claim    visitor  u32 epoch, u8 what, u8 index, u32 turn,            41 to 105
//                           f64 time, spot
//     7   things   host     u32 epoch, u32 shape, then n times (u8 index,      9 + 19 n + the spots,
//                           u8 refused, u32 owner, u32 turn, f64 time,         at most 16384
//                           u8 length, spot or nothing)
//     8   past     host     u32 epoch, u32 round, u32 from, u8 late,           14 to 4096
//                           then n times (u8 length, entry)
//     9   seen     visitor  u32 epoch, u32 round, u32 count                    13
//
// Ids 6 to 9 are for what a program shares (SHARED THINGS in packages/engine/program.d.ts): whose each thing is
// and where it was left, and the history. Where a thing is while it moves is not in a frame. It goes with
// the poses, in the section (./ProgramSection).
//
// The list is only ever appended to, and the layout of an id never changes: a new need gets a new
// id. A receiver ignores a frame whose id it does not know. That is not an error and no reason to
// close a link, since the sender may simply be newer.
//
// A frame is at most `MAX_PAYLOAD_BYTES` long, which is the protocol's limit for the payload. An
// empty payload is no frame.
//
// # The fields
//
// - `session` is a number the visitor picks for one attempt to join, and the host echoes it in
//   `welcome`. It is 1 to 4294967295. Zero is never sent, so either end can keep zero for "none".
// - `program` is the hash of the manifest the visitor's copy was built from. Any 32 bytes are taken.
// - `epoch` is the host's count of the times its half of the program started. It is 1 to
//   4294967295. Zero is never sent, so a visitor can keep zero for "not welcomed yet".
// - `to` says which of the receiver's programs a `send` is for. 0 is the receiver's host half: the
//   sender is a visitor's copy of the receiver's block. 1 is the receiver's visitor copy: the sender
//   is the host half of the block the receiver visits. No other value is a frame. Here zero is
//   allowed and means something. A frame is `{ to: 'host' }` for 0 and `{ to: 'visitor' }` for 1.
// - `you`, and each `number` of a roster, is a visitor number: 1 to 16777215 (`MAX_NUMBER`). Zero is
//   never sent, because inside a program zero means the host or nobody. A number stays below 2^24
//   so that it is exact as a 32-bit float, which is how it reaches a program with a pose.
// - `rev` is the count of the patches the host has made in this epoch, so the first patch is 1. It
//   is 1 to 4294967295. Zero is never sent: it would be the state before any patch.
// - `n` is the length of the name, 1 to 32 (`MAX_NAME_BYTES`). The name is ASCII, matches
//   `EVENT_NAME` and is none of `LIFECYCLE_NAMES`: those are events the engine itself raises, and
//   they cannot be sent. An `n` of zero is refused, since the empty name is no name.
// - `g` counts the numbers that left and may be zero. `k` is not written: the entries run to the
//   end of the frame, so what follows the `g` numbers must be a whole number of 36-byte entries,
//   and that number may be zero. A roster with neither is allowed and says nothing.
// - `key` is the public key of the visitor with that number. Any 32 bytes are taken.
//
// - `what` says what a visitor's copy claims of the thing: 0 that it takes it, 1 that it gives it to the
//   host half, 2 that the thing, which is its own, has come to rest (`CLAIM`). No other value is a frame.
// - `index` is a thing's place in the order the program declares its things in, 0 to 255.
// - `turn` counts the changes of a thing's owner, as the host counts them. It is 0 to 4294967295: 0 is
//   before the first. In a `claim` it is the latest the visitor had heard of.
// - `time` is a moment on a clock of its own, in milliseconds, as a 64-bit float: in a `claim` the
//   visitor's clock at the tick the claim was made in, and in `things` the clock of whoever owns the
//   thing, at the moment its spot is of. It is the clock that the owner's sections name (./ProgramSection). It is
//   0 to 2^53 - 1 (`MAX_TIME`), and need not be whole.
// - `spot` is where a thing is, how it is turned, its state and its speed, as the program's runtime
//   writes them: 22 to 86 bytes, which this module does not read. In `things` its length is written
//   before it, and may be 0: then there is no spot, and the thing is where it was last seen, standing
//   still, or where it was declared if it was never seen.
// - `shape` stands for what the host half's program declared. A program that declares nothing has 0.
// - `refused` is 1 if this entry answers a claim of the receiver's that was not granted, and else 0.
// - `owner` is the number of the visitor who has the thing, or 0 for the host half.
// - `n` is not written, in `things` and in `past`: the entries run to the end of the frame. `things` has
//   at most 256, and both may have none. All of a program's things may be more than one frame holds: then they
//   go as several `things` frames, one after the other.
// - `round` is a number the host gives the history, and goes up by one when it is emptied. Each epoch begins
//   with one of chance, so a visitor with entries of another round has none of this one. It is 0 to 4294967295.
// - `from` is the number of the first entry of a `past`, counted from 0 in its round, so the entries
//   are `from`, `from` + 1 and so on, and there are never more than 4294967295. `count` of a `seen` is how many entries of that round the
//   visitor has: it has every one whose number is below it.
// - `late` is 1 if every entry of the frame had happened a while ago when it was sent, and 0 if none had.
// - an `entry` of the history is JSON of 1 to 255 bytes, with its length before it.
//
// # The two lists of a roster
//
// They are told apart by `g` alone: the first `g` numbers left, and everything after them arrived.
// A roster is a change, not a whole list. The receiver first forgets every number that left, then
// learns each (number, key) in the order written, a later entry for a number replacing an earlier
// one. So a number in both lists ends up known. This module does not look for repeats.
//
// # The tail of JSON
//
// `state`, `data` and `patch` are text: UTF-8, from the end of the fixed part to the end of the
// frame, with no length before it and no terminator after it. (An entry of the history is text too, with
// its length before it.) This module carries the text as a
// string and never parses it. It promises the receiver valid UTF-8 within the lengths below, and
// nothing more: whether it is JSON at all, and JSON of the right shape, is for whoever parses it
// to find out, expecting anything.
//
// - `state` is the program's whole state, an object as JSON. It is 1 to 12288 bytes
//   (`MAX_STATE_BYTES`). It is never empty: the least state is `{}`.
// - `data` is what an event carries. It is 0 to 4096 bytes (`MAX_SEND_BYTES`); the name is not
//   counted. Empty means the event was sent with no data, and the receiver hands its program
//   `undefined`.
// - `patch` is `{"set":{...},"del":[...]}`: the top-level keys of the state that changed, with
//   their new values, and those that were removed. It is 1 to 16375 bytes (`MAX_PATCH_BYTES`): what
//   is left of the largest frame. It is never empty. A change that does not fit in one frame has to
//   be sent as several patches, each with the next `rev`.
//
// UTF-8 is read strictly: a byte sequence that is not well-formed UTF-8 (a stray continuation byte,
// an overlong form, an encoded surrogate, a sequence cut short) makes the whole frame unreadable.
// A byte order mark is not stripped. It is the character U+FEFF like any other, so the same bytes
// go out again when the frame is encoded again.
//
// # Reading and writing
//
// `decode` is written for bytes from a stranger. It gives `null` for anything that is not exactly a
// frame as described above, it never throws, and it reads only the bytes of the view it was given.
// There is one way to write each frame, so `encode(decode(bytes))` gives the same bytes back.
// Nothing in a decoded frame shares memory with the bytes it was read from.
//
// `encode` throws a `RangeError` for a frame that `decode` would not give back: a number out of its
// range, a name that cannot be sent, a hash or a key that is not 32 bytes, a spot or text outside its
// lengths, text with half a surrogate pair in it (UTF-8 cannot carry one), or a frame over its limit.

/**
 * The most bytes one frame may be: the most the protocol carries in one program message.
 *
 * This mirrors `MAX_PROGRAM_PAYLOAD_LEN` of the wire protocol crate (`shared/proto/src/lib.rs`).
 * The two must be the same number: a longer frame would be refused by the sender's own client.
 */
export const MAX_PAYLOAD_BYTES = 16 * 1024;

/**
 * The most bytes a program's whole state may be, as JSON in UTF-8: the `state` of a `welcome`.
 * The same number as the limit the host half is held to when it shares its state.
 */
export const MAX_STATE_BYTES = 12 * 1024;

/**
 * The most bytes the patch of a `state` frame may be, as JSON in UTF-8: what `MAX_PAYLOAD_BYTES`
 * leaves after the id, the epoch and the revision. A change larger than this goes as several
 * patches.
 */
export const MAX_PATCH_BYTES = MAX_PAYLOAD_BYTES - 9;

/**
 * The most bytes the data of a `send` may be, as JSON in UTF-8. The name is not counted. The same
 * number as the limit the gate holds a program to on the way out.
 */
export const MAX_SEND_BYTES = 4096;

/** A visitor says how much they have once for every this many bytes of `past` frames. With the longest frame on top that stays within `PAST_AHEAD_BYTES` of ../host/HostProgramPast, or neither end would go on. */
export const SEEN_EVERY_BYTES = 4 * 1024;

/** The most bytes, which are also characters, an event's name may be. */
export const MAX_NAME_BYTES = 32;

/**
 * The greatest visitor number: one below 2^24, so that every number is exact as a 32-bit float.
 * The least is 1. Zero never names a visitor.
 */
export const MAX_NUMBER = 2 ** 24 - 1;

/** The greatest session, epoch and revision: all a `u32` holds. The least of each is 1. */
export const MAX_COUNTER = 2 ** 32 - 1;

/** The length of the hash of a manifest, the `program` of a `join`, in bytes. */
export const HASH_BYTES = 32;

/** The length of a visitor's public key in a roster, in bytes. */
export const KEY_BYTES = 32;

/** The most things a program may declare, and so the most entries of one `things` frame. */
export const MAX_THINGS = 256;

/** The most bytes the state of one thing takes. */
export const MAX_THING_STATE_BYTES = 64;

/**
 * The bytes of a spot beside the thing's state: ten for the place and the turn, which come first, and
 * after the state twelve for the speed, as three 32-bit floats in metres a second.
 */
export const SPOT_PLACE_BYTES = 10;
export const SPOT_SPEED_BYTES = 12;

/** The least and the most bytes of a spot. */
export const MIN_SPOT_BYTES = SPOT_PLACE_BYTES + SPOT_SPEED_BYTES;
export const MAX_SPOT_BYTES = MIN_SPOT_BYTES + MAX_THING_STATE_BYTES;

/** The greatest time a frame can say, in milliseconds. The least is 0. */
export const MAX_TIME = Number.MAX_SAFE_INTEGER;

/** The most bytes of one `past` frame, the whole of it. */
export const MAX_PAST_BYTES = 4096;

/** The most bytes of one entry of the history, as JSON in UTF-8. */
export const MAX_ENTRY_BYTES = 255;

/** What a visitor's copy claims of a thing: the `what` of a `claim`. */
export const CLAIM = Object.freeze({ TAKE: 0, GIVE: 1, REST: 2 } as const);

/**
 * What the name of an event looks like: a letter, then up to 31 more letters, digits or `_.:-`.
 * The lifecycle names match it too, since a program listens for them by name: see
 * {@link isSendableName} for what may be sent.
 */
export const EVENT_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,31}$/;

/**
 * The names of the events the engine itself raises in a program. A program listens for them and
 * can never send them, so a `send` frame with one of these names does not decode.
 */
export const LIFECYCLE_NAMES: readonly string[] = Object.freeze(['enter', 'leave', 'state']);

/** The kinds of frame. A kind's place in this list is its id, the first byte of the frame. */
export const FRAME_NAMES = Object.freeze(['join', 'welcome', 'send', 'state', 'roster', 'part', 'claim', 'things', 'past', 'seen'] as const);

/** The name of a kind of frame. */
export type FrameKind = (typeof FRAME_NAMES)[number];

/**
 * Which end of a visit sends each kind, and so which of the receiver's two programs a frame is for:
 * what a visitor's copy sends is for the receiver's host half, and what a host half sends is for
 * the receiver's copy of the sender's block. A `send` says it in its own `to`. `decode` does not
 * know what the receiver hosts or visits, so the receiver routes by this and drops what it has no
 * program for.
 */
export const SENDER: Readonly<Record<FrameKind, 'visitor' | 'host' | 'either'>> = Object.freeze({
  join: 'visitor',
  welcome: 'host',
  send: 'either',
  state: 'host',
  roster: 'host',
  part: 'visitor',
  claim: 'visitor',
  things: 'host',
  past: 'host',
  seen: 'visitor',
});

/** A visitor asks the host to let its copy of the program in. */
export interface JoinFrame {
  kind: 'join';
  /** The visitor's number for this attempt, 1 to {@link MAX_COUNTER}. */
  session: number;
  /** The hash of the manifest this copy was built from: {@link HASH_BYTES} bytes. */
  program: Uint8Array;
}

/** The host lets a visitor's copy in, and gives it the state whole. */
export interface WelcomeFrame {
  kind: 'welcome';
  /** The session of the `join` this answers, 1 to {@link MAX_COUNTER}. */
  session: number;
  /** The host's epoch, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** The number of the visitor this is sent to, 1 to {@link MAX_NUMBER}. */
  you: number;
  /** The whole state as JSON, 1 to {@link MAX_STATE_BYTES} bytes of UTF-8. Not parsed here. */
  state: string;
}

/** An event a program sent, from a visitor's copy to the host half or the other way. */
export interface SendFrame {
  kind: 'send';
  /**
   * Which of the receiver's programs this is for. `'host'` (byte 0): its host half, and the sender
   * is a visitor's copy. `'visitor'` (byte 1): its visitor copy, and the sender is a host half.
   */
  to: 'host' | 'visitor';
  /** The epoch the sender believes is the current one, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** The event's name: {@link isSendableName} holds for it. */
  name: string;
  /**
   * What the event carries as JSON, at most {@link MAX_SEND_BYTES} bytes of UTF-8, or the empty
   * string for an event sent with no data. Not parsed here.
   */
  data: string;
}

/** The host tells a visitor which top-level keys of the state changed. */
export interface StateFrame {
  kind: 'state';
  /** The host's epoch, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** Which patch of this epoch this is, counted from 1, up to {@link MAX_COUNTER}. */
  rev: number;
  /** `{"set":{...},"del":[...]}` as JSON, 1 to {@link MAX_PATCH_BYTES} bytes of UTF-8. Not parsed here. */
  patch: string;
}

/** One visitor in a roster. */
export interface RosterEntry {
  /** The visitor's number, 1 to {@link MAX_NUMBER}. */
  number: number;
  /** The visitor's public key: {@link KEY_BYTES} bytes. */
  key: Uint8Array;
}

/**
 * The host tells a visitor who left and who arrived. The receiver forgets `gone` first and then
 * learns `here`, in order. Either list may be empty. The frame is at most
 * {@link MAX_PAYLOAD_BYTES}: 7 bytes, 4 for each number gone and 36 for each entry.
 */
export interface RosterFrame {
  kind: 'roster';
  /** The host's epoch, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** The numbers of the visitors that left, each 1 to {@link MAX_NUMBER}. */
  gone: number[];
  /** The visitors that arrived, or that the receiver is told of for the first time. */
  here: RosterEntry[];
}

/** A visitor tells the host that its copy has stopped. */
export interface PartFrame {
  kind: 'part';
  /** The session that ends, 1 to {@link MAX_COUNTER}. */
  session: number;
}

/** What a visitor's copy claims of one thing: that it takes it, gives it, or has laid it down. */
export interface ClaimFrame {
  kind: 'claim';
  /** The epoch the sender believes is the current one, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** One of {@link CLAIM}. */
  what: 0 | 1 | 2;
  /** Which thing, below {@link MAX_THINGS}. */
  index: number;
  /** The latest turn of the thing the sender had heard of, 0 to {@link MAX_COUNTER}. */
  turn: number;
  /** The sender's clock at the tick it made the claim in, 0 to {@link MAX_TIME}. */
  time: number;
  /** Where the thing is and how fast it goes: {@link MIN_SPOT_BYTES} to {@link MAX_SPOT_BYTES} bytes. Not read here. */
  spot: Uint8Array;
}

/** What the host says of one thing. */
export interface ThingEntry {
  /** Which thing, below {@link MAX_THINGS}. */
  index: number;
  /** Whether this answers a claim of the receiver's that was not granted. */
  refused: boolean;
  /** The number of the visitor who has it, up to {@link MAX_NUMBER}, or 0 for the host half. */
  owner: number;
  /** How many times its owner changed, 0 to {@link MAX_COUNTER}. */
  turn: number;
  /** The moment the spot is of, on the owner's clock, 0 to {@link MAX_TIME}. */
  time: number;
  /** As in a {@link ClaimFrame}, or no bytes: the thing is where it was last seen, standing still. */
  spot: Uint8Array;
}

/** The host tells a visitor whose things are and where they were left: after a welcome all of them, and from then on those of which something changed. */
export interface ThingsFrame {
  kind: 'things';
  /** The host's epoch, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** What stands for what the host half's program declared, up to {@link MAX_COUNTER}. 0: it declares nothing. */
  shape: number;
  /** At most {@link MAX_THINGS}. */
  list: ThingEntry[];
}

/** The host tells a visitor what was added to the history. */
export interface PastFrame {
  kind: 'past';
  /** The host's epoch, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** The number of the round the entries are of, up to {@link MAX_COUNTER}: another than before says that the history was emptied. */
  round: number;
  /** The number of the first entry of `list` in its round, counted from 0. With the entries it comes to at most {@link MAX_COUNTER}. */
  from: number;
  /** Whether the entries had happened a while ago. */
  late: boolean;
  /** The entries in order, each 1 to {@link MAX_ENTRY_BYTES} bytes of JSON. Not parsed here. The frame is at most {@link MAX_PAST_BYTES}. */
  list: string[];
}

/** A visitor tells the host how much of the history it has. */
export interface SeenFrame {
  kind: 'seen';
  /** The host's epoch, 1 to {@link MAX_COUNTER}. */
  epoch: number;
  /** The round of the last `past` it was sent, and how many entries of that round it has. */
  round: number;
  count: number;
}

/** One frame, of any kind. */
export type Frame =
  | JoinFrame | WelcomeFrame | SendFrame | StateFrame | RosterFrame | PartFrame
  | ClaimFrame | ThingsFrame | PastFrame | SeenFrame;

/** Whether `name` looks like the name of an event: a string that matches {@link EVENT_NAME}. */
export function isEventName(name: string): boolean {
  return typeof name === 'string' && EVENT_NAME.test(name);
}

/**
 * Whether a program may send an event of this name: it is an event's name and none of
 * {@link LIFECYCLE_NAMES}.
 */
export function isSendableName(name: string): boolean {
  return isEventName(name) && !LIFECYCLE_NAMES.includes(name);
}

// The length of each kind's fixed part, the id included.
const JOIN_BYTES = 5 + HASH_BYTES;
const WELCOME_HEAD = 13;
const SEND_HEAD = 7;
const STATE_HEAD = 9;
const ROSTER_HEAD = 7;
const ROSTER_ENTRY_BYTES = 4 + KEY_BYTES;
const PART_BYTES = 5;
const CLAIM_HEAD = 19;
export const THINGS_HEAD = 9;
export const THING_HEAD = 19;
export const PAST_HEAD = 14;
const SEEN_BYTES = 13;

/** Half a surrogate pair on its own. With the `u` flag a whole pair is one character and no match. */
const LONE_SURROGATE = /\p{Surrogate}/u;

const encoder = new TextEncoder();
/** Strict, and it keeps a byte order mark as the character it is. */
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The bytes of a frame: a new array of exactly the frame's length.
 *
 * Throws a `RangeError` for a frame {@link decode} would not give back.
 */
export function encode(frame: Frame): Uint8Array {
  switch (frame.kind) {
    case 'join': {
      const out = new Uint8Array(JOIN_BYTES);
      out[0] = 0;
      putU32(out, 1, counter(frame.session, 'session'));
      out.set(exactly(frame.program, HASH_BYTES, 'program'), 5);
      return out;
    }
    case 'welcome': {
      const session = counter(frame.session, 'session');
      const epoch = counter(frame.epoch, 'epoch');
      const you = visitor(frame.you, 'you');
      const state = utf8(frame.state, 1, MAX_STATE_BYTES, 'state');
      const out = new Uint8Array(WELCOME_HEAD + state.length);
      out[0] = 1;
      putU32(out, 1, session);
      putU32(out, 5, epoch);
      putU32(out, 9, you);
      out.set(state, WELCOME_HEAD);
      return out;
    }
    case 'send': {
      const to = frame.to;
      if (to !== 'host' && to !== 'visitor') {
        throw new RangeError(`a send is to 'host' or to 'visitor', not ${String(to)}`);
      }
      const epoch = counter(frame.epoch, 'epoch');
      const name = frame.name;
      if (!isSendableName(name)) {
        const shown = typeof name === 'string' ? JSON.stringify(name.slice(0, 40)) : String(name);
        throw new RangeError(`an event named ${shown} cannot be sent`);
      }
      const data = utf8(frame.data, 0, MAX_SEND_BYTES, 'data');
      const out = new Uint8Array(SEND_HEAD + name.length + data.length);
      out[0] = 2;
      out[1] = to === 'host' ? 0 : 1;
      putU32(out, 2, epoch);
      out[6] = name.length;
      for (let i = 0; i < name.length; i++) out[SEND_HEAD + i] = name.charCodeAt(i);
      out.set(data, SEND_HEAD + name.length);
      return out;
    }
    case 'state': {
      const epoch = counter(frame.epoch, 'epoch');
      const rev = counter(frame.rev, 'rev');
      const patch = utf8(frame.patch, 1, MAX_PATCH_BYTES, 'patch');
      const out = new Uint8Array(STATE_HEAD + patch.length);
      out[0] = 3;
      putU32(out, 1, epoch);
      putU32(out, 5, rev);
      out.set(patch, STATE_HEAD);
      return out;
    }
    case 'roster': {
      const epoch = counter(frame.epoch, 'epoch');
      const { gone, here } = frame;
      if (!Array.isArray(gone) || !Array.isArray(here)) {
        throw new RangeError('the two lists of a roster must be arrays');
      }
      const length = ROSTER_HEAD + 4 * gone.length + ROSTER_ENTRY_BYTES * here.length;
      if (length > MAX_PAYLOAD_BYTES) {
        throw new RangeError(
          `a roster of ${gone.length} gone and ${here.length} here is ${length} bytes, over the ${MAX_PAYLOAD_BYTES} of a frame`,
        );
      }
      const out = new Uint8Array(length);
      out[0] = 4;
      putU32(out, 1, epoch);
      out[5] = gone.length & 0xff;
      out[6] = gone.length >>> 8;
      let at = ROSTER_HEAD;
      for (const number of gone) {
        putU32(out, at, visitor(number, 'a number gone'));
        at += 4;
      }
      for (const entry of here) {
        putU32(out, at, visitor(entry.number, 'a number here'));
        out.set(exactly(entry.key, KEY_BYTES, 'key'), at + 4);
        at += ROSTER_ENTRY_BYTES;
      }
      return out;
    }
    case 'part': {
      const out = new Uint8Array(PART_BYTES);
      out[0] = 5;
      putU32(out, 1, counter(frame.session, 'session'));
      return out;
    }
    case 'claim': {
      const epoch = counter(frame.epoch, 'epoch');
      const what = below(frame.what, 3, 'what');
      const index = below(frame.index, MAX_THINGS, 'index');
      const turn = count(frame.turn, 'turn');
      const time = moment(frame.time);
      const at = spot(frame.spot, MIN_SPOT_BYTES);
      const out = new Uint8Array(CLAIM_HEAD + at.length);
      out[0] = 6;
      putU32(out, 1, epoch);
      out[5] = what;
      out[6] = index;
      putU32(out, 7, turn);
      putF64(out, 11, time);
      out.set(at, CLAIM_HEAD);
      return out;
    }
    case 'things': {
      const epoch = counter(frame.epoch, 'epoch');
      const shape = count(frame.shape, 'shape');
      const { list } = frame;
      if (!Array.isArray(list) || list.length > MAX_THINGS) throw new RangeError(`things must be a list of at most ${MAX_THINGS}`);
      const length = list.reduce((sum, one) => sum + THING_HEAD + spot(one.spot, 0).length, THINGS_HEAD);
      if (length > MAX_PAYLOAD_BYTES) throw new RangeError(`these things are ${length} bytes, over the ${MAX_PAYLOAD_BYTES} of a frame: send them as several`);
      const out = new Uint8Array(length);
      out[0] = 7;
      putU32(out, 1, epoch);
      putU32(out, 5, shape);
      let at = THINGS_HEAD;
      for (const one of list) {
        out[at] = below(one.index, MAX_THINGS, 'index');
        out[at + 1] = one.refused ? 1 : 0;
        putU32(out, at + 2, one.owner === 0 ? 0 : visitor(one.owner, 'owner'));
        putU32(out, at + 6, count(one.turn, 'turn'));
        putF64(out, at + 10, moment(one.time));
        out[at + 18] = one.spot.length;
        out.set(one.spot, at + THING_HEAD);
        at += THING_HEAD + one.spot.length;
      }
      return out;
    }
    case 'past': {
      const epoch = counter(frame.epoch, 'epoch');
      const round = count(frame.round, 'round');
      const from = count(frame.from, 'from');
      if (!Array.isArray(frame.list)) throw new RangeError('a past must have a list');
      count(from + frame.list.length, 'the last entry of a past');
      const list = frame.list.map((entry) => utf8(entry, 1, MAX_ENTRY_BYTES, 'an entry'));
      const length = list.reduce((sum, entry) => sum + 1 + entry.length, PAST_HEAD);
      if (length > MAX_PAST_BYTES) throw new RangeError(`a past is ${length} bytes, over ${MAX_PAST_BYTES}`);
      const out = new Uint8Array(length);
      out[0] = 8;
      putU32(out, 1, epoch);
      putU32(out, 5, round);
      putU32(out, 9, from);
      out[13] = frame.late ? 1 : 0;
      let at = PAST_HEAD;
      for (const entry of list) {
        out[at] = entry.length;
        out.set(entry, at + 1);
        at += 1 + entry.length;
      }
      return out;
    }
    case 'seen': {
      const out = new Uint8Array(SEEN_BYTES);
      out[0] = 9;
      putU32(out, 1, counter(frame.epoch, 'epoch'));
      putU32(out, 5, count(frame.round, 'round'));
      putU32(out, 9, count(frame.count, 'count'));
      return out;
    }
    default:
      throw new RangeError(`there is no frame of kind ${String((frame as { kind?: unknown }).kind)}`);
  }
}

/**
 * The frame these bytes are, or `null` when they are not exactly one frame of a kind this module
 * knows. The bytes are taken to come from a stranger: this never throws and never reads outside
 * the view. What it returns shares no memory with `bytes`.
 */
export function decode(bytes: Uint8Array): Frame | null {
  if (!(bytes instanceof Uint8Array)) return null;
  const length = bytes.length;
  if (length < 1 || length > MAX_PAYLOAD_BYTES) return null;
  switch (bytes[0]) {
    case 0: {
      if (length !== JOIN_BYTES) return null;
      const session = u32(bytes, 1);
      if (session === 0) return null;
      return { kind: 'join', session, program: copy(bytes, 5, JOIN_BYTES) };
    }
    case 1: {
      // At least one byte of state, and no more than a state may be.
      if (length <= WELCOME_HEAD || length - WELCOME_HEAD > MAX_STATE_BYTES) return null;
      const session = u32(bytes, 1);
      const epoch = u32(bytes, 5);
      const you = u32(bytes, 9);
      if (session === 0 || epoch === 0 || you === 0 || you > MAX_NUMBER) return null;
      const state = text(bytes, WELCOME_HEAD);
      if (state === null) return null;
      return { kind: 'welcome', session, epoch, you, state };
    }
    case 2: {
      if (length < SEND_HEAD) return null;
      const side = bytes[1];
      const epoch = u32(bytes, 2);
      const n = bytes[6];
      if (side > 1 || epoch === 0 || n === 0 || n > MAX_NAME_BYTES) return null;
      const dataAt = SEND_HEAD + n;
      // The name is all there, and what follows it is no more than data may be.
      if (length < dataAt || length - dataAt > MAX_SEND_BYTES) return null;
      let name = '';
      for (let i = SEND_HEAD; i < dataAt; i++) name += String.fromCharCode(bytes[i]);
      if (!isSendableName(name)) return null;
      const data = text(bytes, dataAt);
      if (data === null) return null;
      return { kind: 'send', to: side === 0 ? 'host' : 'visitor', epoch, name, data };
    }
    case 3: {
      // At least one byte of patch. The frame's own limit is the patch's.
      if (length <= STATE_HEAD) return null;
      const epoch = u32(bytes, 1);
      const rev = u32(bytes, 5);
      if (epoch === 0 || rev === 0) return null;
      const patch = text(bytes, STATE_HEAD);
      if (patch === null) return null;
      return { kind: 'state', epoch, rev, patch };
    }
    case 4: {
      if (length < ROSTER_HEAD) return null;
      const epoch = u32(bytes, 1);
      const g = bytes[5] | (bytes[6] << 8);
      const hereAt = ROSTER_HEAD + 4 * g;
      // The count is covered by the bytes, and what follows is whole entries.
      if (epoch === 0 || hereAt > length || (length - hereAt) % ROSTER_ENTRY_BYTES !== 0) return null;
      const gone: number[] = [];
      for (let at = ROSTER_HEAD; at < hereAt; at += 4) {
        const number = u32(bytes, at);
        if (number === 0 || number > MAX_NUMBER) return null;
        gone.push(number);
      }
      const here: RosterEntry[] = [];
      for (let at = hereAt; at < length; at += ROSTER_ENTRY_BYTES) {
        const number = u32(bytes, at);
        if (number === 0 || number > MAX_NUMBER) return null;
        here.push({ number, key: copy(bytes, at + 4, at + ROSTER_ENTRY_BYTES) });
      }
      return { kind: 'roster', epoch, gone, here };
    }
    case 5: {
      if (length !== PART_BYTES) return null;
      const session = u32(bytes, 1);
      if (session === 0) return null;
      return { kind: 'part', session };
    }
    case 6: {
      if (length < CLAIM_HEAD + MIN_SPOT_BYTES || length > CLAIM_HEAD + MAX_SPOT_BYTES) return null;
      const epoch = u32(bytes, 1);
      const what = bytes[5];
      const index = bytes[6];
      const time = f64(bytes, 11);
      if (epoch === 0 || (what !== 0 && what !== 1 && what !== 2) || index >= MAX_THINGS || !isTime(time)) return null;
      return { kind: 'claim', epoch, what, index, turn: u32(bytes, 7), time, spot: copy(bytes, CLAIM_HEAD, length) };
    }
    case 7: {
      if (length < THINGS_HEAD) return null;
      const epoch = u32(bytes, 1);
      if (epoch === 0) return null;
      const list: ThingEntry[] = [];
      for (let at = THINGS_HEAD; at < length;) {
        if (list.length === MAX_THINGS || at + THING_HEAD > length) return null;
        const index = bytes[at];
        const refused = bytes[at + 1];
        const owner = u32(bytes, at + 2);
        const time = f64(bytes, at + 10);
        const spotLength = bytes[at + 18];
        const next = at + THING_HEAD + spotLength;
        if (index >= MAX_THINGS || refused > 1 || owner > MAX_NUMBER || !isTime(time)) return null;
        if ((spotLength !== 0 && (spotLength < MIN_SPOT_BYTES || spotLength > MAX_SPOT_BYTES)) || next > length) return null;
        list.push({ index, refused: refused === 1, owner, turn: u32(bytes, at + 6), time, spot: copy(bytes, at + THING_HEAD, next) });
        at = next;
      }
      return { kind: 'things', epoch, shape: u32(bytes, 5), list };
    }
    case 8: {
      if (length < PAST_HEAD || length > MAX_PAST_BYTES) return null;
      const epoch = u32(bytes, 1);
      const late = bytes[13];
      if (epoch === 0 || late > 1) return null;
      const list: string[] = [];
      for (let at = PAST_HEAD; at < length;) {
        const next = at + 1 + bytes[at];
        if (bytes[at] === 0 || next > length) return null;
        const entry = text(bytes.subarray(0, next), at + 1);
        if (entry === null) return null;
        list.push(entry);
        at = next;
      }
      const from = u32(bytes, 9);
      // A visitor says how many entries they have then, and no `seen` can say more than that.
      if (from + list.length > MAX_COUNTER) return null;
      return { kind: 'past', epoch, round: u32(bytes, 5), from, late: late === 1, list };
    }
    case 9: {
      if (length !== SEEN_BYTES) return null;
      const epoch = u32(bytes, 1);
      if (epoch === 0) return null;
      return { kind: 'seen', epoch, round: u32(bytes, 5), count: u32(bytes, 9) };
    }
    default:
      return null;
  }
}

/** Reads a `u32` at `at`. The caller has checked that the four bytes are there. */
function u32(bytes: Uint8Array, at: number): number {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
}

function putU32(out: Uint8Array, at: number, value: number): void {
  out[at] = value & 0xff;
  out[at + 1] = (value >>> 8) & 0xff;
  out[at + 2] = (value >>> 16) & 0xff;
  out[at + 3] = value >>> 24;
}

/** Reads an `f64` at `at`. The caller has checked that the eight bytes are there. */
function f64(bytes: Uint8Array, at: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getFloat64(at, true);
}

function putF64(out: Uint8Array, at: number, value: number): void {
  new DataView(out.buffer, out.byteOffset, out.length).setFloat64(at, value, true);
}

/** Whether a number can be a moment: 0 to {@link MAX_TIME}. No number that is none is, and neither is the zero with a minus, which would be a second way to write 0. */
export function isTime(value: number): boolean {
  return value >= 0 && value <= MAX_TIME && !Object.is(value, -0);
}

/**
 * A plain `Uint8Array` with its own memory, holding the bytes from `from` up to `to`. Not `slice`:
 * on a Node `Buffer`, which is a `Uint8Array` too, `slice` gives a view of the same memory.
 */
function copy(bytes: Uint8Array, from: number, to: number): Uint8Array {
  return new Uint8Array(bytes.subarray(from, to));
}

/** The bytes from `from` to the end as text, or `null` when they are not well-formed UTF-8. */
function text(bytes: Uint8Array, from: number): string | null {
  try {
    return decoder.decode(bytes.subarray(from));
  } catch {
    return null;
  }
}

/** A session, an epoch or a revision to write: a whole number from 1 to {@link MAX_COUNTER}. */
function counter(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_COUNTER) {
    throw new RangeError(`${what} must be a whole number from 1 to ${MAX_COUNTER}, not ${String(value)}`);
  }
  return value;
}

/** A visitor number to write: a whole number from 1 to {@link MAX_NUMBER}. */
function visitor(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_NUMBER) {
    throw new RangeError(`${what} must be a visitor number from 1 to ${MAX_NUMBER}, not ${String(value)}`);
  }
  return value;
}

/** A turn, a round, a shape or a count to write: a whole number from 0 to {@link MAX_COUNTER}. */
function count(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_COUNTER) {
    throw new RangeError(`${what} must be a whole number from 0 to ${MAX_COUNTER}, not ${String(value)}`);
  }
  return value;
}

/** A whole number from 0 to write, below `end`. */
function below(value: number, end: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value >= end) throw new RangeError(`${what} must be a whole number below ${end}, not ${String(value)}`);
  return value;
}

/** A time to write. */
function moment(value: number): number {
  if (typeof value !== 'number' || !isTime(value)) throw new RangeError(`time must be 0 to ${MAX_TIME}, not ${String(value)}`);
  return value;
}

/** A spot to write: {@link MIN_SPOT_BYTES} to {@link MAX_SPOT_BYTES} bytes, or none if `least` is 0. */
function spot(bytes: Uint8Array, least: number): Uint8Array {
  const held = bytes instanceof Uint8Array && ((bytes.length >= MIN_SPOT_BYTES && bytes.length <= MAX_SPOT_BYTES) || (least === 0 && bytes.length === 0));
  if (!held) throw new RangeError(`a spot must be ${MIN_SPOT_BYTES} to ${MAX_SPOT_BYTES} bytes`);
  return bytes;
}

/** A hash or a key to write: exactly `length` bytes. */
function exactly(bytes: Uint8Array, length: number, what: string): Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new RangeError(`${what} must be ${length} bytes`);
  }
  return bytes;
}

/** Text to write as UTF-8, which must come to between `least` and `most` bytes. */
function utf8(value: string, least: number, most: number, what: string): Uint8Array {
  if (typeof value !== 'string') throw new RangeError(`${what} must be a string`);
  // A character is at least one byte, so text this long is over before it is encoded.
  if (value.length > most) throw new RangeError(`${what} is over ${most} bytes`);
  if (LONE_SURROGATE.test(value)) {
    throw new RangeError(`${what} holds half a surrogate pair, which UTF-8 cannot carry`);
  }
  const bytes = encoder.encode(value);
  if (bytes.length > most) throw new RangeError(`${what} is ${bytes.length} bytes, over ${most}`);
  if (bytes.length < least) throw new RangeError(`${what} must not be empty`);
  return bytes;
}
