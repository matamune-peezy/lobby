import type { World } from '../../World';
import { Meter } from './VoiceMeter';

/** A mark that stays over the gaps between words. */
const HOLD_MS = 300;

export interface PlaybackStats {
  frames: number;
  late: number;
  missed: number;
  jumps: number;
  steered: number;
  /** How long it waits for a frame that comes later than the earliest, in seconds. */
  wait: number;
}

/** Exactly one audible path, with a volume and no direction: voices are not placed in space. The frames of one person go
 * into it as they are decoded, and wait in the sound thread for their time (`voice-playback` in ./VoiceWorklet.js). */
export class Playback {
  readonly #node: AudioWorkletNode;
  readonly #meter: Meter;
  readonly #gain: GainNode;
  readonly #world: World;
  readonly #id: string;
  talking = false;

  /** Needs the worklet's module to be loaded. */
  constructor(world: World, id: string) {
    this.#world = world;
    this.#id = id;
    const ctx = world.audio.context!;
    this.#node = new AudioWorkletNode(ctx, 'voice-playback', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    this.#meter = new Meter(ctx, this.#node, HOLD_MS);
    this.#gain = ctx.createGain();
    this.#gain.gain.value = 0;
    this.#node.connect(this.#gain).connect(world.audio.voice!);
  }

  /** A decoded frame of time `time`, 48 kHz. */
  push(time: number, samples: Float32Array): void {
    this.#node.port.postMessage({ time, samples }, [samples.buffer]);
  }

  /** What the sound thread says of the frames so far. */
  stats(): Promise<PlaybackStats> {
    return new Promise((resolve) => {
      this.#node.port.onmessage = ({ data }) => resolve(data);
      this.#node.port.postMessage('stats');
    });
  }

  update(muted: boolean): void {
    this.talking = this.#meter.speaking(performance.now());
    const { people, player } = this.#world.entities;
    const person = people.get(this.#id)?.drawn();
    const gain = this.#gain.gain;
    if (muted || !person) {
      gain.value = 0;
      return;
    }
    const position = person.head.position;
    // From head to head: the camera may be far behind, or wherever a block's program has it.
    const own = player.drive.head.position;
    const distance = Math.hypot(position.x - own.x, position.y - own.y, position.z - own.z);
    gain.value = 1 / Math.max(1, distance / 3);
  }

  destroy(): void {
    this.#node.port.postMessage('stop');
    this.#meter.destroy();
    this.#gain.disconnect();
  }
}
