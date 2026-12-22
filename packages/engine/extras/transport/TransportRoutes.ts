// One logical link per peer. The Rust client owns introductions, signed signals,
// Noise, deadlines and upload pacing. This adapter races the physical channels.
//
// A standalone host and its visitors never go through a node: TransportSockets, which lies underneath, links them by
// the host's HTTPS address or over WebRTC. The client decides this for each introduction.
// Other links go through a node unless the transport says `direct` to try WebRTC beside the relay.
//
// The channel for voice goes along: on a relayed link a voice message is sealed on relay control behind the byte
// RELAY_VOICE (shared/proto), and one that arrives so is handed to voice and never to the client's decoder.
import type { WebClient } from '../../wasm/mv_client_web';
import type { Transport, TransportEvents } from './Transport';
import { MAX_VOICE_BYTES } from '../voice/VoiceNetwork';
import type { VoiceChannels, VoiceChannelEvents } from '../voice/VoiceNetwork';
import { VOICE_MESSAGES, VOICE_SPELL_MS } from './TransportLinks';

const FALLBACK_MS = 2000;
const PROBE_MS = 15000;
const RETRY_MS = 60000;
const SWITCH_MS = 10000;
const MAX_PENDING = 256 * 1024;
const CONTROL = 0, POSE = 1, BLOB = 2;
type Lane = typeof CONTROL | typeof POSE | typeof BLOB;

// A single 0xff is not an encoded application message. It marks the end of
// each reliable relay stream. The same byte on direct control acknowledges
// BOTH streams. An ACK cannot overtake a blob on the slower route.
const END = Uint8Array.of(255);
const marker = (bytes: Uint8Array) => bytes.length === 1 && bytes[0] === END[0];

interface Path {
  peer: string;
  initiator: boolean;
  directOnly: boolean;
  active?: 'direct' | 'relay';
  attempting?: number;
  probing?: boolean;
  directReady?: boolean;
  pendingBlobBytes: number;
  bufferedTimer?: ReturnType<typeof setTimeout>;
  fallback?: ReturnType<typeof setTimeout>;
  probe?: ReturnType<typeof setTimeout>;
  timeout?: ReturnType<typeof setTimeout>;
  switching?: boolean;
  ended: Set<Lane>;
  sentAck?: boolean;
  acknowledged?: boolean;
  pending: [Lane, Uint8Array][];
  bytes: number;
  /** Voice on the relay: the start of the present spell, how many messages came in it, and whether the peer sent too many. */
  voiceSince: number;
  voiceMessages: number;
  voiceShut?: boolean;
}

export interface Routes extends Transport {
  peerRoute(peer: string): 'direct' | 'relay' | undefined;
  relayEvent(peer: string, kind: string, bytes: Uint8Array): void;
}

