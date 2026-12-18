// What goes with the poses: the head of a section, whom it is taken from, and the clocks by which what it
// tells is drawn. Run it with `node --test packages/engine/tests/program-section.test.mjs`.
//
// The clock of an avatar is here too (`Timeline` and the rule of the jump, ../extras/avatar/PoseInterpolation.ts):
// what somebody moves is drawn at the moment they are.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { encode } = await import('../extras/program/ProgramFrames.ts');
const { MAX_HALF_BODY_BYTES, MAX_VISITOR_BODY_BYTES, SECTIONS_KEPT, SECTION_HEAD_BYTES, Sender, Words, readSection, saysTheSame, writeSection } = await import('../extras/program/ProgramSection.ts');
const { VisitorChannel } = await import('../extras/program/ClientProgramChannel.ts');
const { PoseInterpolation, Timeline } = await import('../extras/avatar/PoseInterpolation.ts');

const HOST = '0a1b2c3d'.padEnd(64, '7');
const OTHER = 'ff'.repeat(32);
const body = (...bytes) => Uint8Array.from(bytes);

// ---- the bytes ----

test('the bytes of a section are these, exactly, and they read back as it', () => {
  const bytes = writeSection(HOST, { epoch: 0x01020304, time: 1.5, body: body(9, 8, 7) });
  assert.equal(Buffer.from(bytes).toString('hex'), '00' + '0a1b2c3d' + '04030201' + '000000000000f83f' + '090807');
  assert.deepEqual(readSection(bytes, HOST, 3), { epoch: 0x01020304, time: 1.5, body: body(9, 8, 7) });
  // The least: a copy that has nothing to say. The greatest: what a host's packet carries.
  assert.deepEqual(readSection(writeSection(HOST, { epoch: 1, time: 0, body: body() }), HOST, 0), { epoch: 1, time: 0, body: body() });
  const greatest = writeSection(HOST, { epoch: 2 ** 32 - 1, time: Number.MAX_SAFE_INTEGER, body: new Uint8Array(MAX_HALF_BODY_BYTES).fill(5) });
  assert.equal(greatest.length, SECTION_HEAD_BYTES + MAX_HALF_BODY_BYTES);
  assert.ok(greatest.length <= 888, 'more than the protocol carries with a pose');
  assert.equal(readSection(greatest, HOST, MAX_HALF_BODY_BYTES).body.length, 864);
  // It is no part of what it was read from, wherever that lies.
  const within = new Uint8Array(100);
  within.set(bytes, 13);
  const read = readSection(within.subarray(13, 13 + bytes.length), HOST, 10);
  within.fill(0);
  assert.deepEqual(read, { epoch: 0x01020304, time: 1.5, body: body(9, 8, 7) });
});

test('two sections say the same if nothing but their time differs, and a sender knows it of the last two', () => {
  const says = (epoch, time, ...bytes) => writeSection(HOST, { epoch, time, body: body(...bytes) });
  assert.ok(saysTheSame(says(1, 5, 1, 2), says(1, Number.MAX_SAFE_INTEGER, 1, 2)));
  assert.ok(saysTheSame(says(1, 5), says(1, 6)), 'two that say nothing');
  for (const other of [says(2, 5, 1, 2), says(1, 5, 1, 3), says(1, 5, 1), says(1, 5, 1, 2, 0), writeSection(OTHER, { epoch: 1, time: 5, body: body(1, 2) })]) assert.equal(saysTheSame(says(1, 5, 1, 2), other), false);
  const sender = new Sender();
  const heard = (time, ...bytes) => { sender.heard({ epoch: 1, time, body: body(...bytes) }, 1_000); return sender.rests; };
  // The same section once more, with the same time, changes nothing of that.
  assert.deepEqual([heard(10, 1), heard(10, 1), heard(20, 1), heard(20, 1), heard(30, 2), heard(40, 2), heard(50), heard(60)], [false, false, true, true, false, true, false, true]);
});

