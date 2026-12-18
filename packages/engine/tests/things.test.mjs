// Shared things, without a browser: the runtime that every copy of a block's program has
// (../sandbox/inside/things.js, the same text in a visitor's sandbox and in the host half's process).
// Run it with `node --test packages/engine/tests/things.test.mjs`. Environment: MV_GAMES (how many random games are
// played, 1000) and MV_GAME (the number of the first, 1), to look for trouble with more of them or at one.
//
// - ONE COPY, told by hand what the host and the other copies say: what a declaration may be, who moves a
//   thing after each word of the host, what goes up and how long it is, how a thing is drawn, the history
//   in slices, and a million bodies of random bytes.
// - THE WALL between a copy and everybody else: the real gate (../sandbox/checks.ts) with every wrong
//   length, role, rate and number, up and down. What only a browser has in its messages is tried there
//   (apps/web/tests/runtime/gate.mjs), and what a line to the host's child can say there
//   (../sandbox/hostside).
// - SEVERAL COPIES of one program over a made network: a host half and visitors with clocks of their own,
//   links that delay, lose and bunch up, and between them the judge, the list and the clocks of
//   ../extras as the two real ends use them. It holds the one rule an author is told: move it
//   where `mine` is true, with the same code in every copy. A ball that two people kick, a driver who
//   goes, a host half that starts anew, somebody who comes late, and many games of random moves, after each
//   of which every copy must say the same of every thing and have the same history.
//
// The network, its delays and its losses are numbers in this file. Nothing here says what a real one does.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { Quaternion, Vector3 } from 'three';

const wire = await import('../sandbox/wire.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { Judge } = await import('../extras/host/HostProgramJudge.ts');
const { Past, Reader } = await import('../extras/host/HostProgramPast.ts');
const { SEEN_EVERY_BYTES } = await import('../extras/program/ProgramFrames.ts');
const { Sender, Words } = await import('../extras/program/ProgramSection.ts');
const { Timeline } = await import('../extras/avatar/PoseInterpolation.ts');

// A classic script that leaves one name behind, as in a sandbox's worker.
(0, eval)(readFileSync(new URL('../sandbox/inside/things.js', import.meta.url), 'utf8'));
const makeThings = globalThis.__mv_things;
delete globalThis.__mv_things;

const SIZE = [20, 10, 30];
const TAKE = 0, GIVE = 1, REST = 2;

/** Numbers from 0 to 1 that are the same in every run. */
function chance(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * One copy of a program. `program(mv, isHost)` is what its files do at the top level: it declares, and gives
 * back what the test wants to reach, with a `frame(delta)` if it has one. `now` is this copy's clock.
 */
function copy(role, program, now, size = SIZE) {
  const sent = [], logs = [], fails = [], timers = [];
  const { mv, runtime } = makeThings({
    role, wire: wire.APP_TABLES, size, THREE: { Vector3, Quaternion }, now, changed() {},
    send: (message) => sent.push(message),
    log: (_level, line) => logs.push(line),
    fail: (error) => fails.push(error),
    later: (fn) => timers.push(fn),
  });
  const made = program(mv, role === 'host');
  runtime.close();
  runtime.start();
  const declared = sent.shift();
  return {
    runtime, made, sent, logs, fails, timers, declared,
    /** One tick, in the order the sandbox's worker and the child process have it. Gives the body of the answer. */
    tick(near, delta = 1 / 60) {
      runtime.near(near);
      runtime.before();
      made.frame?.(delta);
      runtime.settle();
      return runtime.after();
    },
    /** What was sent since the last time, of one kind. */
    took(kind) {
      const found = sent.filter((message) => message.t === kind);
      for (const message of found) sent.splice(sent.indexOf(message), 1);
      return found;
    },
  };
}

/** A spot as another copy writes one: the bytes of the wire's `Spot`, for a box of SIZE. */
function spot(p, state = [], v = [0, 0, 0], yaw = 0) {
  return new Uint8Array([...place(p, yaw), ...state, ...new Uint8Array(new Float32Array(v).buffer)]);
}

function place([x, y, z], yaw = 0) {
  const bytes = new Uint8Array(wire.PLACE_BYTES), view = new DataView(bytes.buffer);
  [x + SIZE[0] / 2, y, z + SIZE[2] / 2].forEach((value, n) => view.setUint16(2 * n, Math.round((value / SIZE[n]) * 65535), true));
  const part = (value) => Math.round((value * Math.SQRT1_2 + 0.5) * 1023);
  // Turned by less than a quarter each way, so w is the largest part and x, y and z follow in their order.
  view.setUint32(6, 3 + part(0) * 4 + part(Math.sin(yaw / 2)) * 4 * 1024 + part(0) * 4 * 1024 * 1024, true);
  return bytes;
}

/** A visitor's copy of one thing, its visitor inside, that was welcomed as number 5 and told that the host half has it, at [1, 2, 3]. */
function welcomed(program = ({ thing }) => ({ ball: thing('ball', { position: [0, 1, 0] }) })) {
  const clock = { now: 1000 };
  const one = copy('visitor', program, () => clock.now);
  one.clock = clock;
  one.word = (word) => one.runtime.down({ t: 'things', shape: one.declared.shape, list: [{ index: 0, refused: false, owner: 0, turn: 0, time: 0, spot: spot([1, 2, 3]), ...word }] });
  one.run = (ms, near, step = 16) => { let body; for (let gone = 0; gone < ms; gone += step) { clock.now += step; body = one.tick(near, step / 1000); } return body; };
  one.runtime.enter();
  one.tick();
  one.runtime.down({ t: 'welcome', me: 5, epoch: 1, state: '{}' });
  one.word();
  return one;
}

const near3 = (vector, [x, y, z], by, what) => assert.ok(apart(vector, { x, y, z }) <= by, `${what ?? 'it'} is at ${vector.toArray().map((n) => n.toFixed(4))}, not at ${[x, y, z]}`);

// ------------------------------------------------------------------------------------------
// One copy
// ------------------------------------------------------------------------------------------

test('what may be declared, and when', () => {
  const fine = copy('visitor', ({ thing, person, history }) => {
    assert.deepEqual({ ...person({ sits: false, pose: 2 }) }, { sits: false, pose: 2 });
    const car = thing('car', { position: [1, 2, 3], yaw: Math.PI / 2, state: { steer: 0.5, on: true } });
    assert.deepEqual([car.name, car.mine, car.owner, { ...car.state }], ['car', true, 0, { steer: 0.5, on: true }]);
    near3(car.position, [1, 2, 3], 0);
    assert.ok(car.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)) < 1e-6);
    assert.ok(Object.isFrozen(car) && Object.isSealed(car.state), 'a thing can be given members of its own');
    thing('plain');
    near3(thing('far', { position: [100, -5, 0] }).position, [10, 0, 0], 0, 'a thing declared outside the box');
    return { again: history({ add() {}, clear() {} }), thing, person, history };
  }, () => 0);
  assert.deepEqual(fine.declared, { t: 'declare', shape: fine.declared.shape, person: 5, things: [5, 0, 0] });
  // After the files are loaded nothing more is declared: the copies would differ.
  for (const late of [() => fine.made.thing('late'), () => fine.made.person({}), () => fine.made.history({ add() {}, clear() {} })]) assert.throws(late, /top level/);

  const refused = (does, pattern) => copy('visitor', (mv) => { assert.throws(() => does(mv), pattern); return {}; }, () => 0);
  refused(({ thing }) => thing(''), /a name of 1 to 64/);
  refused(({ thing }) => { thing('a'); thing('a'); }, /of that name already/);
  refused(({ thing }) => { for (let n = 0; n <= wire.MAX_THINGS; n += 1) thing(`t${n}`); }, new RegExp(`at most ${wire.MAX_THINGS} things`));
  refused(({ thing }) => thing('a', { state: { text: 'hello' } }), /'text' must start as a number/);
  refused(({ thing }) => thing('a', { state: { n: NaN } }), /'n' must start as a number/);
  refused(({ thing }) => thing('a', { state: { n: 1e300 } }), /'n' must start as a number/);
  refused(({ thing }) => thing('a', { state: { ...Object.fromEntries(Array.from({ length: 16 }, (_, n) => [`n${n}`, 0])), e: true } }), /65 bytes, over the 64/);
  refused(({ thing }) => thing('a', { position: [0, 1] }), /position is \[x, y, z\]/);
  refused(({ thing }) => thing('a', { yaw: 'left' }), /yaw is a number/);
  refused(({ person }) => { person({ a: 0 }); person({ a: 0 }); }, /once in a program/);
  refused(({ person }) => person(Object.fromEntries(Array.from({ length: 17 }, (_, n) => [`n${n}`, 0]))), /68 bytes, over the 64/);
  refused(({ history }) => history({ add() {} }), /two functions/);
  refused(({ history }) => { history({ add() {}, clear() {} }); history({ add() {}, clear() {} }); }, /once in a program/);

  // Whatever makes two copies differ makes the number differ that the two ends compare, and a start value does not.
  const shape = (program) => copy('visitor', (mv) => { program(mv); return {}; }, () => 0).declared?.shape;
  assert.equal(shape(() => {}), undefined, 'a program that shares nothing says something');
  const shapes = [
    ({ thing }) => thing('a'), ({ thing }) => thing('b'), ({ thing }) => { thing('a'); thing('b'); }, ({ thing }) => { thing('b'); thing('a'); },
    ({ thing }) => thing('a', { state: { n: 1 } }), ({ thing }) => thing('a', { state: { n: true } }), ({ thing }) => thing('a', { state: { m: 1 } }),
    ({ person }) => person({ n: 1 }), ({ history }) => history({ add() {}, clear() {} }),
  ].map(shape);
  assert.equal(new Set(shapes).size, shapes.length);
  assert.equal(shape(({ thing }) => thing('a', { position: [1, 1, 1], state: { n: 7 } })), shapes[4]);
});

