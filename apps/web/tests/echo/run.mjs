import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { report } from './report.mjs';
import { Room } from './room.mjs';
import { webUrl } from '../web-url.mjs';
import { nearSignal } from './signal.mjs';

const rooms = {
  quiet: { gain: .16, delay: .015 },
  loud: { gain: .8 },
  long: { gain: .5, delay: .30 },
  room: { gain: .45, reflections: true },
  noise: { gain: .5, noise: true },
  clipped: { gain: .7, clip: .07 },
  change: { gain: .5, change: true },
  double: { gain: .45, double: true },
};
const { values: opts } = parseArgs({ options: {
  repeat: { type: 'string', default: '4' }, jobs: { type: 'string', default: '2' },
  case: { type: 'string' }, save: { type: 'string' }, debug: { type: 'boolean' },
} });
const controller = new AbortController();
const { signal } = controller;
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => {
  process.exitCode = s === 'SIGINT' ? 130 : 1;
  controller.abort();
});

const call = (p, name, arg) => p.evaluate(([key, value]) => window.room[key](value), [name, arg]);

async function trial(chromium, url, task) {
  const { name, cancel, seed } = task;
  const spec = rooms[name];
  const devices = [], launches = [], errors = [];
  const stop = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  async function run() {
    devices.push(new Room(false));
    devices.push(new Room(true));
    const [a, b] = devices;
    const lib = join(a.root, 'loop.so');
    a.run('cc', '-shared', '-fPIC', '-o', lib, fileURLToPath(new URL('loopback.c', import.meta.url)), '-ldl');
    await Promise.all(devices.map(r => r.start()));
    await b.configure(spec);
    stop.throwIfAborted();
    const pages = await Promise.all(devices.map(async r => {
      const pending = chromium.launch({
        channel: 'chromium', ignoreDefaultArgs: ['--mute-audio'],
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, timeout: 8000,
        env: { ...r.env, LD_PRELOAD: lib },
        args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
          '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'],
      });
      launches.push(pending);
      const browser = await pending;
      const p = await browser.newPage({ permissions: ['microphone'] });
      p.on('pageerror', e => errors.push(e.message));
      p.on('response', r => { if (r.status() >= 400) errors.push(r.url() + ' ' + r.status()); });
      if (opts.debug) p.on('console', m => console.error(m.text().slice(0, 300)));
      await p.goto(url, { timeout: 5000 });
      await p.waitForFunction(() => window.room, undefined, { timeout: 4000 });
      await call(p, 'init', { a: r === a, cancel });
      return p;
    }));
    const [A, B] = pages;
    const offer = await call(A, 'describe');
    const answer = await call(B, 'describe', offer);
    await call(A, 'answer', answer);
    const [, settings] = await Promise.all(pages.map(p => call(p, 'join')));
    if (opts.debug) console.error(settings);
    if (settings.label !== 'mic' || settings.echoCancellation !== cancel) throw Error(JSON.stringify(settings));
    const raw = b.write('near.raw', Buffer.from(nearSignal(spec, seed).buffer));
    await Promise.all(pages.map(p => call(p, 'start', { seed, double: spec.double })));
    const child = b.launch('pw-play', '--target=mix', '--latency=10ms', '--raw', '--rate=48000', '--format=f32', '--channels=1', raw);
    await wait(3300, undefined, { signal: stop });
    if (!b.children.has(child)) throw Error('Near audio stopped early');
    if (spec.change) b.changeDelay();
    await wait(spec.double ? 9200 : 6600, undefined, { signal: stop });
    const results = await Promise.all(pages.map(p => call(p, 'finish')));
    if (errors.length) throw Error(errors[0]);
    return { ...task, spec, a: results[0], b: results[1] };
  }
  try {
    return await Promise.race([run(), new Promise((_, reject) => {
      stop.addEventListener('abort', () => reject(stop.reason), { once: true });
    })]);
  } catch (e) {
    throw Error([e.message, ...new Set(errors)].join(' '));
  } finally {
    await Promise.allSettled(launches.map(async l => (await l).close()));
    await Promise.all(devices.map(r => r.close()));
  }
}

// A full lag search must never delay another pair's live room changes.
async function measure(result) {
  const worker = new Worker(new URL('./analyze.mjs', import.meta.url), { workerData: result });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Analysis timed out')), 10000);
      worker.once('message', resolve);
      worker.once('error', reject);
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function main() {
  const missing = ['pipewire', 'pipewire-pulse', 'wireplumber', 'pw-dump', 'pw-cli', 'pw-play', 'cc']
    .filter(bin => !process.env.PATH.split(':').some(d => existsSync(join(d, bin))));
  if (missing.length) {
    console.error('NOT RUN — missing ' + missing.join(', '));
    process.exitCode = 2;
    return;
  }
  const { chromium } = createRequire(import.meta.url)('playwright');
  const queue = [], results = [];
  if (!/^[1-9]\d*$/.test(opts.repeat) || !/^[1-4]$/.test(opts.jobs)) throw Error('Use positive repeat and 1–4 jobs');
  for (let i = 1; i <= Number(opts.repeat); i++) {
    for (const name of Object.keys(rooms)) {
      if (opts.case && opts.case !== name) continue;
      for (const cancel of [false, true]) queue.push({ name, cancel, seed: i });
    }
  }
  if (!queue.length) throw Error('Unknown case');
  if (opts.save) mkdirSync(opts.save, { recursive: true });
  const url = (await webUrl()) + 'tests/echo/echo.html';
  async function worker() {
    while (queue.length && !signal.aborted) {
      const task = queue.shift();
      const id = [task.name, task.cancel ? 'on' : 'off', task.seed].join('-');
      try {
        const result = await trial(chromium, url, task);
        if (opts.save) writeFileSync(join(opts.save, id + '.json'), JSON.stringify(result), { flag: 'wx', mode: 0o600 });
        const metrics = await measure(result);
        results.push({ ...task, ...metrics });
        const heard = ({ received, late, missed, jumps, steered, wait }) => `${received} (late ${late}, missed ${missed}, jumps ${jumps}, steered ${steered}, wait ${Math.round(wait * 1000)} ms)`;
        console.error(id, 'frames at A', heard(result.a), 'at B', heard(result.b));
      } catch (e) {
        if (signal.aborted) return;
        results.push({ ...task, error: e.message });
        console.error('BROKEN', id, e.message);
        process.exitCode = 1;
      }
    }
  }
  await Promise.all(Array.from({ length: Number(opts.jobs) }, worker));
  if (!signal.aborted && report(results)) process.exitCode = 1;
}
await main();