test('a section of another block, of another kind, of no run and of no moment is none', () => {
  const bytes = writeSection(HOST, { epoch: 3, time: 1.5, body: body(1, 2) });
  const changed = (at, ...to) => { const out = bytes.slice(); out.set(to, at); return out; };
  assert.equal(readSection(bytes, OTHER, 2), undefined);
  assert.equal(readSection(bytes, '', 2), undefined);
  assert.equal(readSection(bytes, HOST, 1), undefined, 'a body of more than its sender may say');
  assert.equal(readSection(changed(0, 1), HOST, 2), undefined);
  for (const at of [1, 2, 3, 4]) assert.equal(readSection(changed(at, 0xee), HOST, 2), undefined);
  assert.equal(readSection(changed(5, 0, 0, 0, 0), HOST, 2), undefined);
  for (const time of [NaN, Infinity, -1, -0, 2 ** 53]) {
    const out = bytes.slice();
    new DataView(out.buffer).setFloat64(9, time, true);
    assert.equal(readSection(out, HOST, 2), undefined, String(time));
    assert.equal(writeSection(HOST, { epoch: 3, time, body: body() }), undefined, String(time));
  }
  for (let length = 0; length < SECTION_HEAD_BYTES; length += 1) assert.equal(readSection(bytes.subarray(0, length), HOST, 2), undefined);
  for (const epoch of [0, 1.5, 2 ** 32]) assert.equal(writeSection(HOST, { epoch, time: 1, body: body() }), undefined);
  assert.equal(writeSection('no key', { epoch: 1, time: 1, body: body() }), undefined);
  assert.equal(writeSection(HOST, { epoch: 1, time: 1, body: new Uint8Array(MAX_HALF_BODY_BYTES + 1) }), undefined);
});

// ---- whom a page believes ----

test('a page takes sections of its block\'s host and of whoever the roster names, and says its own to the same and to nobody else', () => {
  const [ME, ANN, BOB, STRANGER] = ['11', '22', '33', '44'].map((two) => two.repeat(32));
  const bytesOf = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
  const up = [];
  const channel = new VisitorChannel(new Uint8Array(32), { send: (bytes) => { up.push(bytes); return 'queued'; }, down() {}, report() {} }, 0, HOST);
  const hears = (frame, now) => channel.receive(encode(frame), now);
  const says = (time, mark, { epoch = 4, host = HOST, length = 3 } = {}) => writeSection(host, { epoch, time, body: new Uint8Array(length).fill(mark) });
  /** Whom the copy is told of in a tick, and the first byte of each thing they said. */
  const near = (now) => (channel.near(() => 5_000, now) ?? []).filter(({ got }) => got.length > 0).map(({ from, got }) => [from, ...got.map((one) => one.body[0])]);

  // Not welcomed: it hears nobody and says nothing.
  channel.setOpen(true, 0);
  channel.tick(0);
  channel.section(HOST, says(100, 1), 10);
  assert.deepEqual([near(20), channel.others(), channel.says(body(), { clock: 1, at: 1 })], [[], [], undefined]);

  const session = new DataView(up[0].buffer).getUint32(1, true);
  hears({ kind: 'welcome', session, epoch: 4, you: 7, state: '{}' }, 100);
  assert.deepEqual(channel.others(), [HOST]);
  channel.section(ANN, says(100, 1), 110);
  assert.deepEqual(near(120), [], 'somebody was believed whom the host had not named');
  hears({ kind: 'roster', epoch: 4, gone: [], here: [{ number: 7, key: bytesOf(ME) }, { number: 8, key: bytesOf(ANN) }, { number: 9, key: bytesOf(BOB) }] }, 130);
  assert.deepEqual(channel.others(), [HOST, ANN, BOB]);
  const before = channel.others();
  assert.equal(channel.others(), before, 'the list is another though nothing changed');

  channel.section(HOST, says(5_000, 1), 140);
  channel.section(ANN, says(100, 2), 140);
  channel.section(ANN, says(225, 3), 140);
  channel.section(STRANGER, says(100, 4), 140);
  channel.section(ME, says(100, 5), 140);
  channel.section(BOB, says(100, 6, { epoch: 3 }), 140);
  channel.section(BOB, says(100, 7, { host: OTHER }), 140);
  channel.section(BOB, says(100, 8, { length: MAX_VISITOR_BODY_BYTES + 1 }), 140);
  channel.section(BOB, body(), 140);
  assert.deepEqual(near(150), [[0, 1], [8, 2, 3]]);
  assert.deepEqual(near(160), [], 'what came was told twice');
  // The host half may say more than a visitor.
  channel.section(HOST, says(5_050, 9, { length: MAX_HALF_BODY_BYTES }), 170);
  assert.deepEqual(near(180), [[0, 9]]);

  // Who leaves is heard no more and is sent nothing more.
  hears({ kind: 'roster', epoch: 4, gone: [8], here: [] }, 200);
  channel.section(ANN, says(350, 1), 210);
  assert.deepEqual([near(220), channel.others()], [[], [HOST, BOB]]);

  // What the copy said in a tick from before this run is of another run. What it says now names the block and the run.
  assert.equal(channel.says(body(1), { clock: 900, at: 99 }), undefined);
  assert.deepEqual(readSection(channel.says(body(1), { clock: 900, at: 101 }), HOST, 10), { epoch: 4, time: 900, body: body(1) });
  channel.linkLost(300);
  channel.section(HOST, says(5_100, 1), 310);
  assert.deepEqual([near(320), channel.others()], [[], []]);
});