test('a copy that nobody welcomed has everything and says nothing', () => {
  const clock = { now: 0 };
  const added = [];
  const one = copy('visitor', ({ thing, history }) => {
    const ball = thing('ball'), holes = history({ add: (entry, late) => added.push([entry, late]), clear: () => added.push('clear') });
    return { ball, holes, frame: (delta) => { if (ball.mine) ball.position.x += delta; } };
  }, () => clock.now);
  for (let n = 0; n < 120; n += 1) { clock.now += 16; assert.equal(one.tick(), null); }
  assert.ok(Math.abs(one.made.ball.position.x - 2) < 1e-9);
  one.made.ball.take();
  one.made.ball.give();
  assert.ok(one.made.ball.mine, 'it gave the thing to nobody');
  assert.equal(one.made.holes.add({ at: [1, 2] }), true);
  one.made.holes.clear();
  one.made.holes.add(7);
  assert.deepEqual(added, [[{ at: [1, 2] }, false], 'clear', [7, false]]);
  assert.deepEqual(one.sent, []);

  // Welcomed: everything is as the host says, and what was made of the history alone is gone.
  one.runtime.down({ t: 'welcome', me: 5, epoch: 1, state: '{}' });
  assert.ok(one.made.ball.mine, 'before the host has said whose the things are');
  one.runtime.down({ t: 'things', shape: one.declared.shape, list: [{ index: 0, refused: false, owner: 0, turn: 3, time: 0, spot: spot([1, 2, 3]) }] });
  assert.deepEqual([one.made.ball.mine, one.made.ball.owner, added.at(-1)], [false, 0, 'clear']);
  near3(one.made.ball.position, [1, 2, 3], 0.001);
  assert.throws(() => one.made.holes.add(8), /is the host half's to call/);

  // Without a host again it goes on from where everything is, with what was written of the history.
  one.runtime.down({ t: 'past', round: 0, from: 0, late: true, list: ['"shot"'] });
  one.runtime.down({ t: 'offline' });
  assert.ok(one.made.ball.mine);
  near3(one.made.ball.position, [1, 2, 3], 0.001);
  assert.deepEqual(added.at(-1), ['shot', true]);
  assert.deepEqual([one.fails, one.logs], [[], []]);
});

test('take: mine at once, with the kick in what the host is told, and the host\'s yes changes nothing', () => {
  const one = welcomed();
  const { ball } = one.made;
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);
  ball.take();
  ball.velocity.set(3, 2, 0);
  assert.deepEqual([ball.mine, ball.owner], [true, 5]);
  assert.equal(one.took('claim').length, 0, 'it was claimed before the frame was over');
  ball.position.set(1.5, 2, 3);
  const body = one.tick();
  const [claim] = one.took('claim');
  assert.deepEqual([claim.what, claim.index, claim.turn], [TAKE, 0, 0]);
  assert.deepEqual([...claim.spot], [...spot([1.5, 2, 3], [], [3, 2, 0])]);
  assert.deepEqual([...body], [0, ...place([1.5, 2, 3])]);

  ball.position.set(2, 2, 3);
  one.word({ owner: 5, turn: 1, time: 1000, spot: claim.spot });
  one.run(48);
  assert.ok(ball.mine);
  near3(ball.position, [2, 2, 3], 0, 'what was mine all along');
  assert.deepEqual(ball.velocity.toArray(), [3, 2, 0]);
  // A word that was said before my claim was heard, and one of an old turn, are not news.
  one.word({ owner: 0, turn: 0, time: 900 });
  assert.ok(ball.mine);

  // It lies still: told of for a quarter of a second, then said once for good, and then nothing more.
  one.run(200);
  assert.notEqual(one.tick(), null);
  one.run(100);
  assert.equal(one.tick(), null, 'a thing at rest is in the packets');
  const rest = one.took('claim');
  assert.deepEqual(rest.map(({ what, turn }) => [what, turn]), [[REST, 1]]);
  // And what makes it move again is told of again.
  ball.state;
  ball.position.y = 3;
  assert.equal(one.tick().length, 1 + wire.PLACE_BYTES);
});

test('take: somebody was first, so it glides over to where they have it', () => {
  const one = welcomed();
  const { ball } = one.made;
  ball.take();
  ball.position.x = 3;
  one.tick();
  one.word({ refused: true, owner: 9, turn: 1, time: 500, spot: spot([1, 2, 3]) });
  assert.deepEqual([ball.mine, ball.owner], [false, 9]);
  let before = ball.position.clone(), most = 0;
  for (let n = 0; n < 30; n += 1) { one.run(16); most = Math.max(most, apart(before, ball.position)); before = ball.position.clone(); }
  near3(ball.position, [1, 2, 3], 0.001);
  assert.ok(most < 0.35 && most > 0.1, `the longest step of 2 m over 200 ms was ${most.toFixed(2)} m`);

  // The word of who was first comes before the no. A second try after it is not undone by the answer to the first.
  ball.take();
  one.tick();
  one.word({ owner: 7, turn: 2, time: 600, spot: spot([2, 2, 3]) });
  assert.deepEqual([ball.mine, ball.owner], [false, 7]);
  ball.take();
  one.tick();
  assert.deepEqual(one.took('claim').map(({ what, turn }) => [what, turn]), [[TAKE, 0], [TAKE, 1], [TAKE, 2]]);
  one.word({ refused: true, owner: 7, turn: 2, time: 600, spot: spot([2, 2, 3]) });
  assert.ok(ball.mine, 'the answer to the first try undid the second');
  one.word({ owner: 5, turn: 3, time: 1100, spot: spot([2, 2, 3]) });
  assert.ok(ball.mine);
  // And that one is really mine: the next no is about a try of its own.
  one.word({ owner: 8, turn: 4, time: 1200, spot: spot([2, 2, 3]) });
  ball.take();
  one.tick();
  one.word({ refused: true, owner: 8, turn: 4, time: 1200, spot: spot([2, 2, 3]) });
  assert.deepEqual([ball.mine, ball.owner], [false, 8]);
});

test('give, and taking again before the host has answered', () => {
  const one = welcomed();
  const { ball } = one.made;
  ball.take();
  ball.velocity.set(0, 4, 0);
  ball.give();
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);
  one.tick();
  assert.deepEqual(one.took('claim').map(({ what, turn, spot: at }) => [what, turn, [...at]]), [[TAKE, 0, [...spot([1, 2, 3], [], [0, 4, 0])]], [GIVE, 0, [...spot([1, 2, 3], [], [0, 4, 0])]]]);
  // Given and taken in one frame: it was never gone.
  ball.take(); ball.give(); ball.take();
  one.tick();
  assert.deepEqual(one.took('claim').map(({ what }) => what), [TAKE]);
  assert.ok(ball.mine);
  // The host's three answers, the first two of which are old by now.
  one.word({ owner: 5, turn: 1, time: 1010 });
  one.word({ owner: 0, turn: 2, time: 1020 });
  assert.ok(ball.mine, 'an answer to what was done before undid what was done since');
  one.word({ owner: 5, turn: 3, time: 1030 });
  assert.ok(ball.mine);
  ball.give();
  one.tick();
  assert.deepEqual(one.took('claim').map(({ what, turn }) => [what, turn]), [[GIVE, 3]]);
  one.word({ owner: 0, turn: 4, time: 1040 });
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);

  // Nobody answers: after two seconds it is as the host last said.
  ball.take();
  one.run(1900);
  assert.ok(ball.mine);
  one.run(200);
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);
});

test('no more things at a time than one may have, no more claims than the gate takes, and nothing written to what is not mine', () => {
  const most = wire.MAX_VISITOR_THINGS, last = most + 1;
  const one = welcomed(({ thing }) => ({ all: Array.from({ length: most + 2 }, (_, n) => thing(`t${n}`, { state: { n } })) }));
  const { all } = one.made;
  for (const each of all) each.take();
  assert.equal(all.filter((each) => each.mine).length, most);
  assert.equal(one.logs.filter((line) => new RegExp(`at most ${most} things at a time`).test(line)).length, 2);
  // All of them move, and more than one packet holds: as many go as fit, and the rest take turns.
  const entry = 1 + wire.PLACE_BYTES + 4;
  assert.equal(one.tick().length, Math.floor(wire.MAX_VISITOR_BODY_BYTES / entry) * entry);

  all[last].position.x = 4;
  all[last].state.n = 99;
  one.run(48);
  near3(all[last].position, [0, 0, 0], 0.001);
  assert.equal(all[last].state.n, last);
  all[last].position.x = 4;
  one.run(48);
  assert.equal(one.logs.filter((line) => new RegExp(`'t${last}'.*is undone`).test(line)).length, 1);
  assert.throws(() => { 'use strict'; all[last].state.other = 1; }, TypeError);

  // Two hundred takes and gives in two seconds: 20 at once and then 10 a second, in the order they were made.
  one.took('claim');
  one.clock.now += 2000;
  for (let n = 0; n < 100; n += 1) { all[0].give(); one.run(16); all[0].take(); one.run(16); }
  const claims = one.took('claim').length;
  assert.ok(claims >= wire.CLAIMS.visitor.saved && claims <= wire.CLAIMS.visitor.saved + 3.3 * wire.CLAIMS.visitor.aSecond, `${claims} claims went up in 3.2 s`);
});

test('when more moves than one packet holds, the things take turns: each goes in some packets, none waits long', () => {
  const clock = { now: 0 };
  const count = 64, entry = 1 + wire.PLACE_BYTES + 16;
  const half = copy('host', ({ thing }) => ({ all: Array.from({ length: count }, (_, n) => thing(`t${n}`, { state: { a: 0, b: 0, c: 0, d: 0 } })) }), () => clock.now);
  const packets = [];
  let body = null, next = 40;
  for (let frame = 0; frame < 120; frame += 1) {
    clock.now += 1000 / 60;
    half.made.all.forEach((one, n) => { one.position.x = Math.sin(clock.now / 300 + n); });
    body = half.tick() ?? body;
    // A packet goes every 125 ms, at moments of its own, with the body the copy gave last.
    if (clock.now >= next) { next += 125; packets.push(body); }
  }
  const told = Array.from({ length: count }, () => []);
  packets.forEach((one, at) => {
    assert.ok(one.length <= wire.MAX_HOST_BODY_BYTES && one.length % entry === 0, `a body of ${one.length} bytes`);
    for (let n = 0; n < one.length; n += entry) told[one[n]].push(at);
  });
  assert.equal(packets[3].length, Math.floor(wire.MAX_HOST_BODY_BYTES / entry) * entry, 'a packet is full');
  for (const [index, ats] of told.entries()) {
    assert.ok(ats.length >= packets.length / 4, `t${index} went in ${ats.length} of ${packets.length} packets`);
    assert.ok(ats.every((at, n) => n === 0 || at - ats[n - 1] <= 3), `t${index} waited more than three packets: ${ats}`);
  }
});

test('a thing told of further apart than two packets, as when it takes turns, runs on as long before it stands', () => {
  const one = welcomed(({ thing }) => ({ ball: thing('ball') }));
  const { ball } = one.made;
  const body = (x) => new Uint8Array([0, ...place([x, 1, 0])]);
  const hear = (moment, ...got) => { one.clock.now += 16; one.tick([{ from: 9, moment, got: got.map(([time, bytes]) => ({ time, body: bytes })) }]); };
  one.word({ owner: 9, turn: 1, time: 700, spot: spot([0, 1, 0]) });
  one.run(300);
  // 2 m in 250 ms: 8 m/s. Told of a packet apart, it would stand after a tenth of a second.
  hear(1000, [1000, body(0)], [1250, body(2)]);
  hear(1250 + 200);
  near3(ball.position, [3.6, 1, 0], 0.001);
  hear(1250 + 600);
  near3(ball.position, [2 + 8 * 0.225, 1, 0], 0.001);
  assert.equal(ball.velocity.length(), 0);
});

