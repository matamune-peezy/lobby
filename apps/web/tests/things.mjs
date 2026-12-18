// Shared things between real browsers: what one person does in a block is the same for the others there.
//
// A node, a host that serves the yard (./runtime/programs/yard: a ball, a car with two seats and a wall that
// keeps what is shot at it) and one Chromium process for each person, all on loopback. Each case has its own
// host and its own people. A person is moved by their keys, or put somewhere by the test, and everything is
// read from what their page draws: its own mirror of the program's scene, frame by frame. What a copy knows
// and does not draw (whose a thing is, how many shots have landed) the yard says by the places of a few
// boxes under its floor.
//
// Nothing here says what happens between two homes: here a packet is there at once and none is lost.
// Delays, losses and a thousand random games are tried in Node (packages/engine/tests/program-games.test.mjs and
// packages/engine/tests/things.test.mjs).
//
// Cases:
//   sit      Ann sits down and bob sees it. In every frame of his she is drawn once, by the program, and the
//            page draws nobody over her.
//   ball     Ann runs into the ball: bob sees it go without a step over half a metre, and when it lies
//            still both have it in one place to a centimetre. Then both walk into it in one moment, fifty
//            times: each time one of them has it, and both say so.
//   car      Ann drives and bob rides. In every frame of both, both sit in their seats to a centimetre. Then
//            ann's browser is killed: within three seconds bob has the wheel, and the car goes.
//   still    Ann sits at the wheel of the car, which stands, and bob stands by. Neither is sent more
//            than about one packet a second by the other, where it is eight while the car goes, and ann keeps
//            the wheel. She drives off, and bob sees it within half a second.
//   wall     A machine shoots 2,000 times while ann shoots too, and then cat comes. All three have the same
//            wall, brick by brick, and her copy was never silent for a quarter of a second while it heard of
//            the shots.
//   restart  The process the host half runs in is killed in the middle of it all. The next one has the wall
//            whole, and the ball and the car as they were declared, for both, and both are still inside.
//   relayed  `ball` and `wall` again with pages as they are by default, which link through the node alone, and
//            could make no direct connection if they tried (./no-direct.mjs): none tries, and everything goes through
//            the node.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly, and with a dev
// server of this very tree (./web-url.mjs):
//
//   MV_WEB_URL=http://127.0.0.1:<port>/ node apps/web/tests/things.mjs [case ...]
//
// With no case named, all of them run. It needs WebGPU, without which no inside is drawn: CHROMIUM_ARGS gives
// Chromium more flags, MV_NODE says where the node is if not under target/debug, MV_SHOTS names a folder for
// pictures of what the two see, and NODE_PATH leads to `playwright`. Exits 0 if every case passes, 1 otherwise.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { noDirect } from './no-direct.mjs';
import { webUrl } from './web-url.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? resolve(root, 'target'), 'debug/mv-node');
const YARD = resolve(root, 'apps/web/tests/runtime/programs/yard');
const shots = process.env.MV_SHOTS;

const WAIT_MS = 30_000;
const NODE_ID = 'ce'.repeat(32);
/** The corner of the block with the lowest x and z, and the middle of its floor: its box is 30 m wide and deep. */
const CORNER = [17, 17];
const MIDDLE = CORNER.map((side) => side + 15);
/** What the yard has at first (its main.js). */
const BALL = [0, 0.35, 5], CAR = [8, 0, 2], SEATS = [[-0.45, 0.35, 0.1], [0.45, 0.35, 0.1]];

const check = (condition, message) => { if (!condition) throw new Error(message); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// ------------------------------------------------------------------------------------------
// The world: a node, a host, people
// ------------------------------------------------------------------------------------------

/** What ends when the case does, last first. */
const started = [];
async function over() { for (const end of started.splice(0).reverse()) await end(); }

function freePort() {
  return new Promise((done, failed) => {
    const server = createServer();
    server.on('error', failed);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); });
  });
}

async function startNode() {
  check(existsSync(nodeBin), `no node at ${nodeBin}; run: cargo build -p mv-node`);
  const port = await freePort();
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return { child, address: `${NODE_ID}@ws://127.0.0.1:${port}` };
}

