// The links between a standalone host and its visitors, over a WebSocket at the host's own HTTPS address where it has
// one, and over WebRTC where it has none or the visitor does not get through to it. *Links over a WebSocket* at `Signal`
// in shared/proto says what the two tell each other and what goes on the WebSocket; both ends of it are here.
//
// It stands before the WebRTC links of a transport (./TransportLinks) and is itself a transport: whoever uses it opens a link
// and hears that it is open, and is not told which of the two it became. Links to anybody else pass through untouched.
//
// The WebSockets themselves are made elsewhere: a page's in the frame that may connect to any address (./FilesFrame), as
// `Transport.reachHost`, and a host's by its HTTPS server (apps/host/src/files.ts), which hands over what `admit` lets in.

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { Transport, TransportEvents } from './Transport';

/** What is at the end of a host's address for a WebSocket, and the subprotocol the host answers. */
export const LINK_PATH = 'link';
export const LINK_PROTOCOL = 'mv-link';

/** One WebSocket that is open. */
export interface LinkSocket {
  /**
   * Sends one binary message, whose buffer holds nothing else and is the socket's from then on. `gone` is called once it is
   * handed to the network, on a socket that counts what it holds.
   */
  send(bytes: Uint8Array, gone?: () => void): void;
  /** How many bytes it holds that are not handed to the network yet, or 0 on one that does not count them. */
  queued(): number;
  /** Closes it, after what it was given to send. */
  close(): void;
}

/** Who is told what happens to one WebSocket. Nothing comes after `closed`. */
export interface LinkSocketHears {
  opened(socket: LinkSocket): void;
  message(bytes: Uint8Array): void;
  /** It has closed, or could not be opened. */
  closed(): void;
}

/** Opens a WebSocket at a host's address with the visitor's secret, and returns what gives it up. It reports nothing before it has returned. */
export type ReachHost = (address: string, secret: string, hears: LinkSocketHears) => () => void;

/** What this asks the state machine about a peer. */
interface Client {
  direct_only(peer: string): boolean;
  peer_version(peer: string): number | undefined;
}

/** A transport whose links to and from standalone hosts go over WebSockets where they can. */
export interface SocketTransport extends Transport {
  /** At a host: says where visitors reach it, or that they do not. It holds for the links that are opened from now on. */
  setLinkAddress(address: string | undefined): void;
  /** At a host: who hears of the WebSocket of the visitor whose secret this is, or `undefined` if none is waited for. */
  admit(secret: string): LinkSocketHears | undefined;
  /** How many links are open over a WebSocket. */
  overSockets(): number;
}

/** `SOCKET_VERSION` of shared/proto. */
const SOCKET_VERSION = 3;
/** The first byte of a message on the WebSocket. */
const CONTROL = 0;
const POSE = 1;
const BLOB = 2;
const ALIVE = 3;
const NOTHING = new Uint8Array();
/**
 * How often a visitor asks for the address while the host says nothing, in milliseconds, and how many times. The host may
 * have to wait out its own `link_retry_ms`, two seconds, before it holds a link to this visitor at all.
 */
const ASK_EVERY_MS = 1000;
const ASKS = 4;
/** How long the WebSocket has to open, in milliseconds. This and the asking leave WebRTC half of `link_timeout_ms`. */
const REACH_MS = 4000;
/** How long an address that could not be reached is left alone where WebRTC could open the link, in milliseconds. */
const AGAIN_MS = 10 * 60_000;
/** How often a host says that it is there, and after how long of nothing a link is dead, in milliseconds. */
const ALIVE_MS = 5000;
const SILENT_MS = 20_000;
/** With so much waiting on a socket, in bytes, a pose is left out: the next one replaces it. */
const POSE_ROOM = 64 * 1024;
/** With so much waiting on a socket, in bytes, its visitor takes nothing any more, and the link ends. */
const MOST_QUEUED = 8 * 1024 * 1024;

