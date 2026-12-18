import { System } from './System';
import type { WorldOptions } from '../World';
import { DECODER, ENCODER } from '../extras/voice/VoiceFrames';
import { Microphone } from '../extras/voice/VoiceMicrophone';
import { PersonVoice } from '../extras/voice/PersonVoice';
import type { VoiceNetwork } from '../extras/voice/VoiceNetwork';
import { VoicePeers } from '../extras/voice/VoicePeers';
import type { PlaybackStats } from '../extras/voice/VoicePlayback';

/** How long our frames go out after the microphone was last heard speaking, by the clock of this page. A page that
 * stalls sends nothing, and what it encoded before is not sent when it wakes. */
const OPEN_MS = 200;

export interface VoiceStatus {
  mic: 'off' | 'asking' | 'open' | 'muted' | 'denied' | 'unsupported' | 'left';
  level: number;
  listeners: number;
  /** `identity` is whom they act for, once the network has said. `talking` is heard from their sound. */
  people: { id: string; identity?: string; muted: boolean; talking: boolean; state: 'ready' | 'failed' }[];
}

/** What went out and came in, for a test or a measurement. */
export interface VoiceTraffic {
  encoded: number;
  people: Record<string, { sent: number; received: number; lost: number } & Partial<PlaybackStats>>;
}

export class ClientVoice extends System<{ status: [VoiceStatus] }> {
  readonly #people = new Map<string, PersonVoice>();
  /** By identity, since a page that is loaded again joins as another peer. */
  readonly #muted = new Set<string>();
  #network?: VoiceNetwork;
  /** Whether the worklet's module is loaded and Opus can be decoded, once that is known. */
  #ready?: Promise<boolean>;
  #loaded = false;
  /** Whether this browser can encode our voice, as far as is known. */
  #encodes = false;
  #mic?: Microphone;
  #request = 0;
  #state: VoiceStatus['mic'] = 'off';
  #interval?: ReturnType<typeof setInterval>;
  #level = 0;
  #openUntil = 0;

  override init(options: WorldOptions): void {
    this.#network = options.voiceNetwork;
  }

  /** Joins nobody before it is known that whoever is joined can be heard: a page that cannot decode their sound
   * takes nobody's place. One that can hear and cannot encode listens. */
  override start(): void {
    const ctx = this.world.audio.context;
    if (!ctx) return;
    const channels = this.world.network?.voice;
    if (channels) this.#network ??= new VoicePeers(this.world, channels);
    const network = this.#network;
    if (!network) return;
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined' || typeof AudioDecoder === 'undefined') {
      this.#unsupported();
      return;
    }
    const encodes = this.#encodes = !!navigator.mediaDevices?.getUserMedia && typeof AudioEncoder !== 'undefined'
      && typeof AudioData !== 'undefined';
    if (!encodes) this.#state = 'unsupported';
    this.world.network?.on('peerJoined', this.#joined);
    document.addEventListener('visibilitychange', this.#visibility);
    window.addEventListener('pagehide', this.stopMic);
    // The module is loaded with the page and not at the first voice, when a newer build may have taken its file away.
    this.#ready = Promise.all([
      ctx.audioWorklet.addModule(new URL('../extras/voice/VoiceWorklet.js', import.meta.url)),
      AudioDecoder.isConfigSupported(DECODER),
      encodes ? AudioEncoder.isConfigSupported(ENCODER) : undefined,
    ]).then(([, decoder, encoder]) => {
      if (this.#network !== network) return false;
      if (!decoder.supported) {
        this.#unsupported();
        return false;
      }
      if (encoder && !encoder.supported) {
        this.#encodes = false;
        // A request under way says so itself.
        if (this.#state === 'off' || this.#state === 'denied') this.#state = 'unsupported';
      }
      this.#loaded = true;
      network.start({
        changed: this.#sync,
        message: (id, bytes) => this.#people.get(id)?.receive(bytes),
        left: () => this.destroy(),
      });
      this.#sync();
      return true;
    }, () => {
      if (this.#network === network) this.#unsupported();
      return false;
    });
    this.#publish();
  }

  /** The microphone cannot be used here: it is stopped, and stays off. Where nothing could be heard either, the network
   * was never started, so nobody is joined. */
  readonly #unsupported = (): void => {
    this.#state = 'unsupported';
    this.stopMic();
  };

  readonly #visibility = (): void => {
    if (document.hidden) this.stopMic();
  };

  /** Voice may have begun with them already, as somebody we did not know to be muted. */
  readonly #joined = (id: string, identity: string): void => {
    if (this.#muted.delete(id)) this.#muted.add(identity);
    this.#people.get(id)?.setMuted(this.isMuted(id));
    this.#publish();
  };