/** Serves the yard, with a key and a control socket of its own. Gives the host's process. */
function startHost(node) {
  const own = mkdtempSync(join(tmpdir(), 'mv-things-host-'));
  const child = spawn(process.execPath, [
    resolve(root, 'apps/host/bin/mv-host.mjs'), 'run', YARD, '--node', node, '--corner', CORNER.join(), '--max-visitors', '8',
    '--key', join(own, 'host.key'), '--rtc-bind', '127.0.0.1', '--direct', '--control', join(own, 'control.sock'),
  ], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  started.push(() => { child.kill(); rmSync(own, { recursive: true, force: true }); });
  return child;
}

/** The process a host runs its host half in: the one child of the host that was started with `--frozen-intrinsics`. */
function halfProcess({ pid }) {
  const children = readdirSync(`/proc/${pid}/task`).flatMap((thread) => readFileSync(`/proc/${pid}/task/${thread}/children`, 'utf8').split(' ').filter(Boolean));
  const found = children.filter((child) => readFileSync(`/proc/${child}/cmdline`, 'utf8').includes('--frozen-intrinsics'));
  check(found.length === 1, `the host has ${found.length} processes that run a host half`);
  return Number(found[0]);
}

/**
 * Runs in a page before anything of its own, and keeps from then on what each picture shows (`window.seen`):
 *   frames   the last pictures of the inside, each { at, ms, ball, car, turn, bodies, ghosts, ...what the yard
 *            says }: `at` the moment on the clock all pages here share, `ms` since the one before, places in the
 *            block's frame, `bodies` the people the program draws by their numbers, and `ghosts` how many the
 *            page draws
 *   outs     how often the person was not inside though they had been
 *   gap      the longest time in which the copy answered nothing while its person was inside, in ms, and
 *            `silent`, whether the page ever counted it as a silence
 *   direct   how many direct connections the page has tried to make
 */
function watch() {
  const seen = (window.seen = { frames: [], outs: 0, gap: 0, silent: false, direct: 0 });
  window.RTCPeerConnection = class extends RTCPeerConnection { constructor(...all) { super(...all); seen.direct += 1; } };
  let last, said, entered = false;
  const look = () => {
    const { interiors } = window.mv;
    const here = interiors.list().find(({ state }) => state === 'entered');
    const now = performance.now();
    if (!here) { if (entered) seen.outs += 1; entered = false; last = undefined; return; }
    entered = true;
    const interior = interiors.of(here.host);
    const place = (thing) => [...thing.matrixWorld.elements.slice(12, 15)];
    const one = (name) => interior.scene.getObjectByName(name);
    const says = (name) => place(one(`says ${name}`));
    const [clock, , me] = says('clock');
    if (said === undefined || clock !== said.clock) said = { clock, now };
    else seen.gap = Math.max(seen.gap, now - said.now);
    seen.silent ||= interior.silent();
    const bodies = {};
    let ghosts = 0;
    interior.scene.traverseVisible((thing) => {
      if (thing.name.startsWith('body ')) bodies[thing.name.slice(5)] = { at: place(thing), tall: thing.matrixWorld.elements[5] };
      if (thing.name.startsWith('avatar ')) ghosts += 1;
    });
    const owned = (name) => { const [owner, , mine] = says(name); return { owner, mine: mine === 1 }; };
    const [look, , landed] = says('wall');
    seen.frames.push({
      at: performance.timeOrigin + now, ms: last === undefined ? 0 : now - last, me, bodies, ghosts, clock,
      ball: place(one('ball')), car: place(one('car')), turn: [...one('car').matrixWorld.elements.slice(0, 11)],
      has: { ball: owned('ball'), car: owned('car'), bench: owned('bench') }, look, landed,
    });
    if (seen.frames.length > 4000) seen.frames.shift();
    last = now;
  };
  // The page's ticks begin once its systems are there.
  const wait = setInterval(() => {
    if (!window.mv) return;
    clearInterval(wait);
    const { world } = window.mv, { commit } = world;
    world.commit = function () { commit.call(this); look(); };
  }, 5);
}

/**
 * A person: a browser of their own, with the page in it, standing at [x, z] of the yard. A page that is `relayed`
 * can make no direct connection.
 */
async function person(name, node, [x, z], relayed = false) {
  const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
  started.push(() => browser.close().catch(() => {}));
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await page.addInitScript(watch);
  if (relayed) await page.addInitScript(noDirect);
  const url = new URL(web);
  url.searchParams.set('node', node);
  url.searchParams.set('at', `${MIDDLE[0] + x},${MIDDLE[1] + z}`);
  // One that is not relayed tries the direct way, as the host does.
  if (!relayed) url.searchParams.set('direct', '');
  await page.goto(url.href);
  const one = {
    name, page, errors,
    /** Waits until the last picture passes `is`, and gives it. `what` is the message if none does. */
    async until(what, is, arg, within = WAIT_MS) {
      const found = await page.waitForFunction(`((is, arg) => { const seen = window.seen?.frames.at(-1); return seen && is(seen, arg) && seen; })(${is}, ${JSON.stringify(arg ?? null)})`, null, { timeout: within, polling: 'raf' }).catch(async () => {
        throw new Error(`${name}: ${what}; the last picture is ${JSON.stringify(await page.evaluate(() => [window.seen.frames.at(-1), window.seen.outs, window.mv.programs.list()[0]?.channel]).catch(() => 'of a page that is gone'))}`);
      });
      return found.jsonValue();
    },
    /** A key as a finger presses it: down for some frames, and up for some before the next. */
    async press(key) { await page.keyboard.press(key, { delay: 60 }); await sleep(60); },
    stand: (x, z) => page.evaluate(([x, z]) => { window.mv.world.rig.position.set(x, 0, z); }, [MIDDLE[0] + x, MIDDLE[1] + z]),
    face: (yaw, pitch = 0) => page.evaluate(([yaw, pitch]) => window.mv.player.face(yaw, pitch), [yaw, pitch]),
    /** Every picture since a moment. */
    since: (at) => page.evaluate((at) => window.seen.frames.filter((frame) => frame.at >= at), at),
    seen: () => page.evaluate(() => ({ ...window.seen, frames: undefined })),
    async shoot(what) { if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `things-${what}-${name}.png`) }); } },
    /** Ends the browser as a crash would. */
    async kill() {
      const { processInfo } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo');
      process.kill(processInfo.find(({ type }) => type === 'browser').id, 'SIGKILL');
    },
  };
  return one;
}

