// People between real pages: signing in with a passkey or a key, names over heads, writing to each other, following,
// going to a friend, muting and signing out (packages/engine/systems/ClientAccount.ts, ClientFollows.ts, ClientChat.ts).
//
// It launches headless Chromium with a virtual authenticator in each of two pages, and a node, a Nostr relay
// (apps/relay) and a dev server of its own, each on a free port of loopback. The pages write to that relay alone: a dev
// server writes to no relay but those MV_DEV_RELAYS names, and nothing here names a public one. The passkey's prompt is
// answered by the virtual authenticator, so the video shows none.
//
// With MV_VIDEO=<file.mp4> it records both pages side by side, at twice the speed, into that file (it needs ffmpeg), and
// writes a line under each page that says what is done.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   CHROMIUM_ARGS='--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan --ignore-gpu-blocklist' node apps/web/tests/people.mjs
//
// MV_NODE and NODE_PATH are as in page.mjs. Exits 0 if it passes, 1 otherwise.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { TREE } from './web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = (() => {
  try {
    return require('playwright');
  } catch {
    return require('playwright-core');
  }
})();
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node');
const NODE_ID = 'ce'.repeat(32);
const WAIT_MS = 30_000;
const VIDEO = process.env.MV_VIDEO;
/** How long the video lingers on what was just done, in milliseconds. Without a video, nothing is waited for. */
const LINGER = VIDEO ? 2600 : 0;
const SIZE = { width: 960, height: 600 };

const children = [];
process.on('exit', () => children.forEach((child) => child.kill()));
setTimeout(() => {
  console.error('The test took over ten minutes');
  process.exit(1);
}, 600_000).unref();

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((done, failed) => {
    const server = createServer();
    server.on('error', failed);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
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

/** A dev server of its own, which watches no files and writes to the relay at `relay` alone. */
async function startWeb(relay) {
  process.env.MV_DEV_RELAYS = relay;
  const { createServer: createVite } = await import('vite');
  const root = join(TREE, 'apps/web');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-people-test-'));
  const vite = await createVite({
    root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error',
    plugins: [{
      name: 'mv-test-alone',
      configResolved(config) { config.server.watch = null; },
      configureServer(server) {
        server.middlewares.use((request, _response, next) => (request.headers['user-agent'] === 'devhub' ? request.socket.destroy() : next()));
      },
    }],
    server: { port: await freePort(), strictPort: true },
  });
  await vite.listen();
  // A passkey is for a site with a name: `localhost` is one, 127.0.0.1 is not.
  return { url: `http://localhost:${vite.config.server.port}/`, close: async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  } };
}

const errors = [];

/** Opens a page as somebody who starts at `at`, with a passkey authenticator of their own. */
async function open(browser, url, node, at, name, videoDir) {
  const context = await browser.newContext({
    viewport: SIZE, deviceScaleFactor: 1,
    ...(videoDir ? { recordVideo: { dir: videoDir, size: SIZE } } : {}),
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
  const session = await context.newCDPSession(page);
  await session.send('WebAuthn.enable');
  await session.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true,
    },
  });
  await page.goto(`${url}?node=${encodeURIComponent(node)}&at=${at}`);
  await page.waitForFunction(() => window.mv && !document.body.classList.contains('loading'), null, { timeout: 120_000 });
  await page.evaluate((name) => {
    document.getElementById('hint')?.setAttribute('hidden', '');
    const caption = document.createElement('div');
    caption.id = 'test-caption';
    caption.style.cssText = 'position:fixed;left:0;right:0;top:0;padding:8px 14px;background:#000c;color:#fff;font:600 16px system-ui;z-index:20;text-align:center;pointer-events:none';
    caption.dataset.who = name;
    caption.textContent = name;
    document.body.append(caption);
    // In the first person, so that nobody's own figure stands in front of the other in the video.
    mv.player.distance = 0;
  }, name);
  return { context, page, name };
}

/** Says under the page what is being done. */
async function caption(person, text) {
  await person.page.evaluate(([who, text]) => {
    document.getElementById('test-caption').textContent = `${who}: ${text}`;
  }, [person.name, text]);
}

async function linger(times = 1) {
  if (LINGER) await wait(LINGER * times);
}

async function openPeople(person) {
  const { page } = person;
  if (!(await page.evaluate(() => document.getElementById('holder').open))) await page.click('#tablet');
  if (await page.isVisible('#home')) await page.click('#home');
  await page.click('nav button[aria-controls=people]');
  await page.waitForSelector('#people:not([hidden])');
}

async function closeTablet(person) {
  await person.page.click('#close');
  await person.page.waitForFunction(() => !document.getElementById('holder').open);
}

async function signedInAs(person) {
  await person.page.waitForSelector('#signed-in:not([hidden])', { timeout: WAIT_MS });
  return person.page.textContent('#me-label');
}

