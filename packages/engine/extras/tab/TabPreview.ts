// Pictures of a block that a tab hosts, written into the person's folder after each version that was put in force,
// so that an agent that has no browser sees what it built: `preview-outside.png` from the street in front of its door,
// `preview-inside.png` from just inside that door, `preview-overhead.png` from above a corner, and one more for each
// view a `preview.json` in the folder names.
//
// The pictures are taken by the check page (apps/web/src/runtime-check.ts, at /runtime-check.html beside the page) in a
// frame of this page's own that nobody sees: the program runs in its sandbox there as a visitor's page runs it, its
// outside stands on the world's street, and the page draws what it was handed and nothing of the world around it.
// The frame lives for one round of pictures.
//
// preview.json, which the agent writes:
//
//   { "views": { "bar": { "from": [2, 1.6, 3], "at": [0, 1, 0], "fov": 70 } } }
//
// Each view is a place in the box's frame (metres, the origin in the middle of its floor, +y up, -z north) and a point
// it looks at, with a field of view in degrees if not 70. At most 8, with names of lower-case letters, digits and -.
// It gives `preview-bar.png`.

import type { Side } from '../block/BlockPlace';
import { tabTicks } from './TabTicks';

/** A place to look from: metres in the box's frame, degrees of yaw to the left of -z and of pitch up, and the field of view. */
export type Eye = [x: number, y: number, z: number, yaw: number, pitch: number, fov: number];

/** What a round of pictures is of: the program as it was put in force, and which side its door is in. */
export interface PreviewJob {
  size: [x: number, y: number, z: number];
  main: string;
  files: [path: string, bytes: Uint8Array][];
  front: Side;
}

/** What `TabPreviews` does with the folder. */
export interface PreviewFolder {
  /** The bytes of a file of the folder, or undefined if there is none or it cannot be read. */
  read(path: string): Promise<Uint8Array | undefined>;
  write(path: string, bytes: Uint8Array): Promise<void>;
}

/** The most views a preview.json may name. */
export const MAX_VIEWS = 8;
/** How long a view is drawn before its picture, in milliseconds, so that what the program starts moving is under way. */
const SETTLE_MS = 1000;
/** How long the check page is given to start, and an inside to get ready, in milliseconds. */
const READY_MS = 30_000;
/** How long after a version was put in force the pictures are begun, in milliseconds: saves often come in a row. */
const WAIT_MS = 1500;
/** How often a round looks at how the check page stands, in milliseconds. */
const BEAT_MS = 50;
/** The size of a picture in CSS pixels. */
const WIDTH = 1280;
const HEIGHT = 720;
/** The height of a visitor's eyes, in metres. */
const HEAD = 1.6;

/** The yaw and pitch, in degrees, that look from `from` at `at`, as the check page's views have them. */
function looking(from: readonly number[], at: readonly number[]): [yaw: number, pitch: number] {
  const d = [at[0]! - from[0]!, at[1]! - from[1]!, at[2]! - from[2]!];
  return [(Math.atan2(-d[0]!, -d[2]!) * 180) / Math.PI, (Math.asin(d[1]! / (Math.hypot(...d) || 1)) * 180) / Math.PI];
}

/** The way out of the box through `side`, as a unit vector on the ground. */
function outward(side: Side): [x: number, z: number] {
  return side === '+x' ? [1, 0] : side === '-x' ? [-1, 0] : side === '+z' ? [0, 1] : [0, -1];
}