/** Ann and bob in the yard, welcomed and each drawn to the other by the program. */
async function pair(node, relayed) {
  const host = startHost(node);
  const [ann, bob] = await Promise.all([person('ann', node, [-4, 8], relayed), person('bob', node, [-2, 8], relayed)]);
  const backend = await ann.page.waitForFunction(() => window.mv?.world.backend, null, { timeout: WAIT_MS });
  check(await backend.jsonValue() === 'webgpu', 'without WebGPU no inside is drawn, and nothing of this can be shown');
  const met = ({ me, bodies, ghosts }) => me > 0 && Object.keys(bodies).length === 1 && ghosts === 0;
  const [{ me: a }, { me: b }] = await Promise.all([ann, bob].map((one) => one.until('is not in the yard with the other', met, null, 2 * WAIT_MS)));
  ann.id = a; bob.id = b;
  return { host, ann, bob };
}

/** What went wrong in a page, which is nothing. */
async function fine(...people) {
  for (const { name, errors } of people) check(errors.length === 0, `${name}'s page: ${errors.join('; ')}`);
}

const numbers = (list, digits = 2) => { const sorted = [...list].sort((a, b) => a - b); return { most: +(sorted.at(-1) ?? 0).toFixed(digits), median: +(sorted[sorted.length >> 1] ?? 0).toFixed(digits) }; };

// ------------------------------------------------------------------------------------------
// The cases
// ------------------------------------------------------------------------------------------

async function sit(node) {
  const { ann, bob } = await pair(node);
  const from = (await bob.until('has no picture', () => true)).at;
  const stands = await bob.until('does not see ann stand', ({ bodies }, id) => bodies[id]?.tall > 0.99, ann.id);
  await bob.stand(-4, 5);
  await bob.face(Math.PI);
  await sleep(500);
  await bob.shoot('stands');
  await ann.press('KeyC');
  await bob.until('does not see ann sit', ({ bodies }, id) => bodies[id]?.tall < 0.61, ann.id);
  await sleep(300);
  await bob.shoot('sits');
  await ann.press('KeyC');
  await bob.until('does not see ann stand up', ({ bodies }, id) => bodies[id]?.tall > 0.99, ann.id);
  const frames = await bob.since(from);
  const wrong = frames.filter(({ bodies, ghosts }) => Object.keys(bodies).length !== 1 || ghosts !== 0);
  check(wrong.length === 0, `of ${frames.length} pictures of bob's, ann was not drawn once by the program and not by the page in ${wrong.length}: ${JSON.stringify(wrong[0])}`);
  check(apart(stands.bodies[ann.id].at, [-4, 0, 8]) < 0.02, `bob sees ann at ${stands.bodies[ann.id].at}`);
  await fine(ann, bob);
  return `down and up again, and ann drawn once, by the program alone, in all of bob's ${frames.length} pictures`;
}

