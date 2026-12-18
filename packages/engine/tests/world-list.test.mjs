// The rules the world's list of nodes is held to, and how a published one is followed (../extras/world/WorldList.ts). The list
// is served by a small web server on loopback. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { listOf, servePage } from './list.mjs';

const { areaArgs, followWorld, listBeside, readAreas, readNodes, readWorld, worldError } = await import('../extras/world/WorldList.ts');
const clientModule = await import('../wasm/mv_client_web.js');
// The rules of areas are the client module's (`world_error`), which a page and a host load before they read a list with areas.
clientModule.initSync({ module: readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)) });

const ONE = { id: '11'.repeat(32), url: 'wss://one.example' };
const TWO = { id: 'cd'.repeat(32), url: 'ws://127.0.0.1:7700/ws' };
/** A list of this many nodes. */
const many = (count) => Array.from({ length: count }, (_, index) => ({ id: index.toString(16).padStart(64, '0'), url: 'wss://node.example' }));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, test, ms = 5_000) {
  for (const end = Date.now() + ms; !test(); await sleep(5)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

/** Follows the list at `url`, read every 20 ms or so, until the test is over: every list that was given, and every line that was said. */
function follow(t, url, options = {}) {
  const given = [];
  const said = [];
  const following = followWorld({ url, everyMs: 20, onNodes: (nodes) => given.push(nodes), report: (line) => said.push(line), ...options });
  t.after(() => following.stop());
  return { given, said, following };
}

test('a list is the nodes of a world file, 1 to 64 of them, each with a name of its own and a WebSocket address', () => {
  assert.deepEqual(readNodes(listOf([{ ...ONE, id: ONE.id.toUpperCase() }, { ...TWO, id: TWO.id.toUpperCase() }], 'https://world.example')), [ONE, TWO]);
  assert.deepEqual(readNodes(listOf(many(64))), many(64));
  assert.ok(readNodes(readFileSync(new URL('../../../world.json', import.meta.url), 'utf8')).length > 0, 'the repository\'s own is one');
  const long = `wss://${'x '.repeat(5_000)}`;
  for (const [text, why] of [
    [listOf([{ ...ONE, url: long }]), new RegExp(`^the list, node 1: ${long.slice(0, 80)}… is not an address$`)],
    ['', /^the list is not JSON: /],
    ['<!doctype html>', /^the list is not JSON: /],
    ['null', /^the list has no list "nodes"$/],
    ['{"nodes":{}}', /^the list has no list "nodes"$/],
    [listOf([]), /^the list lists no node$/],
    [listOf(many(65)), /^the list: 65 nodes, and a list holds at most 64$/],
    [listOf([ONE, { ...TWO, id: ONE.id.toUpperCase() }]), new RegExp(`^the list: the node ${ONE.id} is given twice$`)],
    [listOf([ONE, { ...TWO, id: 'cd' }]), /^the list, node 2: a node's name is 64 hex digits$/],
    ['{"nodes":[null]}', /^the list, node 1: a node's name is 64 hex digits$/],
    [listOf([{ ...ONE, url: 'https://one.example' }]), /^the list, node 1: a node's address starts with ws:\/\/ or wss:\/\/$/],
    [listOf([{ ...ONE, url: 'wss://' }]), /^the list, node 1: wss:\/\/ is not an address$/],
    [JSON.stringify({ nodes: [{ id: ONE.id }] }), /^the list, node 1: a node's address starts with/],
  ]) {
    assert.throws(() => readNodes(text), (error) => (assert.match(error.message, why), true), text);
  }
});

test('the address of a node is one that a node takes from the list too', () => {
  // apps/node/src/tests/world.rs has the same examples, so that nodes, hosts and pages agree about which list is in order.
  for (const url of [
    'wss://node.example', 'ws://127.0.0.1:7700/ws', 'wss://node.example:443/a/b?c=d&e=%20', 'wss://node.example?c=d',
    'ws://[::1]:7700', 'ws://[2001:DB8::1]/', 'ws://localhost:65535', 'wss://my_node-1.3com.Example/',
  ]) {
    assert.deepEqual(readNodes(listOf([{ ...ONE, url }])), [{ ...ONE, url }]);
  }
  for (const url of [
    '', 'node.example', 'https://node.example', 'WSS://node.example', ' wss://node.example', 'wss://', 'wss:///ws', 'wss://?a', 'wss://:443',
    'wss://node example', 'wss://node.example/a b', 'wss://node.example/#a', 'wss://node.example\\ws', 'wss://n\u{f6}de.example', 'wss://me@node.example',
    'wss://node..example', 'wss://node.example.', 'wss://node.example:', 'wss://node.example:port', 'wss://node.example:+443', 'wss://node.example:65536',
    'wss://127.1', 'wss://127.0.0.256', 'wss://127.0.0.01', 'wss://0x7f.0.0.1', 'wss://node.0x7f', 'wss://::1', 'wss://[::1', 'wss://[::g]', 'wss://[127.0.0.1]',
  ]) {
    assert.throws(() => readNodes(listOf([{ ...ONE, url }])), /^Error: the list, node 1: /, url);
  }
});

test('the list lies beside the page, whatever the page\'s address asks for', () => {
  assert.equal(listBeside('https://world.example/'), 'https://world.example/world.json');
  assert.equal(listBeside('https://world.example/walk/index.html?at=1,2#here'), 'https://world.example/walk/world.json');
});

test('a published list is read at once and again and again, and a changed one is given', async (t) => {
  const page = await servePage(t, listOf([ONE]));
  const { given, said, following } = follow(t, page.url);
  await until('it was read twice', () => given.length >= 2);
  assert.deepEqual(given.slice(0, 2), [[ONE], [ONE]]);
  page.body = listOf([ONE, TWO], 'https://elsewhere.example/');
  await until('the changed one is given', () => given.at(-1).length === 2);
  assert.deepEqual(given.at(-1), [ONE, TWO]);
  assert.deepEqual(said, []);
  following.stop();
  const asked = page.asked;
  await sleep(100);
  assert.equal(page.asked, asked, 'it was read after it was told to stop');
});

test('a list that cannot be taken is said once and gives nothing, and one that can be taken again is', async (t) => {
  const page = await servePage(t, listOf([ONE]));
  const { given, said } = follow(t, page.url);
  await until('it was read', () => given.length > 0);
  const good = page.body;
  for (const [broken, why] of [
    [{ body: good.slice(0, 40) }, /is not JSON/],
    [{ body: listOf([]) }, /lists no node/],
    [{ body: listOf([ONE, ONE]) }, /is given twice/],
    [{ status: 404 }, /the answer is 404$/],
    [{ status: 500 }, /the answer is 500$/],
    [{ body: good + ' '.repeat(64 * 1024) }, /it is longer than 64 KiB$/],
    // A node takes neither of these two (apps/node/tests/following.rs).
    [{ body: `\u{feff}${good}` }, /is not JSON/],
    [{ body: Buffer.concat([Buffer.from(good.slice(0, -1)), Buffer.from(',"by":"\u{e9}"}', 'latin1')]) }, /not valid/],
    [{ answer: (response) => response.destroy() }, /fetch failed/],
  ]) {
    Object.assign(page, broken);
    said.length = 0;
    await until('it is said', () => said.length > 0);
    const [asked, before] = [page.asked, given.length];
    await until('it was read three times more', () => page.asked >= asked + 3);
    assert.equal(said.length, 1, said.join('\n'));
    assert.ok(said[0].startsWith(`the list of nodes at ${page.url} cannot be taken, and the one there is stays: `), said[0]);
    assert.match(said[0], why);
    assert.equal(given.length, before);
    Object.assign(page, { body: good, status: 200, answer: undefined });
    await until('it is read again', () => given.length > before);
    assert.deepEqual(given.at(-1), [ONE]);
  }
});

test('an answer that does not come, or not to its end, is given up after ten seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const given = [];
  const said = [];
  let asked = 0;
  // The second answers and then says no more.
  const fetch = async (_url, { signal }) => {
    asked += 1;
    const ended = new Promise((_, failed) => signal.addEventListener('abort', () => failed(signal.reason)));
    return asked % 2 ? ended : new Response(new ReadableStream({ start: (body) => void ended.catch((why) => body.error(why)) }));
  };
  const turns = async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise((done) => setImmediate(done)); };
  for (let time = 1; time <= 2; time += 1) {
    const following = followWorld({ url: 'https://world.example/world.json', onNodes: (nodes) => given.push(nodes), report: (line) => said.push(line), fetch });
    t.mock.timers.tick(9_999);
    await turns();
    assert.equal(said.length, time - 1);
    t.mock.timers.tick(1);
    await turns();
    assert.equal(said.length, time);
    assert.match(said.at(-1), /it was not there within 10 s$/);
    following.stop();
  }
  assert.deepEqual([asked, given], [2, []]);
});

test('it is read every two minutes or so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let asked = 0;
  const following = followWorld({ url: 'https://world.example/world.json', onNodes() {}, fetch: async () => ((asked += 1), new Response(listOf([ONE]))) });
  t.after(() => following.stop());
  const turns = async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise((done) => setImmediate(done)); };
  for (let reading = 1; reading <= 5; reading += 1) {
    await turns();
    assert.equal(asked, reading);
    t.mock.timers.tick(104_000);
    await turns();
    assert.equal(asked, reading);
    t.mock.timers.tick(32_000);
  }
});

test('a list that has never been read is asked for after 5, 10, 20 seconds and so on, and once it was read every two minutes whatever happens', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0.5);
  let asked = 0;
  // It is there at the seventh time, and is gone again after that.
  const fetch = async () => ((asked += 1), asked === 7 ? new Response(listOf([ONE])) : new Response('', { status: 502 }));
  const given = [];
  const following = followWorld({ url: 'https://world.example/world.json', onNodes: (nodes) => given.push(nodes), fetch });
  t.after(() => following.stop());
  const turns = async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise((done) => setImmediate(done)); };
  await turns();
  for (const [index, seconds] of [5, 10, 20, 40, 80, 120, 120, 120, 120].entries()) {
    assert.equal(asked, index + 1);
    t.mock.timers.tick(seconds * 1_000 - 1);
    await turns();
    assert.equal(asked, index + 1, `it was asked for before ${seconds} s`);
    t.mock.timers.tick(1);
    await turns();
  }
  assert.deepEqual([asked, given], [10, [[ONE]]]);
});

