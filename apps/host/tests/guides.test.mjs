// The guides `mv-host run` keeps in the folder it serves (../src/guides.ts): AGENTS.md, CLAUDE.md and program.d.ts, made
// from this checkout's docs/build.md and contract, written at the start and again when the world's pages go by another
// version of the contract, only where they are not what they are to be, and in place of whatever lay there. The host
// here is a stand-in handed to `main`, as `startHost`: what `run` does with the engine is in run.test.mjs.

import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { GUIDE_FILES, PROGRAM_API } from '../../../packages/engine/extras/host/HostFolder.ts';
import { servePage } from '../../../packages/engine/tests/list.mjs';
import { freePort, nodeId } from '../../../packages/engine/tests/node.mjs';
import { release } from '../../../packages/engine/wasm/mv_client_web.js';
import { engineImports } from '../src/engine.ts';
import { createFolderSource } from '../src/folder.ts';
import { guides, writeGuides } from '../src/guides.ts';
import { startHost } from '../src/host.ts';
import { main } from '../src/main.ts';
import { tempDir, until } from './helpers.mjs';

// The engine's files are loaded only once the hook is there for what they import in turn.
engineImports();
const { FakeTransport } = await import('../../../packages/engine/tests/fakes.mjs');

const GUIDE = await readFile(new URL('../../../docs/build.md', import.meta.url), 'utf8');
const CONTRACT = await readFile(new URL('../../../packages/engine/program.d.ts', import.meta.url), 'utf8');
const MAIN = 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n';

/** A block folder with its two files. */
async function blockFolder(t) {
  const top = await tempDir(t);
  const folder = join(top, 'my block');
  await mkdir(folder);
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 10, 10] }));
  await writeFile(join(folder, 'main.js'), MAIN);
  return { top, folder };
}

/** The guides as they lie in `folder`, by name, as text. */
async function lying(folder) {
  return Object.fromEntries(await Promise.all(GUIDE_FILES.map(async (name) => [name, await readFile(join(folder, name), 'utf8').catch(() => null)])));
}

test('the guides are this checkout\'s guide and contract, for this version of the contract and this release', async () => {
  const made = await guides();
  const said = `Written by lobby.ws for program API ${PROGRAM_API}, release ${release()}. It is replaced on every update, so keep your own notes in NOTES.md.`;
  const text = (name) => new TextDecoder().decode(made.get(name));
  assert.deepEqual([...made.keys()], [...GUIDE_FILES]);
  assert.equal(text('AGENTS.md'), `<!-- ${said} -->\n\n${GUIDE}`);
  assert.equal(text('program.d.ts'), `// ${said}\n\n${CONTRACT}`);
  assert.match(text('CLAUDE.md'), /^<!-- [^\n]* -->\n@AGENTS\.md\n$/);
});

test('the guides are written where they are not what they are to be, in place of what lies there, and nothing else is', async (t) => {
  const { top, folder } = await blockFolder(t);
  const made = await guides();
  assert.deepEqual(await writeGuides(folder), [...GUIDE_FILES]);
  const want = Object.fromEntries([...made].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]));
  assert.deepEqual(await lying(folder), want);
  // All as it is to be: nothing is written, and the files keep their times.
  const before = (await stat(join(folder, 'AGENTS.md'))).mtimeMs;
  assert.deepEqual(await writeGuides(folder), []);
  assert.equal((await stat(join(folder, 'AGENTS.md'))).mtimeMs, before);

  // What was changed or removed is put back; the person's notes and the block are left as they are.
  await writeFile(join(folder, 'AGENTS.md'), 'my own guide');
  await rm(join(folder, 'CLAUDE.md'));
  await writeFile(join(folder, 'NOTES.md'), 'my notes');
  assert.deepEqual(await writeGuides(folder), ['AGENTS.md', 'CLAUDE.md']);
  assert.deepEqual(await lying(folder), want);
  assert.equal(await readFile(join(folder, 'NOTES.md'), 'utf8'), 'my notes');
  assert.equal(await readFile(join(folder, 'main.js'), 'utf8'), MAIN);

  // A link in a guide's place is replaced by the guide, and what it led to is not written.
  const elsewhere = join(top, 'elsewhere.md');
  await writeFile(elsewhere, 'somebody else\'s');
  await rm(join(folder, 'program.d.ts'));
  await symlink(elsewhere, join(folder, 'program.d.ts'));
  assert.deepEqual(await writeGuides(folder), ['program.d.ts']);
  assert.ok((await lstat(join(folder, 'program.d.ts'))).isFile());
  assert.equal(await readFile(elsewhere, 'utf8'), 'somebody else\'s');
  assert.deepEqual((await readdir(folder)).sort(), ['AGENTS.md', 'CLAUDE.md', 'NOTES.md', 'block.json', 'main.js', 'program.d.ts'], 'something was left beside them');
  assert.equal(await readlink(join(folder, 'program.d.ts')).catch(() => null), null);
});

test('a folder the host may not write in refuses the guides, and keeps nothing of them', { skip: process.getuid?.() === 0 && 'root writes anywhere' }, async (t) => {
  const { folder } = await blockFolder(t);
  await chmod(folder, 0o500);
  try {
    await assert.rejects(writeGuides(folder), { code: 'EACCES' });
    assert.deepEqual((await readdir(folder)).sort(), ['block.json', 'main.js']);
  } finally {
    await chmod(folder, 0o700);
  }
});