/** The link to one peer that may go over a WebSocket. */
interface Way {
  readonly peer: string;
  readonly initiator: boolean;
  /**
   * A visitor's is `asking` for the address and then `reaching` for it, and a host's is `waiting` for the visitor. Then
   * it is a `socket`, or it is left to WebRTC, `rtc`.
   */
  state: 'asking' | 'reaching' | 'waiting' | 'socket' | 'rtc';
  /** The link has opened, whichever way. */
  open: boolean;
  /** The visitor's own secret, and the proof of it, which is all that the host has. */
  secret?: string;
  proof?: string;
  /** The host's address, once a visitor was told it. */
  address?: string;
  asked: number;
  timer?: ReturnType<typeof setTimeout>;
  /** Gives up the WebSocket that is being opened. */
  leave?: () => void;
  socket?: LinkSocket;
  heardAt: number;
  /** More is queued than the mark for downloads, so that there is something to report when it has run down. */
  full: boolean;
}

const text = new TextEncoder();
const fromText = new TextDecoder();

/** What a host is told of a secret: the SHA-256 of it, as it is written. */
export const proofOf = (secret: string): string => bytesToHex(sha256(utf8ToBytes(secret)));

/** A signalling payload of the kinds that are about WebSockets, or an offer; nothing for any other, which WebRTC takes. */
function read(payload: Uint8Array): { type: 'socket' | 'rtc' | 'offer'; proof?: unknown; address?: unknown } | undefined {
  try {
    const message = JSON.parse(fromText.decode(payload));
    return ['socket', 'rtc', 'offer'].includes(message?.type) ? message : undefined;
  } catch {
    return undefined;
  }
}

