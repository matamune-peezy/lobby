// Checks the compute steps of the block runtime in a real browser with a real GPU.
//
// A block's storage buffers and compute steps cross as `buf` and `compute` items (packages/engine/sandbox/wire.ts),
// and the page builds and runs them before each picture of the interior (packages/engine/sandbox/compute.ts,
// mirror.ts, scene.ts). This drives tests/runtime/compute.html, which hands the page items as the gate would
// and reads back what the steps wrote through a material that draws four buffers in four columns.
// What the kit and the gate do is in packages/engine/tests/compute.test.mjs.
//
// Cases:
//   check     A step to run once runs once, and a vec3 buffer lies right on the GPU. Steps of every
//             picture add one each picture, in place, reading what the buffer held before. A second
//             step reads what the first wrote in the same picture. New contents of a buffer are taken
//             up and the steps go on from them. A `wgsl` entry in a compute table runs. A step the
//             GPU's compiler refuses is reported and nothing runs; one that names a buffer that is not
//             there is reported as it comes. `deltaTime` adds up to the seconds that went by. Three
//             lists with steps to run once that come before one picture run in order, and new contents
//             of a buffer that come between two of them are written between them.
//   emitters  Emitters (packages/engine/sandbox/emitters.ts), with the buffers read back: one emit of 1,000 writes
//             exactly 1,000 slots in order from the head, with its nth, count, slot as instanceIndex and rand()
//             from 0 to 1, and the next comes round the ring. A picture drawn again starts nothing and dispatches
//             nothing. Two frames' emits before one picture both start, in order, and 64 emits in one picture
//             are each found. More than `births` waits for the next picture. An emit that waited more than
//             250 ms is let go, one that waited less is not. None of it makes a new pipeline (the count changes
//             each picture). A dropped emitter starts nothing; a uniform made anew builds the emitter again; a
//             dropped buffer takes its emitter; a spawn the compiler refuses is reported and starts nothing. An
//             emit waits for a call of world.compute() made before it in its frame; one made while its emitter takes
//             600 ms to compile starts once it is; rand() is another number in each slot after 2^24 more particles.
//             Then times 8 emitters of 4,096 births each starting all they may in every picture (printed).
//   measure   Times steps that cost about LIMITS.computeWork (2^26) at three sizes, of four kinds of
//             entries, and one WGSL step 16 times over it to show that the steps do run. Printed for
//             whoever sets LIMITS.computeWork; judged only in that the WGSL step must take time.
//
// Run, with a dev server of this tree (MV_WEB_URL, ../web-url.mjs):
//
//   NODE_PATH=<playwright> node apps/web/tests/runtime/compute.mjs [check] [emitters] [measure] [--swiftshader]
import { createRequire } from 'node:module';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const cases = args.filter((a) => !a.startsWith('--')); if (cases.length === 0) cases.push('check', 'emitters', 'measure');
const base = await webUrl();
let failed = 0; const fail = (text) => { failed++; console.log(`FAIL ${text}`); };
const near = (a, b, by = 1.5) => Math.abs(a - b) <= by;

const SOFT = args.includes('--swiftshader');
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(SOFT ? ['--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-features=Vulkan', '--use-angle=vulkan'])] });
const page = await browser.newPage();
page.on('pageerror', (e) => fail(`page error: ${String(e).slice(0, 300)}`));
await page.goto(`${base}tests/runtime/compute.html`);
await page.waitForFunction(() => window.api !== undefined, null, { timeout: 120000 });

