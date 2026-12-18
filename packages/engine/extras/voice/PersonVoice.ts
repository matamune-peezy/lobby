import type { World } from '../../World';
import { after, DECODER, FRAME_US, readFrame, writeFrame } from './VoiceFrames';
import type { VoiceNetwork } from './VoiceNetwork';
import { Playback, type PlaybackStats } from './VoicePlayback';

/** Frames waiting for the decoder, at most. A peer who sends faster than it decodes loses the rest. */
const QUEUED = 4;
/** How often a decoder may fail before the person is unavailable, and after how long that is forgotten. */
const RETRIES = 2;
const HELD_MS = 10000;
/** The longest frame a decoder may give, in samples: two of 60 ms. */
const LONGEST = 5760;

interface Session {
  world: World;
  network: VoiceNetwork;
  /** Whether the worklet's module is loaded, without which nothing is played. */
  loaded(): boolean;
  /** Whether our microphone is open, not muted and its page shown. */
  mic(): boolean;
  changed(): void;
}

/** What is heard of one person we are joined with, and what we send them. */
export class PersonVoice {
  readonly id: string;
  readonly #session: Session;
  #muted = false;
  #dead = false;
  #playback?: Playback;
  #decoder?: AudioDecoder;
  #failures = 0;
  #failedAt = 0;
  /** The number of the next frame we send them, and of the last we had from them. */
  #number = 0;
  #last?: number;
  /** Frames sent, had, and lost on the way, as their numbers say. */
  sent = 0;
  received = 0;
  lost = 0;

  constructor(session: Session, id: string) {
    this.#session = session;
    this.id = id;
  }

  get ready(): boolean { return !!this.#playback; }
  /** It failed too often of late. After a while it tries again. */
  get failed(): boolean { return this.#failures > RETRIES && performance.now() - this.#failedAt < HELD_MS; }
  /** Whether what we say goes to them: whoever we muted does not hear us either. */
  get sending(): boolean { return !this.#muted && !this.#dead && this.#session.mic(); }
  get talking(): boolean { return !!this.#playback?.talking; }

  /** Makes what plays them, once the worklet's module is loaded. */
  start(): void {
    if (this.#dead || this.#playback || !this.#session.loaded()) return;
    this.#playback = new Playback(this.#session.world, this.id);
    this.lateUpdate();
    this.#session.changed();
  }

  /** Sends them a frame of ours, if they may hear it. */
  send(time: number, opus: Uint8Array): void {
    if (!this.sending) return;
    // Numbered only if it went: what the network refused, they cannot miss.
    if (!this.#session.network.send(this.id, writeFrame({ number: this.#number, time, opus }))) return;
    this.#number = (this.#number + 1) & 0xffff;
    this.sent++;
  }

  receive(bytes: Uint8Array): void {
    const frame = readFrame(bytes);
    if (!frame || this.#dead) return;
    this.received++;
    if (this.#last !== undefined && after(frame.number, this.#last)) this.lost += ((frame.number - this.#last) & 0xffff) - 1;
    if (this.#last === undefined || after(frame.number, this.#last)) this.#last = frame.number;
    // Nobody hears them: what they say is not even decoded.
    if (this.#muted || !this.#playback || this.failed || this.#session.world.audio.context?.state !== 'running') return;
    const decoder = this.#decoder ??= this.#makeDecoder();
    if (decoder.state !== 'configured' || decoder.decodeQueueSize >= QUEUED) return;
    try {
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: frame.time * FRAME_US, data: frame.opus }));
    } catch {
      this.#failed();
    }
  }

  #makeDecoder(): AudioDecoder {
    const decoder = new AudioDecoder({
      output: (data) => {
        const length = data.numberOfFrames;
        if (decoder === this.#decoder && length <= LONGEST && data.sampleRate === DECODER.sampleRate) {
          const samples = new Float32Array(length);
          data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
          this.#playback?.push(Math.round(data.timestamp / FRAME_US), samples);
        }
        data.close();
      },
      error: () => {
        if (decoder === this.#decoder) this.#failed();
      },
    });
    decoder.configure(DECODER);
    return decoder;
  }

  /** The decoder failed: the next frame has another, unless it failed too often of late. */
  #failed(): void {
    const now = performance.now();
    if (now - this.#failedAt > HELD_MS) this.#failures = 0;
    this.#failedAt = now;
    this.#failures++;
    this.#closeDecoder();
    this.#session.changed();
  }

  #closeDecoder(): void {
    if (this.#decoder && this.#decoder.state !== 'closed') this.#decoder.close();
    this.#decoder = undefined;
  }

  stats(): Promise<PlaybackStats> | undefined {
    return this.#playback?.stats();
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    this.lateUpdate();
  }

  lateUpdate(): void {
    this.#playback?.update(this.#muted);
  }

  destroy(): void {
    if (this.#dead) return;
    this.#dead = true;
    this.#closeDecoder();
    this.#playback?.destroy();
    this.#playback = undefined;
  }
}
