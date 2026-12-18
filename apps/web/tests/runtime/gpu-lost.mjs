// Checks what the page does when its graphics device is lost (packages/engine/systems/ClientRecovery.ts).
//
// The loss is made by killing the GPU process of the browser this test launched, and nothing else: the
// processes are walked down from this one, and only those of them that Chromium started as its GPU
// process are killed. That is what Chromium does itself to a GPU process that hangs or crashes, and the
// page hears it as a lost device. It stands in for a driver reset or a hung GPU, which are not made here.
//
// Steps:
//   1. The page draws (its frames go on), with a node that is not there (a closed port on loopback), so
//      that no node of the world and none of the development world is asked.
//   2. Two held interiors are made up (`interiors.list` answers with them), of the owner and of one drawn
//      only now, so that there are owners to remember.
//   3. The GPU process is killed: the page loads itself anew, with `?at=` of where the person stood and
//      looked, and draws again. The person stands there. Nobody is skipped by the crash guard
//      (`skippedFor`, `stoppedGpu`) in the new page: one loss blames no block. The guard remembers both.
//   4. The new page holds the owner's interior again, and one of a third owner. It is killed once more,
//      within two minutes: the page is not loaded anew, and says so in its line. The person loads it
//      again: the owner, drawn at both losses, is skipped for ten minutes, for the GPU; the two drawn at
//      one loss only are not.
// Then, in a second browser, the device is lost while the page starts:
//   5. The page's first device is held back from three until it is lost: the GPU process is killed as
//      soon as the device is made, and three is given it once the browser has said that it is lost.
//      Before, the page stood behind its arrival screen and drew nothing. Now it loads itself anew and
//      draws with WebGPU, and nobody is blamed: no block was drawing.
//   6. The device of the page loaded anew is lost in the same way, within two minutes: the page is not
//      loaded anew, and its arrival screen says that it could not start.
// Then, in a third browser, two tabs draw the same block when the GPU process is killed once:
//   7. Both tabs hold the owner's interior, and the second hears of its loss two seconds after the first,
//      so that it finds the owner remembered. Both lose their device to that one kill and load
//      themselves anew: the owner is not skipped, as it was drawn at one loss, however many tabs told.
//   8. The first tab, loaded anew, holds the owner again and the GPU process is killed once more: that
//      is the owner's second loss, and it is skipped for ten minutes, for the GPU.
// At most two losses are made in each browser: Chromium gave no page WebGPU or WebGL any more after four
// in twelve seconds. Each browser starts with an empty store, so it remembers nothing of another.
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/runtime/gpu-lost.mjs
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ../web-url.mjs), CHROMIUM_ARGS
// (in place of the flags below), MV_DEBUG (print the page's console). Exits 0 if every step passes.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { TREE, webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = await webUrl();
const WAIT_MS = 60_000;
/** A node that is not there: a name of the right form, at a port on loopback that was free a moment ago and that nothing listens on. */
const free = await new Promise((done) => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); }); });
const NOWHERE = `${'0'.repeat(64)}@ws://127.0.0.1:${free}`;
const OWNER = 'ab'.repeat(32);
/** Owners drawn at the first loss only, and at the second only. */
const FIRST = 'ef'.repeat(32);
const SECOND = '12'.repeat(32);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** The GPU processes of the browser this process launched: its descendants that Chromium started as one. */
function gpuProcesses() {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n').map((line) => line.trim().split(/\s+/)).filter((row) => row.length >= 3);
  const mine = new Set([String(process.pid)]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of rows) if (mine.has(ppid) && !mine.has(pid)) { mine.add(pid); grew = true; }
  }
  return rows.filter(([pid, , ...args]) => pid !== String(process.pid) && mine.has(pid) && args.includes('--type=gpu-process')).map(([pid]) => Number(pid));
}

function killGpu() {
  const pids = gpuProcesses();
  check(pids.length > 0, 'the browser has no GPU process of its own to kill');
  for (const pid of pids) process.kill(pid, 'SIGKILL');
  return pids;
}

