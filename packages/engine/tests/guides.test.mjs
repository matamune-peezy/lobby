// The guides whatever hosts a block's folder keeps there for whoever builds in it (`GUIDE_FILES` and `guideFiles` of
// ../extras/host/HostFolder.ts): what they are made of, that no block may name them, that a host takes no change of
// them for a change of its block, and how a page writes them into a folder it opened (../extras/tab/TabFolder.ts).
// Also what a block of a newer contract is told. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FakeFolder, FakeNetwork, nameOf } from './fakes.mjs';

const { API_BEFORE_RELEASE_1, BLOCK_FILE, GUIDE_FILES, PROGRAM_API, apiNote, createBlockFormat, guideFiles, readBlockFile } = await import('../extras/host/HostFolder.ts');
const { OpenedFolder } = await import('../extras/tab/TabFolder.ts');
const { World } = await import('../World.ts');
const { HostBlock } = await import('../systems/HostBlock.ts');
const client = await import('../wasm/mv_client_web.js');
client.initSync({ module: readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)) });

const GUIDE = readFileSync(new URL('../../../docs/build.md', import.meta.url), 'utf8');
const CONTRACT = readFileSync(new URL('../program.d.ts', import.meta.url), 'utf8');
const text = (bytes) => new TextDecoder().decode(bytes);
const bytes = (text) => new TextEncoder().encode(text);

test('the guides are the guide to building a block, the contract and a CLAUDE.md that points to the first, each saying for which version and release', () => {
  const release = client.release();
  const guides = guideFiles(GUIDE, CONTRACT, release);
  assert.deepEqual([...guides.keys()], [...GUIDE_FILES]);
  const said = `Written by lobby.ws for program API ${PROGRAM_API}, release ${release}. It is replaced on every update, so keep your own notes in NOTES.md.`;
  assert.equal(text(guides.get('AGENTS.md')), `<!-- ${said} -->\n\n${GUIDE}`);
  assert.equal(text(guides.get('program.d.ts')), `// ${said}\n\n${CONTRACT}`);
  const claude = text(guides.get('CLAUDE.md')).split('\n');
  assert.deepEqual([claude.length, claude[1], claude[2]], [3, '@AGENTS.md', ''], 'CLAUDE.md is one line of header and @AGENTS.md');
  assert.match(claude[0], /^<!-- .* -->$/);
  // Another release is another header, and nothing else changes.
  assert.notDeepEqual(guideFiles(GUIDE, CONTRACT, release + 1).get('AGENTS.md'), guides.get('AGENTS.md'));
  assert.deepEqual(guideFiles(GUIDE, CONTRACT, release + 1).get('CLAUDE.md'), guides.get('CLAUDE.md'));
});

test('no block names a guide, in any case, as a file or as its main file', () => {
  const size = [6, 4, 6];
  for (const name of [...GUIDE_FILES, 'agents.md', 'Claude.md', 'PROGRAM.D.TS']) {
    for (const said of [{ size, files: ['main.js', name] }, { size, main: name }]) {
      const read = readBlockFile(bytes(JSON.stringify(said)));
      assert.ok('errors' in read, `${JSON.stringify(said)} was taken`);
      assert.match(read.errors.join('\n'), new RegExp(`^block\\.json: "files" names "${name.replace(/\./g, '\\.')}", which whatever hosts the folder writes there .* never serves`, 'm'));
    }
  }
  // In a folder of its own, or by another name, it is a file like any other.
  for (const name of ['docs/AGENTS.md', 'AGENTS.md.js', 'notes/program.d.ts']) {
    assert.ok('block' in readBlockFile(bytes(JSON.stringify({ size, files: ['main.js', name] }))), name);
  }
});

test('a block of a newer contract is told that versions started again at 1, or to bring the copy up to date', () => {
  const size = [6, 4, 6];
  const refusal = (api) => readBlockFile(bytes(JSON.stringify({ api, size }))).errors[0];
  for (let api = PROGRAM_API + 1; api <= API_BEFORE_RELEASE_1; api += 1) {
    assert.equal(refusal(api), `block.json: it is written for version ${api} of the contract, and this copy knows ${PROGRAM_API}. Versions started again at 1 with release 1: a block written before then that says ${api} is to say 1 (docs/versions.md), and one written since needs you to bring this copy up to date (git pull, or load the page again)`);
  }
  assert.equal(refusal(API_BEFORE_RELEASE_1 + 1), `block.json: it is written for version ${API_BEFORE_RELEASE_1 + 1} of the contract, and this copy knows ${PROGRAM_API}: bring this copy up to date (git pull, or load the page again)`);
  assert.match(apiNote(undefined), /: read docs\/versions\.md, change the program where it says so, and set "api" to \d+$/);
  assert.equal(apiNote(PROGRAM_API), undefined);
});

/** Everything that was begun with promises that are already settled has run once this is done. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The fake network, taking a real manifest as the scene without reading it. */
class Network extends FakeNetwork {
  #scene = undefined;

