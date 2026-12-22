// A person's own block, placed and hosted by the page they walk around in (packages/engine/systems/ClientPlacing.ts
// and ClientOwnBlock.ts), with nothing called that a person could not press.
//
// It launches headless Chromium, a private node and a dev server of its own, each on a free port of 127.0.0.1.
//
// Cases:
//   avatar    A guest edits a private folder, wears the result and is seen by a second page at both levels of detail.
//   avatarImport  A browser without live folders can import an avatar once.
//   mount     The same folder has the files of a mount: each save is ridden at once and seen by a second page, a bad one is
//             explained in the folder and on the tablet, and the mount is there again when the page is.
//   mountImport   A browser without live folders can import the two files.
//   draw      Somebody opens the tablet's page, draws a box on the ground with the mouse, makes it higher with the
//             wheel and takes it with Enter. It stands where it was drawn, as large as it was drawn, with its door
//             towards them. They are let into it, and so is somebody else, who sees nobody stand in its middle.
//   touch     The same on a phone, with the buttons of the bar.
//   cancel    Escape and the button end it, and nothing is left in the scene nor of the keys.
//   again     The page is loaded again: the block is there again where it stood, without a word. Taken down it goes
//             for others too, and stays down through another load.
//   folder    A folder is opened: an empty one is given the files and the guides. A change is served, one that is broken
//             is not and is said in the folder and on the tablet, and another size puts the block up anew.
//   library   Create, rename, switch, back up, import and forget blocks while another person watches.
//   migration A browser with the old single block gets a library and puts it up in the same place.
//   recovery  A bad edit, a bad first reading, a repair, and forgetting a block with another tab waiting.
//   shared    A folder is picked once, as in a browser that opens none: the plate (packages/engine/tests/blocks/plate),
//             whose program keeps at the host what its visitors share. The tab runs that half: somebody steps on the
//             plate, the lamp comes on for another, and whoever comes later finds it on.
//   tabs      A second tab of the same browser waits, and takes the block over once the first has closed.
//   online    Keep it online gives a key file, which apps/host/bin/mv-host.mjs runs the block with. It waits while the
//             page holds the block, takes it over at the same place once the page takes it down, as the same person,
//             and the page says so; somebody else sees it there.
//
// The browser asks nobody for a folder here: `showDirectoryPicker` gives a directory of the browser's own file system.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   node apps/web/tests/own-block.mjs [case ...]
//
// MV_NODE, MV_WEB_URL, MV_SHOTS, NODE_PATH and CHROMIUM_ARGS are as in page.mjs. An inside needs WebGPU.
// Exits 0 if every case passes, 1 otherwise.

import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { freePort } from '../../../packages/engine/tests/node.mjs';
import { TREE, webUrl } from './web-url.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node');
const NODE_ID = 'cd'.repeat(32);
const WAIT_MS = 30_000;
const shots = process.env.MV_SHOTS;

const children = [];
process.on('exit', () => children.forEach((child) => child.kill()));
setTimeout(() => {
  console.error('The test took over ten minutes');
  process.exit(1);
}, 600_000).unref();

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function startNode() {
  const port = await freePort();
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('error', failed);
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return `${NODE_ID}@ws://127.0.0.1:${port}`;
}

/** The dev server MV_WEB_URL names, or one of its own that watches no files and has its own cache, as in page.mjs. */
async function startWeb() {
  if (process.env.MV_WEB_URL) return { url: await webUrl(), close: async () => {} };
  const { createServer: createVite } = await import('vite');
  const root = join(TREE, 'apps/web');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-own-block-test-'));
  const vite = await createVite({
    root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error',
    plugins: [{
      name: 'mv-test-alone',
      configResolved(config) { config.server.watch = null; },
      // A local tool publishes the loopback ports that answer it.
      configureServer(server) {
        server.middlewares.use((request, _response, next) => (request.headers['user-agent'] === 'devhub' ? request.socket.destroy() : next()));
      },
    }],
    server: { port: await freePort(), strictPort: true },
  });
  await vite.listen();
  return { url: `http://127.0.0.1:${vite.config.server.port}/`, close: async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  } };
}

/** The browser contexts the case that is running has opened, and what their pages threw. */
const contexts = [];
const errors = [];

/** A person with a browser of their own. */
async function person({ phone = false } = {}) {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 }, hasTouch: phone, isMobile: phone,
    reducedMotion: 'reduce', deviceScaleFactor: shots ? 2 : 1, permissions: ['clipboard-read', 'clipboard-write'],
  });
  contexts.push(context);
  // What stands for the folder the person picks: one of the browser's own, which a page may read without being asked.
  await context.addInitScript(() => {
    // A block's program runs in a frame that has no storage.
    if (window.top !== window) return;
    localStorage.setItem('lobby.tour', 'done');
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('garden', { create: true });
  });
  return context;
}

const ready = (page) => page.waitForFunction(() => window.mv && !document.body.classList.contains('loading') && mv.engine.network.nodes().some((node) => node.ready), null, { timeout: WAIT_MS });

async function open(context, at) {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  const url = new URL(web.url);
  for (const [name, value] of new URLSearchParams(process.env.MV_WEB_QUERY ?? '')) url.searchParams.set(name, value);
  url.searchParams.set('node', node);
  url.searchParams.set('at', at);
  await page.goto(url.href);
  await ready(page);
  return page;
}

