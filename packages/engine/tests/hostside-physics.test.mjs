// The host's copy of a block's program starts its physics (rule 14 of ../sandbox/wire.ts): PhysX comes to
// the caged process (../sandbox/hostside/child.mjs) in pieces from the gate's thread
// (../sandbox/hostside/gate-thread.ts), is compiled under the process's real flags, and a body dropped in
// its world lands where it should. A check of an outside has none. What the gate does with a second ask
// is in ./physics-wire.test.mjs: the host's lines reach the same gate. Run it with
// `node --test packages/engine/tests/hostside-physics.test.mjs`. All of it runs on this machine, with no network.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { check, held, results, run, stopAll, written } from './hostside.mjs';

after(stopAll);

/** A program that starts its physics in init, drops a crate from 3 m onto the ground for two seconds, and sends what came of it. */
const DROPS = `import { physics, app, world } from 'mv';
  export async function init() {
    const got = { isHost: world.isHost, readyBefore: physics.ready };
    const t0 = performance.now();
    const started = physics.start({ ground: true });
    got.same = started === physics.start();
    await started;
    got.startMs = Math.round(performance.now() - t0);
    got.readyAfter = physics.ready;
    const crate = physics.body('dynamic', { position: [0, 3, 0] });
    crate.shape({ box: [0.5, 0.5, 0.5] });
    for (let k = 0; k < 120; k += 1) physics.step(1 / 60);
    got.y = crate.position.y;
    got.asleep = crate.asleep;
    try { globalThis.process.exit(0); got.process = 'there'; } catch (error) { got.process = 'gone'; }
    while (!app.send('results', got)) await new Promise((ok) => setTimeout(ok, 100));
  }`;

test('the host\'s copy starts PhysX under the cage, once, and a crate falls onto the ground', async () => {
  const one = run(written(DROPS));
  const memory = held(one);
  await one.built(30_000);
  await one.until(() => Object.keys(results(one)).length > 0, 30_000, 'results');
  const { mostBytes } = memory.stop();
  const got = results(one);
  assert.equal(got.isHost, true);
  assert.deepEqual([got.readyBefore, got.same, got.readyAfter], [false, true, true]);
  assert.ok(Math.abs(got.y - 0.5) < 0.05, `the crate's middle lies 0.5 m up, and is at ${got.y}`);
  assert.equal(got.process, 'gone');
  assert.equal(one.of('ended').length, 0, JSON.stringify(one.of('ended')));
  const said = one.logs().find((line) => /PhysX came in \d+ ms and was compiled in \d+ ms/.test(line));
  assert.ok(said, `the runtime says how long PhysX took: ${JSON.stringify(one.logs())}`);
  console.log(`      start() resolved in ${got.startMs} ms at the host (${said.replace(/^runtime: /, '')}); the process held at most ${Math.round(mostBytes / 2 ** 20)} MiB`);
});

test('a check of an outside has no physics: start() rejects there and asks for nothing, and the check goes on', async () => {
  const verdict = await check(written(`import { physics } from 'mv';
    export function outside(api) {
      physics.start().then(() => { throw new Error('physics started in a check'); }, () => {});
      if (physics.ready) throw new Error('physics is ready in a check');
    }`)).verdict();
  assert.notEqual(verdict.is, 'failed', JSON.stringify(verdict).slice(0, 600));
});