/** What the person at this page has over the head of whoever stands nearest, and how many people are joined. */
function nameOver(person) {
  return person.page.evaluate(() => [...mv.entities.people.values()].map((one) => one.name).join('|'));
}

async function say(person, text) {
  const { page } = person;
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'chat-input');
  await page.keyboard.type(text, { delay: VIDEO ? 70 : 0 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id !== 'chat-input');
}

async function lastLine(person) {
  return person.page.evaluate(() => document.querySelector('#chat-list .chat-line')?.textContent ?? '');
}

async function pressRow(person, list, name, action) {
  const row = person.page.locator(`#${list} li`, { hasText: name });
  await row.locator('button').filter({ hasText: new RegExp(`^${action}$`) }).click();
}

async function main() {
  const { Relay } = await import('../../relay/src/relay.ts');
  const relay = new Relay({ port: await freePort() });
  const relayUrl = `ws://127.0.0.1:${await relay.ready}`;
  const node = await startNode();
  const web = await startWeb(relayUrl);
  const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
  const videoDir = VIDEO ? mkdtempSync(join(tmpdir(), 'mv-people-video-')) : undefined;
  const said = [];
  let pat, sam;
  try {
    // Pat looks along -Z at Sam, five and a half metres away, and Sam the other way at Pat.
    pat = await open(browser, web.url, node, '0,5.5,0', 'Pat', videoDir && join(videoDir, 'pat'));
    sam = await open(browser, web.url, node, '0,0,180', 'Sam', videoDir && join(videoDir, 'sam'));
    await Promise.all([pat, sam].map((one) => one.page.waitForFunction(() => mv.entities.people.size === 1, null, { timeout: WAIT_MS })));
    await caption(pat, 'two guests meet. Neither has a name yet');
    await caption(sam, 'a guest, nameless over the head');
    await linger(2);
    check((await nameOver(pat)) === '' && (await nameOver(sam)) === '', 'a guest has no name over their head');

    // Activity names are opt-in, independently of names shown to other players.
    await pat.page.click('#tablet');
    await pat.page.click('nav button[aria-controls=settings]');
    await pat.page.click('.pages [aria-controls=more]');
    const sharing = pat.page.locator('#share-name');
    check(await sharing.getAttribute('aria-pressed') === 'false', 'activity starts anonymous');
    await sharing.click();
    check(await sharing.getAttribute('aria-pressed') === 'true', 'activity names enabled');
    await sharing.click();
    check(await pat.page.evaluate(() => localStorage.getItem('lobby.share-name')) === 'no', 'choice remembered');

    // Pat makes an account with a passkey.
    await caption(pat, 'opens People in Social');
    await openPeople(pat);
    check((await pat.page.textContent('#nearby-list')).includes('Guest'), 'a guest nearby is listed as a guest');
    await linger();
    await caption(pat, 'creates an account with a passkey (the prompt is answered by a virtual authenticator)');
    await pat.page.fill('#new-name', '');
    await pat.page.type('#new-name', 'Pat', { delay: VIDEO ? 90 : 0 });
    await pat.page.click('#create-passkey');
    const patLabel = (await signedInAs(pat)).trim();
    check(/^Pat #[0-9a-f]{4}$/.test(patLabel), `signed in as ${patLabel}`);
    said.push(`a passkey made an account (${patLabel})`);
    await linger();

    // Sam makes a key to keep.
    await caption(sam, 'opens People, Other ways: makes a key to save himself');
    await openPeople(sam);
    await sam.page.click('#other-ways');
    await sam.page.type('#new-name', 'Sam', { delay: VIDEO ? 90 : 0 });
    await sam.page.click('#create-key');
    const samLabel = (await signedInAs(sam)).trim();
    await sam.page.waitForSelector('#key-shown:not([hidden])');
    check((await sam.page.inputValue('#key-text')).startsWith('nsec1'), 'a new key is shown to be saved');
    await caption(sam, 'is shown the secret key to save, with a warning');
    await linger(1.5);
    await sam.page.click('#key-hide');
    check((await sam.page.inputValue('#key-text')) === '', 'the key goes from the screen');

    await sam.page.click('#show-key');
    await sam.page.click('.pages [aria-controls=social-chat]');
    check((await sam.page.inputValue('#key-text')) === '', 'switching to chat left a key in People');
    await sam.page.click('.pages [aria-controls=people]');
    check(!await sam.page.isVisible('#key-shown'), 'returning to People exposed a key');

    // Names over heads.
    await Promise.all([closeTablet(pat), closeTablet(sam)]);
    await pat.page.waitForFunction(() => [...mv.entities.people.values()].some((one) => one.name === 'Sam'), null, { timeout: WAIT_MS });
    await sam.page.waitForFunction(() => [...mv.entities.people.values()].some((one) => one.name === 'Pat'), null, { timeout: WAIT_MS });
    await caption(pat, 'sees "Sam" over Sam\'s head');
    await caption(sam, 'sees "Pat" over Pat\'s head');
    said.push('each sees the name the other signed, checked against the identity of the link, with no key while nobody else has it');
    await linger(2);

    // Writing.
    await caption(pat, 'presses Enter and writes');
    await say(pat, 'hi Sam 👋');
    await sam.page.waitForFunction(() => document.getElementById('chat-list').textContent.includes('hi Sam'), null, { timeout: WAIT_MS });
    check((await lastLine(sam)).startsWith('Pat'), `the line is Pat's: ${await lastLine(sam)}`);
    check((await lastLine(pat)).startsWith('Pat'), `Pat's own line has his name: ${await lastLine(pat)}`);
    const over = await sam.page.waitForFunction(() => [...document.querySelectorAll('.bubble')].some((one) => !one.hidden && one.textContent === 'hi Sam 👋'), null, { timeout: 5_000 }).catch(() => null);
    check(over, 'the line stands over Pat at Sam');
    await caption(sam, 'reads it over Pat\'s head, in place of the name, and in the corner');
    await linger();
    await caption(sam, 'answers');
    await say(sam, 'hey Pat! 🦫 got a capybara for you');
    await pat.page.waitForFunction(() => document.getElementById('chat-list').textContent.includes('capybara'), null, { timeout: WAIT_MS });
    said.push('lines go both ways, with emoji, over heads and in the corner');
    await linger(1.5);

    // Following, from the name in the chat.
    await caption(pat, 'presses Sam\'s name in the chat: a card, with Follow');
    await pat.page.click('#chat-list .chat-line button.chat-name');
    await pat.page.waitForSelector('#chat-card:not([hidden])');
    check((await pat.page.textContent('#chat-card .chat-card-name')).trim() === samLabel, 'the card names Sam by the whole key');
    await linger();
    await pat.page.click('#chat-card button[data-focus=follow]');
    await pat.page.waitForFunction(() => document.querySelector('#chat-card button[data-focus=follow]')?.textContent === 'Unfollow', null, { timeout: WAIT_MS });
    check((await pat.page.textContent('#chat-card .chat-card-name')).startsWith('★'), 'the card marks Sam as followed');
    await caption(pat, 'follows Sam: the card says so');
    await linger();
    await pat.page.keyboard.press('Escape');
    await pat.page.waitForSelector('#chat-card', { state: 'hidden' });
    await openPeople(pat);
    await pat.page.waitForFunction((label) => document.getElementById('following-list').textContent.includes(label), samLabel, { timeout: WAIT_MS });
    await pat.page.evaluate(() => document.getElementById('following-list').scrollIntoView({ block: 'center' }));
    await linger();
    await caption(sam, 'sees Pat among his followers (through the relay) and follows back');
    await openPeople(sam);
    await sam.page.waitForFunction((label) => document.getElementById('followers-list').textContent.includes(label), patLabel, { timeout: WAIT_MS });
    await sam.page.evaluate(() => document.getElementById('followers-list').scrollIntoView({ block: 'center' }));
    await linger();
    await pressRow(sam, 'followers-list', patLabel, 'Follow back');
    await pat.page.waitForFunction(() => document.getElementById('following-list').textContent.includes('Here, near you'), null, { timeout: WAIT_MS });
    await caption(pat, 'Sam follows back: they are friends, so the node says where Sam is');
    said.push('a follow from the name in the chat and a follow back, through the relay, make friends whom the node places');
    await linger(1.5);
    await Promise.all([closeTablet(pat), closeTablet(sam)]);
    await pat.page.waitForFunction(() => [...mv.entities.people.values()].some((one) => one.name === '★ Sam'), null, { timeout: WAIT_MS });
    await caption(pat, 'a star marks whom he follows, by the whole key');
    await linger();

    // Going to a friend.
    await caption(sam, 'goes far off (moved 280 m away for the test)');
    // Looking west, where Pat will come from.
    await sam.page.evaluate(() => mv.player.goTo(270, 224, Math.PI / 2));
    await linger();
    await openPeople(pat);
    // The node places a friend by the cell of 64 m it last heard they are in: 270, 224 is in 4, 3.
    await pat.page.waitForFunction(() => mv.follows.people().some(({ friend }) => friend?.cell.x === 4 && friend.cell.z === 3), null, { timeout: WAIT_MS });
    await pat.page.waitForFunction(() => /About \d+ m away/.test(document.getElementById('following-list').textContent), null, { timeout: WAIT_MS });
    await pat.page.evaluate(() => document.getElementById('following-list').scrollIntoView({ block: 'center' }));
    await caption(pat, 'sees how far Sam is, and presses Go');
    await linger(1.5);
    await pressRow(pat, 'following-list', samLabel, 'Go');
    await pat.page.waitForFunction(() => !document.getElementById('holder').open);
    const apart = await pat.page.evaluate(() => {
      const { x, z } = mv.player.body.position;
      return Math.hypot(x - 270, z - 224);
    });
    check(apart < 50, `Go put Pat ${apart.toFixed(0)} m from Sam`);
    await caption(pat, `is at the edge of Sam's block of the grid, ${apart.toFixed(0)} m from him`);
    said.push(`Go put Pat ${apart.toFixed(0)} m from Sam, at the edge of the 64 m cell the node named`);
    await pat.page.waitForFunction(() => mv.entities.people.size === 1, null, { timeout: WAIT_MS });
    await linger(2);

    // Muting.
    await caption(sam, 'mutes Pat');
    await openPeople(sam);
    await sam.page.waitForFunction((label) => document.getElementById('nearby-list').textContent.includes(label), patLabel, { timeout: WAIT_MS });
    await pressRow(sam, 'nearby-list', patLabel, 'Mute');
    await linger(0.5);
    await closeTablet(sam);
    await caption(pat, 'writes to a Sam who muted him');
    await say(pat, 'can you hear me?');
    await wait(1500);
    check(!(await sam.page.textContent('#chat-list')).includes('can you hear me'), 'a muted person is not read');
    await caption(sam, 'reads nothing of Pat: muted for voice and chat alike');
    said.push('a muted person is neither heard nor read');
    await linger(1.5);

    // Signing out and in again.
    await caption(pat, 'signs out of this browser');
    await openPeople(pat);
    await pat.page.click('#sign-out');
    await linger();
    await pat.page.click('#leave-confirm');
    await pat.page.waitForSelector('#signed-out:not([hidden])');
    await sam.page.waitForFunction(() => [...mv.entities.people.values()].every((one) => one.name === ''), null, { timeout: WAIT_MS });
    await caption(sam, 'Pat is a guest again: no name over his head');
    await linger();
    await caption(pat, 'signs in again with the same passkey: the same account');
    await pat.page.click('#signin-passkey');
    const again = (await signedInAs(pat)).trim();
    check(again === patLabel, `the passkey gives the same account: ${again} after ${patLabel}`);
    said.push('the same passkey gives the same key after signing out');
    await linger(1.5);

    // The same name twice.
    await caption(sam, 'renames himself "Pat"');
    await openPeople(sam);
    await sam.page.click('#rename');
    await sam.page.fill('#rename-input', 'Pat');
    await sam.page.click('#rename-save');
    await closeTablet(sam);
    const twin = `★ Pat #${samLabel.split('#')[1]}`;
    await pat.page.waitForFunction((name) => [...mv.entities.people.values()].some((one) => one.name === name), twin, { timeout: WAIT_MS });
    await caption(pat, `two people are Pat now: sees "${twin.slice(2)}" over Sam's head`);
    said.push('a name that somebody else around has too is shown with the start of its key');
    await linger(2);

    // Too much at once.
    await caption(pat, 'writes six lines in a second: the sixth is held back');
    await closeTablet(pat);
    await pat.page.keyboard.press('Enter');
    for (let index = 1; index <= 6; index++) {
      await pat.page.keyboard.type(`line ${index}`);
      await pat.page.keyboard.press('Enter');
      if (index < 6) await pat.page.keyboard.press('Enter');
    }
    await pat.page.waitForFunction(() => /moment/.test(document.querySelector('#chat-list .chat-alert')?.textContent ?? ''));
    check(await pat.page.inputValue('#chat-input') === 'line 6', 'what was held back stays in the box');
    said.push('a sixth line within a second is held back and stays in the box');
    await linger(1.5);
    await pat.page.keyboard.press('Escape');
    await caption(pat, 'done');
    await caption(sam, 'done');
    await linger();
    check(errors.length === 0, `the pages threw: ${errors.join('; ')}`);
    check(relay.count > 0, 'the relay kept the records');
    console.log(`ok    people: ${said.join('; ')}; the relay keeps ${relay.count} records`);
  } finally {
    for (const one of [pat, sam]) await one?.context.close();
    await browser.close();
    await web.close();
    await relay.close();
    if (videoDir && VIDEO) {
      const file = (name) => join(videoDir, name, readdirSync(join(videoDir, name))[0]);
      const made = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', file('pat'), '-i', file('sam'), '-filter_complex',
        '[0:v][1:v]hstack=inputs=2,setpts=0.5*PTS,fps=30[v]', '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23', VIDEO]);
      if (made.status !== 0) console.error(`ffmpeg failed: ${made.stderr}`);
      rmSync(videoDir, { recursive: true, force: true });
    }
  }
}

try {
  await main();
  process.exit(0);
} catch (error) {
  console.log(`FAIL  people: ${error.message}`);
  process.exit(1);
}