test('a list is read over https, or over http from this computer alone, and so is every address it leads to', async (t) => {
  const asked = [];
  const leads = {
    'https://world.example/world.json': 'world-2.json',
    'https://world.example/world-2.json': 'http://world.example/world.json',
    'https://round.example/world.json': 'https://round.example/world.json',
  };
  const fetch = async (url, { redirect }) => {
    assert.equal(redirect, 'manual');
    asked.push(url);
    return leads[url] ? new Response(null, { status: 302, headers: { Location: leads[url] } }) : new Response(listOf([ONE]));
  };
  const read = async (url) => {
    asked.length = 0;
    const { given, said, following } = follow(t, url, { fetch, everyMs: 60_000 });
    await until('it is over', () => given.length + said.length > 0);
    following.stop();
    return { given, said: said[0], asked: [...asked] };
  };
  for (const url of ['https://there.example/world.json', 'http://127.0.0.1:1/world.json', 'http://localhost:1/world.json', 'http://[::1]:1/world.json']) {
    assert.deepEqual(await read(url), { given: [[ONE]], said: undefined, asked: [url] });
  }
  for (const url of ['http://there.example/world.json', 'http://127.0.0.1.there.example/world.json', 'http://192.168.1.2/world.json', 'data:application/json,{}', 'no address']) {
    const { given, said, asked: none } = await read(url);
    assert.deepEqual([given, none], [[], []]);
    assert.match(said, /cannot be taken/);
  }
  const led = await read('https://world.example/world.json');
  assert.deepEqual([led.given, led.asked], [[], ['https://world.example/world.json', 'https://world.example/world-2.json']]);
  assert.match(led.said, /http:\/\/world\.example\/world\.json is neither an https address nor one of this computer$/);
  const round = await read('https://round.example/world.json');
  assert.equal(round.asked.length, 6);
  assert.match(round.said, /it leads from one address to the next$/);

  // The real `fetch` says where an answer leads, and is led there.
  const there = await servePage(t, listOf([TWO]));
  const here = await servePage(t, '');
  Object.assign(here, { status: 302, headers: { Location: there.url } });
  const { given } = follow(t, here.url);
  await until('it was read there', () => given.length > 0);
  assert.deepEqual(given[0], [TWO]);
});