if (cases.includes('check')) {
  const r = await page.evaluate(() => window.api.check());
  // Each column c is (r, g, b) = (buf1[c].z + buf2[c], buf3[c].y, 20 buf1[c].x + buf1[c].y): see compute-page.js.
  if (!r.buildable) fail('nodes.ts cannot build `buffer` and `deltaTime`');
  if (!r.first) fail('the steps never ran');
  else {
    console.log(`first picture that ran: ${r.first.picture}, columns ${JSON.stringify(r.first.columns)}`);
    r.first.columns.forEach(([red, green, blue], c) => {
      if (!near(blue, 20 * c + 10)) fail(`column ${c}: the step to run once gave ${blue}, expected ${20 * c + 10} (a vec3 buffer read wrong, or run more than once)`);
      if (!near(red, 2 * green)) fail(`column ${c}: buf1.z + buf2 is ${red}, buf3.y ${green}: the second step did not read what the first wrote`);
    });
    const [[r0, g0]] = r.first.columns, [[r20, g20, b20]] = r.after20;
    console.log(`after 20 more: ${JSON.stringify(r.after20)}`);
    if (!near(r20 - r0, 40) || !near(g20 - g0, 20)) fail(`20 pictures added ${r20 - r0} and ${g20 - g0}, expected 40 and 20: the steps did not run once a picture`);
    if (!near(b20, 10)) fail(`the step to run once ran again: ${b20}`);
  }
  console.log(`after new contents of a buffer (100): ${JSON.stringify(r.afterReplace)}`);
  if (!near(r.afterReplace[0][1], 101)) fail(`the steps did not go on from the new contents: ${r.afterReplace[0][1]}, expected 101`);
  console.log(`after a wgsl step: ${JSON.stringify(r.afterWgsl)}`);
  if (!(r.afterReplace[0][0] - r.afterWgsl[0][0] > 80)) fail(`the wgsl step did not put 4 into the buffer: ${r.afterWgsl[0][0]}`);
  if (!r.brokenStill) fail('a step the compiler refused still changed the picture');
  if (!r.reportsBroken.some((x) => x.includes('could not compile'))) fail(`a step the compiler refused was not reported: ${JSON.stringify(r.reportsBroken)}`);
  if (!r.reportsMissing.some((x) => x.includes('buffer 9 is not there'))) fail(`a step that reads a buffer that is not there was not reported: ${JSON.stringify(r.reportsMissing)}`);
  console.log(`deltaTime over 30 pictures: ${(r.delta.sumTimes100 / 100).toFixed(3)} s, measured ${r.delta.seconds.toFixed(3)} s`);
  if (!near(r.delta.sumTimes100 / 100, r.delta.seconds, 0.05)) fail('deltaTime does not add up to the time that went by');
  // Steps to run once that wait in three lists: in order, each step once, as many lists in a picture as hold together.
  console.log(`three lists of steps to run once, the red of each picture as it changed: ${JSON.stringify(r.queued)}, then ${r.queuedAfter}`);
  const rank = (x) => [50, 100, 200].findIndex((v) => near(v, x));
  const ran = r.queued.filter((x, k) => k > 0 || !near(x, r.queuedBefore));
  const inOrder = ran.every((x, k) => rank(x) >= 0 && (k === 0 || rank(x) > rank(ran[k - 1])));
  if (!inOrder || !near(ran.at(-1), 200)) fail(`three lists of steps to run once did not run in order (50, 100, 200): ${JSON.stringify(r.queued)}`);
  if (!near(r.queuedAfter, 200)) fail(`a step to run once ran again: ${r.queuedAfter}, expected 200`);
  // New contents of a buffer between two lists that use it: written after the first and before the second.
  console.log(`new contents between two lists, the red of each picture as it changed: ${JSON.stringify(r.between)}, then ${r.betweenAfter}`);
  if (!near(r.betweenAfter, 60) || r.between.some((x) => near(x, 50) || near(x, 100))) fail(`new contents of a buffer were not written right after the list before them and before the list after them (0.5, 0.3, x 2: 30 at most on the way, 60 at last): ${JSON.stringify(r.between)}, then ${r.betweenAfter}`);
  // The refused WGSL step is reported by three twice: the compiler's own words, and the pipeline it could not make of them.
  const unexpected = r.errors.filter((e) => !e.includes('return statement type must match') && !e.includes('is invalid due to a previous error'));
  for (const e of unexpected) fail(`three said: ${e}`);
  console.log(`reports: ${r.reports.length}, three's errors: ${r.errors.length} (the refused WGSL step's)`);
}