async function shot(page, name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Once the outside of the block has faded in.
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const until = (page, what, test, argument, ms = WAIT_MS) => page.waitForFunction(test, argument, { timeout: ms }).catch(async () => {
  const how = await page.evaluate(() => JSON.stringify({ own: mv.engine.ownBlock.status(), placing: mv.engine.placing.status(), interiors: mv.interiors.list(), panel: document.getElementById('hud').textContent })).catch(String);
  throw new Error(`${what}: not within ${ms / 1000} s: ${how}`);
});

const status = (page) => page.evaluate(() => mv.engine.ownBlock.status());
const up = (page) => until(page, 'the own block is up', () => mv.engine.ownBlock.status().state === 'up');
/**
 * Somebody sees a block, comes to its door and is let into it: its inside is ready. `box` says which block it has
 * to be. They stand still one metre in front of its wall at the highest z, where its inside is got ready
 * (packages/engine/extras/block/Doorstep.ts).
 */
async function seen(page, box) {
  const listed = (box) => [...mv.entities.blocks.values()].some(({ min, size }) => String([min.x, min.z, size.x, size.z, size.y]) === String(box));
  await until(page, `a block at ${box} is seen`, listed, box);
  await page.evaluate((box) => {
    const { min, size } = [...mv.entities.blocks.values()].find(({ min, size }) => String([min.x, min.z, size.x, size.z, size.y]) === String(box));
    mv.player.body.reset(mv.player.body.position.clone().set(min.x + size.x / 2, 0, min.z + size.z + 1));
  }, box);
  await until(page, `a block at ${box} is seen and its inside ready`, (box) => {
    const block = [...mv.entities.blocks.values()].find(({ min, size }) => String([min.x, min.z, size.x, size.z, size.y]) === String(box));
    return block && mv.outsides.list().some(({ host }) => host === block.host) && mv.interiors.list().some(({ host, state }) => host === block.host && ['ready', 'entered'].includes(state));
  }, box);
}

const gone = (page) => until(page, 'no block is seen', () => mv.entities.blocks.size === 0);

async function panel(page) {
  // Whoever has their mouse in the world has no pointer to press a button with.
  const [there, locked] = await page.evaluate(() => [document.getElementById('holder').open, document.pointerLockElement !== null]);
  if (!there) await (locked ? page.keyboard.press('Tab') : page.click('#tablet'));
  if (await page.isVisible('#home')) await page.click('#home');
  await page.click('nav [aria-controls=own]');
}

const face = (page, yaw, pitch) => page.evaluate(([yaw, pitch]) => mv.player.face(yaw, pitch), [yaw, pitch]);

/** Draws a box with the mouse, as somebody does who holds it and turns their look. */
async function drawn(page, from, to) {
  await panel(page);
  await page.click('#own-place');
  await until(page, 'the page has the mouse', () => document.pointerLockElement !== null && mv.engine.placing.active);
  await face(page, ...from);
  await page.waitForTimeout(700);
  await page.mouse.down();
  await page.waitForTimeout(50);
  await face(page, ...to);
  await page.waitForTimeout(400);
}

async function draw() {
  const ann = await open(await person(), '32,58');
  await drawn(ann, [0.3, -0.55], [-0.35, -0.25]);
  check((await ann.evaluate(() => mv.engine.placing.status().phase)) === 'draw', 'the box is not being drawn while the mouse is held');
  await shot(ann, 'drawing');
  await ann.mouse.up();
  await ann.waitForTimeout(100);
  const before = await ann.evaluate(() => mv.engine.placing.status());
  check(before.phase === 'stands', `the box does not stand once the mouse is let go: ${before.phase}`);
  // The look goes on, and the box stays.
  await face(ann, 1.2, -0.1);
  await ann.waitForTimeout(100);
  check(String((await ann.evaluate(() => mv.engine.placing.status())).size) === String(before.size), 'the box that stands follows the look');
  await face(ann, 0, -0.3);
  await ann.waitForTimeout(600);
  const distance = () => ann.evaluate(() => mv.world.view.position.distanceTo(mv.world.rig.position));
  const zoomed = await distance();
  for (let turn = 0; turn < 3; turn++) await ann.mouse.wheel(0, -100);
  await ann.waitForTimeout(200);
  const higher = await ann.evaluate(() => mv.engine.placing.status());
  check(higher.size[2] > before.size[2], `the wheel did not make it higher: ${before.size} and ${higher.size}`);
  check(Math.abs((await distance()) - zoomed) < 0.1, `the wheel moved the camera as well, from ${zoomed} m to ${await distance()} m`);
  await shot(ann, 'stands');
  await ann.keyboard.press('Enter');
  await up(ann);
  const { box } = await status(ann);
  check(String([box[2], box[3], box[4]]) === String(higher.size), `it was drawn as ${higher.size} and stands as ${box}`);
  check(box[2] >= 8 && box[3] >= 8, `what was drawn came out small: ${box}`);
  await shot(ann, 'far');
  await seen(ann, box);
  const front = await ann.evaluate(async () => {
    const program = mv.content.list()[0];
    return program && mv.engine.ownBlock.key === program.host;
  });
  check(front, 'the block that is seen is not the one this page hosts');
  await shot(ann, 'up');

  const bob = await open(await person(), '34,50');
  await seen(bob, box);
  await until(ann, 'the tablet knows of the visitor', () => mv.engine.ownBlock.status().visitors === 1);
  // Ann is there herself, so the figure her host sends is not drawn, with bob and with her.
  for (const [who, page] of [['ann', ann], ['bob', bob]]) {
    const shown = await page.evaluate(() => {
      const { blocks, people } = mv.entities;
      return [...blocks.keys()].filter((host) => people.get(host)?.avatar.object.visible && people.get(host)?.drawn()).length;
    });
    check(shown === 0, `${who} sees a figure stand in the block of somebody who walks around`);
  }
  // In through the wall.
  await face(ann, 0, 0);
  await ann.keyboard.down('w');
  await until(ann, 'the person walks into their block', () => mv.interiors.drawn !== undefined);
  await ann.keyboard.up('w');
  await panel(ann);
  check(await ann.locator('#own-place').isHidden(), 'a place is offered inside a block');
  await shot(ann, 'inside');
  return `drawn and stands as ${box.slice(2).join(' x ')} m at ${box.slice(0, 2)}`;
}

async function touch() {
  const ann = await open(await person({ phone: true }), '32,58');
  await panel(ann);
  await shot(ann, 'phone-tablet');
  await ann.tap('#own-place');
  await until(ann, 'the bar is there', () => !document.getElementById('placing').hidden);
  await face(ann, 0.3, -0.55);
  await ann.waitForTimeout(700);
  await ann.tap('#placing-draw');
  await face(ann, -0.35, -0.25);
  await ann.waitForTimeout(400);
  await shot(ann, 'phone-drawing');
  check(await ann.locator('#placing-take').isDisabled(), 'a box that is being drawn can be taken');
  await ann.tap('#placing-draw');
  await ann.tap('#placing-higher');
  const { size } = await ann.evaluate(() => mv.engine.placing.status());
  await ann.tap('#placing-take');
  await up(ann);
  const { box } = await status(ann);
  check(String([box[2], box[3], box[4]]) === String(size), `it was drawn as ${size} and stands as ${box}`);
  await seen(ann, box);
  await shot(ann, 'phone-up');
  return `${size.join(' x ')} m`;
}

async function cancel() {
  const ann = await open(await person(), '32,58');
  const left = () => ann.evaluate(() => ({ active: mv.engine.placing.active, ghosts: mv.stage.scene.children.filter(({ name }) => name === 'placing').length, bar: !document.getElementById('placing').hidden, own: mv.engine.ownBlock.status().state }));
  const none = JSON.stringify({ active: false, ghosts: 0, bar: false, own: 'none' });
  await panel(ann);
  await ann.click('#own-place');
  check((await left()).active, 'placing did not begin');
  // A browser under test is sent its keys past the part that ends the lock.
  await ann.evaluate(() => document.exitPointerLock());
  await ann.waitForTimeout(400);
  check(JSON.stringify(await left()) === none, `Escape left ${JSON.stringify(await left())}`);
  await panel(ann);
  await ann.click('#own-place');
  await ann.waitForTimeout(100);
  // A press without a drawing leaves the box that followed the look, and the mouse can then be had for the buttons.
  await ann.evaluate(() => mv.player.face(0, -0.4));
  await ann.waitForTimeout(100);
  await ann.evaluate(() => { mv.engine.placing.press(); mv.engine.placing.press(); });
  check(String((await ann.evaluate(() => mv.engine.placing.status().size)).slice(0, 2)) === '12,12', 'a press without a drawing made another box');
  await ann.evaluate(() => document.exitPointerLock());
  await ann.waitForTimeout(400);
  check((await left()).active, 'the Escape that gives the mouse back ended a box that stood');
  await ann.click('#placing-cancel');
  check(JSON.stringify(await left()) === none, `the button left ${JSON.stringify(await left())}`);
  await ann.keyboard.down('w');
  await until(ann, 'the keys are the person\'s again', () => mv.player.body.position.z < 57);
  await ann.keyboard.up('w');
}

async function quick(page) {
  await page.evaluate(() => mv.engine.ownBlock.place([26, 26, 12, 12, 6], '+z'));
  await up(page);
  return (await status(page)).box;
}

async function again() {
  const context = await person();
  const ann = await open(context, '32,43');
  const bob = await open(await person(), '34,44');
  const box = await quick(ann);
  await seen(bob, box);
  await ann.reload();
  await ready(ann);
  await up(ann);
  check(String((await status(ann)).box) === String(box), `it stood at ${box} and came back at ${(await status(ann)).box}`);
  await seen(ann, box);
  await seen(bob, box);
  await panel(ann);
  await shot(ann, 'tablet');
  await ann.click('#own-down');
  await Promise.all([gone(ann), gone(bob)]);
  await ann.reload();
  await ready(ann);
  await until(ann, 'the block is known to be down', () => mv.engine.ownBlock.status().state === 'down');
  await panel(ann);
  await ann.click('#own-up');
  await up(ann);
  await seen(bob, box);
}

async function avatarImport() {
  const context = await person({ phone: true });
  await context.addInitScript(() => { delete window.showDirectoryPicker; });
  const page = await open(context, '32,43');
  await page.click('#tablet');
  await page.click('#avatar-tab');
  check(await page.textContent('#avatar-folder') === 'Import avatar.json', 'no one-time import option');
  await page.click('#avatar-copy');
  const guide = await page.inputValue('#avatar-message');
  check(guide.includes('triangle') && guide.includes('rightHand') && guide.includes('32 KiB') && !guide.includes('build.mjs') && !guide.includes('avatar-status.txt'), 'missing stand-alone prompt');
  const file = json => page.setInputFiles('#avatar-file', {
    name: 'avatar.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)),
  });
  await file([['head', '#ff9922', 'gem', 0, 100, 0, 250, 250, 250]]);
  await page.click('#avatar-wear');
  await until(page, 'one-time import worn', () => mv.player.avatar?.design?.triangles === 8);
  await file([['head', '#ff9922', 'invalid']]);
  await until(page, 'bad import explained', () => document.querySelector('#avatar-said').textContent.includes('shape'));
  check(await page.evaluate(() => mv.player.avatar?.design?.triangles === 8), 'bad import replaced worn avatar');
  await shot(page, 'avatar-import');
}

const BOARD = { parts: [['body', '#33ddaa', 'hull', 0, 500, -900, 100, 100, 0, 500, 900, 900, 200]], rider: { seat: [0, 700, 0] } };
const HOVER = 'function ride(me, keys, dt) { me.fly = true; me.velocity.y = damp(me.velocity.y, 3 - me.position.y, 4, dt); }';

async function mount() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '32,48');
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  check(await ann.locator('#mount-preview canvas').count() === 0, 'the mount is drawn before anybody looks at it');
  await ann.click('.pages [aria-controls=mount]');
  check(await ann.locator('#mount-preview canvas').count() === 1, 'there is no picture of the mount');
  check(await ann.isHidden('#mount-kinds button:nth-child(2)'), 'a mount of their own is offered before there is one');
  await ann.click('#mount-folder');
  await until(ann, 'the prompt was copied', () => document.querySelector('#mount-said').textContent.includes('copied'));
  const prompt = await ann.evaluate(() => navigator.clipboard.readText());
  check(prompt.includes('"garden"') && prompt.includes('MOUNT.md') && prompt.includes('me.velocity'), 'missing prompt');
  const read = (path) => ann.evaluate(async (path) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    return (await (await folder.getFileHandle(path)).getFile()).text();
  }, path).catch(() => '');
  const edit = (path, text) => ann.evaluate(async ([path, text]) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    const out = await (await folder.getFileHandle(path)).createWritable();
    await out.write(text);
    await out.close();
  }, [path, text]);
  /** What the folder says of the files, once that has these words in it. */
  const told = async (...words) => {
    let text = '';
    for (let tries = 0; tries < 60; tries += 1) {
      text = await read('mount-status.txt');
      if (words.every((word) => text.includes(word))) return text;
      await ann.waitForTimeout(250);
    }
    throw new Error(`the folder does not say ${words.join(' and ')}: ${text}`);
  };
  for (let tries = 0; tries < 40 && !(await read('MOUNT.md')); tries += 1) await ann.waitForTimeout(250);
  check((await read('avatar.json')).includes('parts') && (await read('mount.json')).includes('wheel') && (await read('ride.js')).includes('function ride') && (await read('MOUNT.md')).includes('mount-status.txt'), 'the folder lacks a file');
  await ann.waitForTimeout(1500);
  check(await ann.evaluate(() => mv.engine.mounts.kind === 'motorbike' && !mv.engine.mounts.own), 'opening a folder changed what they ride');

  await edit('mount.json', JSON.stringify(BOARD));
  await edit('ride.js', HOVER);
  await until(ann, 'the save is what they ride', () => mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles < 100 && mv.engine.mounts.ready);
  await told('OK', ' 28 /', 'ride.js: runs');
  for (const view of ['front', 'side', 'back']) check((await read(`mount-${view}.png`)).includes('PNG'), `no picture of the ${view}`);
  check(await ann.getAttribute('#mount-kinds button:nth-child(2)', 'aria-pressed') === 'true', 'the tablet does not say that it is theirs');
  await shot(ann, 'mount');
  await ann.click('#close');
  await ann.keyboard.press('f');
  await until(ann, 'they hover', () => mv.player.body.position.y > 2);
  await until(bob, 'somebody else sees it', () => [...mv.entities.people.values()].some(({ avatar }) => avatar?.mount && avatar.mount.design.triangles < 100));

  // A change while they are on it, a ride that throws, a look that is no good, and the repair of both.
  await edit('ride.js', HOVER.replace('3 - me', '6 - me'));
  await until(ann, 'the new ride goes on', () => mv.player.body.position.y > 5);
  await edit('ride.js', 'function ride(me) {\n  me.nothing.there = 1;\n}');
  await told('REJECTED', 'ride.js: TypeError', 'line 2');
  await until(ann, 'they are off it', () => !mv.engine.mounts.riding);
  await edit('mount.json', '{"parts":[["body","#33ddaa","wing"]]}');
  await told('REJECTED', 'mount.json: Part 1: choose a shape');
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await ann.click('.pages [aria-controls=mount]');
  await until(ann, 'the tablet says why', () => /mount\.json: Part 1/.test(document.querySelector('#mount-error').textContent));
  check(await ann.evaluate(() => mv.engine.mounts.design.triangles < 100), 'the last good look is gone');
  await edit('mount.json', JSON.stringify({ ...BOARD, parts: [['body', '#ff5511', 'box', 0, 500, 0, 800, 200, 1200]] }));
  await edit('ride.js', HOVER);
  await told('OK', ' 12 /', 'ride.js: runs');
  check(await ann.isHidden('#mount-error'), 'the error stays');
  check((await read('avatar-status.txt')).startsWith('OK'), 'the avatar in the folder is no longer looked at');

  // Everybody's is there too, and theirs is kept without the folder.
  await ann.click('#mount-kinds button:nth-child(1)');
  check(await ann.evaluate(() => mv.engine.mounts.kind === 'motorbike'), 'the motorbike is not chosen');
  await ann.click('#mount-kinds button:nth-child(2)');
  await ann.reload();
  await ready(ann);
  check(await ann.evaluate(() => mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles === 12), 'their mount is not kept');
}