// ---- what a program is told of clocks ----

test('a sender: exact between two sections, from whatever time it is, and nothing of their clock', () => {
  const sender = new Sender();
  assert.equal(sender.near(3, 0), undefined);
  const clock = 1_700_000_000_000;
  assert.equal(sender.heard({ time: clock, body: body(1) }, 400), true);
  assert.equal(sender.heard({ time: clock, body: body(1) }, 500), false, 'the same section with the next pose is not a sign that the copy runs');
  sender.heard({ time: clock + 125, body: body(2) }, 560);
  assert.deepEqual(sender.near(3, clock - 188), { from: 3, moment: 212, got: [{ time: 400, body: body(1) }, { time: 525, body: body(2) }] });
  // A section with no body says that the copy runs, and the program is told nothing of it.
  assert.equal(sender.heard({ time: clock + 250, body: body() }, 700), true);
  assert.deepEqual(sender.near(3, clock), { from: 3, moment: 400, got: [] });
  // The latest few wait for a program that is told nothing for a while.
  for (let n = 3; n < 20; n += 1) sender.heard({ time: clock + 125 * n, body: body(n) }, 400 + 125 * n);
  assert.deepEqual(sender.near(3, clock).got.map((one) => one.body[0]), [16, 17, 18, 19]);
  assert.equal(SECTIONS_KEPT, 4);
});

test('a sender whose clock is set, back or far ahead, goes on from now; what a program is told only ever goes forward', () => {
  for (const jump of [-3_600_000, -200, 5_000, 1e12]) {
    const sender = new Sender();
    const clock = 1e12;
    const told = [];
    const hear = (time, now) => { sender.heard({ time, body: body(0) }, now); told.push(...sender.near(3, time).got.map((one) => one.time)); };
    for (let n = 0; n < 8; n += 1) hear(clock + 125 * n, 1_000 + 125 * n);
    for (let n = 8; n < 16; n += 1) hear(clock + jump + 125 * n, 1_000 + 125 * n);
    assert.ok(told.every((time, n) => n === 0 || time > told[n - 1]), `${jump}: ${told}`);
    assert.ok(told.every((time, n) => time - (1_000 + 125 * n) <= 1_000), `${jump}: it is told to be far ahead of now: ${told}`);
    assert.deepEqual(told.slice(9).map((time, n) => time - told[8 + n]), Array(7).fill(125), `${jump}: it is not exact again`);
  }
});

test('the host\'s word of a moment is put on the same clock, and one that cannot be is now', () => {
  const sender = new Sender();
  const clock = 1e12;
  // Nothing was heard of them yet.
  assert.equal(sender.at(clock, 900), 900);
  sender.heard({ time: clock, body: body(1) }, 1_000);
  assert.equal(sender.at(clock + 40, 1_100), 1_040);
  // Of long ago, or of a clock that was set since: later than everything that came.
  assert.equal(sender.at(clock - 10_000, 1_100), 1_100);
  assert.equal(sender.at(clock + 10_000, 1_100), 1_100);
  // Somebody who was forgotten and comes again goes on after what was told of them.
  const again = new Sender(5_000);
  again.heard({ time: 3, body: body(1) }, 4_000);
  assert.deepEqual([again.told, again.near(3, 3).got[0].time], [5_001, 5_001]);
});

test('each word about a thing is later than the one before it, and the same word again is as late as it was', () => {
  const words = new Words();
  const entry = (index, turn, time) => ({ index, refused: false, owner: 3, turn, time, spot: body() });
  assert.equal(words.at(entry(0, 1, 50), 1_000), 1_000);
  assert.equal(words.at(entry(0, 2, 10), 400), 1_001);
  assert.equal(words.at(entry(0, 2, 10), 2_000), 1_001);
  assert.equal(words.at(entry(0, 2, 11), 2_000), 2_000);
  assert.equal(words.at(entry(1, 2, 11), 7), 7);
});