/** The three views every block gets: the street before its door, just inside the door, and above the corner to the door's right. */
export function standardViews([sx, sy, sz]: [number, number, number], front: Side): Map<string, Eye> {
  const [ox, oz] = outward(front);
  const half = ox !== 0 ? sx / 2 : sz / 2;
  // Far enough that the whole front is in a picture 70 degrees wide.
  const away = Math.max(6, Math.max(ox !== 0 ? sz : sx, sy) * 0.9 + 2);
  const street = [ox * (half + away), HEAD, oz * (half + away)];
  const middle = [0, sy / 2, 0];
  const inside = [ox * (half - 0.6), HEAD, oz * (half - 0.6)];
  const big = Math.max(sx, sz, sy);
  const above = [ox * (half + big * 0.6) + oz * (sx / 2 + big * 0.4), sy + big * 0.9, oz * (half + big * 0.6) - ox * (sz / 2 + big * 0.4)];
  return new Map<string, Eye>([
    ['outside', [street[0]!, street[1]!, street[2]!, ...looking(street, middle), 70]],
    ['inside', [inside[0]!, inside[1]!, inside[2]!, ...looking(inside, [0, HEAD * 0.8, 0]), 75]],
    ['overhead', [above[0]!, above[1]!, above[2]!, ...looking(above, [0, 0, 0]), 60]],
  ]);
}

/** The views a preview.json names, and a line for each thing wrong with it. */
export function askedViews(bytes: Uint8Array | undefined): { views: Map<string, Eye>; wrong: string[] } {
  const views = new Map<string, Eye>();
  if (!bytes) return { views, wrong: [] };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    return { views, wrong: [`preview.json: ${error instanceof Error ? error.message : 'it is not JSON'}`] };
  }
  const asked = (json as { views?: unknown } | null)?.views;
  if (asked === null || typeof asked !== 'object' || Array.isArray(asked)) return { views, wrong: ['preview.json: it holds no object "views"'] };
  const wrong: string[] = [];
  const point = (value: unknown): value is [number, number, number] => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  for (const [name, view] of Object.entries(asked)) {
    const { from, at, fov = 70 } = (view ?? {}) as { from?: unknown; at?: unknown; fov?: unknown };
    if (!/^[a-z0-9-]{1,32}$/.test(name) || ['outside', 'inside', 'overhead'].includes(name)) wrong.push(`preview.json: "${name.slice(0, 40)}" is not a name it may have: lower-case letters, digits and -, not outside, inside or overhead`);
    else if (!point(from) || !point(at)) wrong.push(`preview.json: "${name}" needs "from" and "at", each [x, y, z] in metres`);
    else if (typeof fov !== 'number' || !(fov >= 10 && fov <= 120)) wrong.push(`preview.json: "${name}": "fov" is in degrees, from 10 to 120`);
    else if (views.size >= MAX_VIEWS) wrong.push(`preview.json: "${name}" is one view more than the ${MAX_VIEWS} it may have`);
    else views.set(name, [...from, ...looking(from, at), fov]);
  }
  return { views, wrong };
}

/** What the check page offers its parent (`window.check` there): what this needs of it. */
interface CheckPage {
  readonly state: string;
  readonly empty: boolean;
  setEye(...eye: Eye): void;
  stats(): { frames: number };
  capture(): Promise<Blob>;
}


/**
 * Takes the pictures of a tab's block after each version that was put in force, one round at a time: a version that
 * comes while a round runs has its round once that one is done, and only the last of them. `said` is how the last round
 * went, in a line for block-status.txt.
 */
export class TabPreviews {
  #job: PreviewJob | undefined;
  #running = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #destroyed = false;
  /** Who waits for the next beat of the round's clock. */
  #waiting: (() => void)[] = [];
  said = '';

  /** `page` is the check page's address; `changed` is called when `said` is another. */
  readonly folder: PreviewFolder;
  readonly page: string;
  readonly changed: () => void;

  constructor(folder: PreviewFolder, page: string, changed: () => void) {
    this.folder = folder;
    this.page = page;
    this.changed = changed;
  }

  /** Has the pictures of this version taken, a moment from now. */
  request(job: PreviewJob): void {
    this.#job = job;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#next(), WAIT_MS);
  }