async function mountImport() {
  const context = await person({ phone: true });
  await context.addInitScript(() => { delete window.showDirectoryPicker; });
  const page = await open(context, '32,43');
  await page.click('#tablet');
  await page.click('#avatar-tab');
  await page.click('.pages [aria-controls=mount]');
  check(await page.textContent('#mount-folder') === 'Import files', 'no import option');
  const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await page.setInputFiles('#mount-file', [file('mount.json', JSON.stringify(BOARD)), file('ride.js', HOVER)]);
  await until(page, 'the import is what they ride', () => mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles < 100 && mv.engine.mounts.ready);
  await page.setInputFiles('#mount-file', [file('mount.json', '{}')]);
  await until(page, 'a bad import is explained', () => /parts/.test(document.querySelector('#mount-said').textContent));
  check(await page.evaluate(() => mv.engine.mounts.design.triangles < 100 && !mv.engine.mounts.lookError), 'a bad import changed the mount');
  await shot(page, 'mount-import');
}

async function avatar() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '32,46');
  await face(ann, Math.PI, 0);
  await face(bob, 0, -0.2);
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await ann.click('#avatar-folder');
  await until(ann, 'the prompt was copied', () => document.querySelector('#avatar-said').textContent.includes('copied'));
  const prompt = await ann.evaluate(() => navigator.clipboard.readText());
  check(prompt.includes('"garden"') && prompt.includes('avatar.json') && prompt.includes('AGENTS.md') && prompt.includes('legless') && prompt.includes('quadruped'), 'missing prompt');
  await ann.click('#avatar-turn');
  await ann.click('#avatar-copy');
  const read = path => ann.evaluate(async path => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    return (await (await folder.getFileHandle(path)).getFile()).text();
  }, path);
  const edit = (text, path = 'avatar.json') => ann.evaluate(async ({ text, path }) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    const out = await (await folder.getFileHandle(path)).createWritable();
    await out.write(text);
    await out.close();
  }, { text, path });
  const starter = await read('avatar.json');
  const guide = await read('AGENTS.md');
  check(guide === await read('CLAUDE.md') && guide.includes('5000 triangles') && guide.includes('oval') && guide.includes('cross-sections'), 'missing modeling guide');
  check(prompt.includes('node build.mjs --write') && (await read('build.mjs')).includes('function loft('), 'missing builder');
  await edit('// player edits', 'build.mjs');
  await edit('# player instructions', 'AGENTS.md');
  await ann.click('#avatar-folder');
  await until(ann, 'the reopened folder is ready', () => document.querySelector('#avatar-said').textContent.includes('copied'));
  check((await read('build.mjs')) === '// player edits' && (await read('AGENTS.md')) === '# player instructions' &&
    (await read('avatar.json')) === starter, 'reopening replaced avatar files');
  for (const angle of ['front', 'side', 'back']) check((await read('preview-' + angle + '.png')).includes('PNG'), 'missing preview');
  check((await read('avatar-status.txt')).startsWith('OK'), 'missing status');
  await ann.click('#avatar-turn');
  await ann.click('#avatar-turn');
  await ann.click('#avatar-turn');
  await shot(ann, 'menu');
  await until(bob, 'guest has a ghost before Wear', () => [...mv.entities.people.values()].some(p => p.avatar.ghost));
  await ann.click('#avatar-wear');
  await until(bob, 'guest sees the new body', () => [...mv.entities.people.values()].some(p => p.avatar.design && !p.avatar.sprite));
  await bob.keyboard.press('v');
  // The open tablet keeps the wearer live from any distance, so that alone does not say that the key was taken. Two
  // presses in one frame are one, and the camera would stay near.
  await until(bob, 'nearby wearer uses a live rig', () => mv.player.distance < 1 &&
    [...mv.entities.people.values()].some(p => p.avatar.design && p.avatar.rigged));
  await shot(bob, 'near');
  await bob.keyboard.press('v');
  // The tablet tracks a wrist, keeping the wearer live until it is put away.
  await ann.click('#close');
  await until(bob, 'the same mesh joins the baked crowd', () => [...mv.entities.people.values()].some(p => p.avatar.baked && !p.avatar.rigged) &&
    mv.engine.stage.scene.getObjectByName('avatar bodies')?.geometry.instanceCount === 1);
  await shot(bob, 'baked');
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  const original = await bob.evaluate(() => [...mv.entities.people.values()][0].avatar.design.code);
  await ann.evaluate(() => mv.account.createWithKey('Ann'));
  await until(bob, 'the signed name and avatar together', code => [...mv.entities.people].some(([id, p]) =>
    mv.account.known(id)?.name === 'Ann' && p.avatar.design?.code === code), original);
  const full = [
    ['head', '#16b6a6', 'oval', 0, 100, 0, 320, 360, 300, 32, 16],
    ['chest', '#20516a', 'oval', 0, 0, 0, 410, 530, 260, 32, 16],
    ['hips', '#20516a', 'oval', 0, 40, 0, 360, 330, 230, 32, 16],
    ['leftHand', '#16b6a6', 'oval', 0, 0, 0, 125, 125, 125, 32, 16],
    ['rightHand', '#16b6a6', 'oval', 0, 0, 0, 125, 125, 125, 32, 16],
    ['head', '#28243c', 'oval', 0, 105, -135, 220, 80, 70, 10, 11],
  ];
  await edit(JSON.stringify([...full, ['head', '#ffffff', 'triangle', 0, 0, 0, 10, 0, 0, 0, 10, 0]]));
  await until(ann, 'bad edit is private', () => mv.engine.avatars.error.includes('5001') && document.querySelector('#avatar-wear').hidden);
  check(await bob.evaluate(code => [...mv.entities.people.values()][0].avatar.design.code === code, original), 'a bad edit replaced the skin');
  // A file handle read while the browser replaces the old report can go stale.
  for (let tries = 0; tries < 60; tries++) {
    if ((await read('avatar-status.txt').catch(() => '')).includes('5001')) break;
    await ann.waitForTimeout(250);
  }
  check((await read('avatar-status.txt')).includes('5001'), 'the agent did not get the triangle error');
  await edit(JSON.stringify(full));
  await until(ann, 'the page takes a repair', () => !document.querySelector('#avatar-wear').hidden &&
    document.querySelector('#avatar-state').textContent.includes('5000 / 5000'));
  await ann.click('#avatar-wear');
  await until(bob, 'full avatar received on a live rig', () => [...mv.entities.people.values()].some(p =>
    p.avatar.rigged && p.avatar.design?.triangles === 5000 && p.avatar.design.bytes === 79));
  await ann.click('#close');
  await until(bob, 'the full mesh joins the baked crowd', () =>
    mv.engine.stage.scene.getObjectByName('avatar bodies')?.geometry.drawRange.count === 15000);
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 69));
  await face(bob, 0, 0);
  await until(bob, 'full avatar becomes a sprite', () => mv.engine.stage.scene.getObjectByName('avatar sprites')?.count === 1);
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 46));
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await until(bob, 'the full rig returns', () => [...mv.entities.people.values()].some(p =>
    p.avatar.rigged && p.avatar.design?.triangles === 5000));
  for (const body of ['quadruped', 'humanoid']) {
    const look = body === 'humanoid' ? { legs: 'none', cut: 'long' } : undefined;
    const parts = look ? [] : [['head', '#009999', 'box', 0, 100, 0, 400, 340, 330],
      ['leftHand', '#ff5511', 'gem', 0, 0, 0, 160, 150, 160]];
    await edit(JSON.stringify({ body, scale: [110, 90, 100], look, parts }));
    await until(ann, 'new body preview', name => mv.engine.avatars.draft?.body === name, body);
    await ann.click('#avatar-wear');
    await until(bob, 'remote body with scaled rig', name => [...mv.entities.people.values()].some(({ avatar }) =>
      avatar.design?.body === name && avatar.design.legless === (name === 'humanoid') &&
      avatar.design.scale.x === 1.1 && avatar.rigged), body);
  }
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 69));
  await face(bob, 0, 0);
  await until(bob, 'far avatar is a sprite', () => [...mv.entities.people.values()].some(p => p.avatar.sprite) &&
    mv.engine.stage.scene.getObjectByName('avatar sprites')?.count === 1);
  await shot(bob, 'sprite');
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 46));
  await until(bob, 'near body returns', () => [...mv.entities.people.values()].some(p => p.avatar.design && !p.avatar.sprite));
  await ann.reload();
  await ready(ann);
  await until(ann, 'wear survives reload', () => mv.player.avatar?.design?.legless);
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await until(bob, 'the returning player is wearing the avatar', () => [...mv.entities.people].some(([id, p]) =>
    mv.account.known(id)?.name === 'Ann' && p.avatar.design));
  await ann.click('#avatar-reset');
  await until(bob, 'reset restores the ghost without losing the name', () => [...mv.entities.people].some(([id, p]) =>
    mv.account.known(id)?.name === 'Ann' && p.avatar.ghost));
}

