import { ENCODER, FRAME_US } from './VoiceFrames';
import { Meter } from './VoiceMeter';

/** How long after the last word we go on sending. */
const HOLD_MS = 1500;
/** A frame that reaches the page this long after it ended is not sent: the page was stalled. */
const STALE_S = 0.25;
/** Frames waiting for the encoder, at most. More would be a stall too. */
const QUEUED = 3;

/**
 * The microphone, cut into frames in the sound thread (`voice-capture` in ./VoiceWorklet.js) and encoded once for
 * everybody. Only the frames that `wanted` asks for are encoded, and each comes out at `frame` with its time.
 */
export class Microphone extends Meter {
  readonly track: MediaStreamTrack;
  readonly #capture: AudioWorkletNode;
  readonly #encoder: AudioEncoder;
  readonly #context: AudioContext;
  /** Says of each frame, as it reaches the page, whether to encode it. */
  wanted: () => boolean = () => false;
  /** Encoded frames, and their count. */
  frame: (time: number, opus: Uint8Array) => void = () => {};
  encoded = 0;

  /** Needs the worklet's module to be loaded. Throws if a part of it cannot be made. */
  constructor(context: AudioContext, stream: MediaStream, failed: () => void) {
    const source = context.createMediaStreamSource(stream);
    super(context, source, HOLD_MS);
    this.#context = context;
    this.track = stream.getAudioTracks()[0];
    let encoder: AudioEncoder | undefined;
    try {
      encoder = new AudioEncoder({
        output: (chunk) => {
          const opus = new Uint8Array(chunk.byteLength);
          chunk.copyTo(opus);
          this.encoded++;
          this.frame(Math.round(chunk.timestamp / FRAME_US), opus);
        },
        error: failed,
      });
      encoder.configure(ENCODER);
      this.#capture = new AudioWorkletNode(context, 'voice-capture', {
        numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit',
      });
    } catch (error) {
      super.destroy();
      if (encoder && encoder.state !== 'closed') encoder.close();
      throw error;
    }
    this.#encoder = encoder;
    this.#capture.port.onmessage = ({ data: { time, samples } }: MessageEvent<{ time: number; samples: Float32Array }>) => {
      const ended = (time + 1) * FRAME_US / 1e6;
      const encoder = this.#encoder;
      if (encoder.state !== 'configured' || encoder.encodeQueueSize >= QUEUED || this.#context.currentTime - ended > STALE_S
        || !this.wanted()) return;
      const data = new AudioData({
        format: 'f32-planar', sampleRate: 48000, numberOfChannels: 1, numberOfFrames: samples.length,
        timestamp: time * FRAME_US, data: samples as Float32Array<ArrayBuffer>,
      });
      encoder.encode(data);
      data.close();
    };
    source.connect(this.#capture);
  }

  override destroy(): void {
    this.#capture.port.postMessage('stop');
    this.#capture.port.onmessage = null;
    this.#capture.disconnect();
    if (this.#encoder.state !== 'closed') this.#encoder.close();
    this.track.stop();
    super.destroy();
  }
}