  /** Reconcile the whole selection. Membership belongs exclusively to the network. */
  readonly #sync = (): void => {
    const network = this.#network;
    if (!network || !this.#loaded) return;
    const peers = network.peers();
    for (const [id, person] of this.#people) {
      if (peers.has(id)) continue;
      this.#people.delete(id);
      person.destroy();
    }
    for (const id of peers) {
      if (this.#people.has(id)) continue;
      const person = new PersonVoice({
        world: this.world, network,
        loaded: () => this.#loaded,
        mic: () => this.#state === 'open' && !document.hidden && this.#mic?.track.readyState === 'live',
        changed: this.#publish,
      }, id);
      this.#people.set(id, person);
      person.setMuted(this.isMuted(id));
      person.start();
    }
    this.#publish();
  };

  async startMic(): Promise<void> {
    const ctx = this.world.audio.context;
    if (!ctx || !this.#network || document.hidden || (this.#state !== 'off' && this.#state !== 'denied')) return;
    const request = ++this.#request;
    this.#state = 'asking';
    this.#publish();
    let stream: MediaStream | undefined;
    try {
      const ready = await this.#ready;
      if (this.#request !== request) return;
      if (!ready || !this.#encodes) {
        this.#unsupported();
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.#request !== request || document.hidden) {
        stream.getTracks().forEach(track => track.stop());
        if (this.#request === request) this.stopMic();
        return;
      }
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      if (this.#request !== request) return;
      this.#state = 'denied';
      this.#publish();
      return;
    }
    try {
      this.#mic = new Microphone(ctx, stream, this.#unsupported);
    } catch {
      stream.getTracks().forEach(track => track.stop());
      this.#unsupported();
      return;
    }
    this.#mic.wanted = () => this.#state === 'open' && performance.now() < this.#openUntil
      && [...this.#people.values()].some(person => person.sending);
    this.#mic.frame = this.#frame;
    this.#mic.track.addEventListener('ended', this.stopMic);
    this.#state = 'open';
    this.#interval = setInterval(this.#sample, 10);
    this.#publish();
  }

  /** One frame of ours, encoded once for everybody who may hear it, while we speak. */
  readonly #frame = (time: number, opus: Uint8Array): void => {
    if (this.#state !== 'open' || performance.now() >= this.#openUntil) return;
    for (const person of this.#people.values()) person.send(time, opus);
  };

  readonly #sample = (): void => {
    const mic = this.#mic;
    if (!mic) return;
    const now = performance.now();
    const speaking = this.#state === 'open' && this.world.audio.context?.state === 'running' && mic.speaking(now);
    this.#openUntil = speaking ? now + OPEN_MS : 0;
    const level = speaking ? Math.round(mic.level * 10) / 10 : 0;
    if (level === this.#level) return;
    this.#level = level;
    this.#publish();
  };

  muteSelf(muted: boolean): void {
    if (!this.#mic) return;
    this.#state = muted ? 'muted' : 'open';
    this.#openUntil = 0;
    this.#level = 0;
    this.#publish();
  }

  /** Mutes somebody, or stops: their voice, and what they write (./ClientChat). By who they are, so it holds when they come back. */
  setMuted(id: string, muted: boolean): void {
    if (!this.#network?.peers().has(id) && !this.world.entities.people.has(id)) return;
    const who = this.#identity(id) ?? id;
    if (muted) this.#muted.add(who);
    else this.#muted.delete(who);
    for (const person of this.#people.values()) person.setMuted(this.isMuted(person.id));
    this.#publish();
  }

  /** Whom they act for, while they are joined: voice may begin with somebody before that. */
  #identity(id: string): string | undefined {
    return this.world.entities.people.get(id)?.identity;
  }

  isMuted(id: string): boolean {
    return this.#muted.has(this.#identity(id) ?? id);
  }

  readonly stopMic = (): void => {
    this.#request++;
    clearInterval(this.#interval);
    this.#openUntil = 0;
    this.#mic?.track.removeEventListener('ended', this.stopMic);
    this.#mic?.destroy();
    this.#mic = undefined;
    this.#level = 0;
    if (this.#state !== 'unsupported') this.#state = 'off';
    this.#publish();
  };

  /** What went out and came in so far. */
  async traffic(): Promise<VoiceTraffic> {
    const people: VoiceTraffic['people'] = {};
    for (const [id, { sent, received, lost }] of this.#people) people[id] = { sent, received, lost };
    await Promise.all([...this.#people].map(async ([id, person]) => Object.assign(people[id], await person.stats())));
    return { encoded: this.#mic?.encoded ?? 0, people };
  }

  readonly #publish = (): void => {
    if (!this.#network) return;
    this.world.audio.want(this.#people.size > 0 || !!this.#mic || this.#state === 'asking');
    const people: VoiceStatus['people'] = [];
    let listeners = 0;
    // A browser may never start its sound. Then we have nothing to send, whatever our microphone hears.
    const running = this.world.audio.context?.state === 'running';
    for (const id of this.#network.peers()) {
      const person = this.#people.get(id);
      if (!person) continue;
      if (running && person.sending) listeners++;
      people.push({ id, identity: this.#identity(id), muted: this.isMuted(id), talking: person.talking,
        state: person.failed ? 'failed' : 'ready' });
    }
    this.emit('status', { mic: this.#state, level: this.#level, listeners, people });
  };

  override lateUpdate(): void {
    this.#network?.update?.(performance.now());
    let changed = false;
    for (const person of this.#people.values()) {
      const was = person.talking;
      person.lateUpdate();
      if (person.talking !== was) changed = true;
    }
    if (changed) this.#publish();
  }

  override destroy(): void {
    const network = this.#network;
    if (!network) return;
    this.#network = undefined;
    this.stopMic();
    document.removeEventListener('visibilitychange', this.#visibility);
    window.removeEventListener('pagehide', this.stopMic);
    for (const person of this.#people.values()) person.destroy();
    this.#people.clear();
    this.world.audio.want(false);
    if (this.#loaded) network.dispose();
    this.emit('status', { mic: 'left', listeners: 0, level: 0, people: [] });
  }
}

declare module '../World' {
  interface Systems { voice: ClientVoice }
  interface WorldOptions {
    /** What picks the people and carries what is said to them, in place of the network's own links: for a test. */
    voiceNetwork?: VoiceNetwork;
  }
}