async function folder() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '34,44');
  const box = await quick(ann);
  await seen(bob, box);
  await panel(ann);
  await ann.click('#own-folder');
  await until(ann, 'the folder is open', () => mv.engine.ownBlock.status().folder?.open === 'open');
  const read = (path) => ann.evaluate(async (path) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    return (await (await folder.getFileHandle(path)).getFile()).text();
  }, path);
  const write = (path, text) => ann.evaluate(async ([path, text]) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    const out = await (await folder.getFileHandle(path)).createWritable();
    await out.write(text);
    await out.close();
  }, [path, text]);
  const told = async (what, pattern) => {
    for (let tries = 0; tries < 60; tries++) {
      if (pattern.test(await read('block-status.txt').catch(() => ''))) return;
      await ann.waitForTimeout(250);
    }
    throw new Error(`the folder is not told ${what}: ${await read('block-status.txt').catch(String)}`);
  };
  const names = await ann.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    const found = [];
    for await (const name of folder.keys()) found.push(name);
    // The page writes how the block stands whenever that changes, and the browser writes a file through a swap file beside it.
    return found.filter((name) => name !== 'block-status.txt' && name !== 'block-status.txt.crswap').sort();
  });
  check(String(names) === 'AGENTS.md,CLAUDE.md,block.json,light.js,main.js,program.d.ts,room.js', `an empty folder was given ${names}`);
  for (const [file, source] of [['AGENTS.md', 'docs/build.md'], ['program.d.ts', 'packages/engine/program.d.ts']]) {
    check((await read(file)).endsWith(readFileSync(join(TREE, source), 'utf8')), `the block folder has an outdated ${file}`);
  }
  await told('that it is served', /^OK/);
  // What the agent is to be told is copied with the folder, and again by the button.
  for (const how of ['with the folder', 'by the button']) {
    const copied = await ann.evaluate(() => navigator.clipboard.readText());
    check(/"garden"/.test(copied) && /AGENTS\.md/.test(copied) && /12 m wide \(x\), 12 m deep \(z\) and 6 m high/.test(copied), `the agent is not told where and what to build ${how}: ${copied}`);
    check(copied.includes('Block API index') && copied.includes('program.d.ts'), 'the agent is not pointed to the API index and contract');
    check(copied === await ann.locator('#own-message').inputValue(), `the tablet shows something else than was copied ${how}`);
    await ann.evaluate(() => navigator.clipboard.writeText(''));
    await ann.click('#own-agent');
    await until(ann, 'the button copies', async () => (await navigator.clipboard.readText()) !== '');
  }
  await shot(ann, 'agent');

  const main = await read('main.js');
  await told('the compressed exterior size', /^OK[\s\S]*Compressed exterior uses \d+ of 2048 bytes/);
  const before = await bob.evaluate(() => mv.content.list()[0].scene.manifest);
  await write('main.js', main.replace('const LINE = 0xffc478', 'const LINE = 0xff2200'));
  await until(bob, 'a change reaches the visitor', (before) => mv.content.list()[0]?.scene?.manifest !== before && mv.content.list()[0]?.complete, before);

  const working = await bob.evaluate(() => mv.content.list()[0].scene.manifest);
  const oversized = main.replace('export function outside(mesh, block) {', `export function outside(mesh, block) {
    for (let i = 0; i < 512; i++) {
      mesh.box(block.random() * 8 - 4, block.random() * 4 + 1, block.random() * 8 - 4, 1, 1, 1);
    }
    return;
  `);
  await write('main.js', oversized);
  await told('that the edit exceeds the cache limit', /^NOT IN ORDER: the version before is still served[\s\S]*Compressed exterior is \d+ bytes, over the 2048-byte limit/);
  await until(ann, 'the tablet explains why the last working version is still live', () => {
    const notice = document.getElementById('own-wrong');
    return !notice.hidden && notice.textContent.includes('2048-byte limit') &&
      document.getElementById('own-state').dataset.tone === 'warning' && mv.engine.ownBlock.status().serving;
  });
  check(await bob.evaluate(() => mv.content.list()[0].scene.manifest) === working, 'oversized edit reached the visitor');
  await ann.locator('#own-wrong').scrollIntoViewIfNeeded();
  await shot(ann, 'exterior');
  await write('main.js', `${main}\nthis is no program`);
  await told('that it is broken', /^NOT IN ORDER[\s\S]*main\.js: /);
  check((await status(ann)).wrong.length > 0, 'the tablet says nothing of a broken file');
  await shot(ann, 'broken');
  await seen(bob, box);
  await write('main.js', main);
  await told('that it is in order again', /^OK[\s\S]*Compressed exterior uses \d+ of 2048 bytes/);
  await until(ann, 'the smaller exterior clears the warning', () => {
    const notice = document.getElementById('own-exterior');
    return !notice.hidden && notice.textContent.includes('of 2048 bytes') && !mv.engine.ownBlock.status().wrong.length;
  });

  await write('block.json', (await read('block.json')).replace('[12, 6, 12]', '[16, 8, 10]'));
  await until(ann, 'the block has its new size', () => {
    const { state, box } = mv.engine.ownBlock.status();
    return state === 'up' && String(box.slice(2)) === '16,10,8';
  });
  await seen(bob, (await status(ann)).box);
  // Moving it writes into the folder which side is its front.
  await ann.evaluate(() => mv.engine.ownBlock.place([24, 30, 16, 10, 8], '-x'));
  await up(ann);
  check(/const FRONT = '-x'/.test(await read('main.js')), 'the side people come from was not written into the folder');
  await seen(bob, [24, 30, 16, 10, 8]);

  // With no good version in memory the host must leave the ground free.
  await ann.click('#own-down');
  await gone(bob);
  await write('main.js', oversized);
  await ann.click('#own-up');
  await told('that the first upload was refused', /^NOT IN ORDER: no version is served[\s\S]*2048-byte limit/);
  check(!(await status(ann)).serving, 'oversized first upload went live');
  check(await bob.evaluate(() => !mv.entities.blocks.size), 'oversized first upload claimed ground');
  await write('main.js', main);
  await up(ann);
  await seen(bob, (await status(ann)).box);
}

