// What voice does in the page's sound thread: `voice-capture` cuts the microphone into frames for the encoder,
// and `voice-playback` plays the frames of one person as they come, each at its time (./VoicePeers says what a
// frame is on the wire). It is one file, loaded once with `audioWorklet.addModule`, and imports nothing, since a
// worklet's module is served as it is.
//
// Both count time in the frames of the voice: 60 ms of 48 kHz, whatever rate the page's sound runs at. A frame's
// time is when it began by the sender's sound: frame t holds the samples from t * 60 ms on. So two frames that
// follow each other in speech have times one apart, and the gap after a silence is as long as the silence was.

/** The rate and the length of a frame of the voice, in samples and in seconds. */
export const RATE = 48000;
export const FRAME = 2880;
const FRAME_S = FRAME / RATE;

/** How late a frame may be after the earliest of late, in seconds: the jitter it waits for, at least and at most. */
export const LEAST_S = 0.06;
export const MOST_S = 0.15;
/** What is waited for beyond the spread of the delays that were seen. */
const MARGIN_S = 0.02;
/** How many frames the delays are judged by: one and a half seconds of talk. */
const JUDGED = 25;
/** Further off than this from where it should be, playback jumps there. Nearer, from `STEER_S` on, it plays a
 * little faster or slower until it is within `SETTLED_S`. The two clocks drift apart by a few milliseconds a minute,
 * so it rarely steers in the middle of words: a silence starts it anew. */
const JUMP_S = 0.25;
const STEER_S = 0.03;
const SETTLED_S = 0.008;
const NUDGE = 0.02;
/** A frame whose delay is this far from the others' is of another stream: the sender began again, or slept. */
const OTHER_S = 1;
/** As many frames are kept ahead, and no more: two seconds. */
const KEPT = 32;

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

/**
 * The frames of one person, waiting to be played. A frame is played `delay` after its time: the least delay of the
 * frames of the last moment, and the jitter they showed, between `LEAST_S` and `MOST_S`. So a frame that comes as
 * late as one of these did still comes in time.
 *
 * At the first frame after a silence it begins to play, when that frame is due. A frame that comes after its time
 * has gone is dropped, and one that comes before a later one (reordered) takes its place if that has not been
 * played yet. A frame that never comes (lost) is silence. When there is nothing more it stops, until the next.
 * While it plays it steers towards the delay it wants, two percent faster or slower, which also takes up the
 * drift of two clocks; a long way off, it jumps.
 */
export class Jitter {
  /** Of what was played: frames, those that came too late, those that were due and not there, jumps, and the
   * blocks of the sound thread played faster or slower. */
  stats = { frames: 0, late: 0, missed: 0, jumps: 0, steered: 0 };
  /** Where playback is, in samples of the voice, and whether it plays. */
  position = 0;
  playing = false;
  #step;
  #speed = 1;
  #frames = new Map();
  #delays = [];
  #strays = 0;
  /** The first frame since playback began and the last there is. */
  #first = Infinity;
  #last = -Infinity;
  /** The frame looked at last, and the last that was due and not there. */
  #at = NaN;
  #found;
  #missed = NaN;

  /** `rate` is the rate the page's sound runs at. */
  constructor(rate) {
    this.#step = RATE / rate;
  }