/**
 * Puts somebody beside the ball as their own page shows it, at a moment, so that they walk into it towards the
 * middle of the yard. The ball may lie against a wall: nobody is put beyond it, which would be out of the block.
 */
function runInto([at, side, middle]) {
  setTimeout(() => {
    const { ball } = window.seen.frames.at(-1);
    const long = Math.hypot(ball[0], ball[2]) || 1, x = ball[0] / long, z = ball[2] / long;
    const inside = (at) => Math.max(-14.7, Math.min(14.7, at));
    window.mv.world.rig.position.set(middle[0] + inside(ball[0] + x * 0.45 - z * side), 0, middle[1] + inside(ball[2] + z * 0.45 + x * side));
  }, at - Date.now());
}

async function ball(node, relayed = false) {
  const { ann, bob } = await pair(node, relayed);
  const begins = (await bob.until('does not have the ball where it begins', ({ ball }, at) => Math.hypot(ball[0] - at[0], ball[2] - at[2]) < 0.01, BALL)).at;
  // Ann runs into it. Bob watches.
  await ann.stand(0, 7);
  await bob.stand(-3, 3);
  await bob.face(-Math.PI / 2 - 0.4);
  await ann.page.keyboard.down('ShiftLeft');
  await ann.page.keyboard.down('KeyW');
  await ann.until('did not kick the ball', ({ has }) => has.ball.owner !== 0 && has.ball.mine);
  for (const key of ['KeyW', 'ShiftLeft']) await ann.page.keyboard.up(key);
  await sleep(250);
  await bob.shoot('ball');
  const still = async () => {
    // It lies still for both once neither has seen it move for half a second.
    for (const one of [ann, bob]) {
      await one.page.waitForFunction(() => { const { frames } = window.seen, now = frames.at(-1), then = frames.findLast(({ at }) => at < now.at - 500); return then && Math.hypot(...now.ball.map((value, n) => value - then.ball[n])) < 1e-4; }, null, { timeout: WAIT_MS });
    }
    const [a, b] = await Promise.all([ann, bob].map(async (one) => one.until('has no picture', () => true)));
    check(a.has.ball.owner === b.has.ball.owner && a.has.ball.mine !== b.has.ball.mine || a.has.ball.owner === 0, `the ball is at rest, and whose it is: ${JSON.stringify([a.has.ball, b.has.ball])}`);
    const off = apart(a.ball, b.ball);
    check(off < 0.01, `the ball lies still and the two have it ${off.toFixed(3)} m apart: ${a.ball} and ${b.ball}`);
    return off;
  };
  const first = await still();
  const frames = await bob.since(begins), steps = frames.slice(1).map(({ ball }, n) => apart(ball, frames[n].ball));
  const went = apart(frames.at(-1).ball, BALL);
  check(went > 1.5, `the ball went ${went.toFixed(2)} m, so nothing was seen`);
  check(Math.max(...steps) < 0.5, `bob saw the ball go ${Math.max(...steps).toFixed(2)} m from one picture to the next`);

  // Both in one moment.
  const rounds = [];
  for (let round = 0; round < 50; round++) {
    const at = Date.now() + 120;
    await Promise.all([ann, bob].map((one, n) => one.page.evaluate(runInto, [at, n === 0 ? 0.2 : -0.2, MIDDLE])));
    await sleep(120);
    const agree = async () => {
      const [a, b] = await Promise.all([ann, bob].map((one) => one.page.evaluate(() => { const { has, me } = window.seen.frames.at(-1); return { ...has.ball, me }; })));
      return a.owner === b.owner && [a.me, b.me].includes(a.owner) && a.mine === (a.owner === a.me) && b.mine === (b.owner === b.me);
    };
    const by = Date.now() + 5000;
    await sleep(400);
    while (!(await agree())) { check(Date.now() < by, `round ${round}: the two never agreed whose the ball is`); await sleep(30); }
    // For how long both had it on their own screens.
    const all = await Promise.all([ann, bob].map((one) => one.since(at)));
    const mine = all.map((frames) => frames.filter(({ has }) => has.ball.mine));
    const both = mine[0].filter(({ at }) => mine[1].some((other) => Math.abs(other.at - at) < 12)).length;
    rounds.push({ both, owner: all[0].at(-1).has.ball.owner });
    // Out of its way again.
    await Promise.all([ann.stand(-6, 10), bob.stand(6, 10)]);
    await sleep(80);
  }
  const contested = rounds.filter(({ both }) => both > 0).length, anns = rounds.filter(({ owner }) => owner === ann.id).length;
  check(contested >= 10, `the two had the ball in one moment in ${contested} of 50 rounds only, so this shows little`);
  const last = await still();
  const tried = await Promise.all([ann, bob].map((one) => one.seen()));
  check(tried.every(({ outs }) => outs === 0), `ann was out of the yard ${tried[0].outs} times and bob ${tried[1].outs}`);
  if (relayed) await allRelayed([ann, bob], tried);
  await fine(ann, bob);
  return `kicked, it went ${went.toFixed(1)} m and at most ${Math.max(...steps).toFixed(2)} m from one picture to the next (pictures ${JSON.stringify(numbers(frames.map(({ ms }) => ms), 0))} ms apart), and lies ${(first * 1000).toFixed(1)} mm apart; of 50 kicks in one moment ann had ${anns} and bob ${50 - anns}, both believed it was theirs for a while in ${contested}, and both agreed each time; ${(last * 1000).toFixed(1)} mm apart at the end`;
}