async function library() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '34,44');
  const box = await quick(ann);
  await seen(bob, box);
  await panel(ann);
  const name = async (button, value) => {
    await ann.click(button);
    await ann.fill('#own-name', value);
    await ann.click('#own-confirm');
    await until(ann, 'the name is saved', (value) => document.getElementById('own-title').textContent === value, value);
  };
  await name('#own-rename', 'Roof garden');
  await ann.click('#own-back');
  await name('#own-new', 'Studio');
  await gone(bob);
  check(!(await status(ann)).box, 'a fresh block inherited the last place');
  await ann.evaluate(() => mv.engine.ownBlock.place([24, 30, 16, 10, 8], '-x'));
  await up(ann);
  await seen(bob, [24, 30, 16, 10, 8]);
  await shot(ann, 'live');
  await ann.click('#own-back');
  await ann.click('#own-new');
  await ann.fill('#own-name', 'Observatory');
  await shot(ann, 'new');
  await ann.click('#own-cancel');
  await ann.click('#own-list button:has-text("Roof garden")');
  await shot(ann, 'switch');
  await ann.click('#own-cancel');
  check((await status(ann)).state === 'up', 'cancelling a switch took the block down');
  await ann.click('#own-list button:has-text("Roof garden")');
  await ann.click('#own-confirm');
  await gone(bob);
  await ann.click('#own-up');
  await up(ann);
  await seen(bob, box);
  await ann.reload();
  await ready(ann);
  await up(ann);
  await panel(ann);
  check(await ann.locator('#own-title').textContent() === 'Roof garden', 'the selection was lost on reload');
  await ann.click('#own-forget');
  const [download] = await Promise.all([ann.waitForEvent('download'), ann.click('#own-backup')]);
  check(download.suggestedFilename() === 'Roof garden.zip' && readFileSync(await download.path()).includes('main.js'), 'no backup of the browser files');
  await shot(ann, 'backup');
  await ann.click('#own-cancel');
  await ann.click('#own-back');
  await ann.evaluate(async () => {
    const file = await (await window.showDirectoryPicker()).getFileHandle('block.json', { create: true });
    const out = await file.createWritable();
    await out.write(JSON.stringify({ api: 3, size: [12, 6, 12] }));
    await out.close();
  });
  await ann.click('#own-import');
  await ann.click('#own-confirm');
  await until(ann, 'the invalid folder is identified', () => document.getElementById('own-state').textContent === 'Invalid block');
  check(await ann.locator('#own-place').isDisabled(), 'can place an invalid block');
  await gone(bob);
  await shot(ann, 'invalid');
  await name('#own-rename', 'Old workshop');
  await ann.click('#own-back');
  await ann.click('#own-list button:has-text("Roof garden")');
  await ann.click('#own-up');
  await up(ann);
  await seen(bob, box);
  await ann.click('#own-back');
  check(await ann.locator('#own-list button').count() === 3, 'blocks were lost');
  await shot(ann, 'library');
  await ann.setViewportSize({ width: 390, height: 844 });
  await shot(ann, 'mobile');
  check(await ann.evaluate(() => document.getElementById('own').scrollWidth <= document.getElementById('own').clientWidth), 'the list is too wide for a phone');
  await ann.setViewportSize({ width: 1280, height: 720 });
  await ann.click('#own-list button:has-text("Old workshop")');
  await ann.click('#own-confirm');
  await ann.click('#own-forget');
  await shot(ann, 'forget');
  await ann.click('#own-confirm');
  await until(ann, 'only the other two blocks remain', () => mv.engine.ownBlock.blocks.length === 2 && !mv.engine.ownBlock.selected);
  check(await ann.evaluate(async () => JSON.parse(await (await (await (await window.showDirectoryPicker()).getFileHandle('block.json')).getFile()).text()).api === 3), 'forget changed the folder');
  await ann.reload();
  await ready(ann);
  await panel(ann);
  await until(ann, 'the remaining list is restored', () => document.querySelectorAll('#own-list button').length === 2 && !document.getElementById('own-library').hidden);
  await shot(ann, 'after');
}