  setScene(manifest) {
    this.#scene = nameOf(manifest);
    this.log.push(['setScene', this.#scene]);
    return this.#scene;
  }

  ownScene() {
    return this.#scene;
  }
}

test('a host takes the guides written into its folder for no change of its block, and reads nothing for them', async () => {
  const T = 60_000;
  const folder = new FakeFolder();
  folder.write(BLOCK_FILE, JSON.stringify({ api: PROGRAM_API, size: [16, 8, 12] }));
  folder.write('main.js', 'export function outside() {}\n');
  const world = new World();
  const network = world.register('network', Network);
  const hosting = world.register('hosting', HostBlock);
  const loaded = [];
  const failed = [];
  hosting.on('sceneLoaded', (manifest) => loaded.push(manifest));
  hosting.on('folderFailed', (lines) => failed.push(lines));
  await world.init({ hosting: { box: [10, -20, 16, 12, 8], at: [12.5, -3], maxVisitors: 8, folder, format: createBlockFormat(client.packProgram) } });
  world.resync(T);
  const tick = async (ms) => {
    world.tick(ms);
    await settled();
  };
  await tick(T);
  assert.equal(loaded.length, 1, `the folder was not served: ${failed.flat().join('; ')}`);
  assert.deepEqual(folder.reads(), [BLOCK_FILE, 'main.js']);

  // Written, and written again with other words: never read, never served, and the block is the one in force.
  for (const [at, release] of [[1, 1], [2, 2]]) {
    for (const [path, guide] of guideFiles(GUIDE, CONTRACT, release)) folder.write(path, text(guide));
    folder.forget();
    await tick(T + 1000 * at);
    assert.deepEqual(folder.reads(), []);
    assert.ok(folder.looks().every((path) => !GUIDE_FILES.includes(path)), `a guide was looked at: ${folder.looks()}`);
  }
  assert.deepEqual([loaded.length, failed.length, network.calls('setScene').length], [1, 0, 1]);

  // A block.json that names one is refused, and the block in force stays.
  folder.write(BLOCK_FILE, JSON.stringify({ api: PROGRAM_API, size: [16, 8, 12], files: ['main.js', 'AGENTS.md'] }));
  await tick(T + 3000);
  assert.equal(loaded.length, 1);
  assert.match(failed.at(-1).join('\n'), /"files" names "AGENTS\.md"/);
  assert.equal(network.calls('setScene').length, 1);
  world.destroy();
});

/** A folder as a browser hands it over, made of this map of names and texts. Whatever is written goes into the map. */
function handle(files) {
  return {
    name: 'garden',
    async getDirectoryHandle() {
      throw new DOMException('no folders here', 'NotFoundError');
    },
    async getFileHandle(part, { create = false } = {}) {
      if (!files.has(part) && !create) throw new DOMException('not there', 'NotFoundError');
      if (!files.has(part)) files.set(part, '');
      return {
        getFile: async () => new File([files.get(part)], part, { lastModified: 7 }),
        createWritable: async () => ({ write: async (data) => void files.set(part, typeof data === 'string' ? data : text(data)), close: async () => {} }),
      };
    },
  };
}

test('a page puts its guides into a folder it opens in place of what is there, and writes nothing else', async () => {
  const guides = guideFiles(GUIDE, CONTRACT, client.release());
  const starter = new Map([[BLOCK_FILE, bytes('{ "size": [12, 6, 12] }')], ['main.js', bytes('// the starter')]]);

  // An empty folder is given the starter and the guides.
  const empty = new Map();
  assert.equal(await new OpenedFolder(handle(empty)).furnish(starter, guides), false);
  assert.deepEqual([...empty.keys()].sort(), ['AGENTS.md', 'CLAUDE.md', 'block.json', 'main.js', 'program.d.ts']);

  // A folder with a block and old guides keeps its block and the notes in it, and is given the page's guides.
  const block = new Map([[BLOCK_FILE, '{ "size": [8, 4, 8], "main": "house.js" }'], ['house.js', '// mine'], ['AGENTS.md', 'an older guide'], ['NOTES.md', 'my notes']]);
  const folder = new OpenedFolder(handle(block));
  assert.equal(await folder.furnish(starter, guides), true);
  assert.deepEqual([...block.keys()], [BLOCK_FILE, 'house.js', 'AGENTS.md', 'NOTES.md', 'CLAUDE.md', 'program.d.ts']);
  for (const [path, guide] of guides) assert.equal(block.get(path), text(guide), path);
  assert.deepEqual([block.get(BLOCK_FILE), block.get('house.js'), block.get('NOTES.md')], ['{ "size": [8, 4, 8], "main": "house.js" }', '// mine', 'my notes']);

  // Opened again, only what is not the page's is written: here the contract, cut short, and nothing when all is.
  block.set('program.d.ts', block.get('program.d.ts').slice(0, 100));
  assert.deepEqual(await folder.guide(guides), ['program.d.ts']);
  assert.deepEqual(await folder.guide(guides), []);
  block.set('CLAUDE.md', `${block.get('CLAUDE.md')}and more`);
  assert.deepEqual(await folder.guide(guides), ['CLAUDE.md']);
});
