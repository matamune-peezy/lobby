// Shared things at the block's host (../sandbox/wire.ts, rule 11): what a host half declares, moves and adds to its
// history crosses the process's line as bytes in base64 and the checks of ../sandbox/checks.ts, and the
// engine's thread is told of it; what the engine says of things and of the visitors' copies reaches the
// program. What the runtime itself makes of it is tried in packages/engine/tests/things.test.mjs.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { check, gone, raw, run, stopAll, wait, written } from './hostside.mjs';

after(stopAll);

const { PLACE_BYTES, MAX_HOST_BODY_BYTES, MAX_THINGS, MAX_THING_STATE_BYTES } = await import('../sandbox/wire.ts');

const base64 = (bytes) => Buffer.from(bytes).toString('base64');
/** x of the first thing in a body of the host half, in the box of 10 m that ./hostside.mjs gives a program. */
const xOf = (body) => (new DataView(body.buffer, body.byteOffset).getUint16(1, true) / 65535) * 10 - 5;
const floats = (...values) => new Uint8Array(Float32Array.from(values).buffer);
/** A place at x, y, z in the middle range of the box, not turned; then a state; then a speed. */
const placeOf = (x) => { const bytes = new Uint8Array(PLACE_BYTES), view = new DataView(bytes.buffer); view.setUint16(0, Math.round(((x + 5) / 10) * 65535), true); view.setUint16(4, 32768, true); view.setUint32(6, 3 + (512 * 4) + (512 * 4096) + (512 * 4194304), true); return bytes; };

const GAME = `
import { app, history, person, thing, world } from 'mv';
const me = person({ sits: false });
const ball = thing('ball', { position: [-4, 0, 0], state: { hits: 0 } }), seat = thing('seat');
let drawn = 0, speed = 2, was = null;
const holes = history({ add() { drawn += 1; }, clear() { drawn = 0; } });
export function init() {
  if (!world.isHost) return;
  holes.add([1, 2]);
  try { thing('late'); } catch (error) { console.log('late: ' + error.message); }
  app.on('shot', (at) => { if (!holes.add(at)) console.log('full'); });
  app.on('clear', () => holes.clear());
  app.on('take', () => ball.take());
}
export function frame(f) {
  if (ball.mine) { ball.position.x = Math.min(0, ball.position.x + speed * f.delta); ball.velocity.set(speed, 0, 0); }
  const now = [ball.mine, ball.owner, ball.state.hits, f.others.map((one) => one.state.sits).join()].join(' ');
  if (now !== was) console.log('ball ' + now + ' at ' + ball.position.x.toFixed(2) + ', drawn ' + drawn);
  was = now;
}`;

test('a host half that shares things: what it declares, moves, takes and adds, and what it is told of the visitors', async () => {
  const one = run(written(GAME));
  await one.built();
  const at = (kind) => one.heard.findIndex((event) => event[0] === kind);
  const [[, said]] = one.of('declares');
  assert.deepEqual(said, { t: 'declare', shape: said.shape, person: 1, things: [4, 0] });
  assert.ok(at('declares') < at('built'), 'it was told after the program was built');
  assert.deepEqual(one.of('past'), [['past', { clear: false, list: ['[1,2]'] }]]);
  assert.match(one.logs().find((line) => line.startsWith('late: ')), /top level of a file/);

  // It moves the ball: each answer to a tick brings where it is, until it has come to rest, which is claimed once.
  const person = (id) => { const f = new Float32Array(27); f.set([id, 1, 0, 2, 1, 1.6, 2, 0, 0, 0, 1]); return f; };
  let n = 0;
  const tick = (near) => { n += 1; one.host.tick(n, n / 20, 0.05, person(7), near); return wait(50); };
  const until = async (test, what, near) => { for (let k = 0; k < 200; k += 1) { if (test()) return; await tick(near?.(k)); } assert.fail(`${what}; heard ${JSON.stringify(one.heard).slice(-800)}`); };
  await until(() => one.of('claims').length > 0 && one.of('own').at(-1)[2] === null, 'the ball never came to rest');
  const bodies = one.of('own');
  assert.ok(bodies.length > 20 && bodies.slice(0, -1).every(([, tick, body]) => tick > 0 && body.length === 1 + PLACE_BYTES + 4));
  const xs = bodies.slice(0, -1).map(([, , body]) => xOf(body));
  assert.ok(xs.every((x, k) => k === 0 || x >= xs[k - 1]) && xs[0] < -3.8 && Math.abs(xs.at(-1)) < 0.001, `the ball went from ${xs[0]} to ${xs.at(-1)}`);
  const [[, claims]] = one.of('claims');
  assert.deepEqual(claims.map(({ what, index, turn, spot }) => [what, index, turn, spot.length]), [[2, 0, 0, 26]]);
  await tick();
  await tick();
  assert.equal(one.of('own').at(-1)[2], null);
  const told = one.of('own').length;
  await tick();
  assert.equal(one.of('own').length, told, 'that nothing moves is told once');

  // A visitor takes it, and says with their pose where it is and that they sit. Then they give it back.
  one.host.things(said.shape, [{ index: 0, refused: false, owner: 7, turn: 1, time: 100, spot: Uint8Array.from([...placeOf(1), ...floats(0, 0, 0, 0)]) }]);
  await until(() => one.logs().some((line) => line.startsWith('ball false 7 3 true at 3.00')), 'the visitor\'s bodies did not reach the program', (k) => [{ from: 7, got: [{ time: 200 + k, body: Uint8Array.from([1, 0, ...placeOf(3), ...floats(3)]) }] }]);
  one.host.things(said.shape, [{ index: 0, refused: false, owner: 0, turn: 2, time: 300, spot: Uint8Array.from([...placeOf(-2), ...floats(4, 0, 0, 0)]) }]);
  await until(() => one.logs().some((line) => line.startsWith('ball true 0 4 true')), 'it was not given back');

  // Its own take goes up as a claim, with the turn it knows.
  one.host.things(said.shape, [{ index: 0, refused: false, owner: 7, turn: 3, time: 400, spot: new Uint8Array(0) }]);
  await until(() => one.logs().some((line) => line.startsWith('ball false 7 4')), 'the visitor did not have it');
  one.host.event('take', 7, '1');
  await until(() => one.of('claims').flatMap(([, list]) => list).some(({ what, turn }) => what === 0 && turn === 3), 'its take did not go up');

  for (let k = 0; k < 5; k += 1) one.host.event('shot', 7, `[${k}]`);
  one.host.event('clear', 7, '');
  one.host.event('shot', 7, '"after"');
  await until(() => one.of('past').some(([, { clear, list }]) => clear && list.join() === '"after"'), 'the emptied history did not go up');
  assert.deepEqual(one.of('ended'), []);
  one.host.stop();
});

