// Whom one talks with, and what is said to them: what voice needs of the network (`VoiceNetwork`), made of the
// `voice` channels of the links and of who stands where in the page.
//
// Two people are joined when each has told the other that they want it. Each page wants the `MOST` people
// nearest to it, from `NEAR` metres on and until they are `FAR` metres away. So nobody is heard by somebody
// they do not hear, and nobody picks but the two.
//
// Only who can answer takes one of those places: somebody whose link has an open voice channel, direct or
// relayed. Somebody who was asked and has not said yes for `PATIENCE_MS` has a place only while nobody else needs
// it, until they first say it. That is every peer without the channel (a bot, an older page), a page that has been
// hidden since it was loaded, and whoever has enough people nearer to them, who says it as soon as they have room.
//
// VOICE FOLLOWS SIGHT. While the picture is the inside of a block, a page wants only who stands in that
// block. Since both have to want it, voices stop at the wall in both directions.
//
// ON THE WIRE a message of the channel is one of two, and over a relay it follows 0xfd on relay control
// (shared/proto/src/relay.rs). Numbers are big-endian.
//
//   one byte     1: I want to talk with you. 0: I no longer do. Until the first of them it is 0.
//   a frame      2, then
//                  u16   its number among the frames sent to this peer: one more than the last, and 0 after 65535;
//                  u32   its time: when it began, counted in frames of 60 ms by the sender's sound;
//                  ...   one Opus packet (RFC 6716) of 60 ms, mono, 48 kHz, of at least one byte.
//                It is sent only while both want it, and only while its sender speaks: nothing goes in silence.
//                Two that follow each other in speech have times one apart, and the time jumps over a silence.
//                The number says what was sent and did not come; a receiver plays each frame at its time.
//
// A message is at most `MAX_VOICE_BYTES` long. A frame is 7 bytes and the sound, some 120 at 16 kbit/s, and
// about 17 go out each second to each listener while somebody talks. Anything else is ignored. How much a peer
// may say is bounded by the channel (../transport/TransportLinks).

import type { World } from '../../World';
import { MAX_VOICE_BYTES, type VoiceChannels, type VoiceHandlers, type VoiceNetwork } from './VoiceNetwork';

/** The most people one talks with at once. */
export const MOST = 8;
/** How near somebody has to come, and how far they may then go, in metres between the heads. */
export const NEAR = 12;
export const FAR = 16;
/** How often it is looked who is near, in milliseconds. */
const LOOK_MS = 250;
/** How long somebody who is asked keeps their place without wanting it too. A page that looks answers within two looks. */
const PATIENCE_MS = 3000;

const YES = Uint8Array.of(1);
const NO = Uint8Array.of(0);

interface Place { x: number; y: number; z: number }

/**
 * Those of `people` who are near, by their peers and from the nearest on: each within `NEAR` metres of `own`, or
 * within `FAR` if `kept` has them. Somebody kept comes after somebody else only if that one is nearer by the
 * difference of the two, so that two who stand about as far away do not take turns at the last place.
 */
function nearest(own: Place, people: Iterable<[peer: string, head: Place]>, kept: { has(peer: string): boolean }): string[] {
  const found: [peer: string, distance: number][] = [];
  for (const [peer, head] of people) {
    const distance = Math.hypot(head.x - own.x, head.y - own.y, head.z - own.z) - (kept.has(peer) ? FAR - NEAR : 0);
    if (distance <= NEAR) found.push([peer, distance]);
  }
  return found.sort((a, b) => a[1] - b[1]).map(([peer]) => peer);
}

/** What is said on one link. It lasts as long as the link's channel. */
interface Talk {
  /** What we said last, and what they did. */
  ours: boolean;
  theirs: boolean;
  /** When we last said that we want it. */
  asked: number;
  /** They have wanted it once. If not, whether they let `PATIENCE_MS` go by. Each is settled once for a link, so that
   * people who stand still come to rest. */
  answered: boolean;
  silent: boolean;
}

export class VoicePeers implements VoiceNetwork {
  readonly #world: World;
  readonly #channels: VoiceChannels;
  readonly #talks = new Map<string, Talk>();
  #handlers?: VoiceHandlers;
  #unsubscribe?: () => void;
  /** Whom we want, as it was last looked, and who is joined of them as voice was last told. */
  #wanted = new Set<string>();
  #peers = new Set<string>();
  #lookAt = 0;
  /** The block whose inside was the picture when it was last looked. */
  #inside?: string;

