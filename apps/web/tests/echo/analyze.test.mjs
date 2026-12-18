import assert from 'node:assert/strict';
import test from 'node:test';
import { match, downsample, score } from './analyze.mjs';
import { speech } from './signal.mjs';

test('finds a delayed echo mixed with an unrelated speaker', () => {
  const a = downsample(speech(11, 2));
  const heard = downsample(speech(71, 3));
  const nullControl = match(a, heard, 0, 8);
  assert.ok(nullControl.every(m => !m.gain));
  for (let i = 0; i < a.length; i++) heard[i + 1800] += .5 * a[i];
  const matches = match(a, heard, 0, 8);
  assert.ok(matches.every(m => m.lag === .3));
  assert.ok(Math.abs(score(matches, {}, false).level + 6.02) < 1);
});

test('silence and weak coverage break the control, including either half of a change', () => {
  const silence = { lag: 0, gain: 0, energy: 1 };
  const early = { lag: .2, gain: .1, energy: 1 };
  const late = { lag: .47, gain: .1, energy: 1 };
  const echo = Array(26).fill(silence);
  const change = { change: true };
  assert.throws(() => score(echo, {}, false), /off-control/);
  echo.fill(early, 0, 10);
  assert.throws(() => score(echo, change, false), /off-control/);
  echo.fill(early);
  assert.throws(() => score(echo, change, false), /lag shift/);
  echo.fill(late, 10);
  assert.ok(Math.abs(score(echo, change, false).level + 20) < 1e-6);
});

test('settling counts a late relapse and requires a full second of recovery', () => {
  const echo = Array.from({ length: 26 }, () => ({ gain: .01, energy: 1 }));
  echo[12].gain = .2;
  assert.equal(score(echo, {}, true).settle, 3.25);
  assert.equal(score(echo, { change: true }, true).settle, .75);
  echo[24].gain = .1;
  assert.equal(score(echo, {}, true).settle, Infinity);
});