  destroy(): void {
    this.#destroyed = true;
    clearTimeout(this.#timer);
  }

  async #next(): Promise<void> {
    if (this.#running || this.#destroyed || !this.#job) return;
    const job = this.#job;
    this.#job = undefined;
    this.#running = true;
    try {
      this.#say(await this.#round(job));
    } catch (error) {
      this.#say(`previews: none were taken: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.#running = false;
    }
    if (this.#job) void this.#next();
  }

  #say(line: string): void {
    if (line === this.said) return;
    this.said = line;
    this.changed();
  }

  /** One round: every view, into the folder. Gives the line that says how it went. */
  async #round(job: PreviewJob): Promise<string> {
    const asked = askedViews(await this.folder.read('preview.json'));
    const views = new Map([...standardViews(job.size, job.front), ...asked.views]);
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    // Drawn, so that the browser keeps giving it frames, and seen by nobody.
    Object.assign(frame.style, { position: 'fixed', left: '0', top: '0', width: `${WIDTH}px`, height: `${HEIGHT}px`, border: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1' });
    frame.src = `${this.page}?street&given`;
    document.body.appendChild(frame);
    // A worker's clock: the page is mostly hidden while its person works with their agent, and a browser holds a
    // hidden page's timers to one a second, or one a minute after five minutes.
    const stop = tabTicks(BEAT_MS, () => this.#waiting.splice(0).forEach((next) => next()));
    try {
      const check = await this.#start(frame, job);
      const written: string[] = [];
      const failed: string[] = [];
      for (const [name, eye] of views) {
        if (this.#destroyed) break;
        const file = `preview-${name}.png`;
        try {
          await this.#shoot(check, eye, job.size);
          const bytes = new Uint8Array(await (await check.capture()).arrayBuffer());
          if (this.#destroyed) break;
          await this.folder.write(file, bytes);
          written.push(file);
        } catch (error) {
          failed.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const time = new Date().toTimeString().slice(0, 8);
      return [`previews of this version, taken at ${time}: ${written.join(', ') || 'none'}`, ...failed.map((line) => `  not taken: ${line}`), ...asked.wrong.map((line) => `  ${line}`)].join('\n');
    } finally {
      stop();
      this.#waiting.splice(0).forEach((next) => next());
      frame.remove();
    }
  }

  /** Hands the program to the check page in `frame` and waits until it has started. */
  async #start(frame: HTMLIFrameElement, job: PreviewJob): Promise<CheckPage> {
    await new Promise<void>((done, failed) => {
      frame.addEventListener('load', () => done(), { once: true });
      frame.addEventListener('error', () => failed(new Error('the check page could not be loaded')), { once: true });
    });
    const inner = frame.contentWindow as (Window & { mvProgram?: unknown; check?: CheckPage }) | null;
    if (!inner) throw new Error('the check page could not be loaded');
    const base64 = (bytes: Uint8Array): string => {
      let text = '';
      for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      return btoa(text);
    };
    inner.mvProgram = { size: job.size, main: job.main, files: job.files.map(([path, bytes]) => [path, base64(bytes)]) };
    inner.dispatchEvent(new Event('mv-program'));
    for (const end = performance.now() + READY_MS; !inner.check || inner.check.state === 'starting'; await this.#beat()) {
      if (performance.now() > end) throw new Error(`the check page did not start within ${READY_MS / 1000} s`);
    }
    return inner.check;
  }

  /** Puts the eye at `eye`, waits until the inside is entered if the eye is in the box, and lets it draw for a while. */
  async #shoot(check: CheckPage, eye: Eye, [sx, sy, sz]: [number, number, number]): Promise<void> {
    check.setEye(...eye);
    const within = Math.abs(eye[0]) < sx / 2 - 0.3 && Math.abs(eye[2]) < sz / 2 - 0.3 && eye[1] > 0 && eye[1] < sy;
    if (within && !check.empty) {
      for (const end = performance.now() + READY_MS; check.state !== 'entered'; await this.#beat()) {
        if (check.state === 'failed') throw new Error('the inside failed: block-status.txt says why');
        if (performance.now() > end) throw new Error(`the inside was not ready within ${READY_MS / 1000} s`);
      }
    }
    const from = check.stats().frames;
    const begun = performance.now();
    while (performance.now() - begun < SETTLE_MS || check.stats().frames < from + 20) {
      if (performance.now() - begun > SETTLE_MS + 10_000) break;
      await this.#beat();
    }
  }

  /** The next beat of the round's clock. */
  #beat(): Promise<void> {
    return new Promise((next) => this.#waiting.push(next));
  }
}