async function car(node) {
  const { ann, bob } = await pair(node);
  await ann.stand(CAR[0] - 1.5, CAR[2]);
  await bob.stand(CAR[0] - 1.5, CAR[2] + 1);
  await ann.press('KeyE');
  for (const one of [ann, bob]) await one.until('does not have ann at the wheel', ({ has }, id) => has.car.owner === id, ann.id);
  await bob.press('KeyE');
  for (const one of [ann, bob]) await one.until('does not have bob beside her', ({ has }, id) => has.bench.owner === id, bob.id);
  for (const one of [ann, bob]) await one.until('does not draw two people in the car', ({ bodies }) => Object.keys(bodies).length === 2);
  const from = (await ann.until('has no picture', () => true)).at;
  // Round the yard, in one long bend.
  await ann.page.keyboard.down('KeyW');
  await sleep(500);
  await ann.page.keyboard.down('KeyA');
  await sleep(1500);
  await bob.shoot('rides');
  await ann.shoot('drives');
  await sleep(1500);
  const told = [];
  for (const one of [ann, bob]) {
    const frames = (await one.since(from)).filter(({ bodies }) => Object.keys(bodies).length === 2);
    const off = frames.flatMap(({ car, turn, bodies }) => [ann, bob].map(({ id }, n) => {
      const [x, y, z] = SEATS[n], seat = [0, 1, 2].map((k) => car[k] + turn[k] * x + turn[4 + k] * y + turn[8 + k] * z);
      return apart(bodies[id].at, seat);
    }));
    const steps = frames.slice(1).map(({ car }, n) => apart(car, frames[n].car)), way = steps.reduce((sum, step) => sum + step, 0);
    check(Math.max(...off) < 0.01, `${one.name} saw somebody ${Math.max(...off).toFixed(3)} m from their seat`);
    check(way > 8, `${one.name} saw the car go ${way.toFixed(1)} m`);
    told.push(`${one.name} saw both within ${(Math.max(...off) * 1000).toFixed(2)} mm of their seats in ${frames.length} pictures over ${way.toFixed(0)} m, at most ${Math.max(...steps).toFixed(2)} m from one picture to the next`);
  }

  const dies = Date.now();
  await ann.kill();
  const free = await bob.until('still has ann at the wheel', ({ has }) => has.car.owner === 0, null, 5000);
  const stood = free.car;
  // Out of the seat beside, and in at the wheel. He waits to see himself out: where one browser is killed, the
  // pictures of the others on the same computer stand still for a moment, and a press shorter than that is none.
  await bob.press('KeyE');
  await bob.until('does not get out', ({ has }) => !has.bench.mine, null, 5000);
  await bob.press('KeyE');
  const has = await bob.until('does not get the wheel', ({ has }) => has.car.mine && has.car.owner > 0, null, 5000);
  const took = has.at - dies;
  check(took < 3000, `bob had the wheel ${took.toFixed(0)} ms after ann's browser was killed`);
  await bob.page.keyboard.down('KeyS');
  await bob.until('presses a key at the wheel and the car does not go', ({ car }, stood) => Math.hypot(car[0] - stood[0], car[2] - stood[2]) > 1, stood);
  await bob.page.keyboard.up('KeyS');
  await fine(bob);
  return `${told.join('; ')}. Ann's browser killed: the wheel was free after ${(free.at - dies).toFixed(0)} ms, and bob had it after ${took.toFixed(0)} and drove`;
}