/** Waits until the page is there and draws: `mv` is set and the renderer's count of draw calls, which it never sets back, goes on. */
async function drawing(page) {
  await page.waitForFunction(() => window.mv?.world?.renderer?.info?.render?.calls > 0, null, { timeout: WAIT_MS });
  const first = await page.evaluate(() => window.mv.world.renderer.info.render.calls);
  await page.waitForFunction((was) => window.mv.world.renderer.info.render.calls > was + 50, first, { timeout: WAIT_MS });
}

const args = process.env.CHROMIUM_ARGS?.split(/\s+/).filter(Boolean) ?? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'];

/** A page of a browser of its own, at the page's address with the node that is not there, and what it threw. */
async function open(browser, before) {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (process.env.MV_DEBUG) page.on('console', (message) => console.log(`  page: ${message.text()}`));
  await before?.(page);
  const url = new URL(BASE);
  url.searchParams.set('node', NOWHERE);
  await page.goto(url.href);
  return { page, errors };
}

/** Makes the page answer that these owners' insides are held and ready, as if the person stood among them. */
async function hold(page, owners) {
  await page.evaluate((owners) => {
    window.mv.interiors.list = () => owners.map((owner, at) => ({ host: String(at).repeat(64), owner, state: 'ready', report: '' }));
  }, owners);
}

/** What the crash guard of the page says of these owners: how long each is skipped, whether for the GPU, and whom it remembers from a loss. */
async function guardOf(page, owners) {
  return page.evaluate(async ({ tree, owners }) => {
    const guard = await import(`/@fs${tree}/packages/engine/sandbox/guard.ts`);
    await guard.settled;
    return {
      skipped: owners.map((owner) => guard.skippedFor(owner)),
      gpu: owners.map((owner) => guard.stoppedGpu(owner)),
      all: guard.skipped().map(([owner]) => owner),
      remembered: Object.keys(JSON.parse(localStorage.getItem('mv.gpu-suspect') ?? '{}')),
    };
  }, { tree: TREE, owners });
}

