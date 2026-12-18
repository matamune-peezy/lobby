// A program's physics behind the real wall (rule 14 of packages/engine/sandbox/wire.ts), in a real browser:
// the sandbox asks the gate for PhysX, the gate fetches it once and hands it down, the sandbox compiles it,
// and `physics.start()` resolves; a body dropped in the program's world lands on a mesh it drew. And what the
// page is given of the interior (packages/engine/sandbox/program.ts and mirror.ts): the objects that are
// solid to people, with their belts, and the pushes of its visitor.
//
// It drives tests/runtime/physics.html (physics-page.ts), which runs the program written below through
// mv-engine/sandbox/program as the world's page runs a block's program.
//
// Cases:
//   falls     start() resolves (how long it took is printed, with the runtime's own line of
//             how long PhysX took to come and to compile), and a crate bound to a dynamic body falls
//             from 3 m onto the floor the program drew and rests on it.
//   solids    The floor, the belt and the instanced steps are solid, the belt with its speed held to
//             MAX_BELT_SPEED; what says it is passable, what is hidden and the crate, which a dynamic
//             body moves, are not. The hidden one is once it is shown, and `solidsVersion` says so.
//   pushes    Two pushes the program gives as its visitor enters come to the page as one, each number
//             held to MAX_PUSH_SPEED; and nothing is taken while the visitor is outside.
//
// Run, with a dev server of this tree (MV_WEB_URL, ../web-url.mjs):
//
//   NODE_PATH=<playwright> node apps/web/tests/runtime/physics.mjs [falls] [solids] [pushes] [--webgpu]
//
// It draws with WebGL 2 unless --webgpu is given. Exits 0 if every case passes, 1 otherwise.

import { createRequire } from 'node:module';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const cases = args.filter((a) => !a.startsWith('--'));
if (cases.length === 0) cases.push('falls', 'solids', 'pushes');
const base = await webUrl();
const WEBGPU = args.includes('--webgpu');
let failed = 0;
const check = (what, ok, said = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}${said ? ` (${said})` : ''}`);
};

const PROGRAM = `import * as THREE from 'three';
import { scene, physics, world } from 'mv';

let crate;
let hidden;
let time = 0;
let told = false;
const box = (name, size, at) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color: 0x8899aa }));
  mesh.name = name;
  mesh.position.set(...at);
  scene.add(mesh);
  return mesh;
};

export async function init() {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  box('floor', [8, 0.2, 8], [0, -0.1, 0]);
  box('belt', [2, 0.2, 2], [2.5, 0.1, 2.5]).userData.belt = [50, 0, 1];
  box('ghost', [1, 1, 1], [-2, 0.5, 0]).userData.passable = true;
  hidden = box('hidden', [1, 1, 1], [-2, 0.5, 2]);
  hidden.visible = false;
  const steps = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial(), 3);
  steps.name = 'steps';
  for (let k = 0; k < 3; k += 1) steps.setMatrixAt(k, new THREE.Matrix4().makeTranslation(-3, 0.25 + k * 0.5, -3 + k * 0.5));
  scene.add(steps);
  crate = box('crate', [0.5, 0.5, 0.5], [0, 3, 0]);
  const t0 = performance.now();
  await physics.start({ ground: false });
  console.log('physics.start() resolved in ' + Math.round(performance.now() - t0) + ' ms');
  const body = physics.body('dynamic', { object: crate });
  body.shape({ box: [0.25, 0.25, 0.25] });
}

export function enter() {
  world.push([0, 4, 0]);
  world.push([1, 100, 0]);
}