test('claims go up in the order the program made them: who has six gives one and takes another in one frame, whichever was declared first', () => {
  for (const [given, taken] of [[0, 6], [6, 0]]) {
    const one = welcomed(({ thing }) => ({ all: Array.from({ length: 7 }, (_, n) => thing(`t${n}`)) }));
    const { all } = one.made;
    const judge = new Judge(Array(7).fill(0), 0);
    const verdicts = () => one.took('claim').map((claim) => judge.claim(5, { ...claim, time: 0 }, true, 0));
    for (const each of all) if (each !== all[taken]) each.take();
    one.tick();
    assert.deepEqual(verdicts(), Array(6).fill('changed'));
    all[given].give();
    all[taken].take();
    one.tick();
    assert.deepEqual(verdicts(), ['changed', 'changed'], `t${given} given and t${taken} taken`);
    assert.deepEqual([judge.entry(given).owner, judge.entry(taken).owner], [0, 5]);
  }
});

test('a copy that says two places of a moment apart tells nobody a speed that no thing may have', () => {
  const one = welcomed();
  const { ball } = one.made;
  one.word({ owner: 9, turn: 1, time: 500 });
  const body = (x) => new Uint8Array([0, ...place([x, 1, 0])]);
  one.tick([{ from: 9, moment: 1000 + 2e-12, got: [{ time: 1000, body: body(2) }, { time: 1000 + 1e-12, body: body(2) }, { time: 1000.000001, body: body(-2) }] }]);
  assert.ok(ball.velocity.x < 0 && Math.abs(ball.velocity.x) <= wire.MAX_THING_SPEED, `between them it goes ${ball.velocity.x} m/s`);
  one.tick([{ from: 9, moment: 1001, got: [] }]);
  assert.ok(ball.velocity.x < 0 && Math.abs(ball.velocity.x) <= wire.MAX_THING_SPEED, `after them it goes ${ball.velocity.x} m/s`);
  ball.take();
  assert.ok(ball.velocity.length() <= wire.MAX_THING_SPEED);
});

test('what fades when a thing changes hands is in the box all the while', () => {
  const one = welcomed();
  const { ball } = one.made;
  // Drawn at one wall, and with its next owner it comes from the middle of the box to the same wall.
  one.word({ turn: 1, time: 10, owner: 9, spot: spot([-9.9, 1, 0]) });
  one.run(300);
  one.word({ turn: 2, time: 20, owner: 4, spot: spot([-7, 1, 0]) });
  const at = (x) => new Uint8Array([0, ...place([x, 1, 0])]);
  let least = 0;
  for (let n = 0; n < 12; n += 1) {
    one.run(16, [{ from: 4, moment: 1000 + 20 * n, got: [{ time: 1000 + 20 * n, body: at(-7 - 0.3 * n) }] }]);
    least = Math.min(least, ball.position.x);
  }
  assert.ok(least < -9.8 && least >= -10, `it was drawn at ${least}, and the wall is at -10`);
});

test('a thing given back as its visitor leaves: too late, and the log says so', () => {
  const one = welcomed();
  const { ball } = one.made;
  ball.take();
  one.tick();
  one.word({ owner: 5, turn: 1, time: 1000, spot: one.took('claim')[0].spot });
  // The program's `leave` is called first.
  ball.give();
  one.runtime.leave();
  assert.deepEqual(one.took('claim'), []);
  assert.deepEqual([one.logs.length, /thing\('ball'\) was given back as its visitor left, which is too late/.test(one.logs[0])], [1, true]);
  // Who only walks out is told nothing.
  const other = welcomed();
  other.made.ball.take();
  other.tick();
  other.runtime.leave();
  assert.deepEqual(other.logs, []);
});

test('a thing of somebody else is drawn between what their copy said, at the moment their avatar is', () => {
  const one = welcomed(({ thing }) => ({ ball: thing('ball', { state: { on: false } }) }));
  const { ball } = one.made;
  const body = (x, on = 0) => new Uint8Array([0, ...place([x, 1, 0]), on]);
  const hear = (moment, ...got) => { one.clock.now += 16; one.tick([{ from: 9, moment, got: got.map(([time, bytes]) => ({ time, body: bytes })) }]); };
  // They took it, and a moment later it had come to rest.
  one.word({ owner: 9, turn: 1, time: 700, spot: spot([0, 1, 0], [0]) });
  one.word({ owner: 9, turn: 1, time: 1000, spot: spot([0, 1, 0], [0]) });
  one.run(300);

  // At rest at 1000, it was first told to move at 1500: it begins one packet before that and not at once.
  hear(1200, [1500, body(1)], [1625, body(2, 1)]);
  near3(ball.position, [0, 1, 0], 0.001);
  hear(1375 + 62.5);
  near3(ball.position, [0.5, 1, 0], 0.001);
  assert.ok(Math.abs(ball.velocity.x - 8) < 0.05, `1 m in 125 ms is drawn at ${ball.velocity.x} m/s`);
  hear(1562.5);
  near3(ball.position, [1.5, 1, 0], 0.001);
  assert.equal(ball.state.on, false, 'its state is the next one\'s');
  hear(1630);
  assert.equal(ball.state.on, true);

  // Nothing newer: it runs on for a tenth of a second and then stands.
  hear(1625 + 50);
  near3(ball.position, [2.4, 1, 0], 0.001);
  hear(1625 + 500);
  near3(ball.position, [2.8, 1, 0], 0.001);
  assert.equal(ball.velocity.length(), 0);

  // A jump is not drawn between, and a word of rest ends the running on.
  hear(2400, [2375, body(2, 1)], [2500, body(-9)]);
  near3(ball.position, [2, 1, 0], 0.001);
  hear(2500);
  near3(ball.position, [-9, 1, 0], 0.001);
  one.word({ owner: 9, turn: 1, time: 2600, spot: spot([-8, 1, 0], [1]) });
  hear(2700);
  near3(ball.position, [-8, 1, 0], 0.001);

  // Of somebody who does not have it nothing is believed, until the host says that they do: then what they said since counts.
  one.tick([{ from: 4, moment: 5000, got: [{ time: 5100, body: body(5) }, { time: 5200, body: body(6) }] }]);
  near3(ball.position, [-8, 1, 0], 0.001);
  one.word({ owner: 4, turn: 2, time: 5050, spot: spot([4, 1, 0], [1]) });
  one.clock.now += 300;
  one.tick([{ from: 4, moment: 5200, got: [] }]);
  near3(ball.position, [6, 1, 0], 0.001);
  assert.deepEqual(one.logs, []);
});

test('whoever is gone leaves a thing where it was last seen, and whoever steps out has nothing', () => {
  const one = welcomed();
  const { ball } = one.made;
  one.word({ owner: 9, turn: 1, time: 1000 });
  one.tick([{ from: 9, moment: 1500, got: [{ time: 1500, body: new Uint8Array([0, ...place([6, 1, 0])]) }] }]);
  one.word({ owner: 0, turn: 2, time: 1600, spot: new Uint8Array(0) });
  one.run(300);
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);
  near3(ball.position, [6, 1, 0], 0.001);

  ball.take();
  ball.position.x = 7;
  one.tick();
  one.word({ owner: 5, turn: 3, time: 1700, spot: one.took('claim')[0].spot });
  one.runtime.leave();
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);
  ball.take();
  assert.equal(ball.mine, false, 'somebody outside took a thing');
  // They came back before the host saw that they were gone: it still has them for the owner, and is given the thing.
  one.runtime.enter();
  one.run(32);
  assert.deepEqual(one.took('claim').map(({ what, turn }) => [what, turn]), [[GIVE, 3]]);
  one.word({ owner: 0, turn: 4, time: 1800, spot: new Uint8Array(0) });
  assert.deepEqual([ball.mine, ball.owner], [false, 0]);
});

test('whoever takes a thing of somebody else and steps out before the answer sees it with them again', () => {
  const one = welcomed();
  const { ball } = one.made;
  one.word({ owner: 9, turn: 1, time: 1000 });
  ball.take();
  assert.deepEqual([ball.mine, ball.owner], [true, 5]);
  // The host never hears of it, or says no: it has nothing new to say of the ball.
  one.runtime.leave();
  assert.deepEqual([ball.mine, ball.owner], [false, 9]);
  one.runtime.enter();
  one.tick([{ from: 9, moment: 1500, got: [{ time: 1500, body: new Uint8Array([0, ...place([6, 1, 0])]) }] }]);
  near3(ball.position, [6, 1, 0], 0.001);
});

test('another shape than the host half\'s: the log says what to do, and the copy plays alone', () => {
  const one = welcomed();
  one.runtime.down({ t: 'welcome', me: 6, epoch: 2, state: '{}' });
  one.runtime.down({ t: 'things', shape: one.declared.shape + 1, list: [] });
  assert.equal(one.logs.length, 1);
  assert.match(one.logs[0], /declared other shared things.*never under `if \(world\.isHost\)`/);
  assert.ok(one.made.ball.mine);
  one.made.ball.position.x = 5;
  assert.equal(one.run(100), null);
  assert.equal(one.sent.length, 0);
});

test('what is no place, no turn and no number is held to one', () => {
  const one = welcomed(({ thing, person }) => ({ me: person({ a: 1, on: true }), ball: thing('ball', { state: { n: 3 } }) }));
  const { ball, me } = one.made;
  ball.take();
  ball.position.set(NaN, 400, -400);
  ball.quaternion.set(0, 0, 0, 0);
  ball.velocity.set(NaN, 1e9, -1e9);
  ball.state.n = 'text';
  me.a = Infinity;
  me.on = 0;
  const body = one.tick();
  near3(ball.position, [0, 10, -15], 0.001);
  assert.ok(Math.abs(ball.quaternion.length() - 1) < 1e-9);
  const view = new DataView(body.buffer);
  assert.deepEqual([view.getFloat32(0, true), body[4], body[5], view.getFloat32(6 + wire.PLACE_BYTES, true)], [1, 0, 0, 3]);
  const [{ spot: at }] = one.took('claim');
  assert.deepEqual([...new Float32Array(at.slice(-12).buffer)], [0, 100, -100]);
});

