/** What voice asks of the network, which picks the people and carries what is said to them (./VoicePeers). It
 * lives for one page session. Notify changed whenever peers say something else: at once when somebody is joined or
 * parted or a channel closes, and before the first message from somebody new. Call left on local departure, even
 * with an empty set.
 */
export interface VoiceNetwork {
  /** Whom we talk with: everybody near of whom both sides want it.
   * The ids are the peers of `peerJoined`: their avatars and their names are looked up by them. It is
   * empty until the network is ready, and leaves out whoever is not in the scene that is drawn, since
   * everybody in it is heard.
   */
  peers(): ReadonlySet<string>;
  /** Sends one message of the voice channel to somebody joined, over their link whether it is direct or relayed.
   * Never queue it for a later link. Return false on refusal. The maximum payload is MAX_VOICE_BYTES, and a
   * message may be lost.
   */
  send(id: string, payload: Uint8Array): boolean;
  /** Tell nobody that we want voice before this is called. A page that cannot play sound never calls it. */
  start(handlers: VoiceHandlers): void;
  /** Called every tick once everybody stands where they are drawn, with `performance.now()`. */
  update?(now: number): void;
  dispose(): void;
}

export interface VoiceHandlers {
  changed(): void;
  message(from: string, payload: Uint8Array): void;
  left(): void;
}

/** The longest message of the voice channel. A frame of sound is a tenth of it. */
export const MAX_VOICE_BYTES = 1024;

/**
 * The channel for voice on each of a page's links, as `Transport.voice` has them. They move bytes and know no rule.
 * A link carries it whether it goes directly or through a node: on a relayed link a message goes on relay control
 * behind the byte `RELAY_VOICE` (shared/proto), and only to a peer a node introduces. The bounds are the
 * same either way: `MAX_VOICE_BYTES` a message, and a peer that sends too many has the channel closed for the rest of
 * the link.
 */
export interface VoiceChannels {
  /** Says who is told of the channels. Call it before the transport starts, since nothing is told of those open by then. */
  start(events: VoiceChannelEvents): void;
  /** Nobody is told any more. */
  stop(): void;
  /** Whether the channel to `peer` is open now, on a direct link or a relayed one. */
  open(peer: string): boolean;
  /**
   * The connection of the direct link to `peer` while its channel is open, and whether this side opened the link.
   * Undefined for a relayed link, which has no connection of its own. Voice does not ask it: it is for tests.
   */
  link(peer: string): { connection: RTCPeerConnection; initiator: boolean } | undefined;
  /** Sends one message, or returns false if there is no open channel or it does not take it. */
  send(peer: string, bytes: Uint8Array): boolean;
}

export interface VoiceChannelEvents {
  /** The channel to `peer` is open, on a link that opened directly or through a node. It says nothing about whether the peer has one. */
  opened(peer: string): void;
  /** It is gone, alone or with its link. It may come for a channel that never opened, and more than once. */
  closed(peer: string): void;
  message(peer: string, bytes: Uint8Array): void;
}