async function migration() {
  const ann = await open(await person(), '32,43');
  const box = await quick(ann);
  await ann.evaluate(() => mv.engine.ownBlock.takeDown());
  // Recreate the old database with the one 'own' record and no list.
  await ann.evaluate(async () => {
    const database = await new Promise((resolve) => {
      const request = indexedDB.open('mv.own-block');
      request.onsuccess = () => resolve(request.result);
    });
    const transaction = database.transaction('block', 'readwrite');
    const table = transaction.objectStore('block');
    const request = table.get(mv.engine.ownBlock.selected.id);
    request.onsuccess = () => {
      const { box, files } = request.result;
      table.clear();
      table.put({ files, box, label: 'Original', up: true }, 'own');
    };
    await new Promise((resolve) => { transaction.oncomplete = resolve; });
    database.close();
  });
  await ann.reload();
  await ready(ann);
  await up(ann);
  await seen(ann, box);
  const migrated = await ann.evaluate(() => mv.engine.ownBlock.blocks);
  check(migrated.length === 1 && migrated[0].id === 'own' && migrated[0].name === 'Original', 'the old block did not keep its identity');
  await ann.evaluate(() => mv.engine.ownBlock.create('Another'));
  await ann.evaluate(() => mv.engine.ownBlock.select('own'));
  check(String((await status(ann)).box) === String(box), 'the old box was lost on switching');
  await ann.evaluate(() => mv.engine.ownBlock.forget());
  await ann.reload();
  await ready(ann);
  await until(ann, 'the forgotten block is not migrated again', () => mv.engine.ownBlock.blocks.length === 1 && mv.engine.ownBlock.blocks[0].name === 'Another');
}