test('a host half that shares nothing says nothing of it, and its outside is checked though things are declared', async () => {
  const one = run(written('import { app } from \'mv\'; export function init() { app.state.a = 1; }'));
  await one.built();
  const stop = one.ticking();
  await wait(400);
  stop();
  assert.deepEqual(['declares', 'claims', 'past', 'own'].flatMap(one.of), []);
  one.host.stop();

  const verdict = await check(written(`import { thing, history, person } from 'mv'; const a = thing('a'); person({ n: 1 }); history({ add() {}, clear() {} }); export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1, a.mine ? 0xff0000 : 0); }`)).verdict();
  assert.equal(verdict.is, 'drawn', JSON.stringify(verdict).slice(0, 300));
});

test('a child that says of shared things what its program cannot have is ended for the protocol', async (t) => {
  const declare = { t: 'declare', shape: 5, person: 1, things: [4, 0] };
  const body = (...bytes) => ({ t: 'state', n: 0, own: base64(bytes) });
  const thing = (index, state) => [index, ...new Array(PLACE_BYTES + state).fill(1)];
  const claim = (over) => ({ t: 'claim', what: 2, index: 0, turn: 0, spot: base64(new Uint8Array(26)), ...over });
  const cases = [
    ['a declaration of a thing with 65 bytes', [{ ...declare, things: [65] }]], ['of 257 things', [{ ...declare, things: new Array(257).fill(0) }]], ['of the shape 0', [{ ...declare, shape: 0 }]], ['a second declaration', [declare, declare]],
    ['a body from a program that declared nothing', [body(...thing(0, 4))]], ['an empty body', [declare, body()]], ['a body with a person in it', [declare, body(1, ...thing(0, 4))]],
    ['a body with a byte too many', [declare, body(...thing(0, 4), 1)]], ['a body of a thing that is not there', [declare, body(...thing(2, 0))]], ['a body that is a number', [declare, { t: 'state', n: 0, own: 5 }]],
    ['a body that is a list of bytes', [declare, { t: 'state', n: 0, own: thing(1, 0) }]], ['a body that is no base64', [declare, { t: 'state', n: 0, own: '!!!' }]], ['a state with a field more', [declare, { ...body(...thing(1, 0)), ctl: [] }]],
    ['a claim from a program that declared nothing', [claim()]], ['a give', [declare, claim({ what: 1 })]], ['a claim of a thing that is not there', [declare, claim({ index: 2 })]], ['a claim whose spot is a list', [declare, claim({ spot: [1, 2] })]],
    ['a claim whose spot is too short', [declare, claim({ spot: base64(new Uint8Array(25)) })]], ['a claim without a spot', [declare, { t: 'claim', what: 2, index: 0, turn: 0 }]], ['a claim faster than anything', [declare, claim({ spot: base64([...new Uint8Array(14), ...floats(0, 101, 0)]) })]],
    ['a claim of no speed', [declare, claim({ spot: base64([...new Uint8Array(14), ...floats(NaN, 0, 0)]) })]], ['an entry of 256 bytes', [declare, { t: 'past', clear: false, list: ['x'.repeat(256)] }]], ['more than 4 KiB of entries', [declare, { t: 'past', clear: false, list: new Array(17).fill('x'.repeat(255)) }]],
    ['a past without clear', [declare, { t: 'past', list: ['1'] }]],
  ];
  await Promise.all(cases.map(([what, lines]) => t.test(what, async () => {
    const one = raw('says these lines', JSON.stringify(lines));
    const stop = one.ticking();
    const [, why, message] = await one.ended();
    stop();
    assert.equal(why, 'protocol', message);
    assert.ok(await gone(one.host.pid));
    assert.deepEqual([one.of('claims'), one.of('past'), one.of('own')], [[], [], []], 'the engine was told of it');
  })));
  await t.test('and the greatest honest one is not', async () => {
    // As many things as there may be, and as many of them in one body as it holds.
    const things = [...new Array(32).fill(16), ...new Array(MAX_THINGS - 32).fill(MAX_THING_STATE_BYTES)];
    const one = raw('says these lines', JSON.stringify([{ t: 'declare', shape: 5, person: 64, things }, body(...things.slice(0, 32).flatMap((state, index) => thing(index, state)))]));
    const stop = one.ticking();
    await one.until((all) => all.some((event) => event[0] === 'own'));
    stop();
    assert.equal(one.of('own')[0][2].length, MAX_HOST_BODY_BYTES);
    one.host.stop();
  });
});