/**
 * Runs `mv-host run` in this process for a folder of a world with a page, with `startHost` handed in: what it is given,
 * and `act(options)` before the host is retired, which ends the run with 3. What `run` says is in `err`.
 */
async function run(t, folder, act) {
  const top = await tempDir(t);
  const runtime = join(top, 'run');
  await mkdir(runtime, { mode: 0o700 });
  const worldFile = join(top, 'world.json');
  await writeFile(worldFile, JSON.stringify({ page: 'https://world.example', nodes: [{ id: 'ab'.repeat(32), url: 'wss://node.example' }] }));
  const err = [];
  let handed;
  const status = await main(['run', folder, '--world', worldFile, '--key', join(top, 'host.key'), '--corner', '12,12', '--rtc-bind', '127.0.0.1', '--no-host-half'], {
    env: { XDG_RUNTIME_DIR: runtime, HOME: top },
    out: () => {},
    err: (line) => err.push(line),
    identify: async () => ({ identity: '22'.repeat(32), key: '11'.repeat(32) }),
    startHost: async (options) => {
      handed = options;
      let retire;
      const retired = new Promise((settle) => void (retire = settle));
      void act(options).finally(() => retire());
      return {
        status: () => ({ key: '11'.repeat(32), identity: '22'.repeat(32) }),
        reload: async () => ({ ok: false, errors: [] }),
        stop: async () => {},
        retired,
      };
    },
  });
  return { status, err, handed };
}

test('mv-host run writes the guides before its host starts, and again when the world goes by another version of the contract', async (t) => {
  const { folder } = await blockFolder(t);
  const made = Object.fromEntries([...(await guides())].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]));
  let atStart;
  const { status, err, handed } = await run(t, folder, async (options) => {
    atStart = await lying(folder);
    await writeFile(join(folder, 'AGENTS.md'), 'an older guide');
    await rm(join(folder, 'program.d.ts'));
    // Heard twice at once, it is written twice, one time after the other.
    options.worldApi(PROGRAM_API + 1);
    options.worldApi(PROGRAM_API + 2);
    await until(async () => (await lying(folder))['program.d.ts'] !== null && (await lying(folder))['AGENTS.md'] === made['AGENTS.md']);
  });
  assert.equal(status, 3, err.join('\n'));
  assert.deepEqual(atStart, made);
  assert.deepEqual(await lying(folder), made);
  assert.equal(typeof handed.worldApi, 'function');
  assert.deepEqual(err.filter((line) => line.includes('guides')), []);
});

test('mv-host run serves a folder it may not write the guides into, and says so once', { skip: process.getuid?.() === 0 && 'root writes anywhere' }, async (t) => {
  const { folder } = await blockFolder(t);
  await chmod(folder, 0o500);
  try {
    const { status, err } = await run(t, folder, async (options) => {
      options.worldApi(PROGRAM_API + 1);
      await new Promise((settle) => setTimeout(settle, 100));
    });
    assert.equal(status, 3, err.join('\n'));
    const said = err.filter((line) => line.includes('guides'));
    assert.equal(said.length, 1, err.join('\n'));
    assert.match(said[0], /^mv-host: the guides for whoever builds in the folder cannot be written into it: EACCES/);
  } finally {
    await chmod(folder, 0o700);
  }
});

test('a host tells of the version of the contract the published list names each time it is another', async (t) => {
  // A node where nothing listens: the host never signs in, and reads the list all the same.
  const node = { id: nodeId(7), url: `ws://127.0.0.1:${await freePort()}` };
  const list = (api) => JSON.stringify({ ...(api === undefined ? {} : { api }), nodes: [node] });
  const page = await servePage(t, list(PROGRAM_API));
  const folder = join(await tempDir(t), 'block');
  await mkdir(folder);
  const heard = [];
  const host = await startHost({
    folder,
    source: createFolderSource(folder),
    check: undefined,
    nodes: [node],
    follows: { url: page.url, everyMs: 30 },
    worldApi: (api) => void heard.push(api),
    page: 'https://world.example/',
    box: [25, 25, 10, 10, 5],
    at: [30, 30],
    maxVisitors: 4,
    identity: { rootSeed: new Uint8Array(32).fill(0x5a), deviceSeed: new Uint8Array(32).fill(0xc3) },
    rtc: { bind: '127.0.0.1', port: undefined },
    uploadBytesPerSecond: undefined,
    report: () => {},
    warn: () => {},
  }, () => new FakeTransport());
  t.after(() => host.stop());
  const read = async () => {
    const readings = page.asked;
    await until(() => page.asked > readings + 2);
  };
  await read();
  assert.deepEqual(heard, [PROGRAM_API]);
  page.body = list(PROGRAM_API + 1);
  await read();
  page.body = list(undefined);
  await read();
  page.body = list(PROGRAM_API);
  await read();
  assert.deepEqual(heard, [PROGRAM_API, PROGRAM_API + 1, undefined, PROGRAM_API]);
});