/** Three more nodes, for areas. */
const [THREE, FOUR, FIVE] = ['33', '44', '55'].map((byte) => ({ id: byte.repeat(32), url: `wss://${byte}.example` }));
/** A world file of these nodes and these areas, as JSON. */
const worldOf = (nodes, areas) => JSON.stringify({ nodes, areas });
/** An area as a file has it, with what is given in `over` in place of its members. */
const harbour = (over = {}) => ({ name: 'harbour', districts: [2, 0, 5, 3], nodes: [THREE.id.toUpperCase(), FOUR.id], rules: { margin: 20, gap: 30, maxSide: 216 }, ...over });

test('a world file may hand areas to some of its nodes, with rules of their own, and what it leaves out is that of open ground', () => {
  const nodes = [ONE, TWO, THREE, FOUR, FIVE];
  assert.deepEqual(readWorld(listOf(nodes)), { nodes, areas: [] }, 'no areas is none');
  assert.deepEqual(readWorld(worldOf(nodes, [])), { nodes, areas: [] }, 'an empty list is none');
  const { areas } = readWorld(worldOf(nodes, [harbour(), { name: 'hills-2', districts: [-9, -9, -3, -4], nodes: [FIVE.id] }]));
  assert.deepEqual(areas, [
    { name: 'harbour', districts: [2, 0, 5, 3], nodes: [THREE.id, FOUR.id], rules: { margin: 20, gap: 30, maxSide: 216 } },
    { name: 'hills-2', districts: [-9, -9, -3, -4], nodes: [FIVE.id], rules: { margin: 12, gap: 10, maxSide: 232 } },
  ]);
  // Each rule left out is that of open ground, and the longest side is what the margin leaves room for.
  const rules = (given) => readAreas({ areas: [harbour({ rules: given })] })[0].rules;
  assert.deepEqual(rules({}), { margin: 12, gap: 10, maxSide: 232 });
  assert.deepEqual(rules({ margin: 30 }), { margin: 30, gap: 10, maxSide: 196 });
  assert.deepEqual(rules({ gap: 4 }), { margin: 12, gap: 4, maxSide: 232 });
  assert.deepEqual(rules({ maxSide: 100 }), { margin: 12, gap: 10, maxSide: 100 });
  assert.deepEqual(readAreas({ areas: [{ name: 'a', districts: [1, 1, 1, 1], nodes: [ONE.id] }] })[0].rules, { margin: 12, gap: 10, maxSide: 232 });
  // They cross into the client's module as the spec of client-web has them.
  const [numbers, names, ids, counts] = areaArgs(areas);
  assert.deepEqual([[...numbers], names, ids, [...counts]], [[2, 0, 5, 3, 20, 30, 216, -9, -9, -3, -4, 12, 10, 232], ['harbour', 'hills-2'], [THREE.id, FOUR.id, FIVE.id], [2, 1]]);
});