/** Keep direct-channel details out of the application and the content driver. */
export function routes(raw: Transport, client: WebClient, pump: () => void): Routes {
  const direct = !!raw.direct;
  const paths = new Map<string, Path>();
  const backlogs = new Map<string, number>();
  // The relay that last ended or failed for a peer: which node it went through, until when the next one
  // begins at another, and whether it was open and was lost with that node.
  const retry = new Map<string, { after: number; until: number; lost: boolean }>();
  let events: TransportEvents;
  /** Who is told of the channels for voice, and the peers it was told are open. */
  let voices: VoiceChannelEvents | undefined;
  const voiced = new Set<string>();

  function closeLink(peer: string): void {
    const path = paths.get(peer);
    if (!path) return;
    relayEnded(path);
    paths.delete(peer);
    backlogs.delete(peer);
    clearTimeout(path.probe);
    clearTimeout(path.fallback);
    clearTimeout(path.timeout);
    clearTimeout(path.bufferedTimer);
    if (path.probing) raw.closeLink(peer);
    if (path.attempting !== undefined) client.relay_close(peer, Date.now());
    voiceChanged(peer);
  }

  /**
   * Notes that an open relay ended with its node, while another node still introduces the peer: see `openLink`.
   *
   * The end that begins a relay may know first that the node is gone, and its request at another then ends the
   * relay here while the node still lists the peer. Such a request is the first of `relay_routes` as long as it
   * waits. Another node can also be the first without one, and then this end makes itself ready early for a
   * request that comes later, which costs nothing.
   */
  function relayEnded(path: Path): void {
    const { peer, initiator, active, attempting } = path;
    if (active !== 'relay' || attempting === undefined) return;
    const available = client.relay_routes(peer);
    if (!available.length) return;
    if (available.includes(attempting) && (initiator || available[0] === attempting)) return;
    retry.set(peer, { after: attempting, until: Date.now() + RETRY_MS, lost: true });
  }

  function fail(path: Path): void {
    if (paths.get(path.peer) !== path) return;
    closeLink(path.peer);
    events.linkClosed(path.peer);
  }

  function relayFailed(path: Path): void {
    if (path.attempting !== undefined) {
      retry.set(path.peer, { after: path.attempting, until: Date.now() + RETRY_MS, lost: false });
      relayEnded(path);
      path.attempting = undefined;
    }
    if (path.active || !path.probing) return fail(path);
    if (path.directReady) return directOpened(path.peer);
    // The physical connection still has the rest of its original ICE
    // deadline. Try the next introducing node without replacing it.
    clearTimeout(path.fallback);
    path.fallback = setTimeout(() => fallback(path), FALLBACK_MS);
  }

  function fallback(path: Path): void {
    if (path.active || path.attempting !== undefined || paths.get(path.peer) !== path) return;
    const now = Date.now();
    const available = client.relay_routes(path.peer);
    if (!available.length) return relayFailed(path);
    const last = retry.get(path.peer);
    const next = last && last.until > now && path.initiator ? available.indexOf(last.after) + 1 : 0;
    const node = available[next % available.length];
    path.attempting = node;
    if (!client.relay_start(path.peer, node, now)) return relayFailed(path);
    pump();
  }

  function probe(path: Path): void {
    clearTimeout(path.probe);
    path.probing = true;
    raw.openLink(path.peer, path.initiator);
    if (path.directOnly || !path.initiator || paths.get(path.peer) !== path || path.active === 'direct' || path.switching) return;
    path.probe = setTimeout(() => probe(path), PROBE_MS);
  }

  function openLink(peer: string, initiator: boolean): void {
    closeLink(peer);
    for (const [key, value] of retry) if (value.until <= Date.now()) retry.delete(key);
    const path: Path = { peer, initiator, directOnly: client.direct_only(peer), pendingBlobBytes: 0, ended: new Set(), pending: [], bytes: 0, voiceSince: 0, voiceMessages: 0 };
    paths.set(peer, path);
    // No fallback timer. The client owns the connection deadline and any later attempts.
    if (path.directOnly) return probe(path);
    // Two that spoke through a node that is gone begin a relay at another at once, beside the direct
    // attempt: the direct way did not serve them before. It is begun once this call has returned, since the
    // client may still have to say that the old relay is closed, which must not end the new one.
    const last = retry.get(peer);
    const atOnce = last?.lost;
    if (last) last.lost = false;
    // Without the direct way there is nothing to wait for.
    if (!direct && !atOnce) return fallback(path);
    path.fallback = setTimeout(() => fallback(path), atOnce ? 0 : FALLBACK_MS);
    if (direct) probe(path);
  }

  function sendDirect(peer: string, lane: Lane, bytes: Uint8Array): void {
    if (lane === CONTROL) raw.sendReliable(peer, bytes);
    if (lane === BLOB) raw.sendBlob(peer, bytes);
    if (lane === POSE) raw.sendDatagram(peer, bytes);
  }

  function send(peer: string, lane: Lane, bytes: Uint8Array): void {
    const path = paths.get(peer);
    if (!path?.active) return;
    if (path.active === 'direct') return sendDirect(peer, lane, bytes);
    if (path.switching) {
      if (lane === POSE) return sendDirect(peer, lane, bytes);
      path.bytes += bytes.length;
      if (path.bytes > MAX_PENDING) return fail(path);
      path.pending.push([lane, bytes.slice()]);
    } else if (!client.relay_send(peer, lane, bytes, Date.now())) {
      return fail(path);
    }
    if (lane === BLOB) {
      if (path.switching) path.pendingBlobBytes += bytes.length;
      backlogs.set(peer, -1);
    }
  }

  function advance(path: Path): void {
    if (!path.switching || path.ended.size !== 2) return;
    const { peer } = path;
    if (!path.sentAck) {
      path.sentAck = true;
      // Tell the other side it may now write directly to us.
      raw.sendReliable(peer, END);
    }
    if (!path.acknowledged || paths.get(peer) !== path) return;
    path.active = 'direct';
    path.pendingBlobBytes = 0;
    clearTimeout(path.bufferedTimer);
    clearTimeout(path.timeout);
    path.switching = false;
    path.attempting = undefined;
    client.relay_close(peer, Date.now());
    for (const [lane, bytes] of path.pending) {
      if (paths.get(peer) !== path) break;
      sendDirect(peer, lane, bytes);
    }
    path.pending = [];
    path.bytes = 0;
    voiceChanged(peer);
    pump();
  }

  function directOpened(peer: string): void {
    const path = paths.get(peer);
    if (!path) return;
    clearTimeout(path.fallback);
    clearTimeout(path.probe);
    path.directReady = true;
    if (path.active !== 'relay') {
      // If the other side may already have committed to relay, finish the
      // handshake and use the same ordered switch as an established link.
      if (path.attempting !== undefined && client.relay_committing(peer)) return;
      path.active = 'direct';
      if (path.attempting !== undefined) client.relay_close(peer, Date.now());
      path.attempting = undefined;
      events.linkOpened(peer);
      voiceChanged(peer);
      return;
    }
    path.switching = true;
    // The upload clock may still hold seconds of unsealed data. Move that
    // suffix to direct. END now follows just the packets already in flight.
    for (const bytes of client.take_relay_upload(peer)) {
      path.pending.push([BLOB, bytes]);
      path.pendingBlobBytes += bytes.length;
      path.bytes += bytes.length;
    }
    path.timeout ??= setTimeout(() => fail(path), SWITCH_MS);
    if (!client.relay_send(peer, CONTROL, END, Date.now()) || !client.relay_send(peer, BLOB, END, Date.now())) {
      return fail(path);
    }
    voiceChanged(peer);
    advance(path);
    pump();
  }

  function directClosed(peer: string): void {
    const path = paths.get(peer);
    if (!path) return;
    path.probing = false;
    path.directReady = false;
    if (path.directOnly || path.active === 'direct' || path.switching || path.ended.size) return fail(path);
    fallback(path);
  }

  function receive(peer: string, lane: Lane, bytes: Uint8Array, direct: boolean): void {
    const path = paths.get(peer);
    if (!path) return;
    if (path.active === 'relay' && marker(bytes) && lane !== POSE) {
      if (direct && lane === CONTROL) path.acknowledged = true;
      else if (!direct) {
        path.ended.add(lane);
        clearTimeout(path.probe);
        path.timeout ??= setTimeout(() => fail(path), SWITCH_MS);
      }
      advance(path);
      return;
    }
    if (direct && path.active === 'relay' && lane !== POSE && path.ended.size !== 2) return;
    if (!direct && (path.active !== 'relay' || path.ended.has(lane))) return;
    if (lane === CONTROL) events.linkReliable(peer, bytes);
    if (lane === BLOB) events.linkBlob(peer, bytes);
    if (lane === POSE) events.linkDatagram(peer, bytes);
  }

  /**
   * Whether voice goes on the relay to `peer` now: the relay is open and this side has not ended it for the direct
   * way, a node introduces the peer, and the peer has kept to the bounds.
   */
  function relayVoice(path: Path): boolean {
    return path.active === 'relay' && !path.switching && !path.voiceShut && client.relay_carries_voice(path.peer);
  }

  /**
   * Whether the direct link's channel carries voice to `peer` now: the link goes directly, or is on its way from the
   * relay to the direct way, and the channel is open.
   */
  function directVoice(path: Path): boolean {
    return (path.active === 'direct' || !!path.switching) && !!raw.voice?.open(path.peer);
  }

  /** Tells voice whether the channel to `peer` is open, where that is not what it was told last. */
  function voiceChanged(peer: string): void {
    // A transport without the channel for voice, as a host's, has nothing to tell.
    if (!raw.voice) return;
    const path = paths.get(peer);
    const open = !!path && (relayVoice(path) || directVoice(path));
    if (open === voiced.has(peer)) return;
    if (open) voiced.add(peer);
    else voiced.delete(peer);
    if (open) voices?.opened(peer);
    else voices?.closed(peer);
  }

  /** One message of the voice channel came on relay control. A peer that sends too many, or one too long, has the channel closed for the rest of the link. */
  function relayVoiceMessage(path: Path, bytes: Uint8Array): void {
    // The peer may still say something on the relay after this side has begun to move to the direct way.
    if (path.active !== 'relay' || path.voiceShut || path.ended.has(CONTROL) || !client.relay_carries_voice(path.peer)) return;
    const now = Date.now();
    if (now - path.voiceSince > VOICE_SPELL_MS) {
      path.voiceSince = now;
      path.voiceMessages = 0;
    }
    if (++path.voiceMessages > VOICE_MESSAGES || bytes.length > MAX_VOICE_BYTES) {
      path.voiceShut = true;
      voiceChanged(path.peer);
      return;
    }
    voices?.message(path.peer, bytes);
  }

  // The channels of the direct links are told to this side, which tells voice of them where the link goes directly.
  raw.voice?.start({
    opened: voiceChanged,
    closed: voiceChanged,
    message(peer, bytes) {
      if (paths.has(peer)) voices?.message(peer, bytes);
    },
  });
  const voice: VoiceChannels = {
    start(listener) {
      voices = listener;
    },
    stop() {
      voices = undefined;
    },
    open: (peer) => voiced.has(peer),
    link(peer) {
      return paths.get(peer)?.active === 'direct' ? raw.voice?.link(peer) : undefined;
    },
    send(peer, bytes) {
      const path = paths.get(peer);
      if (!path || !voiced.has(peer)) return false;
      if (directVoice(path)) return raw.voice?.send(peer, bytes) ?? false;
      if (!relayVoice(path) || bytes.length > MAX_VOICE_BYTES) return false;
      const sent = client.relay_voice(peer, bytes, Date.now());
      pump();
      return sent;
    },
  };

  return {
    ...raw,
    ...(raw.voice ? { voice } : {}),
    peerRoute: (peer) => paths.get(peer)?.active,
    start(listener, settings) {
      events = listener;
      raw.start({
        ...listener,
        linkOpened: directOpened,
        linkClosed: directClosed,
        linkReliable: (peer, bytes) => receive(peer, CONTROL, bytes, true),
        linkDatagram: (peer, bytes) => receive(peer, POSE, bytes, true),
        linkBlob: (peer, bytes) => receive(peer, BLOB, bytes, true),
        linkSignal(peer, bytes) {
          if (paths.get(peer)?.probing) events.linkSignal(peer, bytes);
        },
      }, settings);
    },
    openLink,
    closeLink,
    signal(peer, bytes) {
      const path = paths.get(peer);
      // Without the direct way a peer's offer, answer or candidate is not answered, and nothing is made for it.
      if (!path || (!path.directOnly && !direct)) return;
      if (!path.probing && !path.initiator) probe(path);
      if (path.probing) raw.signal(peer, bytes);
    },
    relayEvent(peer, kind, bytes) {
      const path = paths.get(peer);
      if (path?.attempting === undefined) return;
      switch (kind) {
        case 'relay-open':
          path.active = 'relay';
          path.attempting = client.relay_node(peer) ?? path.attempting;
          events.linkOpened(peer);
          if (paths.get(peer) === path) voiceChanged(peer);
          if (path.directReady && paths.get(peer) === path) directOpened(peer);
          break;
        case 'relay-closed':
          // A signed close can arrive before the ACK on the other socket.
          if (path.switching && path.ended.size === 2) return;
          relayFailed(path);
          break;
        case 'relay-control': receive(peer, CONTROL, bytes, false); break;
        case 'relay-pose': receive(peer, POSE, bytes, false); break;
        case 'relay-blob': receive(peer, BLOB, bytes, false); break;
        case 'relay-voice': relayVoiceMessage(path, bytes); break;
      }
    },
    sendReliable: (peer, bytes) => send(peer, CONTROL, bytes),
    sendDatagram: (peer, bytes) => send(peer, POSE, bytes),
    sendBlob: (peer, bytes) => send(peer, BLOB, bytes),
    takeBlobQueues() {
      const queues = raw.takeBlobQueues() ?? [];
      for (const [peer, last] of backlogs) {
        const path = paths.get(peer);
        if (!path) continue;
        const buffered = path.attempting === undefined ? 0 : raw.nodeBuffered?.(path.attempting) ?? 0;
        // Rust counts the unsealed queue and bytes in flight. During a
        // switch we also hold an unsent tail. WebSockets have no low-water event.
        const queued = client.relay_queued(peer) + path.pendingBlobBytes + buffered;
        if (buffered && !path.bufferedTimer) {
          path.bufferedTimer = setTimeout(() => {
            path.bufferedTimer = undefined;
            pump();
          }, 25);
        }
        if (last !== queued && !queues.some(([key]) => key === peer)) queues.push([peer, queued]);
        if (queued === 0) backlogs.delete(peer);
        else backlogs.set(peer, queued);
      }
      return queues.length ? queues : undefined;
    },
    links() {
      let open = 0;
      for (const path of paths.values()) if (path.active) open++;
      return { open, opening: paths.size - open };
    },
    stop() {
      for (const peer of paths.keys()) closeLink(peer);
      raw.stop();
    },
  };
}