async function still(node) {
  const { ann, bob } = await pair(node);
  await ann.stand(CAR[0] - 1.5, CAR[2]);
  await ann.press('KeyE');
  await bob.until('does not have ann at the wheel', ({ has }, id) => has.car.owner === id, ann.id);
  // How many poses each is sent by the other: the host stands on the street and sends them its own.
  for (const { page } of [ann, bob]) {
    await page.evaluate(() => { window.poses = 0; const { host } = [...window.mv.entities.blocks.values()][0]; window.mv.engine.network.on('peerPose', (peer) => { if (peer !== host) window.poses += 1; }); });
  }
  const within = async (seconds) => {
    const count = () => Promise.all([ann, bob].map(({ page }) => page.evaluate(() => window.poses)));
    const before = await count();
    await sleep(seconds * 1000);
    return (await count()).map((now, n) => (now - before[n]) / seconds);
  };
  await sleep(3000);
  const quiet = await within(8);
  check(quiet.every((each) => each > 0.8 && each < 1.3), `with nothing moving ann was sent ${quiet[0]} and bob ${quiet[1]} packets a second`);
  const { has, car } = await bob.until('has no picture', () => true);
  check(has.car.owner === ann.id, 'ann lost the wheel by standing still');
  const from = Date.now();
  await ann.page.keyboard.down('KeyW');
  const goes = await bob.until('does not see the car go', ({ car }, stood) => Math.hypot(car[0] - stood[0], car[2] - stood[2]) > 0.02, car);
  check(goes.at - from < 500, `bob saw the car go ${(goes.at - from).toFixed(0)} ms after ann put her foot down`);
  const moving = await within(2);
  check(moving[1] > 7 && moving[0] < 1.6, `with ann driving she was sent ${moving[0]} and bob ${moving[1]} packets a second`);
  await ann.page.keyboard.up('KeyW');
  await fine(ann, bob);
  return `with nothing moving ann was sent ${quiet[0]} and bob ${quiet[1]} packets a second, and ann kept the wheel; bob saw her drive off after ${(goes.at - from).toFixed(0)} ms, and was sent ${moving[1]} a second then`;
}

async function wall(node, relayed = false) {
  const { ann, bob } = await pair(node, relayed);
  await ann.stand(0, -4);
  await bob.stand(-3, 2);
  await bob.face(0);
  // Ann shoots by hand, before, while and after the machine does.
  const shoot = async (times) => { for (let n = 0; n < times; n++) { await ann.face(0.3 - 0.1 * n, 0.05 * n); await ann.press('KeyF'); } };
  await shoot(4);
  await ann.press('KeyG');
  await shoot(4);
  const landed = (one, count) => one.until(`has not seen ${count} shots land`, ({ landed }, count) => landed === count, count, 2 * WAIT_MS);
  const pressed = Date.now();
  for (const one of [ann, bob]) await landed(one, 2008);
  const took = Date.now() - pressed;
  await bob.shoot('wall');
  const cat = await person('cat', node, [2, 4], relayed);
  const came = await cat.until('is not in the yard', () => true, null, 2 * WAIT_MS);
  const all = await landed(cat, 2008);
  await shoot(2);
  for (const one of [ann, bob, cat]) await landed(one, 2010);
  const looks = await Promise.all([ann, bob, cat].map(async (one) => (await one.until('has no picture', () => true)).look));
  check(looks[0] > 0 && looks.every((look) => look === looks[0]), `the three walls are ${looks}`);
  await cat.shoot('wall');
  const heard = await Promise.all([ann, bob, cat].map((one) => one.seen()));
  for (const [n, { gap, silent }] of heard.entries()) check(gap < 250 && !silent, `the copy of ${['ann', 'bob', 'cat'][n]} answered nothing for ${gap.toFixed(0)} ms`);
  if (relayed) await allRelayed([ann, bob, cat], heard);
  await fine(ann, bob, cat);
  return `2,000 shots were on both walls ${(took / 1000).toFixed(1)} s later; cat had all of them ${((all.at - came.at) / 1000).toFixed(1)} s after her first picture, and the longest her copy was silent was ${heard[2].gap.toFixed(0)} ms (the others ${heard.slice(0, 2).map(({ gap }) => gap.toFixed(0)).join(' and ')}); three equal walls, also after two more shots`;
}