/** Steps 1 to 4: losses after the page has started. */
async function later(browser) {
  const { page, errors } = await open(browser);

  // 1.
  await drawing(page);
  const backend = await page.evaluate(() => window.mv.world.backend);
  console.log(`ok   the page draws, with ${backend}`);

  // 2. and 3.
  // The person is put somewhere else first, so that ?at= can only be where they stand now.
  await hold(page, [OWNER, FIRST]);
  await page.evaluate(() => {
    const { mv } = window;
    mv.player.body.position.x = 5.5;
    mv.player.body.position.z = -3.25;
    mv.player.body.yaw = 1;
  });
  await sleep(500);
  const before = await page.evaluate(() => {
    const { position: { x, z }, yaw } = window.mv.player.body;
    return { x, z, yaw: (yaw * 180) / Math.PI };
  });
  check(Math.abs(before.x - 5.5) < 0.5 && Math.abs(before.z + 3.25) < 0.5, `the person could not be put at 5.5,-3.25: ${before.x},${before.z}`);
  const reloaded = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: WAIT_MS });
  console.log(`     killed the GPU process ${killGpu().join(', ')}`);
  await reloaded;
  const at = new URL(page.url()).searchParams.get('at');
  check(at !== null, `the page was loaded anew without ?at=: ${page.url()}`);
  const [x, z, yaw] = at.split(',').map(Number);
  check(Math.abs(x - before.x) < 0.02 && Math.abs(z - before.z) < 0.02 && Math.abs(((yaw - before.yaw + 540) % 360) - 180) < 0.2,
    `?at=${at} is not where the person stood: ${before.x.toFixed(2)},${before.z.toFixed(2)},${before.yaw.toFixed(1)}`);
  check(new URL(page.url()).searchParams.get('node') === NOWHERE, 'the page was loaded anew without the rest of its address');
  console.log(`ok   loaded anew at ?at=${at}`);
  await drawing(page);
  const stood = await page.evaluate(() => {
    const { position: { x, z } } = window.mv.player.body;
    return { x, z, stamp: sessionStorage.getItem('mv.gpu-reload') };
  });
  check(Math.abs(stood.x - x) < 0.05 && Math.abs(stood.z - z) < 0.05, `the person stands at ${stood.x},${stood.z} and not at ?at=${at}`);
  console.log('ok   it draws again, and the person stands where they stood');
  check(stood.stamp !== null, 'the tab keeps no stamp of the reload');
  const once = await guardOf(page, [OWNER, FIRST]);
  check(once.all.length === 0 && once.skipped.every((ms) => ms === 0) && !once.gpu.some(Boolean), `a block is skipped after one loss: ${once.all.map((owner) => owner.slice(0, 8)).join(', ')}`);
  check(once.remembered.includes(OWNER) && once.remembered.includes(FIRST), `the owners drawn at the loss are not remembered: ${once.remembered.map((owner) => owner.slice(0, 8)).join(', ')}`);
  console.log('ok   after one loss no block is skipped, and the two drawn then are remembered');

  // 4.
  await hold(page, [OWNER, SECOND]);
  let navigated = false;
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigated = true; });
  console.log(`     killed the GPU process ${killGpu().join(', ')}`);
  await page.waitForFunction(() => document.getElementById('notice')?.textContent.includes('graphics stopped again'), null, { timeout: WAIT_MS });
  await sleep(3000);
  check(!navigated, 'the page was loaded anew a second time within two minutes');
  const gpuLine = await page.evaluate(() => document.getElementById('hud').textContent.match(/gpu\s+(lost[^\n]*)/)?.[1] ?? '');
  console.log(`ok   a second loss is said and not reloaded (${gpuLine.slice(0, 60) || 'no gpu line'})`);
  check(errors.length === 0, `the page threw: ${errors.join(' | ')}`);

  // The person loads the page again, as its line asks, and no device is lost now.
  errors.length = 0;
  await page.reload();
  await drawing(page);
  const twice = await guardOf(page, [OWNER, FIRST, SECOND]);
  check(twice.skipped[0] > 9 * 60_000 && twice.gpu[0], `the owner drawn at both losses is not skipped for ten minutes: ${twice.skipped[0]} ms, gpu ${twice.gpu[0]}`);
  check(twice.skipped[1] === 0 && twice.skipped[2] === 0, `an owner drawn at one loss only is skipped: ${twice.skipped.join(', ')} ms`);
  check(twice.all.length === 1, `others are skipped too: ${twice.all.map((owner) => owner.slice(0, 8)).join(', ')}`);
  console.log(`ok   loaded again by hand, the owner drawn at both losses is skipped for ${Math.round(twice.skipped[0] / 1000)} s, for the GPU, and the two drawn at one are not`);
  check(errors.length === 0, `the page threw: ${errors.join(' | ')}`);
}

/** Steps 5 and 6: losses while the page starts. */
async function early(browser) {
  let lose = true;
  const { page, errors } = await open(browser, async (page) => {
    // Asked by the page each time it has made a device: whether to lose it now. Only while `lose` is set.
    await page.exposeFunction('mvLoseNow', () => {
      if (!lose) return false;
      lose = false;
      console.log(`     killed the GPU process ${killGpu().join(', ')} as the device was made`);
      return true;
    });
    await page.addInitScript(() => {
      const make = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...given) {
        const device = await make.apply(this, given);
        if (await window.mvLoseNow()) await device.lost;
        return device;
      };
    });
  });

  // 5.
  // The page may have been loaded anew before `goto` was done, so the address is what is waited for.
  await page.waitForURL((url) => url.searchParams.has('at'), { timeout: WAIT_MS });
  check(!lose, 'the page was loaded anew before its device was lost');
  console.log(`ok   loaded anew after a loss while it started, at ?at=${new URL(page.url()).searchParams.get('at')}`);
  await drawing(page);
  const after = await page.evaluate(async (tree) => {
    const guard = await import(`/@fs${tree}/packages/engine/sandbox/guard.ts`);
    await guard.settled;
    return { backend: window.mv.world.backend, skipped: guard.skipped(), stamp: sessionStorage.getItem('mv.gpu-reload') };
  }, TREE);
  check(after.backend === 'webgpu', `the page loaded anew draws with ${after.backend}`);
  check(after.skipped.length === 0, `owners are skipped though no block was drawing: ${after.skipped.map(([owner]) => owner.slice(0, 8)).join(', ')}`);
  check(after.stamp !== null, 'the tab keeps no stamp of the reload');
  console.log('ok   it draws again with webgpu, and nobody is blamed');

  // 6.
  lose = true;
  await page.reload();
  await page.waitForFunction(() => document.getElementById('startup')?.textContent.includes('could not start'), null, { timeout: WAIT_MS });
  check(!lose, 'the page did not make a device to lose');
  const notice = await page.evaluate(() => document.getElementById('notice').textContent);
  check(notice.includes('graphics stopped again'), `the page does not say that the graphics stopped again: ${notice}`);
  let navigated = false;
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigated = true; });
  await sleep(3000);
  check(!navigated, 'the page was loaded anew a second time within two minutes');
  console.log('ok   a second loss while it starts ends the arrival screen, and is not reloaded');
  check(errors.length === 0, `the page threw: ${errors.join(' | ')}`);
}

