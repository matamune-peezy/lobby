// Which nodes the network keeps connected in a world with areas (../systems/Network.ts): those the state machine wants,
// which are the nodes of the ground around the person, connected when they come to be wanted and let go 30 s (here
// less) after they stopped being wanted; and in a world without areas every node, as before. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.
//
// The state machine is the real one (../wasm). No node is needed: the transport here only notes what it is asked,
// and a connection it is asked for opens and stays silent until it is closed.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const { World } = await import('../World.ts');
const { Network } = await import('../systems/Network.ts');
const clientModule = await import('../wasm/mv_client_web.js');

const WASM = new Uint8Array(readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)));
clientModule.initSync({ module: WASM });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, test, ms = 5_000) {
  for (const end = Date.now() + ms; !test(); await sleep(5)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

/** Six nodes: two for the area in the west, two for the one in the east, and two for open ground. */
const node = (byte) => ({ id: byte.repeat(32), url: `ws://127.0.0.1:1/${byte}` });
const [WEST, WEST_2, EAST, EAST_2, OPEN, OPEN_2] = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'].map(node);
const NODES = [WEST, WEST_2, EAST, EAST_2, OPEN, OPEN_2];
const AREAS = [
  { name: 'west', districts: [-10, -3, -4, 2], nodes: [WEST.id, WEST_2.id], rules: { margin: 12, gap: 10, maxSide: 232 } },
  { name: 'east', districts: [4, -3, 10, 2], nodes: [EAST.id, EAST_2.id], rules: { margin: 20, gap: 30, maxSide: 216 } },
];

/** A pose that stands at `[x, z]`. */
function poseAt([x, z]) {
  const pose = new Float32Array(29);
  pose.set([x, 0, z]);
  pose.set([x, 1.6, z], 6);
  pose[12] = 1;
  return pose;
}

/** A transport that is told its nodes, and notes what it is asked: a connection opens at once and nothing comes over it, and one that is closed says so. */
class NotingTransport {
  log = [];
  #events;
  start(events) {
    this.#events = events;
  }
  connectNode(number, address) {
    this.log.push(['connect', address.id]);
    queueMicrotask(() => this.#events.nodeConnected(address.id, number));
  }
  disconnectNode(number) {
    this.log.push(['close', NODES[number].id]);
    queueMicrotask(() => this.#events.nodeDisconnected(number));
  }
  sendNode() {}
  openLink() {}
  closeLink() {}
  signal() {}
  sendReliable() {}
  sendDatagram() {}
  sendBlob() {}
  takeBlobQueues() {
    return undefined;
  }
  links() {
    return [];
  }
  stop() {}
  /** The ids it was asked to connect to, and to close, in turn, from the `from`th thing it was asked. */
  asked(what, from = 0) {
    return this.log.slice(from).filter(([called]) => called === what).map(([, id]) => id);
  }
}

/** A network of the six nodes, with `areas`, that stands at `at` every 10 ms until it is told to stand elsewhere (`moveTo`). */
async function standing(t, areas, at, unwantedMs = 1_000) {
  const world = new World();
  const network = world.register('network', Network);
  const transport = new NotingTransport();
  const lost = [];
  network.on('nodeLost', (reason, id) => lost.push([reason, id]));
  await world.init({
    transport, wasm: WASM, identity: { rootSeed: new Uint8Array(32).fill(7), deviceSeed: new Uint8Array(32).fill(8) },
    nodes: NODES, ...(areas ? { areas } : {}), unwantedMs, reconnect: { minMs: 20, maxMs: 80 },
  });
  let place = at;
  const timer = setInterval(() => network.setPose(poseAt(place)), 10);
  t.after(() => {
    clearInterval(timer);
    world.destroy();
  });
  await until('it is ready', () => network.identity !== undefined);
  return { network, transport, lost, moveTo: (to) => void (place = to) };
}

const wantedOf = (network) => network.nodes().filter((status) => status.wanted !== false).map(({ id }) => id).sort();
const sorted = (...nodes) => nodes.map(({ id }) => id).sort();
const EAST_MIDDLE = [7 * 256, 0];
const WEST_MIDDLE = [-7 * 256, 0];
const START = [10, 10];

test('in a world without areas every node is connected to at once, wherever the person stands', async (t) => {
  const { network, transport } = await standing(t, undefined, EAST_MIDDLE);
  await until('every node is asked for', () => transport.asked('connect').length === 6);
  await sleep(500);
  assert.deepEqual(transport.asked('connect').sort(), sorted(...NODES));
  assert.deepEqual(transport.asked('close'), []);
  assert.deepEqual(network.nodes().map((status) => Object.keys(status)), NODES.map(() => ['id', 'url', 'ready', 'retired']));
  assert.deepEqual(network.areas(), []);
});

test('in a world with areas only the nodes of the ground around the person are connected to, and those of another area once they walk there', async (t) => {
  const { network, transport, lost, moveTo } = await standing(t, AREAS, START);
  assert.equal(network.areas(), AREAS);
  // Around the start the ground is open, and its two nodes are those that are in no area.
  await until('the open nodes are asked for', () => transport.asked('connect').length === 2);
  await sleep(400);
  assert.deepEqual(transport.asked('connect').sort(), sorted(OPEN, OPEN_2));
  assert.deepEqual(wantedOf(network), sorted(OPEN, OPEN_2));
  assert.deepEqual(network.nodes().filter((status) => status.wanted === false).map(({ id }) => id).sort(), sorted(WEST, WEST_2, EAST, EAST_2));

  // In the middle of the east area its nodes are wanted at once, and the open ones stay connected for a while.
  const before = transport.log.length;
  moveTo(EAST_MIDDLE);
  await until('the nodes of the east are asked for', () => transport.asked('connect', before).length === 2);
  assert.deepEqual(transport.asked('connect', before).sort(), sorted(EAST, EAST_2));
  // A walk back within the wait closes nothing, and opens nothing again.
  moveTo(START);
  await sleep(300);
  moveTo(EAST_MIDDLE);
  await sleep(300);
  assert.deepEqual(transport.asked('close', before), []);
  assert.deepEqual(transport.asked('connect', before).sort(), sorted(EAST, EAST_2));

  // A second after they were last wanted the open nodes are let go, and say so.
  await until('the open nodes are let go', () => transport.asked('close', before).length === 2, 3_000);
  assert.deepEqual(transport.asked('close', before).sort(), sorted(OPEN, OPEN_2));
  assert.deepEqual(lost.filter(([reason]) => reason === 'unwanted').map(([, id]) => id).sort(), sorted(OPEN, OPEN_2));
  assert.deepEqual(wantedOf(network), sorted(EAST, EAST_2));
  // Let go, they are not connected to again while nobody wants them, and the west was never connected to.
  await sleep(400);
  assert.equal(transport.asked('connect').filter((id) => id === OPEN.id).length, 1);
  assert.ok(!transport.asked('connect').includes(WEST.id) && !transport.asked('connect').includes(WEST_2.id));
});

test('a node that is wanted again is connected to again, and a world that loses its areas connects to every node', async (t) => {
  const { network, transport, moveTo } = await standing(t, AREAS, EAST_MIDDLE, 300);
  await until('the east is asked for', () => transport.asked('connect').length === 2);
  assert.deepEqual(transport.asked('connect').sort(), sorted(EAST, EAST_2));
  // Into the west: the west is connected to, and the east is let go.
  moveTo(WEST_MIDDLE);
  await until('the east is let go', () => transport.asked('close').length === 2, 3_000);
  assert.deepEqual(transport.asked('close').sort(), sorted(EAST, EAST_2));
  assert.deepEqual(transport.asked('connect').slice(2).sort(), sorted(WEST, WEST_2));
  // And back: the east is connected to anew.
  const back = transport.log.length;
  moveTo(EAST_MIDDLE);
  await until('the east is asked for again', () => transport.asked('connect', back).length === 2);
  assert.deepEqual(transport.asked('connect', back).sort(), sorted(EAST, EAST_2));

  // The same list without areas: every node is wanted, the west that is still connected stays so, and the open
  // nodes are connected to at once.
  const plain = transport.log.length;
  const changed = [];
  network.on('worldChanged', (...lists) => changed.push(lists));
  network.setNodes(NODES, []);
  assert.deepEqual(changed, [[[], [], []]]);
  assert.deepEqual(network.areas(), []);
  assert.deepEqual(transport.asked('connect', plain).sort(), sorted(OPEN, OPEN_2));
  await sleep(800);
  assert.deepEqual(wantedOf(network), sorted(...NODES));
  assert.deepEqual(transport.asked('close', plain), []);
});

test('areas that break a rule are refused whole, and the network keeps the world it had', async (t) => {
  const { network } = await standing(t, AREAS, START);
  const broken = [AREAS[0], { ...AREAS[1], districts: [-5, -3, -3, 2] }];
  assert.throws(() => network.setNodes(NODES, broken), /west and east share ground/);
  assert.equal(network.areas(), AREAS);
  assert.throws(() => network.setNodes(NODES.filter((one) => one !== EAST_2), AREAS), /east: each of its nodes is on the world's list/);
  assert.equal(network.nodes().length, 6);
  // The same world again changes nothing.
  const changed = [];
  network.on('worldChanged', (...lists) => changed.push(lists));
  network.setNodes(NODES, structuredClone(AREAS));
  assert.deepEqual(changed, []);
});