test('a place keeps a millimetre and a tenth of a degree, whichever way it is turned', () => {
  const random = chance(3);
  const from = { now: 1000 };
  const host = copy('host', ({ thing }) => ({ ball: thing('ball') }), () => from.now);
  const one = welcomed(({ thing }) => ({ ball: thing('ball') }));
  let metres = 0, angle = 0;
  for (let n = 0; n < 2000; n += 1) {
    const { position, quaternion } = host.made.ball;
    position.set((random() - 0.5) * SIZE[0], random() * SIZE[1], (random() - 0.5) * SIZE[2]);
    quaternion.set(random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5).normalize();
    from.now += 50;
    one.clock.now += 50;
    const body = host.tick();
    one.tick([{ from: 0, moment: from.now, got: [{ time: from.now, body }] }]);
    metres = Math.max(metres, apart(position, one.made.ball.position));
    angle = Math.max(angle, quaternion.angleTo(one.made.ball.quaternion));
  }
  assert.ok(metres < 0.001, `a place was ${(metres * 1000).toFixed(2)} mm off`);
  assert.ok(angle < 0.0045, `a turn was ${((angle * 180) / Math.PI).toFixed(3)} degrees off`);
});

test('the history comes in slices, in order, once each, and what a program throws stops nothing', () => {
  const clock = { now: 0 };
  const added = [];
  const one = welcomed(({ thing, history }) => {
    history({ add(entry, late) { added.push([entry, late]); clock.now += 2; if (entry === 5) throw new Error('five'); }, clear: () => added.push('clear') });
    return { ball: thing('ball') };
  });
  // The program's own work moves the clock: 2 ms for each entry.
  const before = clock.now;
  Object.defineProperty(one.clock, 'now', { get: () => clock.now, set: (value) => { clock.now = value; } });
  const list = Array.from({ length: 100 }, (_, n) => `${n}`);
  one.runtime.down({ t: 'past', round: 0, from: 0, late: true, list });
  assert.ok(added.length >= 14 && added.length <= 16, `${added.length} entries of 2 ms were handed over in one go`);
  assert.ok(clock.now - before <= 32);
  // What comes meanwhile waits behind them, and what was had already does not count twice.
  one.runtime.down({ t: 'past', round: 0, from: 90, late: false, list: Array.from({ length: 12 }, (_, n) => `${90 + n}`) });
  let slices = 0;
  while (one.timers.length > 0) { one.timers.shift()(); slices += 1; }
  assert.ok(slices >= 6 && slices <= 8, `${slices} slices`);
  assert.deepEqual(added, Array.from({ length: 102 }, (_, n) => [n, n < 100]));
  assert.deepEqual(one.fails.map((error) => error.message), ['five']);

  // A new round empties it. One that leaves something out is not taken, and neither is what is no JSON.
  one.runtime.down({ t: 'past', round: 1, from: 0, late: false, list: ['"a"', '{', '"b"'] });
  one.runtime.down({ t: 'past', round: 1, from: 5, late: false, list: ['"c"'] });
  assert.deepEqual(added.slice(102), ['clear', ['a', false], ['b', false]]);
  // Welcomed again in the same run and told it from the first entry: nothing is done twice. In another run it begins anew.
  for (const [epoch, expected] of [[1, []], [2, ['clear', ['a', false]]]]) {
    added.length = 0;
    one.runtime.down({ t: 'welcome', me: 5, epoch, state: '{}' });
    one.word();
    one.runtime.down({ t: 'past', round: epoch === 1 ? 1 : 0, from: 0, late: false, list: ['"a"'] });
    assert.deepEqual(added, expected, `epoch ${epoch}`);
  }
});

test('the host half sends the history at its pace, and says when it is full', () => {
  const clock = { now: 0 };
  const half = copy('host', ({ history }) => ({ holes: history({ add() {}, clear() {} }) }), () => clock.now);
  const { holes } = half.made;
  const entry = 'x'.repeat(253);
  let held = 0;
  while (holes.add(entry)) held += 1;
  assert.equal(held, wire.MAX_HISTORY_BYTES / 256);
  assert.throws(() => holes.add(`${entry}x`), /256 bytes as JSON, and at most 255/);
  assert.throws(() => holes.add('é'.repeat(127)), /256 bytes as JSON/);
  assert.throws(() => holes.add(undefined), /cannot be written as JSON/);
  const sent = [];
  for (let n = 0; n < (2 * wire.MAX_HISTORY_BYTES) / wire.MAX_PAST_BYTES + 20; n += 1) { clock.now += 25; half.tick(); sent.push(...half.took('past').map((one) => ({ ...one, at: clock.now }))); }
  assert.equal(sent.flatMap(({ list }) => list).length, held);
  assert.ok(sent.every(({ list }) => list.reduce((sum, json) => sum + json.length + 1, 0) <= wire.MAX_PAST_BYTES));
  assert.ok(sent.every(({ at }, n) => n === 0 || at - sent[n - 1].at >= wire.PAST_GAP_MS));
  // What was added and not sent yet goes with the rest when it is emptied.
  holes.clear(); holes.add(1); holes.clear(); holes.add(2);
  clock.now += 50;
  half.tick();
  assert.deepEqual(half.took('past'), [{ t: 'past', clear: true, list: ['2'] }]);
});

test('a hostile copy: a million bodies of random bytes, no throw, and no place outside the box', () => {
  const states = [{}, { n: 1 }, { on: true }, { a: 1, on: false, b: 2 }];
  const program = ({ thing, person }) => ({ me: person({ a: 1, on: true }), all: states.map((state, n) => thing(`t${n}`, { state })) });
  const one = welcomed(program);
  const { all } = one.made;
  one.runtime.down({ t: 'things', shape: one.declared.shape, list: states.map((_, index) => ({ index, refused: false, owner: 9, turn: 1, time: 0, spot: new Uint8Array(0) })) });
  const their = one.runtime.stateOf(9);
  const sizes = one.declared.things.map((bytes) => 1 + wire.PLACE_BYTES + bytes);
  const random = chance(11);
  let drawn = 0;
  for (let n = 0, time = 0; n < 1_000_000; n += 1) {
    // Half of them have the length of some things and their true numbers in them, so that the rest of the bytes are read.
    const some = random() < 0.5 ? [0, 1, 2, 3].filter(() => random() < 0.5) : null;
    const length = some ? one.declared.person + some.reduce((sum, index) => sum + sizes[index], 0) : Math.floor(random() * 80);
    const body = new Uint8Array(length);
    for (let at = 0; at < length; at += 1) body[at] = random() < 0.2 ? 255 * Math.round(random()) : random() * 256;
    if (some) { let at = one.declared.person; for (const index of some) { body[at] = index; at += sizes[index]; } }
    time += 125;
    one.runtime.near([{ from: 9, moment: time - 190, got: [{ time, body }] }]);
    if (n % 4 !== 0) continue;
    one.clock.now += 16;
    one.runtime.before();
    for (const { position: p, quaternion: q, velocity: v, state } of all) {
      if (!(Math.abs(p.x) <= SIZE[0] / 2 && p.y >= 0 && p.y <= SIZE[1] && Math.abs(p.z) <= SIZE[2] / 2)) assert.fail(`a place outside the box: ${p.toArray()}`);
      if (!(Math.abs(q.length() - 1) < 1e-6 && Number.isFinite(v.length()))) assert.fail(`no turn or no speed: ${q.toArray()} ${v.toArray()}`);
      for (const value of Object.values(state)) if (!(typeof value === 'boolean' || Number.isFinite(value))) assert.fail(`a state of ${value}`);
      if (p.x !== 0) drawn += 1;
    }
    if (!Number.isFinite(their.a) || typeof their.on !== 'boolean') assert.fail(`a person of ${their.a}, ${their.on}`);
  }
  assert.ok(drawn > 500_000, 'hardly anything of it was drawn, so nothing was tried');
  assert.deepEqual([one.fails, one.logs], [[], []]);
});

// ------------------------------------------------------------------------------------------
// The wall
// ------------------------------------------------------------------------------------------

const NO_TABLES = { OPS: {}, checkTable: () => 'there are none', tableTextures: () => [], place: () => ({ ok: false, code: 'none', message: 'none' }) };
const still = () => ({ slots: new Uint32Array(), m: new Float32Array(), inst: new Uint32Array(), im: new Float32Array(), vis: new Uint32Array(), uni: new Uint32Array(), uv: new Float32Array(), attrs: [] });

/** The real gate before one sandbox of `role`, whose visitor is inside: `up` is what the sandbox posts, `net` and `frame` what the engine says. */
function wall(role, now, size = SIZE) {
  const downs = [], batches = [], ended = [];
  const port = { onmessage: null, postMessage: (message) => downs.push(message), close() {} };
  const scope = { onmessage: null, postMessage: (message) => (message.t === 'batch' ? batches : ended).push(message) };
  runGate(scope, NO_TABLES, now);
  const tell = (data) => scope.onmessage({ data });
  let frames = 0;
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size, limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  tell({ t: 'enter', host: 'h' });
  downs.length = 0;
  return {
    downs, batches, ended,
    up: (data) => port.onmessage?.({ data, ports: [] }),
    net: (down) => tell({ t: 'net', host: 'h', down }),
    /** The page takes what was handed on, and ticks nobody. */
    flush: () => tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) }),
    frame(near) { frames += 1; tell({ t: 'frame', n: frames, entered: 'h', f: new Float32Array(wire.TICK.LENGTH), ...(near ? { near } : {}) }); return frames; },
    answer: (n, own) => port.onmessage?.({ data: { t: 'state', n, s: own === undefined ? still() : { ...still(), own } }, ports: [] }),
  };
}

/** A wall whose sandbox declared a person of 5 bytes and things of 0, 4 and 16, and, at a visitor, was welcomed. */
function declared(role, { welcome = true, ...over } = {}) {
  const clock = { now: 0 };
  const one = wall(role, () => clock.now);
  one.clock = clock;
  one.up({ t: 'declare', shape: 77, person: 5, things: [0, 4, 16], ...over });
  if (role === 'visitor' && welcome) one.net({ t: 'welcome', me: 5, epoch: 1, state: '{}' });
  one.downs.length = 0;
  /** What was handed on and reported since the last time. */
  one.seen = () => {
    one.flush();
    const batches = one.batches.splice(0);
    return { out: batches.flatMap((batch) => batch.out), owns: batches.filter((batch) => batch.tick !== 0).map((batch) => batch.own), reports: batches.flatMap((batch) => batch.reports.map((report) => `${report.kind}: ${report.message}`)), ended: one.ended.at(-1)?.why };
  };
  one.seen();
  return one;
}

/** A thing in a body: its number, a place of any bytes, its state of any bytes. */
const inBody = (index, state) => [index, ...Array.from({ length: wire.PLACE_BYTES + state }, (_, n) => (37 * n + index) & 255)];
const PERSON = [1, 2, 3, 4, 5];
const anySpot = (state, v = [1, -100, 100]) => new Uint8Array([...Array.from({ length: wire.PLACE_BYTES + state }, (_, n) => n), ...new Uint8Array(Float32Array.from(v).buffer)]);