export function frame(f) {
  physics.step(Math.min(f.delta, 0.1));
  time += f.delta;
  if (time > 1) hidden.visible = true;
  if (!told && time > 3) {
    told = true;
    console.log('the crate rests at ' + crate.position.y.toFixed(3));
  }
}
`;

const browser = await chromium.launch({ args: WEBGPU ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan'] : [] });

/** Opens the page with the program, and waits until it is ready. Gives the page and every line of its console. */
async function open() {
  const page = await browser.newPage();
  const lines = [];
  page.on('console', (message) => lines.push(message.text()));
  page.on('pageerror', (error) => lines.push(`page error: ${String(error).slice(0, 300)}`));
  const files = [['main.js', PROGRAM], ['block.json', JSON.stringify({ size: [8, 6, 8], main: 'main.js', api: 1 })]];
  await page.addInitScript((given) => { window.mvPhysics = given; }, { files, size: [8, 6, 8] });
  const t0 = Date.now();
  await page.goto(`${base}tests/runtime/physics.html${WEBGPU ? '' : '?webgl'}`);
  await page.waitForFunction(() => window.t !== undefined && window.t.state !== 'starting', null, { timeout: 120_000 });
  const state = await page.evaluate(() => [window.t.state, window.t.failed, window.t.readyMs]);
  return { page, lines, state, ms: Date.now() - t0 };
}

/** Resolves to whether a line of `lines` matches `pattern` within `ms`. */
const heard = (lines, pattern, ms = 30_000) => new Promise((done) => {
  const t0 = Date.now();
  const look = () => { if (lines.some((line) => pattern.test(line))) done(true); else if (Date.now() - t0 > ms) done(false); else setTimeout(look, 100); };
  look();
});
const until = (page, test, ms = 30_000) => page.waitForFunction(test, null, { timeout: ms }).then(() => true, () => false);

const block = await open();
check('the program is ready', block.state[0] === 'ready', block.state[0] === 'ready' ? `in ${Math.round(block.state[2])} ms` : `${block.state[0]}: ${block.state[1]}; the page said ${block.lines.slice(-6).join(' / ')}`);

if (block.state[0] === 'ready') {
  const solidsBefore = await block.page.evaluate(() => window.t.solids());
  const versionBefore = await block.page.evaluate(() => window.t.solidsVersion);
  const outsidePush = await block.page.evaluate(() => window.t.pushedOutside());
  await block.page.evaluate(() => window.t.enter());

  if (cases.includes('falls')) {
    const started = block.lines.find((line) => /physics\.start\(\) resolved in \d+ ms/.test(line));
    const came = block.lines.find((line) => /PhysX came in \d+ ms and was compiled in \d+ ms/.test(line));
    check('falls: physics.start() resolves in a visitor\'s sandbox, and the runtime says how long PhysX took', started !== undefined && came !== undefined, `${started ?? 'no start'}; ${came ?? 'no line of the runtime'}`);
    const rested = await heard(block.lines, /the crate rests at/);
    const line = block.lines.find((one) => /the crate rests at/.test(one));
    const y = line ? Number(/rests at (-?[\d.]+)/.exec(line)[1]) : NaN;
    check('falls: a crate dropped from 3 m rests on the floor the program drew, its middle 0.25 m up', rested && Math.abs(y - 0.25) < 0.05, line ?? `no word of it; the page said ${block.lines.slice(-6).join(' / ')}`);
  }

  if (cases.includes('solids')) {
    const byName = Object.fromEntries(solidsBefore.map((one) => [one.name, one]));
    const names = Object.keys(byName).sort();
    check('solids: the floor, the belt and the instanced steps are solid, and what is passable, hidden or moved by a dynamic body is not',
      JSON.stringify(names) === JSON.stringify(['belt', 'floor', 'steps']), names.join(', '));
    check('solids: the belt comes with its speed held to MAX_BELT_SPEED, the others with none', JSON.stringify(byName.belt?.belt) === JSON.stringify([20, 0, 1]) && byName.floor?.belt === null && byName.steps?.instanced === true,
      JSON.stringify(solidsBefore));
    const shown = await until(block.page, () => window.t.solids().some((one) => one.name === 'hidden'), 15_000);
    const versionAfter = await block.page.evaluate(() => window.t.solidsVersion);
    check('solids: what was hidden is solid once it is shown, and solidsVersion rose', shown && versionAfter > versionBefore, `version ${versionBefore} then ${versionAfter}`);
  }

  if (cases.includes('pushes')) {
    const came = await until(block.page, () => window.t.pushes().length > 0, 10_000);
    const pushes = await block.page.evaluate(() => window.t.pushes());
    check('pushes: the two pushes of the visitor\'s entering come to the page as one, each number held to MAX_PUSH_SPEED',
      came && JSON.stringify(pushes) === JSON.stringify([[1, 34, 0]]), JSON.stringify(pushes));
    check('pushes: the page takes none while the visitor is outside', outsidePush === null, JSON.stringify(outsidePush));
  }
}

const errors = block.lines.filter((line) => line.startsWith('page error'));
check('the page threw nothing', errors.length === 0, errors.join(' / '));
await browser.close();
process.exit(failed === 0 ? 0 : 1);
