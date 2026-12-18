// What voice does in the sound thread (../extras/voice/VoiceWorklet.js), without a browser: the frames of one person
// played each at its time through jitter, loss, reordering, silences and drift, and the microphone cut into frames.
//
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { Jitter, Cutter, FRAME, RATE, LEAST_S, MOST_S } = await import('../extras/voice/VoiceWorklet.js');

const FRAME_S = FRAME / RATE;
const BLOCK = 128;

/** A frame whose every sample says which sample of the voice it is, plus one so that silence is told apart. */
const frame = (time) => Float32Array.from({ length: FRAME }, (_, i) => time * FRAME + i + 1);

/**
 * Plays `arrivals` (`[time, at]`, `at` in seconds by the sound's clock, in any order) through a jitter buffer at
 * `rate` for `seconds`, and gives what came out, block by block, with the time of each.
 */
function play(arrivals, seconds, rate = RATE, jitter = new Jitter(rate)) {
  const queue = [...arrivals].sort((a, b) => a[1] - b[1]);
  const blocks = [];
  for (let n = 0; n * BLOCK / rate < seconds; n++) {
    const now = n * BLOCK / rate;
    while (queue.length && queue[0][1] <= now) {
      const [time] = queue.shift();
      jitter.push(time, frame(time), now);
    }
    const out = new Float32Array(BLOCK);
    jitter.render(out, now);
    blocks.push({ now, out });
  }
  return { jitter, blocks };
}

/** When each sample of the voice was played, by the sound's clock, for those that were. */
function heard(blocks, rate = RATE) {
  const when = new Map();
  for (const { now, out } of blocks) out.forEach((value, i) => { if (value) when.set(Math.round(value) - 1, now + i / rate); });
  return when;
}

/** Which frames were heard, for most of them: where one meets silence, a sample or two stands between them. */
function frames(when) {
  const counts = new Map();
  for (const index of when.keys()) counts.set(Math.floor(index / FRAME), (counts.get(Math.floor(index / FRAME)) ?? 0) + 1);
  return [...counts].filter(([, n]) => n > FRAME / 2).map(([time]) => time).sort((a, b) => a - b);
}

test('frames that come on time play one after another, the least delay after their time', () => {
  const arrivals = Array.from({ length: 50 }, (_, t) => [t, (t + 1) * FRAME_S + 0.001]);
  const { jitter, blocks } = play(arrivals, 4);
  const when = heard(blocks);
  assert.equal(when.size, 50 * FRAME, 'every sample is played once');
  const delays = [...when].map(([index, at]) => at - index / RATE);
  // Played at the delay of its arrival after it ended, and the least wait for jitter.
  const expected = FRAME_S + 0.001 + LEAST_S;
  assert.ok(delays.every((delay) => Math.abs(delay - expected) < 0.003), `delays from ${delays.find((delay) => Math.abs(delay - expected) >= 0.003)}`);
  assert.deepEqual(jitter.stats, { frames: 50, late: 0, missed: 0, jumps: 0, steered: 0 });
  assert.equal(jitter.playing, false, 'it stops once the frames are played');
});

test('it waits as long as the jitter it saw, and no longer than the most', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const arrivals = Array.from({ length: 200 }, (_, t) => [t, (t + 1) * FRAME_S + random() * 0.07]);
  const { jitter, blocks } = play(arrivals, 13);
  assert.ok(jitter.delay - FRAME_S > 0.08 && jitter.delay - FRAME_S <= MOST_S + 0.001, `delay ${jitter.delay}`);
  // Only the first few, before it has seen how late frames come, may be too late.
  assert.ok(jitter.stats.late <= 3, JSON.stringify(jitter.stats));
  assert.equal(jitter.stats.jumps, 0);
  assert.ok(heard(blocks).size >= (200 - 3) * FRAME);

  const worse = Array.from({ length: 200 }, (_, t) => [t, (t + 1) * FRAME_S + random() * 0.4]);
  const most = play(worse, 13).jitter;
  assert.ok(Math.abs(most.delay - Math.min(...worse.map(([t, at]) => at - t * FRAME_S)) - MOST_S) < 0.05,
    `no more than ${MOST_S} s is waited: ${most.delay}`);
});

test('after a silence the next words begin at their time, with the delay as before', () => {
  const first = Array.from({ length: 10 }, (_, t) => [t, (t + 1) * FRAME_S + 0.002]);
  const second = Array.from({ length: 10 }, (_, i) => [40 + i, (41 + i) * FRAME_S + 0.002]);
  const { jitter, blocks } = play([...first, ...second], 4);
  const when = heard(blocks);
  assert.equal(when.size, 20 * FRAME);
  const quiet = blocks.filter(({ now }) => now > 0.8 && now < 2.4);
  assert.ok(quiet.every(({ out }) => out.every((value) => value === 0)), 'nothing plays in between');
  const lag = (index) => when.get(index) - index / RATE;
  assert.ok(Math.abs(lag(0) - lag(40 * FRAME)) < 0.003, `${lag(0)} and ${lag(40 * FRAME)}`);
  assert.deepEqual(jitter.stats, { frames: 20, late: 0, missed: 0, jumps: 0, steered: 0 });
});