/** Steps 7 and 8: one loss heard by two tabs that drew the same block, and a second in one of them. */
async function tabs(browser) {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const url = new URL(BASE);
  url.searchParams.set('node', NOWHERE);
  const errors = [];
  const pages = [];
  for (let at = 0; at < 2; at += 1) {
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`tab ${at}: ${error.message}`));
    if (process.env.MV_DEBUG) page.on('console', (message) => console.log(`  tab ${at}: ${message.text()}`));
    await page.goto(url.href);
    await drawing(page);
    await hold(page, [OWNER]);
    pages.push(page);
  }
  // The second tab hears of its loss two seconds late, as a tab in the background may, so that the first
  // has told the guard by then and the second finds the owner remembered. Without it the order is a race.
  await pages[1].evaluate(() => {
    const graphics = window.mv.world;
    const emit = graphics.emit.bind(graphics);
    graphics.emit = (name, ...given) => (name === 'lost' ? void setTimeout(() => emit(name, ...given), 2000) : emit(name, ...given));
  });

  // 7.
  const reloaded = pages.map((page) => page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: WAIT_MS }));
  console.log(`     killed the GPU process ${killGpu().join(', ')}, with two tabs drawing the owner`);
  await Promise.all(reloaded);
  for (const page of pages) await drawing(page);
  const once = await guardOf(pages[0], [OWNER]);
  check(once.skipped[0] === 0 && !once.gpu[0] && once.all.length === 0, `the owner is skipped after one loss that two tabs heard: ${once.skipped[0]} ms`);
  check(once.remembered.includes(OWNER), 'the owner drawn at the loss is not remembered');
  console.log('ok   both tabs loaded anew after one loss, and the owner both drew is not skipped');

  // 8.
  await hold(pages[0], [OWNER]);
  console.log(`     killed the GPU process ${killGpu().join(', ')}, with the first tab drawing the owner`);
  await pages[0].waitForFunction(() => document.getElementById('notice')?.textContent.includes('graphics stopped again'), null, { timeout: WAIT_MS });
  const fresh = await context.newPage();
  await fresh.goto(url.href);
  await drawing(fresh);
  const twice = await guardOf(fresh, [OWNER]);
  check(twice.skipped[0] > 9 * 60_000 && twice.gpu[0], `the owner drawn at two losses is not skipped for ten minutes: ${twice.skipped[0]} ms, gpu ${twice.gpu[0]}`);
  console.log(`ok   at a second loss the owner is skipped for ${Math.round(twice.skipped[0] / 1000)} s, for the GPU`);
  check(errors.length === 0, `a page threw: ${errors.join(' | ')}`);
}

let failed = false;
for (const steps of [later, early, tabs]) {
  const browser = await chromium.launch({ args });
  try {
    await steps(browser);
  } catch (error) {
    failed = true;
    console.log(`FAIL ${error.message}`);
  } finally {
    await browser.close();
  }
}
console.log(failed ? 'FAILED' : 'ALL OK');
process.exit(failed ? 1 : 0);