test('an area that is not of the form of one refuses the whole file, saying which and why', () => {
  const nodes = [ONE, THREE, FOUR];
  for (const [areas, why] of [
    [{}, /^the list: "areas" is a list$/],
    ['harbour', /^the list: "areas" is a list$/],
    [null, /^the list: "areas" is a list$/],
    [[null], /^the list, area 1 is not an object$/],
    [[[]], /^the list, area 1 is not an object$/],
    [[harbour(), harbour({ name: 'x', size: 3 })], /^the list, area 2 has "size", which an area does not have$/],
    [[harbour({ name: 7 })], /^the list, area 1: "name" is a word$/],
    [[(({ name, ...rest }) => rest)(harbour())], /^the list, area 1: "name" is a word$/],
    [[harbour({ districts: [2, 0, 5] })], /^the list, area 1: "districts" is four whole numbers/],
    [[harbour({ districts: [2, 0, 5, 3.5] })], /^the list, area 1: "districts" is four whole numbers/],
    [[harbour({ districts: [2, 0, 5, 2 ** 31] })], /^the list, area 1: "districts" is four whole numbers/],
    [[harbour({ districts: { x0: 2 } })], /^the list, area 1: "districts" is four whole numbers/],
    [[harbour({ nodes: THREE.id })], /^the list, area 1: "nodes" is a list of node names/],
    [[harbour({ nodes: ['33'] })], /^the list, area 1: "nodes" is a list of node names/],
    [[harbour({ nodes: [{ id: THREE.id }] })], /^the list, area 1: "nodes" is a list of node names/],
    [[harbour({ rules: 20 })], /^the list, area 1: "rules" is an object$/],
    [[harbour({ rules: null })], /^the list, area 1: "rules" is an object$/],
    [[harbour({ rules: { margin: 20, height: 30 } })], /^the list, area 1: its rules have "height", which rules do not have$/],
    [[harbour({ rules: { margin: 20.5 } })], /^the list, area 1: "margin" is a whole number of metres$/],
    [[harbour({ rules: { gap: '30' } })], /^the list, area 1: "gap" is a whole number of metres$/],
    [[harbour({ rules: { maxSide: -1 } })], /^the list, area 1: "maxSide" is a whole number of metres$/],
    [[harbour({ rules: { maxSide: 70_000 } })], /^the list, area 1: "maxSide" is a whole number of metres$/],
  ]) {
    const text = worldOf(nodes, areas);
    assert.throws(() => readWorld(text), (error) => (assert.match(error.message, why), true), text);
  }
});