test('the wall, up: a declaration that is not one ends the sandbox', () => {
  const cases = [
    ['shape', [0, -1, 1.5, 2 ** 32, '7', NaN, null]], ['person', [-1, 65, 0.5, '4', null, undefined]],
    ['things', [null, 'abc', { length: 1, 0: 4 }, new Uint8Array(2), [wire.MAX_THING_STATE_BYTES + 1], [-1], [0.5], ['4'], [null], new Array(wire.MAX_THINGS + 1).fill(0), new Array(3)]],
  ];
  for (const role of ['visitor', 'host']) {
    for (const [field, values] of cases) for (const value of values) assert.equal(declared(role, { [field]: value }).ended[0]?.why, 'protocol', `${role}: ${field} ${String(value)}`);
    assert.equal(declared(role, { more: 1 }).ended[0]?.why, 'protocol');
    const twice = declared(role);
    twice.up({ t: 'declare', shape: 77, person: 5, things: [] });
    assert.equal(twice.ended[0]?.why, 'protocol', 'a second one');
    const late = wall(role, () => 0);
    late.up({ t: 'built', ms: 1 });
    late.up({ t: 'declare', shape: 77, person: 5, things: [] });
    assert.equal(late.ended[0]?.why, 'protocol', 'one after built');
    const most = wall(role, () => 0);
    most.up({ t: 'declare', shape: 2 ** 32 - 1, person: 64, things: new Array(wire.MAX_THINGS).fill(wire.MAX_THING_STATE_BYTES) });
    assert.deepEqual([most.ended, most.batches[0].out], [[], [{ t: 'declare', shape: 2 ** 32 - 1, person: 64, things: new Array(wire.MAX_THINGS).fill(wire.MAX_THING_STATE_BYTES) }]]);
  }
});

test('the wall, up: a body is exactly a person and whole things that were declared, each once, or the sandbox is ended', () => {
  const answered = (role, own, over) => { const one = declared(role, over); one.answer(one.frame(), own); return one.seen(); };
  for (const role of ['visitor', 'host']) {
    const person = role === 'host' ? [] : PERSON;
    // Every honest length, and around each of them every wrong one.
    const all = [...person, ...inBody(2, 16), ...inBody(0, 0), ...inBody(1, 4)];
    const good = new Set([person.length, person.length + 27, person.length + 27 + 11, all.length]);
    good.delete(0);
    for (let length = 0; length <= all.length + 30; length += 1) {
      const own = Uint8Array.from([...all, ...new Array(30).fill(0)].slice(0, length));
      const { owns, ended, reports } = answered(role, own);
      if (good.has(length)) assert.deepEqual([owns, ended, reports], [[own], undefined, []], `${role}: ${length} bytes`);
      else assert.deepEqual([owns, ended], [[], 'protocol'], `${role}: ${length} bytes`);
    }
    const wrong = [
      ['a thing that was not declared', [...person, ...inBody(3, 0)]], ['a thing twice', [...person, ...inBody(1, 4), ...inBody(1, 4)]],
      ['a plain array', [...all], (bytes) => bytes], ['text', [], () => 'abc'], ['null', [], () => null], ['undefined, named', [], () => undefined],
      ['bytes of another kind', all, (bytes) => Int8Array.from(bytes)], ['a DataView', all, (bytes) => new DataView(Uint8Array.from(bytes).buffer)],
      ['shared memory', all, (bytes) => { const own = new Uint8Array(new SharedArrayBuffer(bytes.length)); own.set(bytes); return own; }],
      ['a buffer that can be resized', all, (bytes) => { const own = new Uint8Array(new ArrayBuffer(bytes.length, { maxByteLength: 400 })); own.set(bytes); return own; }],
    ];
    for (const [what, bytes, as = (list) => Uint8Array.from(list)] of wrong) {
      const one = declared(role);
      one.up({ t: 'state', n: one.frame(), s: { ...still(), own: as(bytes) } });
      assert.equal(one.seen().ended, 'protocol', `${role}: ${what}`);
    }
    // One that lies in a larger buffer is handed on without the rest of that buffer.
    const large = new Uint8Array(5000).fill(9);
    large.set(all, 100);
    const { owns } = answered(role, large.subarray(100, 100 + all.length));
    assert.deepEqual([[...owns[0]], owns[0].buffer.byteLength], [all, all.length]);
    // Nothing that is shared was declared, or no things.
    const bare = wall(role, () => 0);
    bare.answer(bare.frame(), Uint8Array.from(all));
    assert.equal(bare.ended[0]?.why, 'protocol');
    // A body is one packet's worth, whatever was declared, and a visitor's tells of no more things than one has.
    const many = { person: 64, things: new Array(wire.MAX_THINGS).fill(16) };
    const body = (count) => Uint8Array.from([...(role === 'host' ? [] : new Array(64).fill(1)), ...Array.from({ length: count }, (_, n) => inBody(n, 16)).flat()]);
    assert.equal(answered(role, body(6), many).owns[0].length, role === 'host' ? 162 : wire.MAX_VISITOR_BODY_BYTES);
    assert.equal(answered(role, body(7), many).ended, role === 'host' ? undefined : 'protocol');
    if (role === 'host') assert.equal(answered(role, body(32), many).owns[0].length, wire.MAX_HOST_BODY_BYTES);
    if (role === 'host') assert.equal(answered(role, body(33), many).ended, 'protocol');
    const small = { person: 0, things: new Array(wire.MAX_THINGS).fill(0) };
    const smalls = (count) => Uint8Array.from(Array.from({ length: count }, (_, n) => inBody(n, 0)).flat());
    assert.equal(answered(role, smalls(wire.MAX_VISITOR_THINGS), small).ended, undefined);
    assert.equal(answered(role, smalls(wire.MAX_VISITOR_THINGS + 1), small).ended, role === 'host' ? undefined : 'protocol');

    // It means something in the answer to a tick alone, and the newest counts. None says that nothing is said any more.
    const one = declared(role);
    const mine = Uint8Array.from(all);
    one.answer(0, mine);
    assert.deepEqual(one.seen().owns, []);
    one.answer(0, Uint8Array.of(1));
    assert.equal(one.seen().ended, 'protocol', 'a wrong one in a state that answers no tick');
    const next = declared(role);
    next.answer(next.frame(), mine);
    assert.deepEqual(next.seen().owns, [mine]);
    next.clock.now += 200;
    next.answer(next.frame());
    assert.deepEqual(next.seen().owns, [null]);
  }
});

test('the wall, up: where a program holds its visitor is a number, also if it was written to memory that is handed on', () => {
  for (const shares of ['uv', 'own']) {
    const one = declared('visitor', { person: wire.CTL.LENGTH * 4, things: [] });
    const told = [];
    for (let n = 1; n <= 3; n += 1) {
      one.clock.now += 300;
      const tick = one.frame();
      const memory = new ArrayBuffer(wire.CTL.LENGTH * 4);
      const ctl = new Float32Array(memory).fill(NaN);
      one.up({ t: 'state', n: tick, s: { ...still(), ctl, [shares]: shares === 'uv' ? new Float32Array(memory) : new Uint8Array(memory) } });
      one.flush();
      for (const batch of one.batches.splice(0)) {
        if (batch.ctl) told.push([...batch.ctl]);
        // What is handed on is gone from the gate.
        structuredClone(null, { transfer: [memory] });
      }
    }
    assert.deepEqual(one.ended, []);
    assert.equal(told.length, 3, shares);
    assert.ok(told.flat().every(Number.isFinite), `the page was told ${JSON.stringify(told)} with ${shares}`);
  }
});

test('the wall, up: a claim of the wrong shape, length, role or number ends the sandbox, and one too many is dropped', () => {
  const claim = (over = {}) => ({ t: 'claim', what: TAKE, index: 1, turn: 3, spot: anySpot(4), ...over });
  for (const role of ['visitor', 'host']) {
    const said = (message, over) => { const one = declared(role, over); one.up(message); return one.seen(); };
    const wrong = [
      ...[-1, 3, 0.5, '0', null, NaN].map((what) => ({ what })), ...[-1, 3, 31, 0.5, '1', null].map((index) => ({ index })),
      ...[-1, 2 ** 32, 0.5, '3', null].map((turn) => ({ turn })), ...[[], 'abc', null, Array.from(anySpot(4)), new DataView(new ArrayBuffer(26)), new Uint8Array(new SharedArrayBuffer(26))].map((bytes) => ({ spot: bytes })),
      ...[[NaN, 0, 0], [0, Infinity, 0], [0, 0, -Infinity], [100.001, 0, 0], [0, -100.001, 0], [0, 0, 1e30]].map((v) => ({ spot: anySpot(4, v) })), { more: 1 },
    ];
    for (const over of wrong) assert.equal(said(claim(over)).ended, 'protocol', `${role}: ${JSON.stringify(over)}`);
    for (const [index, state] of [0, 4, 16].entries()) {
      for (let length = 0; length <= 60; length += 1) {
        const bytes = new Uint8Array(length);
        assert.equal(said(claim({ index, spot: bytes })).ended, length === 22 + state ? undefined : 'protocol', `${role}: a spot of ${length} bytes where one has ${22 + state}`);
      }
    }
    for (const missing of ['what', 'index', 'turn', 'spot']) { const message = claim(); delete message[missing]; assert.equal(said(message).ended, 'protocol', `without ${missing}`); }
    const bare = wall(role, () => 0);
    bare.up(claim());
    assert.equal(bare.ended[0]?.why, 'protocol', 'from a program that declared nothing');
    // To give is a visitor's to do, and its own is the most it can say of turns.
    assert.equal(said(claim({ what: GIVE })).ended, role === 'host' ? 'protocol' : undefined);
    assert.deepEqual(said(claim({ what: REST, turn: 2 ** 32 - 1 })).out, [claim({ what: REST, turn: 2 ** 32 - 1 })]);

    // The pace: so many saved and so many a second, the rest dropped and said once.
    const { aSecond, saved } = wire.CLAIMS[role];
    const one = declared(role);
    one.clock.now = 10_000;
    for (let n = 0; n < saved + 5; n += 1) one.up(claim({ turn: n }));
    const first = one.seen();
    assert.deepEqual([first.out.map(({ turn }) => turn), first.reports.length], [Array.from({ length: saved }, (_, n) => n), 1]);
    assert.match(first.reports[0], /^limit: a claim was dropped: .* more than \d+ times a second/);
    one.clock.now += 1000;
    for (let n = 0; n < saved; n += 1) one.up(claim());
    assert.equal(one.seen().out.length, aSecond);
    one.clock.now += 999_000;
    for (let n = 0; n < 100; n += 1) one.up(claim());
    assert.equal(one.seen().out.length, saved, 'a long pause saves no more');
  }
  const alone = declared('visitor', { welcome: false });
  alone.up(claim());
  assert.deepEqual([alone.seen().out, alone.ended], [[], []]);
});