async function restart(node) {
  const { host, ann, bob } = await pair(node);
  // The ball and the car are somewhere else, and the wall has holes.
  await ann.page.evaluate(runInto, [Date.now() + 50, 0, MIDDLE]);
  await bob.until('does not see the ball go', ({ ball }, at) => Math.hypot(ball[0] - at[0], ball[2] - at[2]) > 1, BALL);
  await ann.stand(CAR[0] - 1.5, CAR[2]);
  await ann.press('KeyE');
  await bob.until('does not have ann at the wheel', ({ has }, id) => has.car.owner === id, ann.id);
  await ann.page.keyboard.down('KeyW');
  await bob.until('does not see the car go', ({ car }, at) => Math.hypot(car[0] - at[0], car[2] - at[2]) > 2, CAR);
  await bob.press('KeyG');
  for (const one of [ann, bob]) await one.until('has not seen the shots land', ({ landed }) => landed === 2000);
  // Ann has the wheel and her foot down when the host half goes.
  process.kill(halfProcess(host), 'SIGKILL');
  const gone = Date.now();
  for (const one of [ann, bob]) await one.until('does not hear that the host half is gone', ({ me }) => me === 0);
  await ann.page.keyboard.up('KeyW');
  const whole = ({ me, landed, look, ball, car, has }, [B, C]) => me > 0 && landed === 0 && look === 0
    && Math.hypot(ball[0] - B[0], ball[2] - B[2]) < 0.01 && Math.hypot(car[0] - C[0], car[2] - C[2]) < 0.01 && has.car.owner === 0 && has.ball.owner === 0;
  const back = [];
  for (const one of [ann, bob]) back.push(await one.until('does not have everything as at first', whole, [BALL, CAR]));
  const [a, b] = await Promise.all([ann, bob].map((one) => one.seen()));
  check(a.outs + b.outs === 0, `ann was thrown out ${a.outs} times and bob ${b.outs}`);
  // And it is played on: the next run shares as the one before did.
  await ann.page.evaluate(runInto, [Date.now() + 50, 0, MIDDLE]);
  await bob.until('does not see the ball go after the restart', ({ ball }, at) => Math.hypot(ball[0] - at[0], ball[2] - at[2]) > 1, BALL);
  await fine(ann, bob);
  return `the wall whole, the ball and the car as declared for both ${back.map(({ at }) => `${((at - gone) / 1000).toFixed(1)} s`).join(' and ')} after the host half was killed, both inside all the while, and the ball goes again`;
}

/** Checks that each of `people`, whose pages link through nodes alone, neither tried a direct connection nor made one. */
async function allRelayed(people, seen) {
  const refused = await Promise.all(people.map(({ page }) => page.evaluate(() => window.__refused)));
  check(refused.every((n) => n === 0) && seen.every(({ direct }) => direct === 0), `the pages were refused ${refused} direct connections and made ${seen.map(({ direct }) => direct)}`);
}

async function relayed(node) {
  const first = await ball(node, true);
  await over();
  return [`ball: ${first}`, `wall: ${await wall(node, true)}`].join('\n        ');
}

// ------------------------------------------------------------------------------------------

const cases = { sit, ball, car, still, wall, restart, relayed };
const named = process.argv.slice(2);
const none = named.find((name) => !(name in cases));
if (none !== undefined) {
  console.error(`no case is called ${none}; there are: ${Object.keys(cases).join(', ')}`);
  process.exit(1);
}
const web = await webUrl();
let failed = false;
for (const [name, run] of Object.entries(cases)) {
  if (named.length > 0 && !named.includes(name)) continue;
  const node = await startNode();
  try {
    console.log(`ok    ${name}: ${await run(node.address)}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
  await over();
  node.child.removeAllListeners('exit');
  node.child.kill();
}
process.exit(failed ? 1 : 0);