async function recovery() {
  const context = await person();
  const ann = await open(context, '32,43');
  const bob = await open(await person(), '34,44');
  const box = await quick(ann);
  await seen(bob, box);
  await panel(ann);
  await ann.click('#own-folder');
  await until(ann, 'the folder is ready', () => mv.engine.ownBlock.status().folder?.open === 'open');
  const api = (version) => ann.evaluate(async (version) => {
    const handle = await (await window.showDirectoryPicker()).getFileHandle('block.json');
    const block = JSON.parse(await (await handle.getFile()).text());
    const out = await handle.createWritable();
    await out.write(JSON.stringify({ ...block, api: version }));
    await out.close();
  }, version);
  await api(3);
  await until(ann, 'the last good version is identified', () => document.getElementById('own-wrong').textContent.includes('last working version'));
  await seen(bob, box);
  await api(2);
  await until(ann, 'reverting to the same version clears the warning', () => !mv.engine.ownBlock.status().wrong.length);
  await ann.click('#own-down');
  await gone(bob);
  await api(3);
  await ann.click('#own-up');
  await until(ann, 'a bad first reading is not live', () => document.getElementById('own-state').textContent === 'Invalid block' && !mv.engine.ownBlock.status().serving);
  await ann.waitForTimeout(1000);
  check(await bob.evaluate(() => !mv.entities.blocks.size), 'the broken block claimed empty ground');
  await ann.evaluate(() => {
    document.getElementById('own').scrollTop = 0;
    document.getElementById('holder').scrollTo(0, 0);
  });
  await shot(ann, 'recovery');
  await api(2);
  await up(ann);
  await seen(bob, box);
  await ann.click('#own-down');
  await gone(bob);
  await ann.click('#own-forget');
  await ann.click('#own-confirm');
  await until(ann, 'no block remains', () => !mv.engine.ownBlock.selected);
  await quick(ann);
  const second = await open(context, '34,44');
  await until(second, 'the other tab waits', () => mv.engine.ownBlock.status().state === 'other-tab');
  await ann.click('#own-forget');
  await ann.click('#own-confirm');
  await until(second, 'the waiting tab forgets too', () => !mv.engine.ownBlock.selected && mv.engine.ownBlock.status().state === 'none');
  await gone(bob);
  await ann.reload();
  await ready(ann);
  await panel(ann);
  await shot(ann, 'fresh');
  check(!(await ann.evaluate(() => mv.engine.ownBlock.blocks.length)), 'the forgotten block returned');
}

async function shared() {
  const ann = await open(await person(), '32,43');
  await panel(ann);
  // Before there is ground for it: the files wait for a place.
  await ann.locator('#own-picked').setInputFiles(join(TREE, 'packages/engine/tests/blocks/plate'));
  await until(ann, 'the files are taken', () => mv.engine.ownBlock.status().folder?.open === 'copied');
  check(String((await status(ann)).size) === '8,8,4', `the block that was picked is ${(await status(ann)).size}`);
  check((await status(ann)).state === 'down', 'a block with no place is up');
  await ann.evaluate(() => mv.engine.ownBlock.place([28, 28, 8, 8, 4], '+z'));
  await up(ann);
  const box = [28, 28, 8, 8, 4];
  const bob = await open(await person(), '34,40');
  await Promise.all([seen(ann, box), seen(bob, box)]);
  const at = (page, x, z) => page.evaluate(([x, z]) => mv.world.rig.position.set(x, 0, z), [x, z]);
  const lamp = (page, lit) => until(page, `the lamp is ${lit ? 'on' : 'off'}`, (lit) => {
    const [block] = mv.entities.blocks.values();
    let light;
    mv.interiors.of(block.host)?.scene?.traverse((thing) => { if (thing.isPointLight) light = thing.intensity; });
    return light !== undefined && (lit ? light > 20 : light < 1) && mv.programs.list()[0]?.channel?.state === 'welcomed';
  }, lit);
  await at(ann, 34, 34);
  await at(bob, 30, 34);
  await Promise.all([lamp(ann, false), lamp(bob, false)]);
  await at(ann, 32, 31);
  await Promise.all([lamp(ann, true), lamp(bob, true)]);
  const cat = await open(await person(), '34,40');
  await seen(cat, box);
  await at(cat, 33.5, 34);
  await lamp(cat, true);
}

async function tabs() {
  const context = await person();
  const one = await open(context, '32,43');
  const box = await quick(one);
  const two = await open(context, '34,44');
  await until(two, 'the second tab waits', () => mv.engine.ownBlock.status().state === 'other-tab');
  await two.waitForTimeout(1500);
  check((await status(one)).state === 'up', 'the first tab lost the block to the second');
  await one.close({ runBeforeUnload: false });
  await up(two);
  check(String((await status(two)).box) === String(box), 'the block moved as it changed tabs');
  await seen(two, box);
}

