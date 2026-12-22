// Smoothing for a peer's poses, which arrive a few times a second.
//
// A buffered interpolation on the sender's timeline: keep the recent poses with the time the *sender*
// gave each, and draw the avatar as it was one and a half send intervals ago, between the two poses
// around that moment. Drawing slightly in the past means there is nearly always a later pose to move
// towards.
//
// Using the sender's times, not the times of arrival, is what keeps the motion even: a pose that
// was sent or delivered late still says when it was true. And the sender says which interval it
// is using (it changes with distance), so the buffer follows it exactly instead of guessing.
//
// Which moment that is, is the `Timeline`'s to say: one for each sender, for whatever comes from it.

import type { Vector3 } from 'three';

/** One pose and the sender's time for it, in seconds. */
interface Sample {
  time: number;
  pose: Float32Array;
}

/** The buffer is this many send intervals long: one whole interval, and half of one more for a pose that comes late. */
const BUFFER_INTERVALS = 1.5;
/** How fast the buffer moves to a new length when the send interval changes, in seconds per second. */
const BUFFER_SLEW = 0.5;
/** How many poses are kept. */
const HISTORY = 32;
/** A sender's interval is taken to be within these, in seconds, whatever it claims. */
const INTERVAL_MIN = 0.02;
const INTERVAL_MAX = 2;

/**
 * How much of a send interval the quickest delivery is taken to be slower with everything that comes. Two
 * clocks never run at quite the same speed, and at twenty parts in a million the buffer would be used up
 * in two hours. This follows a thousand parts in a million.
 */
const DRIFT = 0.001;

/** Whoever is further than this from where they were, in metres, and came there faster than this, in metres a second, did not walk: they are not drawn between the two. */
const JUMP_M = 5;
const JUMP_M_S = 40;

/**
 * Which moment of one sender's is drawn now: one and a half of its send intervals before its newest, on the
 * sender's own clock. It is the same for everything that comes from that sender, so what they move is
 * drawn with them. Every time that is handed to one timeline is in the same unit, and so is what it gives.
 *
 * It never goes back, with one exception: a sender whose clock was set back begins anew.
 */
export class Timeline {
  /** The newest time the sender gave. */
  private latest = -Infinity;
  private interval = 0;
  /** How far behind the newest time the drawn moment is. */
  private delay = 0;
  /** This clock minus the sender's, as near as the quickest delivery of late shows (`DRIFT`). */
  private offset = Infinity;
  private rendered = -Infinity;
  private updated?: number;

  /**
   * Something came that the sender gave the time `sent`, and it sends every `interval`; `now` is this
   * clock. Says whether the timeline begins with it: it is the first, or the sender's clock was set back,
   * and no earlier time of it means anything any more. (What comes is in the order it was sent, so an
   * earlier time is not something that came late.)
   */
  heard(sent: number, interval: number, now: number): boolean {
    const begins = sent < this.latest || this.offset === Infinity;
    this.latest = sent;
    this.interval = interval;
    if (begins) {
      this.delay = interval * BUFFER_INTERVALS;
      this.offset = Infinity;
      this.rendered = -Infinity;
    }
    this.offset = Math.min(this.offset + interval * DRIFT, now - sent);
    return begins;
  }

  /** The moment to draw at `now` (this clock), on the sender's. Before the first time was heard it is no moment at all, minus infinity. */
  moment(now: number): number {
    // When the send interval changes, change the buffer's length gradually, and never take the
    // drawn moment back: a sudden change would show as a jump.
    const step = Math.max(0, now - (this.updated ?? now)) * BUFFER_SLEW;
    this.updated = now;
    this.delay += Math.max(-step, Math.min(step, this.interval * BUFFER_INTERVALS - this.delay));
    return (this.rendered = Math.max(this.rendered, now - this.offset - this.delay));
  }
}

export class PoseInterpolation {
  private samples: Sample[] = [];
  private readonly timeline = new Timeline();

  /** The moment last drawn, on the sender's clock in seconds. Undefined before the first pose was drawn from. */
  moment: number | undefined;

  /**
   * A pose arrived. `sent` is the sender's time for it and `interval` the interval it sends at,
   * both in seconds; `now` is this clock, in seconds.
   */
  push(pose: Float32Array, sent: number, interval: number, now: number): void {
    if (this.timeline.heard(sent, Math.min(Math.max(interval, INTERVAL_MIN), INTERVAL_MAX), now)) this.samples = [];
    if (this.samples.at(-1)?.time === sent) this.samples.pop();
    this.samples.push({ time: sent, pose });
    if (this.samples.length > HISTORY) this.samples.shift();
  }

  /**
   * The two poses around the moment to draw at `now` (this clock, in seconds) and how far from the
   * first to the second that moment is, from 0 to 1, with the `seconds` between them. Nothing until the first pose has arrived. Between two
   * poses with a jump between them it is 0 until the second is reached.
   */
  sample(now: number): { from: Float32Array; to: Float32Array; alpha: number; seconds: number } | null {
    if (this.samples.length === 0) return null;
    const moment = (this.moment = this.timeline.moment(now));

    let a = this.samples[0];
    let b = a;
    for (const sample of this.samples) {
      if (sample.time <= moment) a = sample;
      b = sample;
      if (sample.time >= moment) break;
    }
    const alpha = b.time > a.time ? Math.max(0, Math.min(1, (moment - a.time) / (b.time - a.time))) : 1;
    return { from: a.pose, to: b.pose, alpha: alpha < 1 && jumps(a, b) ? 0 : alpha, seconds: b.time - a.time };
  }
}

/**
 * How far the way from one pose to the next leaves the straight line between them, `alpha` of the way on, by how fast the
 * feet went in each (the three numbers after their place). At 15 m/s that is a curve in place of a corner every two
 * metres. It leaves it by no more than a third of the line, whatever the two say.
 */
export function bend(out: Vector3, from: Float32Array, to: Float32Array, alpha: number, seconds: number): Vector3 {
  const back = 1 - alpha, first = alpha * back * back, second = -alpha * alpha * back;
  const along = alpha * alpha * (3 - 2 * alpha) - alpha;
  const by = (i: number) => (to[i] - from[i]) * along + (from[i + 3] * first + to[i + 3] * second) * seconds;
  return out.set(by(0), by(1), by(2)).clampLength(0, Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) / 3);
}

/** Whether somebody's feet, the first three numbers of a pose, came from one pose to the next by a jump. */
function jumps(a: Sample, b: Sample): boolean {
  const metres = Math.hypot(b.pose[0] - a.pose[0], b.pose[1] - a.pose[1], b.pose[2] - a.pose[2]);
  return metres > JUMP_M && metres > JUMP_M_S * (b.time - a.time);
}