test('areas that break a rule of a world refuse the whole file, in the words of the shared core', () => {
  const nodes = [ONE, TWO, THREE, FOUR, FIVE];
  for (const [areas, why] of [
    [[harbour({ name: 'Harbour' })], /an area's name is 1 to 32 of a to z, 0 to 9 and -/],
    [[harbour({ name: '' })], /an area's name is 1 to 32/],
    [[harbour({ name: 'x'.repeat(33) })], /an area's name is 1 to 32/],
    [[harbour(), harbour({ districts: [9, 9, 9, 9], nodes: [FIVE.id] })], /two areas are called harbour/],
    [[harbour({ districts: [5, 0, 2, 3] })], /harbour: the first district of an area has the lowest x and z/],
    [[harbour({ districts: [2, 0, 66, 3] })], /harbour: an area spans at most 64 districts each way/],
    [[harbour({ districts: [-1, -1, 3, 3] })], /harbour: the four districts around the start of the world are in no area/],
    [[harbour(), { name: 'quay', districts: [5, 3, 8, 8], nodes: [FIVE.id] }], /harbour and quay share ground/],
    [[harbour({ nodes: [] })], /harbour: an area has 1 to 8 nodes/],
    [[harbour({ nodes: ['66'.repeat(32)] })], /harbour: each of its nodes is on the world's list, and comes once/],
    [[harbour({ nodes: [THREE.id, THREE.id.toUpperCase()] })], /harbour: each of its nodes is on the world's list, and comes once/],
    [[harbour(), { name: 'quay', districts: [9, 9, 9, 9], nodes: [FOUR.id] }], /quay: a node is in one area at most/],
    [[harbour({ rules: { margin: 3 } })], /a margin is 4 to 64 m, and this one is 3/],
    [[harbour({ rules: { margin: 65 } })], /a margin is 4 to 64 m, and this one is 65/],
    [[harbour({ rules: { gap: 65 } })], /a gap is 4 to 64 m, and this one is 65/],
    [[harbour({ rules: { margin: 20, maxSide: 217 } })], /the longest side is 1 to 216 m with this margin, and is 217/],
    [[harbour({ rules: { maxSide: 0 } })], /the longest side is 1 to 232 m/],
    [[harbour(), { name: 'quay', districts: [7, 0, 8, 3], nodes: [ONE.id, TWO.id, FIVE.id] }], /a world with areas keeps at least one node in no area, for open ground/],
  ]) {
    const text = worldOf(nodes, areas);
    assert.throws(() => readWorld(text), (error) => (assert.match(error.message, new RegExp(`^the list: .*${why.source}`)), true), text);
    assert.match(worldError(nodes.map(({ id }) => id), readAreas(JSON.parse(text))), why);
  }
  assert.equal(worldError([ONE.id], []), undefined, 'a world without areas keeps every rule');
});

test('a published list whose areas break a rule is said and not taken, and the one there was stays', async (t) => {
  const nodes = [ONE, THREE, FOUR];
  const page = await servePage(t, worldOf(nodes, [harbour()]));
  const given = [];
  const said = [];
  const following = followWorld({ url: page.url, everyMs: 20, onNodes: (list, _api, areas) => given.push([list, areas]), report: (line) => said.push(line) });
  t.after(() => following.stop());
  await until('it was read', () => given.length > 0);
  assert.deepEqual(given[0], [nodes, readAreas({ areas: [harbour()] })]);
  page.body = worldOf(nodes, [harbour({ rules: { margin: 2 } })]);
  await until('it is said', () => said.length > 0);
  const before = given.length;
  await sleep(100);
  assert.equal(given.length, before);
  assert.match(said[0], /cannot be taken, and the one there is stays: the list: harbour: a margin is 4 to 64 m, and this one is 2$/);
  page.body = listOf(nodes);
  await until('the plain one is given', () => given.at(-1)[1].length === 0);
});