async function online() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '34,44');
  const box = await quick(ann);
  await panel(ann);
  await ann.click('#own-folder');
  await until(ann, 'the folder is open', () => mv.engine.ownBlock.status().folder?.open === 'open');
  const tabHost = await ann.evaluate(() => mv.engine.ownBlock.key);
  await seen(bob, box);
  const route = (peer) => bob.evaluate((key) => mv.engine.network.peerRoute(key), peer);
  if (!new URL(bob.url()).searchParams.has('direct')) check(await route(tabHost) === 'relay', 'the tab host was not relayed');
  const [download] = await Promise.all([ann.waitForEvent('download'), ann.click('#own-online')]);
  check(download.suggestedFilename() === 'lobby-host.key', `the key file is called ${download.suggestedFilename()}`);
  const message = await ann.locator('#own-online-message').inputValue();
  check(message === await ann.evaluate(() => navigator.clipboard.readText()), 'what the agent is told was not copied');
  if (shots) await ann.locator('#own-online-part').scrollIntoViewIfNeeded();
  await shot(ann, 'keep-online');
  const skill = new URL('/agent/SKILL.md', ann.url());
  check(message.includes(skill.href), 'the agent was not given the public hosting skill');
  const response = await fetch(skill);
  check(response.ok && response.headers.get('content-type')?.startsWith('text/plain'), 'the skill is not served as text');
  check(await response.text() === readFileSync(join(TREE, 'skills/lobby/SKILL.md'), 'utf8'), 'the page served another skill');
  check(message.includes(`--corner ${box[0]},${box[1]}`) && message.includes('lobby-host.key'), `the agent is not told how: ${message}`);
  check(message.includes(`${box[2]} m wide (x), ${box[3]} m deep (z) and ${box[4]} m high`), 'the transfer message changed the block dimensions');

  // The agent's part: the key in place at 0600, the block's files, and the host started at the block's corner.
  const dir = mkdtempSync('/tmp/mv-online-');
  const key = join(dir, 'host.key');
  await download.saveAs(key);
  chmodSync(key, 0o600);
  const text = readFileSync(key, 'utf8');
  check(!/^root /m.test(text) && /^device [0-9a-f]{64}$/m.test(text) && /^certificate [A-Za-z0-9+/=]+$/m.test(text), 'the key file holds a root seed, or is not one');
  const block = join(dir, 'block');
  cpSync(join(TREE, 'dev/blocks/starter'), block, { recursive: true });
  writeFileSync(join(block, 'block.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(block, 'block.json'), 'utf8')), size: [box[2], box[4], box[3]] }));
  const host = spawn(process.execPath, [join(TREE, 'apps/host/bin/mv-host.mjs'), 'run', block, '--node', node, '--key', key, '--corner', `${box[0]},${box[1]}`, '--control', join(dir, 'c.sock')], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(host);
  let said = '';
  host.stdout.on('data', (bytes) => (said += bytes));
  host.stderr.on('data', (bytes) => (said += bytes));
  const heard = async (what, pattern) => {
    for (const end = Date.now() + WAIT_MS; !pattern.test(said); await ann.waitForTimeout(200)) check(Date.now() < end, `the host did not say ${what}: ${said}`);
  };
  try {
    await heard('that the page holds the block', /block-refused reason=identity-hosting/);
    check((await status(ann)).state === 'up', 'the page lost the block while it held it');
    await panel(ann);
    await ann.click('#own-down');
    await heard('that it took the block', /block-live/);
    check(new RegExp(`block-placed box=\\[${box.join(',')}\\]`).test(said), `the host's block is not where the page's stood: ${said}`);
    await until(ann, 'the page says that a host of the person serves it', () => mv.engine.ownBlock.status().state === 'own-host');
    await until(ann, 'the tablet says so', () => document.getElementById('own-state').textContent === 'Kept online by your host' && !document.getElementById('own-online-part').hidden);
    check(String((await status(ann)).box) === String(box), `the page has the block at ${(await status(ann)).box}`);
    if (shots) await ann.locator('#own-online-part').scrollIntoViewIfNeeded();
    await shot(ann, 'kept-online');
    const [renewal] = await Promise.all([ann.waitForEvent('download'), ann.click('#own-online')]);
    const instructions = await ann.locator('#own-online-message').inputValue();
    check(instructions.includes(skill.href) && instructions.includes('renew the key') && !instructions.includes('--corner'), 'renewal should keep the existing host setup');
    await renewal.delete();
    await seen(bob, box);
    const standalone = await bob.evaluate(() => mv.content.list().find(({ complete }) => complete)?.host);
    check(standalone && standalone !== tabHost && await route(standalone) === 'direct', 'the standalone host was not direct');
    if (!new URL(bob.url()).searchParams.has('direct')) {
      check(await route(await ann.evaluate(() => mv.engine.network.key)) === 'relay', 'the players stopped using the relay');
    }
  } finally {
    host.kill('SIGINT');
    rmSync(dir, { recursive: true, force: true });
  }
}

// The page takes pictures of each version it serves from a folder into it, for an agent that cannot see the world, and
// from the views preview.json asks for too. A guide changed in the folder is put back when the folder is opened again.
async function previews(hidden = false) {
  const context = await person();
  // As in a tab its person does not look at: the browser draws no frame for the frames in it, and holds the timers
  // of all to one a second. (The page's own frames go on: the test waits with them.)
  if (hidden) await context.addInitScript(() => {
    if (window.top !== window) window.requestAnimationFrame = () => 0;
    const later = window.setTimeout;
    window.setTimeout = (act, ms, ...more) => later(act, Math.max(1000, Number(ms) || 0), ...more);
  });
  const ann = await open(context, '32,43');
  await quick(ann);
  await panel(ann);
  await ann.click('#own-folder');
  await until(ann, 'the folder is open', () => mv.engine.ownBlock.status().folder?.open === 'open');
  const inFolder = (body, argument) => ann.evaluate(async ([body, argument]) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    return new Function('folder', 'argument', `return (async () => { ${body} })()`)(folder, argument);
  }, [body, argument]);
  const read = (path) => inFolder('return (await (await folder.getFileHandle(argument)).getFile()).text();', path);
  const write = (path, text) => inFolder('const out = await (await folder.getFileHandle(argument[0], { create: true })).createWritable(); await out.write(argument[1]); await out.close();', [path, text]);
  /** The picture's width and height, and how many of 400 points of it differ from its first: none, if it is blank. */
  const picture = (path) => inFolder(`
    const file = await (await folder.getFileHandle(argument)).getFile();
    const image = await createImageBitmap(file);
    const canvas = new OffscreenCanvas(20, 20);
    const draw = canvas.getContext('2d');
    draw.drawImage(image, 0, 0, 20, 20);
    const { data } = draw.getImageData(0, 0, 20, 20);
    let differ = 0;
    for (let at = 4; at < data.length; at += 4) if (Math.abs(data[at] - data[0]) + Math.abs(data[at + 1] - data[1]) + Math.abs(data[at + 2] - data[2]) > 12) differ += 1;
    return { width: image.width, height: image.height, differ, bytes: [...new Uint8Array(await file.arrayBuffer())] };
  `, path);
  const taken = async (names, after = '') => {
    for (let tries = 0; tries < 240; tries++) {
      const said = await read('block-status.txt').catch(() => '');
      const line = said.split('\n').find((line) => line.startsWith('previews of this version'));
      if (line && line !== after && names.every((name) => line.includes(name))) return line;
      await ann.waitForTimeout(250);
    }
    throw new Error(`the folder has no pictures of ${names}: ${await read('block-status.txt').catch(String)}`);
  };
  const first = await taken(['outside', 'inside', 'overhead']);
  check(!/not taken/.test(await read('block-status.txt')), `a picture was not taken: ${await read('block-status.txt')}`);
  for (const name of ['outside', 'inside', 'overhead']) {
    const { width, height, differ, bytes } = await picture(`preview-${name}.png`);
    check(width >= 640 && height >= 360 && differ > 40, `preview-${name}.png is ${width} x ${height} and ${differ} of 400 points differ`);
    if (shots) {
      mkdirSync(shots, { recursive: true });
      writeFileSync(join(shots, `preview-${hidden ? 'hidden-' : ''}${name}.png`), Buffer.from(bytes));
    }
  }
  if (hidden) return;
  await write('preview.json', JSON.stringify({ views: { corner: { from: [5, 1.6, 5], at: [-5, 1, -5], fov: 80 }, Wrong: {} } }));
  await write('main.js', `${await read('main.js')}\n// again\n`);
  await taken(['corner'], first);
  check(/preview\.json: /.test(await read('block-status.txt')), `the wrong view is not named: ${await read('block-status.txt')}`);
  check((await picture('preview-corner.png')).differ > 40, 'preview-corner.png is blank');

  // A guide changed in the folder: the page puts its own back when the folder is opened again, and leaves the block's files as they are.
  const guide = await read('AGENTS.md');
  const program = await read('main.js');
  check(guide.startsWith('<!-- Written by lobby.ws for program API ') && (await read('CLAUDE.md')).includes('@AGENTS.md'), 'the guides do not say who wrote them, or CLAUDE.md does not point at AGENTS.md');
  await write('AGENTS.md', '# An older guide\n');
  // The folder is picked again. (A page that starts with a folder of the browser's own kept is closed by headless Chromium.)
  await ann.click('#own-folder');
  for (const end = Date.now() + WAIT_MS; await read('AGENTS.md') !== guide && Date.now() < end; ) await ann.waitForTimeout(200);
  check(await read('AGENTS.md') === guide && await read('main.js') === program, 'the guide was not put back, or the block was changed');
  check(await ann.evaluate(() => !document.getElementById('own-guides') && !document.getElementById('own-guides-update')), 'the tablet still offers new guides');
}

const cases = { avatar, avatarImport, mount, mountImport, draw, touch, cancel, again, folder, library, recovery, migration, shared, tabs, online, previews: () => previews(), hidden: () => previews(true) };
const asked = process.argv.slice(2);
for (const name of asked) check(cases[name], `no case is called ${name}`);
check(existsSync(nodeBin), `node not found at ${nodeBin}; run: cargo build -p mv-node`);

const web = await startWeb();
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let node;
let failed = 0;
for (const name of asked.length ? asked : Object.keys(cases)) {
  const begun = performance.now();
  node = await startNode();
  try {
    const said = await cases[name]();
    check(errors.length === 0, `a page threw: ${errors.join('; ')}`);
    console.log(`ok    ${name}  ${((performance.now() - begun) / 1000).toFixed(1)} s${said ? `  ${said}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}  ${error.message}${errors.length ? `\n      the pages threw: ${errors.join('; ')}` : ''}`);
  }
  for (const context of contexts.splice(0)) await context.close().catch(() => {});
  errors.length = 0;
  children.pop()?.kill();
}
await browser.close();
await web.close();
process.exit(failed ? 1 : 0);