test('the wall, up: the history is the host half\'s to write, in entries of whole text, at its pace and up to its size', () => {
  const past = (list = ['1'], over = {}) => ({ t: 'past', clear: false, list, ...over });
  const said = (message, role = 'host') => { const one = declared(role); one.up(message); return one.seen(); };
  assert.equal(said(past(), 'visitor').ended, 'protocol');
  const entry = (bytes) => 'x'.repeat(bytes);
  const wrong = [past(null), past('1'), past({ length: 1, 0: '1' }), past([1]), past([null]), past([new String('1')]), past(['']), past([entry(256)]), past(['\u20ac'.repeat(86)]), past(['\ud83d']), past(['\ude00\ud83d']),
    past(['1'], { clear: 1 }), past(['1'], { clear: null }), past(['1'], { more: 1 }), { t: 'past', list: [] }, { t: 'past', clear: true }, past(new Array(3)),
    past([...new Array(16).fill(entry(255)), '1']), past(new Array(2049).fill('1')), past(new Array(1e6).fill('1'))];
  for (const [n, message] of wrong.entries()) assert.equal(said(message).ended, 'protocol', `the wrong past ${n}`);
  for (const fine of [past([]), past([entry(255), '\u20ac'.repeat(85), 'this is {{ no JSON'], { clear: true }), past(new Array(16).fill(entry(255))), past(new Array(2048).fill('1'))]) assert.deepEqual([said(fine).out, said(fine).ended], [[fine], undefined]);
  const bare = wall('host', () => 0);
  bare.up(past());
  assert.equal(bare.ended[0]?.why, 'protocol', 'from a program that declared nothing');

  const one = declared('host');
  const full = past(new Array(16).fill(entry(255)));
  one.clock.now = 10_000;
  for (let n = 0; n < 60; n += 1) one.up(past([`${n}`]));
  const burst = one.seen();
  assert.ok(burst.out.length >= 1 && burst.out.length <= 40 && burst.out.every(({ list }, n) => list[0] === `${n}`), `${burst.out.length} in one breath`);
  assert.match(burst.reports[0], /^limit: a past was dropped: the history grows faster/);
  one.clock.now += 5000;
  one.up(past([], { clear: true }));
  let bytes = 0;
  for (let n = 0; n <= wire.MAX_HISTORY_BYTES / wire.MAX_PAST_BYTES; n += 1) { one.clock.now += wire.PAST_GAP_MS; one.up(full); bytes += one.seen().out.at(-1)?.list.length * 256 || 0; }
  assert.equal(bytes, wire.MAX_HISTORY_BYTES, 'what one history holds');
  one.clock.now += 2000;
  one.up(past(['1'], { clear: true }));
  assert.deepEqual(one.seen().out, [past(['1'], { clear: true })]);
});

test('the wall, down: whose the things are, the history and what others say pass as the wire has them, or not at all', () => {
  const word = (over = {}) => ({ index: 1, refused: false, owner: 4, turn: 2, time: 12.5, spot: anySpot(4), ...over });
  const things = (list, over = {}) => ({ t: 'things', shape: 77, list, ...over });
  const past = (over = {}) => ({ t: 'past', round: 0, from: 0, late: false, list: ['1', '{}'], ...over });
  const told = (one) => one.downs.splice(0).filter((down) => down.t !== 'tick' && down.t !== 'report');
  const passes = (role, down, over) => { const one = declared(role, over); one.net(down); return told(one); };
  const badThings = [
    ...[-1, 2 ** 32, 1.5, '77', null].map((shape) => things([], { shape })), ...[null, 'ab', {}, [null], [5], new Array(wire.MAX_THINGS + 1).fill(0).map((_, index) => word({ index }))].map((list) => things(list)),
    ...[{ index: -1 }, { index: wire.MAX_THINGS }, { index: '1' }, { refused: 0 }, { owner: -1 }, { owner: 2 ** 24 }, { owner: 1.5 }, { turn: -1 }, { turn: 2 ** 32 }, { time: NaN }, { time: Infinity }, { time: '1' },
      { spot: null }, { spot: [] }, { spot: 'abc' }, { spot: new Uint8Array(21) }, { spot: new Uint8Array(wire.MAX_SPOT_BYTES + 1) }, { spot: new Float32Array(8) }, { spot: new Uint8Array(new SharedArrayBuffer(26)) }].map((over) => things([word(over)])),
    things([word(), word()]),
  ];
  const goodThings = [things([]), things([], { shape: 0 }), things([word(), word({ index: 0, refused: true, owner: 0, turn: 2 ** 32 - 1, time: -5, spot: new Uint8Array(0) }), word({ index: wire.MAX_THINGS - 1, spot: new Uint8Array(wire.MAX_SPOT_BYTES) })])];
  for (const role of ['visitor', 'host']) {
    for (const down of goodThings) assert.deepEqual(passes(role, down), [down], role);
    for (const [n, down] of badThings.entries()) assert.deepEqual(passes(role, down), [], `${role}: the wrong things ${n}`);
  }
  assert.deepEqual(passes('visitor', things([]), { welcome: false }), []);
  // What else the engine or a far host wrote into it does not come along.
  assert.deepEqual(passes('visitor', { ...things([{ ...word(), more: 1 }]), key: 'secret' }), [things([word()])]);

  const badPasts = [...[-1, 2 ** 32, 0.5, '0', null].flatMap((value) => [past({ round: value }), past({ from: value })]), past({ late: 1 }), past({ list: null }), past({ list: [''] }), past({ list: [5] }), past({ list: ['x'.repeat(256)] }), past({ list: ['\ud83d'] }),
    past({ list: new Array(17).fill('x'.repeat(255)) })];
  for (const [n, down] of badPasts.entries()) assert.deepEqual(passes('visitor', down), [], `the wrong past ${n}`);
  for (const down of [past(), past({ list: [] }), past({ late: true, from: 5, round: 2, list: new Array(16).fill('x'.repeat(255)) })]) assert.deepEqual(passes('visitor', down), [down]);
  assert.deepEqual(passes('visitor', past(), { welcome: false }), []);
  assert.deepEqual(passes('host', past()), []);

  // What others said, in a tick. Who and when are the engine's, the bodies a stranger's.
  for (const role of ['visitor', 'host']) {
    const one = declared(role);
    let n = 0;
    const tick = (near) => { one.clock.now += 200; n = one.frame(near); one.answer(n); return one.downs.splice(0).filter((down) => down.t === 'tick').at(-1).near; };
    const body = (length) => new Uint8Array(length).fill(7);
    const got = (...lengths) => lengths.map((length, at) => ({ time: at, body: body(length) }));
    const fine = [{ from: 4, moment: 5, got: got(1, 226) }, { from: 9, moment: Infinity, got: [] }];
    assert.deepEqual(tick(fine), fine, role);
    assert.equal(tick(), undefined);
    assert.equal(tick([]), undefined);
    for (const from of [-1, 2 ** 24, 1.5, '4', null, undefined, NaN]) assert.equal(tick([{ from, moment: 5, got: [] }]), undefined, `${role}: from ${from}`);
    for (const moment of [NaN, '5', null]) assert.equal(tick([{ from: 4, moment, got: [] }]), undefined);
    for (const bad of [null, 5, 'ab', [null], [{ from: 4, moment: 5, got: 'ab' }]]) assert.equal(tick(bad), undefined);
    const mixed = [{ time: NaN, body: body(3) }, { time: 1, body: body(227) }, { time: 2, body: body(0) }, { time: 3, body: 'abc' }];
    assert.deepEqual(tick([{ from: 4, moment: 5, got: mixed }]), [{ from: 4, moment: 5, got: [] }]);
    // The host half says more than a visitor, and at the host there is nobody who says it.
    assert.deepEqual(tick([{ from: 0, moment: 5, got: got(864, 865) }])?.[0].got.map((each) => each.body.length), role === 'host' ? undefined : [864]);
    // A program that answers no tick is told the last four bodies of each once it does, and the newest moment.
    one.clock.now += 200;
    n = one.frame();
    for (let at = 0; at < 10; at += 1) n = one.frame([{ from: 4, moment: at, got: [{ time: at, body: body(at + 1) }] }]);
    one.downs.length = 0;
    const [held] = tick();
    assert.deepEqual([held.moment, held.got.map(({ time }) => time)], [9, [6, 7, 8, 9]]);
    assert.equal(tick(), undefined, 'it was told twice');
    if (role === 'visitor') {
      one.net({ t: 'offline' });
      assert.equal(tick(fine), undefined, 'a copy that is not welcomed was told of others');
    }
  }
});

// ------------------------------------------------------------------------------------------
// Several copies over a made network
// ------------------------------------------------------------------------------------------

/** A copy as it is with the real gate between it and everybody else, both ways. An honest one is never ended, and nothing of it is dropped or reported. */
function walled(role, program, now) {
  const one = copy(role, program, now);
  const gate = wall(role, now), { down } = one.runtime, tick = one.tick.bind(one);
  const passed = () => { for (const message of gate.downs.splice(0)) if (message.t !== 'tick') down(message); };
  if (one.declared) gate.up(one.declared);
  gate.up({ t: 'built', ms: 1 });
  one.runtime = { ...one.runtime, down(message) { gate.net(message); passed(); } };
  one.tick = (near, delta) => {
    const n = gate.frame(near);
    const told = gate.downs.splice(0).find((message) => message.t === 'tick');
    const own = tick(told.near, delta);
    for (const message of one.sent.splice(0)) gate.up(message);
    gate.answer(n, own ?? undefined);
    gate.flush();
    const batches = gate.batches.splice(0);
    one.sent.push(...batches.flatMap((batch) => batch.out).filter((message) => message.t !== 'declare'));
    assert.deepEqual([gate.ended, batches.flatMap((batch) => batch.reports)], [[], []], `the wall, before the copy of a ${role}`);
    return batches.at(-1).own;
  };
  return one;
}

/** How often a host half is called, how often packets go, and a visitor's pictures, in milliseconds. */
const HALF_MS = 50, PACKET_MS = 125, PICTURE_MS = 1000 / 60;

/**
 * A host with its half, and visitors, all running one program. `delay` is the least and the most one message
 * takes, in milliseconds, and `loss` how many packets in one are lost. What goes by frames arrives in
 * order and for certain, later if it had to be sent again. Every machine has a clock of its own.
 */
class World {
  now = 0;
  epoch = 0;
  visits = new Map();
  #events = [];
  #order = 0;
  #arrived = new Map();
  #number = 0;

  constructor(program, { seed = 1, delay = [30, 60], loss = 0, walls = true } = {}) {
    Object.assign(this, { program, delay, loss, random: chance(seed), copy: walls ? walled : copy });
    this.startHalf();
    this.#every(HALF_MS, () => this.half && this.#hostTick());
    this.#every(PACKET_MS, () => this.half && this.#hostPacket());
  }

