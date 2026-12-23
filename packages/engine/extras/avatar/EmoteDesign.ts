import { JOINTS } from './AvatarSkeleton';
import type { Pose } from './AvatarPose';

export interface Emote {
  /** Built-in wire ID. Custom clips use the ID of the slot where they play. */
  id?: number;
  name: string;
  duration: number;
  loop?: boolean;
  fullBody?: boolean;
  /** Show a ground pose in profile so the legs are visible. */
  profile?: boolean;
  animate(pose: Pose, t: number): void;
  bytes?: Uint8Array;
}

export const MAX_CLIP = 4096;
export const MAX_SOURCE = 32 * 1024;

/** Decode the same bounded tracks for local previews and untrusted peers. No names or source on the wire. */
export function unpackEmote(bytes: Uint8Array, name = ''): Emote {
  const invalid = () => new Error('Invalid emote data.');
  if (bytes.length < 20 || bytes.length > MAX_CLIP || bytes[0] !== 1 || bytes[1] > 3) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const ms = view.getUint16(2, true), duration = ms / 1000, frames = Math.ceil(ms / 50);
  if (ms < 200 || ms > 10000) throw invalid();
  const tracks = new Map<number, { start: number; count: number }>();
  for (let at = 4; at < bytes.length;) {
    const joint = bytes[at++], count = bytes[at++];
    if (joint > JOINTS.length || tracks.has(joint) || !(count >= 2) || at + count * 7 > bytes.length) throw invalid();
    tracks.set(joint, { start: at, count });
    if (bytes[at] !== 0 || bytes[at + (count - 1) * 7] !== frames) throw invalid();
    for (let i = 0; i < count; i++, at += 7) {
      if (i && bytes[at] <= bytes[at - 7]) throw invalid();
      for (let axis = 1; axis < 7; axis += 2) {
        if (Math.abs(view.getInt16(at + axis, true)) > (joint === JOINTS.length ? 6000 : 25133)) throw invalid();
      }
    }
  }
  return {
    bytes, name, duration, loop: !!(bytes[1] & 1), fullBody: !!(bytes[1] & 2),
    animate(pose, t) {
      const frame = Math.max(0, Math.min(frames, t / duration * frames));
      for (const [joint, { start, count }] of tracks) {
        let a = start, b = start + (count - 1) * 7;
        while (b - a > 7) {
          const mid = a + Math.floor((b - a) / 14) * 7;
          if (bytes[mid] <= frame) a = mid;
          else b = mid;
        }
        const weight = (frame - bytes[a]) / (bytes[b] - bytes[a]);
        const hips = joint === JOINTS.length;
        const value = (axis: number) => (view.getInt16(a + axis, true) * (1 - weight) +
          view.getInt16(b + axis, true) * weight) / (hips ? 10000 : 1000);
        if (hips) pose.moveHips(value(1), value(3), value(5));
        else pose.set(JOINTS[joint], value(1), value(3), value(5));
      }
    },
  };
}

/** The sandbox and local storage are both outside the engine's trust boundary. */
export function loadEmotes(text: string): Map<number, Emote> {
  const items = JSON.parse(text);
  const clips = new Map<number, Emote>();
  if (!Array.isArray(items) || items.length > 8) throw Error('Expected up to eight emotes.');
  for (const { slot, name, bytes } of items) {
    if (!Number.isInteger(slot) || slot < 1 || slot > 8 || clips.has(slot) ||
      typeof name !== 'string' || !name.trim() || name.length > 24 || !Array.isArray(bytes) || bytes.length > MAX_CLIP ||
      !bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) throw Error('Invalid emote slot, name or clip.');
    clips.set(slot, unpackEmote(Uint8Array.from(bytes), name));
  }
  return clips;
}