test('a frame that comes after a later one takes its place, and one that never comes is silence', () => {
  const on = (t) => (t + 1) * FRAME_S + 0.001;
  // The first two come late, so that there is time for the third to come after the fourth.
  const arrivals = [[0, on(0) + 0.04], [1, on(1) + 0.04], [3, on(3)], [2, on(3) + 0.01], [4, on(4)], [6, on(6) - 0.005], [7, on(7)]];
  const { jitter, blocks } = play(arrivals, 1.5);
  const when = heard(blocks);
  assert.deepEqual(frames(when), [0, 1, 2, 3, 4, 6, 7]);
  assert.equal(jitter.stats.missed, 1);
  assert.equal(jitter.stats.late, 0);
  // Played in order, with the time of the lost one left out.
  const starts = [0, 1, 2, 3, 4, 6, 7].map((t) => when.get(t * FRAME + 100));
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
  assert.ok(starts[5] - starts[4] > 1.9 * FRAME_S);
});

test('a frame that comes after its time has gone is dropped', () => {
  const on = (t) => (t + 1) * FRAME_S + 0.001;
  const arrivals = [[0, on(0)], [1, on(1)], [3, on(3)], [4, on(4)], [2, on(3) + 0.1]];
  const { jitter, blocks } = play(arrivals, 1);
  assert.equal(jitter.stats.late, 1);
  assert.deepEqual(frames(heard(blocks)), [0, 1, 3, 4]);
});

test('a sender whose clock runs faster or slower is followed without a jump', () => {
  for (const skew of [1.005, 0.995]) {
    // Thirty seconds of talk without a pause, the sender's frames coming `skew` times as fast.
    const arrivals = Array.from({ length: 500 }, (_, t) => [t, ((t + 1) * FRAME_S) / skew + 0.001]);
    const { jitter, blocks } = play(arrivals, 31);
    assert.equal(jitter.stats.jumps, 0, `skew ${skew}`);
    assert.equal(jitter.stats.late, 0, `skew ${skew}`);
    const when = heard(blocks);
    const lags = [0, 250, 499].map((t) => when.get(t * FRAME) - t * FRAME_S / skew);
    assert.ok(lags.every((lag) => Math.abs(lag - lags[0]) < 0.04), `skew ${skew}: ${lags}`);
  }
});

test('a sender that begins again from another time, or a backlog after a stall, is taken up at once', () => {
  const before = Array.from({ length: 10 }, (_, t) => [1000 + t, 1 + t * FRAME_S]);
  const after = Array.from({ length: 10 }, (_, t) => [t, 2 + t * FRAME_S]);
  const { jitter, blocks } = play([...before, ...after], 3);
  const both = frames(heard(blocks));
  assert.ok(both.includes(1000) && both.includes(9), 'both streams were played');
  assert.equal(jitter.stats.late, 0);

  // Two seconds of frames come at once, after the sender's page stalled.
  const stall = [...Array.from({ length: 10 }, (_, t) => [t, (t + 1) * FRAME_S]),
    ...Array.from({ length: 34 }, (_, i) => [10 + i, 44 * FRAME_S + 0.0001 * i])];
  const caught = play(stall, 4);
  const played = frames(heard(caught.blocks));
  assert.ok(caught.jitter.stats.jumps <= 2, JSON.stringify(caught.jitter.stats));
  assert.ok([41, 42, 43].every((t) => played.includes(t)) && played.length < 30, `the last are played, and not the backlog: ${played}`);
});

test('a page whose sound runs at 44.1 kHz plays the voice at its pitch', () => {
  const rate = 44100;
  const arrivals = Array.from({ length: 30 }, (_, t) => [t, (t + 1) * FRAME_S + 0.001]);
  const { blocks } = play(arrivals, 3, rate);
  const played = blocks.flatMap(({ out }) => [...out]).filter(Boolean);
  // Each sample of it is the index of the voice's sample it stands for, plus one.
  assert.ok(Math.abs(played.length - 30 * FRAME * rate / RATE) < 4, `${played.length} samples`);
  const steps = played.slice(1).map((value, i) => value - played[i]);
  // Within what a 32-bit float holds of numbers this large.
  assert.ok(steps.slice(1, -1).every((step) => Math.abs(step - RATE / rate) < 0.01), 'evenly spaced, by the ratio of the rates');
});

test('the microphone is cut into whole frames of the voice at their times, at any rate', () => {
  for (const rate of [48000, 44100, 96000]) {
    const cutter = new Cutter(rate);
    const frames = [];
    // Starting mid-way through a frame: what came before the first whole frame is not sent.
    const start = 12345;
    const ramp = (index) => index / rate;
    for (let block = 0; block < 400; block++) {
      const first = start + block * BLOCK;
      cutter.take(Float32Array.from({ length: BLOCK }, (_, i) => ramp(first + i)), first, (time, samples) => frames.push([time, samples]));
    }
    assert.ok(frames.length > 3, `rate ${rate}`);
    assert.equal(frames[0][0], Math.ceil(start / rate / FRAME_S));
    for (const [i, [time, samples]] of frames.entries()) {
      assert.equal(time, frames[0][0] + i);
      assert.equal(samples.length, FRAME);
      // A ramp in seconds is the same ramp in the frames, at the time of each sample of the voice.
      for (const k of [0, 1, FRAME >> 1, FRAME - 1]) assert.ok(Math.abs(samples[k] - (time * FRAME + k) / RATE) < 1e-6, `rate ${rate} frame ${time} sample ${k}`);
    }
  }
});

test('the microphone begins at the next whole frame after a gap', () => {
  const cutter = new Cutter(RATE);
  const frames = [];
  const take = (first) => cutter.take(new Float32Array(BLOCK).fill(1), first, (time) => frames.push(time));
  for (let first = 0; first < FRAME * 2; first += BLOCK) take(first);
  const resumed = FRAME * 10 + 500;
  for (let first = resumed; first < resumed + FRAME * 3; first += BLOCK) take(first);
  assert.deepEqual(frames, [0, 11, 12]);
});