if (cases.includes('emitters')) {
  const r = await page.evaluate(() => window.api.emitters());
  console.log(`emitter compiled after ${r.compiledAfter} pictures, its head then ${r.head}`);
  if (r.head < 0) fail('the emitter never started anything');
  else {
    const ok = (what, why) => { if (why) fail(`${what}: ${why}`); };
    ok('one emit of 1,000', r.one);
    console.log(`rand(): mean ${r.rand.mean.toFixed(3)}, ${r.rand.distinct} distinct of 1,000, ${r.rand.sameAsSecond} equal to the second call's`);
    if (!(Math.abs(r.rand.mean - 0.5) < 0.05) || r.rand.distinct < 990 || r.rand.sameAsSecond > 5) fail('rand() does not look like a new number for each particle and call');
    ok('the second emit of 1,000, round the ring', r.wrap);
    if (r.wrapLeft !== 500) fail(`the second emit left ${r.wrapLeft} of the first, expected 500`);
    if (r.wrapRandSame > 5) fail(`${r.wrapRandSame} particles of the second emit had the rand() of the first's of the same nth`);
    if (!r.again) fail('a picture drawn again changed what the emitter wrote');
    if (r.idleCalls !== 0) fail(`an emitter with nothing to start dispatched: ${r.idleCalls} compute calls in three pictures`);
    ok('two frames before one picture', r.two);
    ok('64 emits in one picture', r.many);
    console.log(`more than births: ${JSON.stringify(r.birthsFirst)} after one picture, ${JSON.stringify(r.birthsThen)} after two`);
    if (JSON.stringify(r.birthsFirst) !== '[600,0]') fail(`more than births in one picture: ${JSON.stringify(r.birthsFirst)}, expected [600,0]`);
    ok('more than births, after the next picture', r.births);
    if (r.old !== 0 || r.oldCalls !== 0) fail(`an emit that waited 300 ms started ${r.old} particles (${r.oldCalls} compute calls)`);
    ok('an emit that waited 120 ms', r.young);
    console.log(`pipelines and shader modules made while the count changed: ${JSON.stringify(r.compiles)}`);
    if (r.compiles.pipelines !== 0 || r.compiles.modules !== 0) fail(`a count that changed made new pipelines: ${JSON.stringify(r.compiles)}`);
    if (r.dropped[0] !== 0 || r.dropped[1] !== 0) fail(`a dropped emitter started ${r.dropped[0]} (${r.dropped[1]} compute calls)`);
    console.log(`uniform: 5 after ${r.uniform[0]} pictures, 7 after it was made anew ${r.uniform[1]} pictures later`);
    if (r.uniform[0] < 0 || r.uniform[1] < 0) fail(`an emitter reading a uniform did not start, or was not built again with the new one: ${JSON.stringify(r.uniform)}`);
    if (r.afterBufferDrop !== 0) fail(`an emitter whose buffer was dropped still dispatched (${r.afterBufferDrop} compute calls)`);
    if (!r.brokenReports.some((x) => x.startsWith('material-failed') && x.includes('could not compile'))) fail(`a spawn the compiler refused was not reported: ${JSON.stringify(r.brokenReports)}`);
    if (r.brokenCalls !== 0) fail(`a spawn the compiler refused still dispatched (${r.brokenCalls} compute calls)`);
    console.log(`a call and an emit in one frame: ${JSON.stringify(r.order)}`);
    if (!r.order.every((x) => x === 2001)) fail(`an emit did not wait for the call of world.compute() made before it in its frame: ${JSON.stringify(r.order)}, expected 2001 in every slot`);
    console.log(`an emit made while its emitter took 600 ms to compile started ${r.slow} ms after it`);
    if (r.slow < 0) fail('an emit made while its emitter was being compiled was let go');
    console.log(`rand() after 2^24 particles: ${r.serial.same} of 2^20 slots held the same number`);
    if (!r.serial.nonzero || r.serial.same > 64) fail(`rand() came round after 2^24 particles: ${r.serial.same} of 2^20 slots held the same number`);
    for (const x of r.reports) fail(`emitters reported: ${x}`);
    const unexpected = r.errors.filter((e) => !e.includes('return statement type must match') && !e.includes('is invalid due to a previous error'));
    for (const e of unexpected) fail(`three said: ${e}`);
  }
  const m = await page.evaluate(() => window.api.measureEmitters());
  if (m.refused) fail(`the timed spawn was refused: ${m.refused}`);
  else {
    console.log(`adapter: ${m.adapter}; spawn cost ${m.cost}, each emitter reserves ${m.work} (8: ${m.reserved}, ${(100 * m.reserved / m.computeWork).toFixed(1)}% of computeWork)`);
    console.log('ms a picture: none started, then more for 1 emitter x 4,096 and for 8 x 4,096');
    for (const row of m.rows) {
      console.log(`  ${row.none}   +${row.one}   +${row.eight}   (dispatches a picture: ${row.dispatches.join(', ')})`);
      if (row.dispatches.join() !== '0,1,8') fail(`the timed pictures did not dispatch 0, 1 and 8 spawns: ${row.dispatches.join(', ')} a picture`);
    }
    for (const x of m.reports) fail(`measure emitters: ${x}`);
  }
}

if (cases.includes('measure')) {
  const m = await page.evaluate(() => window.api.measure());
  console.log(`adapter: ${m.adapter}; an empty picture: ${m.emptyMs} ms`);
  console.log('kind         count     cost        work   ms a picture   ms per 2^26');
  for (const row of m.rows) {
    if (row.refused) { console.log(`${row.kind.padEnd(10)} ${String(row.count).padStart(8)}   refused: ${row.refused}`); continue; }
    console.log(`${row.kind.padEnd(10)} ${String(row.count).padStart(8)} ${String(row.cost).padStart(8)} ${String(row.work).padStart(11)} ${String(row.ms).padStart(14)} ${String(row.msPer2pow26).padStart(13)}`);
  }
  const heavy = m.rows.find((row) => row.kind === 'wgsl' && row.count === 1 << 20);
  if (!heavy || !(heavy.ms > 0.2)) fail(`a WGSL step 16 times over the limit took ${heavy?.ms} ms: the steps did not run, and nothing measured here means anything`);
  for (const x of m.reports) fail(`measure: ${x}`);
}

await browser.close();
console.log(failed === 0 ? 'ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