  at(time, fn) {
    const event = { time, order: (this.#order += 1), fn };
    let n = this.#events.length;
    while (n > 0 && (this.#events[n - 1].time > time || (this.#events[n - 1].time === time && this.#events[n - 1].order > event.order))) n -= 1;
    this.#events.splice(n, 0, event);
  }

  #every(ms, fn, alive = () => true) {
    const start = this.now + this.random() * ms;
    const again = (n) => this.at(start + n * ms, () => { if (!alive()) return; fn(); again(n + 1); });
    again(0);
  }

  run(ms) {
    const until = this.now + ms;
    while (this.#events.length > 0 && this.#events[0].time <= until) { const event = this.#events.shift(); this.now = event.time; event.fn(); }
    this.now = until;
  }

  #takes() { return this.delay[0] + this.random() * (this.delay[1] - this.delay[0]); }

  /** A frame: it arrives, and after everything that went the same way before it. */
  #frame(way, fn) {
    const again = this.random() < this.loss ? 2 * this.delay[1] : 0;
    const time = Math.max(this.#arrived.get(way) ?? 0, this.now + this.#takes() + again);
    this.#arrived.set(way, time);
    this.at(time, fn);
  }

  /** A packet: it may be lost, and one that is older than the last that came is dropped. */
  #packet(way, fn) {
    if (this.random() < this.loss) return;
    const order = (this.#order += 1);
    this.at(this.now + this.#takes(), () => { if (order > (this.#arrived.get(way) ?? 0)) { this.#arrived.set(way, order); fn(); } });
  }

  // ---- the host ----

  startHalf() {
    const since = this.now;
    this.epoch += 1;
    const half = this.copy('host', this.program, () => this.now - since);
    Object.assign(this, { half, builtAt: since, tickAt: since, judge: new Judge(half.declared.things, since), past: new Past(), changed: new Set(), words: new Words(), said: null });
    for (const visit of this.visits.values()) this.#welcome(visit);
  }

  stopHalf() {
    this.half = null;
    this.epoch += 1;
    for (const visit of this.visits.values()) this.#frame(`0>${visit.id}`, () => { visit.epoch = 0; visit.copy.runtime.down({ t: 'offline' }); });
  }

  #welcome(visit) {
    const { epoch } = this;
    Object.assign(visit, { reader: new Reader(), refused: new Set(), heard: new Sender() });
    this.#frame(`0>${visit.id}`, () => {
      Object.assign(visit, { epoch, since: this.now, senders: new Map(), lines: new Map(), wordsAt: new Words(), unsaid: 0 });
      visit.copy.runtime.down({ t: 'welcome', me: visit.id, epoch, state: '{}' });
    });
    this.#tellThings(visit, [...this.half.declared.things.keys()]);
  }

  #tellThings(visit, indices) {
    const list = indices.map((index) => this.judge.entry(index, visit.refused.has(index)));
    visit.refused.clear();
    const { epoch, half: { declared: { shape } } } = this;
    this.#frame(`0>${visit.id}`, () => {
      if (visit.epoch !== epoch) return;
      const elapsed = this.now - visit.since;
      visit.copy.runtime.down({ t: 'things', shape, list: list.map((one) => ({ ...one, time: visit.wordsAt.at(one, visit.senders.get(one.owner)?.at(one.time, elapsed) ?? elapsed) })) });
    });
  }

  #hostTick() {
    const { half, judge, now } = this;
    for (const index of judge.silent(now)) this.changed.add(index);
    for (const visit of this.visits.values()) if (!visit.inside) for (const index of judge.gone(visit.id, now)) this.changed.add(index);
    if (this.changed.size > 0) {
      const elapsed = now - this.builtAt;
      half.runtime.down({ t: 'things', shape: half.declared.shape, list: [...this.changed].map((index) => { const one = judge.entry(index); return { ...one, time: this.words.at(one, one.owner ? this.visits.get(one.owner).heard.at(one.time, elapsed) : one.time - this.builtAt) }; }) });
    }
    for (const visit of this.visits.values()) {
      const some = new Set([...this.changed, ...visit.refused]);
      if (some.size > 0) this.#tellThings(visit, [...some]);
    }
    this.changed.clear();
    const near = [...this.visits.values()].filter((visit) => visit.inside).map((visit) => visit.heard.near(visit.id, Infinity)).filter(Boolean);
    const delta = (now - this.tickAt) / 1000;
    this.tickAt = now;
    this.said = { time: now, body: half.tick(near, delta) };
    for (const claim of half.took('claim')) if (judge.claim(0, { ...claim, time: now }, true, now) === 'changed') this.changed.add(claim.index);
    for (const { clear, list } of half.took('past')) { if (clear) this.past.clear(); for (const json of list) assert.ok(this.past.add(json, now)); }
    for (const visit of this.visits.values()) this.#tellPast(visit);
  }

  #tellPast(visit) {
    for (let piece; (piece = this.past.next(visit.reader, this.now));) {
      const { epoch } = this, said = piece;
      visit.reader.went(said, this.now);
      this.#frame(`0>${visit.id}`, () => {
        if (visit.epoch !== epoch) return;
        visit.copy.runtime.down({ t: 'past', round: said.round, from: said.from, late: said.late, list: said.list });
        visit.unsaid += said.bytes;
        if (visit.unsaid < SEEN_EVERY_BYTES) return;
        visit.unsaid = 0;
        this.#frame(`${visit.id}>0`, () => { if (this.epoch === epoch) visit.reader.seen(said.round, said.from + said.list.length); });
      });
    }
  }

  #hostPacket() {
    if (!this.said?.body) return;
    for (const visit of this.visits.values()) this.#section(0, visit, { ...this.said, epoch: this.epoch });
  }

  // ---- the visitors ----

  /** Somebody comes and stands inside. Their copy runs from now on. */
  comes() {
    const clock = this.random() * 1e6, start = this.now;
    const visit = { id: (this.#number += 1), clock, epoch: 0, inside: true, runs: true, said: null };
    visit.copy = this.copy('visitor', this.program, () => this.now - start);
    visit.copy.runtime.enter();
    this.visits.set(visit.id, visit);
    this.#every(PICTURE_MS, () => this.#picture(visit), () => visit.runs);
    this.#every(PACKET_MS, () => this.#visitorPacket(visit), () => visit.runs);
    if (this.half) this.#welcome(visit);
    return visit;
  }

  /** Their feet leave the box or come back: their own copy knows at once, the host from a packet. */
  steps(visit, inside) {
    visit.copy.runtime[inside ? 'enter' : 'leave']();
    visit.outside = !inside;
    this.#frame(`${visit.id}>0`, () => { visit.inside = inside; if (!inside && this.half) for (const index of this.judge.gone(visit.id, this.now)) this.changed.add(index); });
  }

  /** Their tab is closed. The host sees at once that the link is gone, or hears nothing any more. */
  goes(visit, silently = false) {
    visit.runs = false;
    if (silently) return;
    this.at(this.now + this.delay[1], () => {
      if (this.half) for (const index of this.judge.gone(visit.id, this.now)) this.changed.add(index);
      this.visits.delete(visit.id);
    });
  }

  #picture(visit) {
    const near = [];
    if (visit.epoch !== 0) for (const [from, sender] of visit.senders) near.push(sender.near(from, visit.lines.get(from).moment(this.now)));
    if (visit.outside) return;
    const body = visit.copy.tick(near, PICTURE_MS / 1000);
    const { epoch } = visit, time = this.now + visit.clock;
    visit.said = { time, body };
    for (const claim of visit.copy.took('claim')) {
      this.#frame(`${visit.id}>0`, () => {
        if (this.epoch !== epoch || !this.half) return;
        const verdict = this.judge.claim(visit.id, { ...claim, time }, visit.inside, this.now);
        if (verdict === 'changed') this.changed.add(claim.index);
        if (verdict === 'refused') visit.refused.add(claim.index);
        else if (claim.what === TAKE) visit.refused.delete(claim.index);
      });
    }
  }

  #visitorPacket(visit) {
    if (visit.epoch === 0 || !visit.said) return;
    const said = { time: visit.said.time, body: visit.outside ? null : visit.said.body, epoch: visit.epoch };
    this.#packet(`${visit.id}.0`, () => {
      if (said.epoch === this.epoch && this.half && this.visits.has(visit.id) && visit.heard.heard({ ...said, body: said.body ?? new Uint8Array(0) }, this.now - this.builtAt)) this.judge.heard(visit.id, this.now);
    });
    for (const other of this.visits.values()) if (other !== visit) this.#section(visit.id, other, said);
  }

  #section(from, to, { time, body, epoch }) {
    this.#packet(`${from}.${to.id}`, () => {
      if (to.epoch !== epoch) return;
      if (!to.senders.has(from)) { to.senders.set(from, new Sender()); to.lines.set(from, new Timeline()); }
      if (to.senders.get(from).heard({ time, body: body ?? new Uint8Array(0) }, this.now - to.since)) to.lines.get(from).heard(time, PACKET_MS, this.now);
    });
  }

  // ---- the test ----

  get all() { return [this.half, ...[...this.visits.values()].map((visit) => visit.copy)]; }

  /** Every copy says the same of every thing and of the history, and the judge does too. Gives the greatest distance between two places. */
  agree(what) {
    let most = 0;
    const ids = [0, ...this.visits.keys()];
    const { things, added } = this.half.made;
    for (const [index, thing] of things.entries()) {
      const { owner } = this.judge.entry(index);
      this.all.forEach(({ made }, n) => {
        const here = made.things[index];
        assert.deepEqual([here.owner, here.mine], [owner, owner === ids[n]], `${what}: ${thing.name} at copy ${ids[n]}`);
        assert.deepEqual({ ...here.state }, { ...thing.state }, `${what}: the state of ${thing.name} at copy ${ids[n]}`);
        const by = Math.max(apart(here.position, thing.position), here.quaternion.angleTo(thing.quaternion) / 5);
        assert.ok(by < 0.002, `${what}: ${thing.name} of ${owner} at copy ${ids[n]} is ${by.toFixed(4)} m from where the host half has it`);
        most = Math.max(most, by);
      });
    }
    if (added) for (const { made } of this.all) assert.deepEqual(made.added, added, `${what}: the history`);
    for (const one of this.all) assert.deepEqual([one.fails, one.logs], [[], []], what);
    return most;
  }
}

/** A ball that rolls on and comes to rest, and bounces off the walls: the same code in every copy, as the contract shows it. */
function rolls(ball, delta) {
  const { position: p, velocity: v } = ball;
  const speed = v.length();
  if (speed === 0) return;
  v.multiplyScalar(Math.max(0, speed - 2 * delta) / speed);
  p.addScaledVector(v, delta);
  if (Math.abs(p.x) > 9.5) { p.x = Math.sign(p.x) * 9.5; v.x = -v.x; }
  if (Math.abs(p.z) > 14.5) { p.z = Math.sign(p.z) * 14.5; v.z = -v.z; }
}

