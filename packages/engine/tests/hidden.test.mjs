// The page that nobody sees (../systems/ClientGraphics, THE HIDDEN PAGE): its world goes on by a worker's clock and
// draws nothing. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { ClientGraphics } = await import('../systems/ClientGraphics.ts');
const { World } = await import('../World.ts');

/** A page whose frames and whose workers' clocks go when the test says so. */
async function page({ hidden = false, arrival = { ready: true } } = {}) {
  const document = Object.assign(new EventTarget(), { hidden });
  const clocks = new Set();
  class Worker {
    constructor() { clocks.add(this); }
    postMessage(data) { if (typeof data === 'number') this.everyMs = data; }
    terminate() { clocks.delete(this); }
  }
  Object.assign(globalThis, { document, Worker });
  const world = new World();
  const graphics = world.register('graphics', ClientGraphics);
  const seen = { drawn: 0, steps: 0, frame: undefined };
  Object.assign(graphics, { renderer: { compileAsync: async () => {}, setAnimationLoop: (frame) => { seen.frame = frame; }, render: () => { seen.drawn += 1; } } });
  Object.assign(world, { stage: { scene: {}, spares: {} }, arrival });
  world.setHot({ fixedUpdate: () => { seen.steps += 1; } }, true);
  graphics.start();
  await new Promise(setImmediate);
  return {
    world, graphics, seen, clocks,
    show(shown) {
      document.hidden = !shown;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    /** The clock of the hidden page says `ticks` times that one is due, as long after another as it was told. */
    async beat(ticks) {
      const [clock] = clocks;
      for (let tick = 0; tick < ticks; tick += 1) {
        await new Promise((done) => setTimeout(done, clock.everyMs));
        clock.onmessage();
      }
    },
  };
}

test('a hidden page goes on in real time and draws nothing, and its frames take over again', async () => {
  const { world, graphics, seen, clocks, show, beat } = await page();
  seen.frame(performance.now());
  assert.deepEqual([world.frame, seen.drawn, clocks.size], [1, 1, 0]);

  show(false);
  assert.deepEqual([graphics.hidden, clocks.size], [true, 1]);
  const [steps, from] = [seen.steps, performance.now()];
  await beat(10);
  assert.equal(world.frame, 11);
  assert.equal(seen.drawn, 1, 'a hidden page drew');
  // The ticks are short enough that the world cuts none of them short.
  const due = (performance.now() - from) / 1000 / world.fixedDelta;
  assert.ok(Math.abs(seen.steps - steps - due) <= 2, `${seen.steps - steps} fixed steps in the time of ${due}`);
  // A frame that comes all the same is no tick beside the clock's.
  seen.frame(performance.now());
  assert.equal(world.frame, 11);

  show(true);
  assert.deepEqual([graphics.hidden, clocks.size], [false, 0]);
  seen.frame(performance.now());
  assert.deepEqual([world.frame, seen.drawn], [12, 2]);
});

test('a page hidden before its person has arrived stands still until it is seen', async () => {
  const { world, seen, clocks, show, beat } = await page({ hidden: true, arrival: { ready: false } });
  assert.equal(clocks.size, 1);
  await beat(3);
  assert.equal(world.frame, 0);
  show(true);
  seen.frame(performance.now());
  assert.deepEqual([world.frame, seen.drawn, clocks.size], [1, 1, 0]);
  assert.ok(world.delta < 0.05, 'the time it was hidden came at once');
});

test('a hidden world that has no arrival waits for none', async () => {
  const { world, seen, beat } = await page({ hidden: true, arrival: null });
  await beat(3);
  assert.deepEqual([world.frame, seen.drawn], [3, 0]);
});

test('hiding and showing the page again and again leaves one clock at the most', async () => {
  const { clocks, show } = await page();
  for (let time = 0; time < 5; time += 1) {
    show(false);
    show(false);
    assert.equal(clocks.size, 1);
    show(true);
    assert.equal(clocks.size, 0);
  }
});