// ---- the moment a sender is drawn at ----

/** Chance that is the same every time. */
const chance = (seed) => () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;

test('the moment is one and a half intervals behind what came last, it goes on evenly and never back', () => {
  const line = new Timeline();
  assert.equal(line.moment(5_000), -Infinity);
  const random = chance(7);
  let before;
  const steps = [];
  for (let now = 0; now < 20_000; now += 10) {
    // One in ten is lost. Each is on its way for 20 to 60 ms.
    if (now % 125 < 10 && random() > 0.1) line.heard(1e9 + now - 20 - random() * 40, 125, now);
    const moment = line.moment(now);
    if (now > 5_000) steps.push(moment - before);
    before = moment;
  }
  assert.ok(steps.every((step) => step >= 0), 'it went back');
  // Ten milliseconds each time, but for the few in which a quicker delivery than any before showed the clocks to be nearer.
  assert.ok(steps.filter((step) => Math.abs(step - 10) < 0.2).length > 0.95 * steps.length);
  assert.ok(Math.abs(19_990 + 1e9 - 20 - 187.5 - before) < 15, `it is ${19_990 + 1e9 - before} ms behind`);
});

test('two clocks that do not run at one speed: hours later it is still behind what came last', () => {
  for (const faster of [-1e-4, -2e-5, 2e-5, 1e-4]) {
    const line = new Timeline();
    const random = chance(11);
    let least = Infinity, most = -Infinity;
    for (let now = 0; now < 3 * 3_600_000; now += 125) {
      const sent = now * (1 + faster);
      const here = now + 20 + random() * 40;
      line.heard(sent, 125, here);
      const behind = sent - line.moment(here);
      if (now > 10_000) { least = Math.min(least, behind); most = Math.max(most, behind); }
    }
    assert.ok(least > 125 && most < 195, `clocks ${faster * 1e6} millionths apart: ${least.toFixed(0)} to ${most.toFixed(0)} ms behind`);
  }
});

test('a clock that is set back: the avatar goes on at once and is not held until that clock has caught up', () => {
  const person = new PoseInterpolation();
  const pose = (x) => { const out = new Float32Array(29); out[0] = x; return out; };
  const at = (now) => { const { from, to, alpha } = person.sample(now); return from[0] + (to[0] - from[0]) * alpha; };
  assert.equal(person.sample(0), null);
  assert.equal(person.moment, undefined);
  // Walking at a metre a second, on a clock that is set back an hour after four seconds.
  for (let n = 0; n < 64; n += 1) {
    const now = n / 8;
    const clock = now < 4 ? 10_000 + now : 6_400 + now;
    person.push(pose(now), clock, 0.125, now);
    const drawn = at(now);
    assert.ok(Math.abs(now - 0.1875 - drawn) < 0.07 || now < 0.2 || (now >= 4 && now < 4.2), `at ${now} s it is drawn at ${drawn} m`);
    // The moment is of the clock that the poses are stamped with now.
    if (now > 0.2 && (now < 4 || now > 4.2)) assert.ok(Math.abs(clock - 0.1875 - person.moment) < 0.001);
  }
});

test('a jump is not drawn between, and somebody quick is', () => {
  const pose = (x) => { const out = new Float32Array(29); out[0] = x; return out; };
  const drawn = (to, seconds) => {
    const person = new PoseInterpolation();
    person.push(pose(0), 0, seconds, 0);
    person.push(pose(to), seconds, seconds, seconds);
    const seen = new Set();
    for (let now = seconds; now < 4 * seconds; now += seconds / 8) { const { from, to: next, alpha } = person.sample(now); seen.add(from[0] + (next[0] - from[0]) * alpha); }
    return [...seen];
  };
  // Put somewhere else by a program, or back at the door: there at once, and nowhere on the way.
  assert.deepEqual(drawn(30, 0.125), [0, 30]);
  // A capybara in a car at 20 m/s, and a step of 4.9 m in no time, are no jumps.
  assert.ok(drawn(2.5, 0.125).length > 5);
  assert.ok(drawn(4.9, 0.02).length > 5);
  // Far, but not faster than somebody can be: a pose a second while they drive.
  assert.ok(drawn(30, 1).length > 5);
});