  constructor(world: World, channels: VoiceChannels) {
    this.#world = world;
    this.#channels = channels;
  }

  start(handlers: VoiceHandlers): void {
    this.#handlers = handlers;
    this.#unsubscribe = this.#world.network.on('left', () => handlers.left());
    this.#channels.start({
      opened: (peer) => { this.#talks.set(peer, { ours: false, theirs: false, asked: 0, answered: false, silent: false }); },
      closed: (peer) => {
        if (!this.#talks.delete(peer)) return;
        // Whoever comes back is wanted once they are seen near: a hidden page does not look, and would not play them.
        this.#wanted.delete(peer);
        this.#settle();
      },
      message: this.#message,
    });
  }

  dispose(): void {
    if (!this.#handlers) return;
    this.#wanted.clear();
    // Whoever still hears us is told, unless the link is gone as well.
    this.#tell();
    this.#handlers = undefined;
    this.#unsubscribe?.();
    this.#channels.stop();
    this.#talks.clear();
    this.#peers.clear();
  }

  peers(): ReadonlySet<string> {
    return this.#peers;
  }

  send(peer: string, payload: Uint8Array): boolean {
    if (payload.length < 2 || payload.length > MAX_VOICE_BYTES || !this.#joined(peer)) return false;
    return this.#channels.send(peer, payload);
  }

  /** Looks who is near, a few times a second and at once when the visitor goes through a wall. */
  update(now: number): void {
    if (!this.#handlers) return;
    const { interiors, entities } = this.#world;
    const inside = interiors.drawn;
    if (now < this.#lookAt && inside === this.#inside) return;
    this.#lookAt = now + LOOK_MS;
    this.#inside = inside;
    const near = nearest(entities.player.drive.head.position, this.#inSight(inside), this.#wanted);
    const first: string[] = [], last: string[] = [];
    for (const peer of near) {
      const talk = this.#open(peer);
      if (!talk) continue;
      if (talk.ours && !talk.answered && now - talk.asked > PATIENCE_MS) talk.silent = true;
      (talk.silent ? last : first).push(peer);
    }
    this.#wanted = new Set([...first, ...last].slice(0, MOST));
    this.#settle();
  }

  /** Who is in the scene that is drawn. The machine that hosts a block is there too, and is nobody to talk with. */
  *#inSight(inside: string | undefined): Iterable<[string, Place]> {
    const { entities } = this.#world;
    for (const [peer, person] of entities.people) {
      const drawn = person.drawn();
      if (!drawn || entities.blocks.has(peer)) continue;
      if (inside === undefined || entities.blockAt(drawn.position)?.host === inside) yield [peer, drawn.head.position];
    }
  }

  /** What is said with `peer`, while their channel is open. */
  #open(peer: string): Talk | undefined {
    return this.#channels.open(peer) ? this.#talks.get(peer) : undefined;
  }

  #joined(peer: string): boolean {
    const talk = this.#open(peer);
    return !!talk?.ours && talk.theirs;
  }

  readonly #message = (peer: string, bytes: Uint8Array): void => {
    const talk = this.#talks.get(peer);
    if (!talk) return;
    if (bytes.length !== 1) {
      if (bytes.length <= MAX_VOICE_BYTES && this.#joined(peer)) this.#handlers?.message(peer, bytes);
      return;
    }
    talk.theirs = bytes[0] === YES[0];
    if (talk.theirs) {
      talk.answered = true;
      talk.silent = false;
    }
    this.#settle();
  };

  /** Says on every open channel what we want, where it is not what we said last. */
  #tell(): void {
    for (const [peer, talk] of this.#talks) {
      const ours = this.#wanted.has(peer) && this.#channels.open(peer);
      if (ours === talk.ours || !this.#channels.send(peer, ours ? YES : NO)) continue;
      talk.ours = ours;
      if (ours) talk.asked = performance.now();
    }
  }

  /** Tells the others what we want, and voice who is joined if that is no longer what it was. */
  #settle(): void {
    this.#tell();
    const peers = new Set([...this.#wanted].filter((peer) => this.#joined(peer)));
    const before = this.#peers;
    this.#peers = peers;
    if (peers.size !== before.size || [...peers].some((peer) => !before.has(peer))) this.#handlers?.changed();
  }
}