const ballGame = ({ thing }, isHost) => {
  const ball = thing('ball', { position: [0, 1, 0] });
  const made = {
    things: [ball], ball, kick: null, steps: [],
    frame(delta) {
      const was = ball.position.clone();
      if (ball.mine) rolls(ball, delta);
      if (isHost) return;
      if (made.kick) { ball.take(); ball.velocity.set(...made.kick); made.kick = null; }
      made.steps.push(apart(was, ball.position));
    },
  };
  return made;
};

test('a ball that one kicks is seen to roll by the others without a step, and lies where it lies for everybody', () => {
  for (const [seed, loss] of [[1, 0], [2, 0.05], [3, 0.05]]) {
    const world = new World(ballGame, { seed, loss, delay: [30, 60] });
    const [a, b] = [world.comes(), world.comes()];
    world.run(1000);
    assert.equal(a.copy.made.ball.mine || b.copy.made.ball.mine, false);
    a.copy.made.kick = [6, 0, 3];
    // Where it is at the kicker, for every moment, to find how late the other sees it.
    const path = [], seen = [];
    for (let n = 0; n < 150; n += 1) { world.run(20); path.push(a.copy.made.ball.position.clone()); seen.push(b.copy.made.ball.position.clone()); }
    assert.equal(a.copy.made.ball.mine, true, 'the kicker has it as long as nobody else takes it');
    let late = 0, gone = 0;
    for (let n = 10; n < seen.length; n += 1) {
      if (apart(path[n], path.at(-1)) < 0.5 || apart(path[n - 10], path[0]) < 0.5) continue;
      const nearest = path.slice(0, n + 1).map((p) => apart(p, seen[n]));
      late += 20 * (nearest.length - 1 - nearest.indexOf(Math.min(...nearest)));
      gone += 1;
      assert.ok(Math.min(...nearest) < 0.2, `it was drawn ${Math.min(...nearest).toFixed(2)} m off its way`);
    }
    const step = Math.max(...b.copy.made.steps);
    // 6.7 m/s is 0.11 m a picture.
    assert.ok(step < (loss ? 0.5 : 0.2), `the other saw it step ${step.toFixed(2)} m in a picture, with ${loss * 100} % lost`);
    assert.ok(late / gone > 150 && late / gone < 400, `the other saw it ${(late / gone).toFixed(0)} ms late`);
    world.run(2000);
    world.agree(`a ball with ${loss * 100} % lost`);
  }
});

test('two kick one ball in one moment: both see their own kick, one has it, and everybody agrees', () => {
  const owners = new Set();
  for (let seed = 1; seed <= 50; seed += 1) {
    const world = new World(ballGame, { seed, loss: 0.03 });
    const people = [world.comes(), world.comes(), world.comes()];
    world.run(800);
    people[0].copy.made.kick = [4, 0, 0];
    world.run(world.random() * 40);
    people[1].copy.made.kick = [-4, 0, 1];
    world.run(20);
    assert.ok(people[0].copy.made.ball.mine && people[1].copy.made.ball.mine, 'a kick did not show at once');
    world.run(5500);
    world.agree(`kick ${seed}`);
    owners.add(world.judge.entry(0).owner);
    assert.ok([1, 2].includes(world.judge.entry(0).owner) && world.judge.entry(0).turn <= 2);
  }
  assert.deepEqual([...owners].sort(), [1, 2], 'it was always the same one who was first');
});

const carGame = ({ thing, person }, isHost) => {
  const me = person({ sits: false });
  const car = thing('car', { position: [0, 0, -14], state: { steer: 0, brake: true } });
  const made = { things: [car], car, me, drives: false, steps: [], frame(delta) {
    const was = car.position.clone();
    if (made.drives && !car.mine && car.owner === 0) car.take();
    if (car.mine) {
      const drives = !isHost && made.drives;
      car.velocity.z = drives ? 5 : 0;
      car.state.steer = drives ? 0.5 : 0;
      car.state.brake = !drives;
      car.position.z = Math.min(14, car.position.z + car.velocity.z * delta);
    }
    me.sits = made.drives;
    made.steps.push(apart(was, car.position));
  } };
  return made;
};

test('a driver goes: the car stands where it was last seen, the host half has it, and somebody else can take it', () => {
  for (const how of ['closes the tab', 'falls silent', 'steps out']) {
    const world = new World(carGame, { seed: 5, loss: 0.02 });
    const [a, b] = [world.comes(), world.comes()];
    world.run(500);
    a.copy.made.drives = true;
    world.run(2000);
    assert.deepEqual([b.copy.made.car.owner, b.copy.made.car.state.steer, b.copy.runtime.stateOf(a.id).sits], [a.id, 0.5, true]);
    const { z } = b.copy.made.car.position;
    a.copy.made.drives = false;
    if (how === 'steps out') world.steps(a, false); else world.goes(a, how === 'falls silent');
    world.run(how === 'falls silent' ? 1500 : 500);
    assert.equal(b.copy.made.car.owner, how === 'falls silent' ? a.id : 0, `${how}: after a moment`);
    world.run(1500);
    if (how === 'falls silent') world.visits.delete(a.id);
    if (how === 'steps out') world.steps(a, true);
    world.run(500);
    world.agree(how);
    const rolled = b.copy.made.car.position.z - z;
    assert.ok(rolled > 0 && rolled < 2.5 && !b.copy.made.car.state.steer, `${how}: the car went on for ${rolled.toFixed(2)} m`);
    assert.ok(Math.max(...b.copy.made.steps) < 0.6, `${how}: the other saw the car step ${Math.max(...b.copy.made.steps).toFixed(2)} m`);
    b.copy.made.drives = true;
    world.run(500);
    assert.ok(b.copy.made.car.mine && world.judge.entry(0).owner === b.id, how);
  }
});

const paintGame = ({ thing, history }, isHost) => {
  const made = { things: [thing('flag', { state: { red: true } })], added: [], late: 0, frame() {}, isHost };
  made.shots = history({ add(entry, late) { made.added.push(entry); made.late += late; }, clear() { made.added.length = 0; } });
  return made;
};

test('a history of 2,000 entries: whoever comes late has the same, with what is added meanwhile, and a new run begins anew', () => {
  const world = new World(paintGame, { seed: 9, loss: 0.02 });
  const early = world.comes();
  world.run(500);
  // Some 170 KB: more than a second of the history's pace.
  for (let n = 0; n < 2000; n += 1) { if (n % 20 === 0) world.run(50); assert.ok(world.half.made.shots.add([n, 1234, -567, 3, 2, 'x'.repeat(64)])); }
  world.run(1500);
  const late = world.comes();
  world.run(1000);
  assert.ok(late.copy.made.added.length < 2000, 'all of it came in a second, which is no pace');
  for (let n = 0; n < 10; n += 1) world.half.made.shots.add([n]);
  world.run(6000);
  world.agree('2,010 shots');
  assert.deepEqual([early.copy.made.late, late.copy.made.late >= 2000], [0, true]);
  world.half.made.shots.clear();
  world.half.made.shots.add(['new']);
  world.run(1000);
  world.agree('a new round');

  // The half ends. Everybody plays alone with what there is, and starts over with the next run.
  world.stopHalf();
  world.run(500);
  assert.ok(late.copy.made.things[0].mine && late.copy.made.added.length === 1);
  late.copy.made.shots.add(['alone']);
  late.copy.made.things[0].position.set(3, 3, 3);
  world.startHalf();
  world.run(1000);
  world.agree('a new run');
  assert.equal(late.copy.made.added.length, 0);
  near3(late.copy.made.things[0].position, [0, 0, 0], 0.001);
});

/** Four things that roll, with a state, that anybody and the host half may take, kick, change and give at any moment, and a history. */
const wildGame = ({ thing, person, history }, isHost) => {
  person({ n: 0 });
  const made = { added: [], things: [0, 1, 2, 3].map((n) => thing(`t${n}`, { position: [n - 2, 1, n], yaw: n, state: n % 2 ? { hits: 0, red: false } : {} })), does: [] };
  made.holes = history({ add: (entry) => made.added.push(entry), clear: () => { made.added.length = 0; } });
  made.frame = (delta) => {
    for (const one of made.things) if (one.mine) rolls(one, delta);
    for (const act of made.does.splice(0)) act(made, isHost);
  };
  return made;
};

test('a thousand random games: at the end every copy says the same of every thing, and has the same history', () => {
  const games = Number(process.env.MV_GAMES ?? 1000), first = Number(process.env.MV_GAME ?? 1);
  let most = 0, turns = 0, lost = 0;
  for (let seed = first; seed < first + games; seed += 1) {
    const world = new World(wildGame, { seed, delay: [5, 5 + (seed % 5) * 40], loss: (seed % 4) * 0.04, walls: seed % 10 === 0 });
    const { random } = world;
    const pick = (list) => list[Math.floor(random() * list.length)];
    const people = [world.comes(), world.comes(), world.comes()];
    world.run(300);
    const out = new Set();
    for (let n = 0; n < 40; n += 1) {
      world.run(random() * 80);
      const what = random(), index = Math.floor(random() * 4), who = pick(people), kick = [random() * 6 - 3, 0, random() * 6 - 3];
      if (what < 0.55) who.copy.made.does.push(({ things }) => { const one = things[index]; one.take(); if (one.mine) { one.velocity.set(...kick); if ('hits' in one.state) { one.state.hits += 1; one.state.red = random() < 0.5; } } });
      else if (what < 0.7) who.copy.made.does.push(({ things }) => things[index].give());
      else if (what < 0.8) world.half.made.does.push(({ things }) => { things[index].take(); things[index].velocity.set(...kick); });
      else if (what < 0.9) world.half.made.holes.add([seed, n]);
      else if (what < 0.92) world.half.made.holes.clear();
      else if (what < 0.97) { if (out.delete(who)) world.steps(who, true); else { out.add(who); world.steps(who, false); } }
      else if (what < 0.98 && people.length < 5) people.push(world.comes());
      else if (what > 0.995) { world.stopHalf(); world.run(200); world.startHalf(); }
    }
    for (const who of out) world.steps(who, true);
    world.run(6500);
    most = Math.max(most, world.agree(`game ${seed}`));
    for (let n = 0; n < 4; n += 1) { const { turn, owner } = world.judge.entry(n); turns += turn; lost += owner !== 0; }
  }
  console.log(`    ${games} games: ${(turns / games).toFixed(1)} changes of owner in each, ${(lost / games).toFixed(1)} of 4 things with a visitor at the end, ${(most * 1000).toFixed(2)} mm the furthest apart`);
});