/** Puts WebSockets before the WebRTC links of `raw`. `standalone` says that this client is a standalone host itself. */
export function linkSockets(raw: Transport, client: Client, standalone: boolean): SocketTransport {
  let events!: TransportEvents;
  let blobLowMark = 0;
  /** Where visitors reach this host. */
  let own: string | undefined;
  const ways = new Map<string, Way>();
  /** Until when each address is left alone that could not be reached where WebRTC could. */
  const unreached = new Map<string, number>();
  /** The peers whose socket was given something to download since `takeBlobQueues` was last asked. */
  const wrote = new Set<string>();
  let beating: ReturnType<typeof setInterval> | undefined;
  let beatAt = 0;

  const holds = (way: Way): boolean => ways.get(way.peer) === way;
  const say = (peer: string, message: object): void => events.linkSignal(peer, text.encode(JSON.stringify(message)));

  /** Lets go of a link and closes what there is of it. */
  function drop(way: Way): void {
    if (!holds(way)) return;
    ways.delete(way.peer);
    wrote.delete(way.peer);
    clearTimeout(way.timer);
    way.leave?.();
    way.socket?.close();
    if (way.state === 'rtc') raw.closeLink(way.peer);
  }

  /** A link ended on its own. */
  function fail(way: Way): void {
    if (!holds(way)) return;
    drop(way);
    events.linkClosed(way.peer);
  }

  /** Leaves the link to WebRTC. `offered`: the peer has begun it already. */
  function byRtc(way: Way, offered = false): void {
    if (!holds(way)) return;
    clearTimeout(way.timer);
    way.leave?.();
    way.leave = undefined;
    way.state = 'rtc';
    raw.openLink(way.peer, way.initiator);
    if (!standalone && !way.initiator && !offered && holds(way)) say(way.peer, { type: 'rtc' });
  }

  function opened(way: Way, socket: LinkSocket): void {
    clearTimeout(way.timer);
    way.leave = undefined;
    way.socket = socket;
    way.state = 'socket';
    way.open = true;
    way.heardAt = Date.now();
    if (beating === undefined) {
      beatAt = Date.now();
      beating = setInterval(beat, ALIVE_MS);
    }
    events.linkOpened(way.peer);
  }

  function received(way: Way, bytes: Uint8Array): void {
    if (!holds(way) || way.state !== 'socket') return;
    way.heardAt = Date.now();
    const message = bytes.subarray(1);
    switch (bytes[0]) {
      case CONTROL: return events.linkReliable(way.peer, message);
      case POSE: return events.linkDatagram(way.peer, message);
      case BLOB: return events.linkBlob(way.peer, message);
      case ALIVE: if (!standalone) put(way, ALIVE, NOTHING);
    }
  }

  /** What a WebSocket for this link reports to. */
  const hears = (way: Way, from: Way['state']): LinkSocketHears => ({
    opened(socket) {
      if (!holds(way) || way.state !== from) return socket.close();
      opened(way, socket);
    },
    message: (bytes) => received(way, bytes),
    closed() {
      if (way.state === 'socket') fail(way);
      else if (way.state === 'reaching') byRtc(way);
    },
  });

  function put(way: Way, lane: number, bytes: Uint8Array, gone?: () => void): void {
    const message = new Uint8Array(bytes.length + 1);
    message[0] = lane;
    message.set(bytes, 1);
    way.socket!.send(message, gone);
    if (way.socket!.queued() > MOST_QUEUED) fail(way);
  }

  /** Says on every link that this host is there, and ends those that are dead. */
  function beat(): void {
    const now = Date.now();
    // A computer that slept, or a page that was held up, has yet to be handed what came meanwhile.
    const late = now - beatAt > 2 * ALIVE_MS;
    beatAt = now;
    let any = false;
    for (const way of [...ways.values()]) {
      if (way.state !== 'socket') continue;
      any = true;
      if (late) way.heardAt = now;
      if (now - way.heardAt > SILENT_MS) fail(way);
      else if (standalone) put(way, ALIVE, NOTHING);
    }
    if (any) return;
    clearInterval(beating);
    beating = undefined;
  }

  // ---- the visitor ----

  function ask(way: Way): void {
    if (way.asked === ASKS) return byRtc(way);
    way.asked += 1;
    way.timer = setTimeout(() => ask(way), ASK_EVERY_MS);
    say(way.peer, { type: 'socket', proof: way.proof });
  }

  /** The host has said where it is reached, or that it is not. */
  function answered(way: Way, address: unknown): void {
    if (way.state !== 'asking') return;
    if (typeof address !== 'string' || (unreached.get(address) ?? 0) > Date.now()) return byRtc(way);
    clearTimeout(way.timer);
    way.state = 'reaching';
    way.address = address;
    way.timer = setTimeout(() => byRtc(way), REACH_MS);
    way.leave = raw.reachHost!(address, way.secret!, hears(way, 'reaching'));
  }

  // ---- the host ----

  /** A visitor asks for the address, with the proof of the secret it will come with. */
  function asked(way: Way, proof: unknown): void {
    if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) return;
    const same = way.proof === proof;
    if (same && way.state !== 'waiting') return;
    // It has started again on a link that is open here. It goes on asking, and is answered once this side has too.
    if (way.open) return fail(way);
    const again = way.proof !== undefined && !same;
    way.proof = proof;
    // A visitor that was sent an offer takes that, although an address has come up since.
    if (own !== undefined && (way.state === 'waiting' || again || !way.initiator)) {
      if (way.state === 'rtc') raw.closeLink(way.peer);
      way.state = 'waiting';
      return say(way.peer, { type: 'socket', address: own });
    }
    if (again || way.state === 'waiting') byRtc(way);
    // One that is offered a link hears by the offer how it is to be.
    if (!way.initiator && holds(way)) say(way.peer, { type: 'socket' });
  }

  function closeLink(peer: string): void {
    const way = ways.get(peer);
    if (way) drop(way);
    else raw.closeLink(peer);
  }

  return {
    ...raw,

    setLinkAddress(address) {
      own = address;
    },

    admit(secret) {
      const proof = proofOf(secret);
      const way = [...ways.values()].find((one) => one.state === 'waiting' && one.proof === proof);
      return way && hears(way, 'waiting');
    },

    overSockets() {
      let open = 0;
      for (const way of ways.values()) if (way.state === 'socket') open += 1;
      return open;
    },

    start(listener, settings) {
      events = listener;
      blobLowMark = settings.blobLowMark;
      raw.start({
        ...listener,
        linkOpened(peer) {
          const way = ways.get(peer);
          if (way) {
            way.open = true;
            const now = Date.now();
            for (const [address, until] of unreached) if (until <= now) unreached.delete(address);
            if (way.address !== undefined) unreached.set(way.address, now + AGAIN_MS);
          }
          listener.linkOpened(peer);
        },
        linkClosed(peer) {
          ways.delete(peer);
          listener.linkClosed(peer);
        },
      }, settings);
    },

    openLink(peer, initiator) {
      const before = ways.get(peer);
      if (before) drop(before);
      if (!client.direct_only(peer) || (client.peer_version(peer) ?? 0) < SOCKET_VERSION) return raw.openLink(peer, initiator);
      const way: Way = { peer, initiator, state: standalone ? 'waiting' : 'asking', open: false, asked: 0, heardAt: 0, full: false };
      ways.set(peer, way);
      if (standalone) {
        if (own === undefined) byRtc(way);
      } else if (raw.reachHost) {
        way.secret = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
        way.proof = proofOf(way.secret);
        ask(way);
      } else {
        byRtc(way);
      }
    },

    closeLink,

    signal(peer, bytes) {
      const way = ways.get(peer);
      const said = way && read(bytes);
      if (!said) {
        // Before the link is left to WebRTC only an offer has a meaning there.
        if (!way || way.state === 'rtc') raw.signal(peer, bytes);
      } else if (said.type === 'socket') {
        if (standalone) asked(way, said.proof);
        else answered(way, said.address);
      } else if (said.type === 'rtc') {
        if (standalone && way.state === 'waiting') byRtc(way);
      } else {
        if (way.state === 'waiting' || way.state === 'asking') byRtc(way, true);
        if (holds(way) && way.state === 'rtc') raw.signal(peer, bytes);
      }
    },

    sendReliable(peer, bytes) {
      const way = ways.get(peer);
      if (way?.state === 'socket') put(way, CONTROL, bytes);
      else raw.sendReliable(peer, bytes);
    },

    sendDatagram(peer, bytes) {
      const way = ways.get(peer);
      if (way?.state !== 'socket') raw.sendDatagram(peer, bytes);
      else if (way.socket!.queued() <= POSE_ROOM) put(way, POSE, bytes);
    },

    sendBlob(peer, bytes) {
      const way = ways.get(peer);
      if (way?.state !== 'socket') return raw.sendBlob(peer, bytes);
      wrote.add(peer);
      put(way, BLOB, bytes, () => {
        if (!holds(way) || !way.full || way.socket!.queued() > blobLowMark) return;
        way.full = false;
        events.linkBlobQueued(peer, way.socket!.queued());
      });
      if (holds(way) && way.socket!.queued() > blobLowMark) way.full = true;
    },

    takeBlobQueues() {
      const queues = raw.takeBlobQueues();
      if (wrote.size === 0) return queues;
      const all = queues ?? [];
      for (const peer of wrote) all.push([peer, ways.get(peer)?.socket?.queued() ?? 0]);
      wrote.clear();
      return all;
    },

    links() {
      const { open, opening } = raw.links();
      const others = [...ways.values()].filter((way) => way.state !== 'rtc');
      const over = others.filter((way) => way.open).length;
      return { open: open + over, opening: opening + others.length - over };
    },

    ...(raw.drained && {
      async drained() {
        await raw.drained!();
        while ([...ways.values()].some((way) => way.socket && way.socket.queued() > 0)) await new Promise((resolve) => setTimeout(resolve, 5));
      },
    }),

    stop() {
      for (const way of [...ways.values()]) drop(way);
      clearInterval(beating);
      raw.stop();
    },
  };
}
