// One visitor with no page and no program, for tests/updates.test.mjs: the engine's own network on the real
// transport for Node, which stands at one place and says what becomes of it.
//
//   node visitor.mjs <top of a checkout> <world file> <x,z> [--no-direct]
//
// The engine it runs is the one of the checkout named, so that a visitor of another version can stand beside
// one of this one. It signs in to the nodes the world file lists. If that file names a page, it follows the
// list published there as a page does, and reads it twice a second. It sways by two centimetres, so that its
// poses go out as often as those of somebody who walks. It leaves when it is sent SIGTERM. With `--no-direct` it
// makes no direct connection and passes on no signal for one, as behind a router that lets nothing through, so
// that every link it has goes through a node.
//
// It writes one line of JSON to its standard output for everything that happens, each with the time as
// `t`: `ready` with its `key`; `node-ready` and `node-lost`, with the `reason`; `world-changed` with the nodes
// `added` and `removed`; `block-seen` and `block-gone`
// with the `host`; `visit` with the `host` and how the visit stands; `joined` and `left` with the `peer`;
// `preview` when what is known of the preview of a building changes, with how many `bytes` it has, 0 once it is
// gone; `scene` once a scene has arrived whole, with the `host`; and `late` when a peer that sways too was not heard
// for longer than `LATE_MS`, with the `ms` and the `peer`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** How often it hands over its pose, in milliseconds. */
const POSE_MS = 50;
/** How often it reads the published list, in milliseconds. */
const LIST_EVERY_MS = 500;
/** How long after the last pose of a peer that moves one is late, in milliseconds: several are due in that time. */
const LATE_MS = 1_000;

const [top, worldFile, at, direct] = process.argv.slice(2);
const [x, z] = at.split(',').map(Number);
const from = (path) => import(pathToFileURL(join(top, path)).href);

const { readyWasm } = await from('packages/engine/extras/world/prebuilt.ts');
readyWasm();
const { engineImports } = await from('apps/host/src/engine.ts');
engineImports();
const { World } = await from('packages/engine/World.ts');
const { Network } = await from('packages/engine/systems/Network.ts');
const { createNodeTransport } = await from('packages/engine/extras/transport/NodeTransport.ts');

const say = (event, more = {}) => console.log(JSON.stringify({ t: Date.now(), event, ...more }));

// Without `--no-direct` it tries the direct way beside the relay, as a transport did by itself before relay-only links.
const transport = createNodeTransport({ bind: '127.0.0.1', ...(direct === '--no-direct' ? {} : { direct: true }) });
if (direct === '--no-direct') {
  transport.openLink = () => {};
  transport.signal = () => {};
}
const world = new World();
const network = world.register('network', Network);
network.on('nodeReady', (node) => say('node-ready', { node }));
network.on('nodeLost', (reason, node) => say('node-lost', { node, reason }));
network.on('blockSeen', (host) => say('block-seen', { host }));
network.on('blockGone', (host) => say('block-gone', { host }));
// An engine from before version 8 of the node's protocol has neither the event nor the call.
network.on('facade', (bounds, parts) => say('preview', { corner: [bounds[0], bounds[1]], bytes: parts.length }));
network.on('sceneComplete', (host) => say('scene', { host }));

const visits = new Map();
network.on('visitsChanged', (now) => {
  for (const [host, status] of now) if (visits.get(host) !== status) say('visit', { host, status });
  for (const host of visits.keys()) if (!now.has(host)) say('visit', { host, status: 'over' });
  visits.clear();
  for (const [host, status] of now) visits.set(host, status);
});

/** When a pose of each joined peer last came, and whether it has been seen to move. */
const heard = new Map();
network.on('peerJoined', (peer) => say('joined', { peer }));
network.on('peerLeft', (peer) => {
  heard.delete(peer);
  say('left', { peer });
});
network.on('peerPose', (peer, pose) => {
  const before = heard.get(peer);
  const now = { at: Date.now(), x: pose[0], sways: before !== undefined && (before.sways || before.x !== pose[0]) };
  if (before?.sways && now.at - before.at > LATE_MS) say('late', { peer, ms: now.at - before.at });
  heard.set(peer, now);
});

const { page, nodes } = JSON.parse(readFileSync(worldFile, 'utf8'));
await world.init({
  transport,
  wasm: new Uint8Array(readFileSync(join(top, 'packages/engine/wasm/mv_client_web_bg.wasm'))),
  // Not a secret: a visitor of a test, who is somebody else in every run.
  identity: { rootSeed: crypto.getRandomValues(new Uint8Array(32)), deviceSeed: crypto.getRandomValues(new Uint8Array(32)) },
  nodes,
});
network.watchSkyline?.(32);
say('ready', { key: network.key });
let following;
if (page) {
  network.on('worldChanged', (added, removed) => say('world-changed', { added, removed }));
  const { followWorld, listBeside } = await from('packages/engine/extras/world/WorldList.ts');
  following = followWorld({ url: listBeside(page), onNodes: (list) => network.setNodes(list), everyMs: LIST_EVERY_MS });
}

const pose = new Float32Array(29);
pose.set([x, 0, z]);
pose.set([x, 1.6, z], 6);
pose[12] = 1;
const standing = setInterval(() => {
  pose[0] = pose[0] === Math.fround(x) ? x + 0.02 : x;
  network.setPose(pose);
}, POSE_MS);

process.once('SIGTERM', async () => {
  clearInterval(standing);
  following?.stop();
  await network.leave();
  world.destroy();
  await transport.close();
  process.exit(0);
});