  /** How long it waits for frames that come later than the earliest of late, in seconds. */
  get wait() {
    const spread = Math.max(...this.#delays) - Math.min(...this.#delays);
    return Math.min(MOST_S, Math.max(LEAST_S, spread + MARGIN_S));
  }

  /** The delay it plays at now, in seconds after a frame's time by the sender's clock, which is not this one. */
  get delay() {
    return this.#delays.length ? Math.min(...this.#delays) + this.wait : NaN;
  }

  /** How far it is behind the sender at `now`, in seconds. */
  behind(now) {
    return now - this.position / RATE;
  }

  /** A frame of time `time` came at `now`, by the clock of this sound. */
  push(time, samples, now) {
    const delay = now - time * FRAME_S;
    if (this.#delays.length && Math.abs(delay - median(this.#delays)) > OTHER_S) this.reset();
    // Much later than the delays judged by: once is a stall, three times running is a slower way.
    if (this.#delays.length && delay > Math.min(...this.#delays) + MOST_S + JUMP_S) {
      if (++this.#strays >= 3) this.#delays.splice(0, this.#delays.length - 2);
    } else this.#strays = 0;
    this.#delays.push(delay);
    if (this.#delays.length > JUDGED) this.#delays.shift();
    if (this.playing && (time + 1) * FRAME <= this.position) {
      this.stats.late++;
      return;
    }
    if (this.#frames.has(time) || this.#frames.size >= KEPT) return;
    this.#frames.set(time, samples);
    if (time === this.#at) this.#found = samples;
    this.#last = Math.max(this.#last, time);
    if (!this.playing) {
      const start = Math.max(now, time * FRAME_S + this.delay);
      this.position = Math.round(time * FRAME - (start - now) * RATE);
      this.#first = time;
      this.playing = true;
    }
  }

  /** Fills `out` with what is played from `now` on. Says whether anything was. */
  render(out, now) {
    if (!this.playing) {
      out.fill(0);
      return false;
    }
    const error = this.behind(now) - this.delay;
    if (Math.abs(error) > JUMP_S) {
      this.position = Math.round((now - this.delay) * RATE);
      this.stats.jumps++;
    } else if (Math.abs(error) > STEER_S) this.#speed = error > 0 ? 1 + NUDGE : 1 - NUDGE;
    else if (Math.abs(error) < SETTLED_S) this.#speed = 1;
    if (this.#speed !== 1) this.stats.steered++;
    const step = this.#step * this.#speed;
    let position = this.position;
    for (let i = 0; i < out.length; i++) {
      const whole = Math.floor(position), part = position - whole;
      const a = this.#sample(whole);
      out[i] = part ? a + (this.#sample(whole + 1) - a) * part : a;
      position += step;
    }
    this.position = position;
    const current = Math.floor(position / FRAME);
    for (const time of this.#frames.keys()) {
      if (time >= current) continue;
      this.#frames.delete(time);
      this.stats.frames++;
    }
    if (current > this.#last) {
      this.playing = false;
      this.#speed = 1;
    }
    return true;
  }

  #sample(index) {
    const time = Math.floor(index / FRAME);
    if (time !== this.#at) {
      this.#at = time;
      this.#found = this.#frames.get(time);
      if (!this.#found && time >= this.#first && time <= this.#last && time !== this.#missed) {
        this.#missed = time;
        this.stats.missed++;
      }
    }
    const offset = index - time * FRAME;
    return this.#found && offset < this.#found.length ? this.#found[offset] : 0;
  }

  /** Forgets all of it: the sender began again. */
  reset() {
    this.#frames.clear();
    this.#delays.length = 0;
    this.#strays = 0;
    this.#first = Infinity;
    this.#last = -Infinity;
    this.#at = NaN;
    this.#found = undefined;
    this.playing = false;
    this.#speed = 1;
  }
}

/**
 * Cuts what comes in, at the rate of the page's sound, into frames of the voice, from the first whole frame on.
 * A block that does not follow the last begins again at the next whole frame.
 */
export class Cutter {
  #ratio;
  #samples = new Float32Array(FRAME);
  #filled = 0;
  /** The next sample of the voice to make, which lies at `#next * #ratio` in the page's sound, and the sample there
   * was just before the current block. */
  #next = -1;
  #previous = 0;

  constructor(rate) {
    this.#ratio = rate / RATE;
  }

  /** Takes the block of samples that begins at sample `first` of the page's sound, and hands on every frame it completes. */
  take(input, first, frame) {
    const ratio = this.#ratio;
    if (this.#next < 0 || this.#next * ratio < first - 1) {
      this.#next = Math.ceil(first / ratio / FRAME) * FRAME;
      this.#filled = 0;
    }
    const end = first + input.length - 1;
    for (let position = this.#next * ratio; position < end; position = this.#next * ratio) {
      const whole = Math.floor(position), part = position - whole;
      const a = whole < first ? this.#previous : input[whole - first];
      this.#samples[this.#filled++] = part ? a + (input[whole + 1 - first] - a) * part : a;
      this.#next++;
      if (this.#filled < FRAME) continue;
      frame(this.#next / FRAME - 1, this.#samples);
      this.#samples = new Float32Array(FRAME);
      this.#filled = 0;
    }
    this.#previous = input[input.length - 1];
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('voice-capture', class extends AudioWorkletProcessor {
    #cutter = new Cutter(sampleRate);
    #live = true;
    constructor() {
      super();
      this.port.onmessage = () => { this.#live = false; };
    }
    process(inputs) {
      const input = inputs[0]?.[0];
      if (input) this.#cutter.take(input, currentFrame, (time, samples) => this.port.postMessage({ time, samples }, [samples.buffer]));
      return this.#live;
    }
  });

  registerProcessor('voice-playback', class extends AudioWorkletProcessor {
    #jitter = new Jitter(sampleRate);
    #live = true;
    constructor() {
      super();
      this.port.onmessage = ({ data }) => {
        if (data === 'stop') this.#live = false;
        else if (data === 'stats') this.port.postMessage({ ...this.#jitter.stats, wait: this.#jitter.wait });
        else this.#jitter.push(data.time, data.samples, currentTime);
      };
    }
    process(_inputs, outputs) {
      this.#jitter.render(outputs[0][0], currentTime);
      return this.#live;
    }
  });
}
