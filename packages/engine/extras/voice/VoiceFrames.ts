// A frame of sound as the voice channel carries it, and how it is encoded and decoded. ./VoicePeers says what it is
// on the wire.

import { MAX_VOICE_BYTES } from './VoiceNetwork';

/** The kind of message that is a frame of sound. */
export const FRAME_KIND = 2;
/** How long a frame is, in microseconds. Each message carries one, and every relayed message costs 20 to 55
 * bytes besides: at 16 kbit/s a frame of 60 ms is 120 bytes of sound, so this is 2.5 to 3 kB/s while somebody
 * talks, where frames of 40 ms would be 2.7 to 3.6 and of 20 ms 3.4 to 5.1, at three times the messages. */
export const FRAME_US = 60_000;
const HEADER = 7;

/** The encoder of a page's microphone: Opus, mono, 48 kHz, with nothing to conceal loss with, since nothing can use
 * it. Its complexity is the browser's: on a desktop that costs about 1.5% of a core while somebody talks, and 5 would
 * cost 1%. */
export const ENCODER: AudioEncoderConfig = {
  codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 16000,
  opus: { frameDuration: FRAME_US, useinbandfec: false, usedtx: false, packetlossperc: 0 },
};
export const DECODER: AudioDecoderConfig = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1 };

export interface Frame {
  /** Its number among those sent to this peer, from 0 to 65535 and then 0 again. */
  number: number;
  /** When it began, in frames since the sender's sound did. */
  time: number;
  opus: Uint8Array;
}

export function writeFrame({ number, time, opus }: Frame): Uint8Array {
  const bytes = new Uint8Array(HEADER + opus.length);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, FRAME_KIND);
  view.setUint16(1, number);
  view.setUint32(3, time);
  bytes.set(opus, HEADER);
  return bytes;
}

/** The frame, or nothing if it is no frame or too long. The sound is a view of `bytes`. */
export function readFrame(bytes: Uint8Array): Frame | undefined {
  if (bytes.length <= HEADER || bytes.length > MAX_VOICE_BYTES || bytes[0] !== FRAME_KIND) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { number: view.getUint16(1), time: view.getUint32(3), opus: bytes.subarray(HEADER) };
}

/** Whether `next` comes after `last` among the numbers of frames, which go round. */
export function after(next: number, last: number): boolean {
  const ahead = (next - last) & 0xffff;
  return ahead > 0 && ahead < 0x8000;
}
