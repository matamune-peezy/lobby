// Nodes that go down, are brought up to date or come onto the world's list while a block is visited, all of it
// real: the built `mv-node`s, the command `mv-host`, and visitors that are the engine's own network on the
// transport for Node (`fixtures/visitor.mjs`), each a process of its own, with real links between them on
// 127.0.0.1. What is judged is what those notice who were not started again: they write down all that happens
// to them, and nothing of it may be a loss.
//
// Whoever runs lets go of what it held by an older list five minutes after a change. With `MV_WHOLE_GRACE=1` the
// test of a published list waits for that, twice, and takes 11 minutes; without it, it ends before.
//
// The last tests put programs of an earlier version of the protocol beside these. They need a checkout of that
// version, with its packages installed and its node built, and run only if `MV_OLD_TREE` names one:
//
//   git archive <commit> | tar -x -C <old> && cd <old> && pnpm install && cargo build --release -p mv-node
//   MV_OLD_TREE=<old> node --test apps/host/tests/updates.test.mjs

import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listOf, servePage } from '../../../packages/engine/tests/list.mjs';
import { NODE_BIN, NO_NODE, freePort, nodeId, startNode } from '../../../packages/engine/tests/node.mjs';
import initClient, { district_nodes } from '../../../packages/engine/wasm/mv_client_web.js';
import { clientModule } from '../src/format.ts';
import { BIN, start, tempDir, until } from './helpers.mjs';

await initClient({ module_or_path: await clientModule() });

const VISITOR = fileURLToPath(new URL('./fixtures/visitor.mjs', import.meta.url));
const skip = NO_NODE;

/** Where the programs of one version are: the node, the host, and the checkout whose engine a visitor runs. */
const treeAt = (top, node) => ({ top, node, host: join(top, 'apps/host/bin/mv-host.mjs') });
const NEW = { ...treeAt(fileURLToPath(new URL('../../..', import.meta.url)), NODE_BIN), host: BIN };
const OLD = process.env.MV_OLD_TREE && treeAt(process.env.MV_OLD_TREE, join(process.env.MV_OLD_TREE, 'target/release/mv-node'));
const noOld = skip || (OLD ? false : 'MV_OLD_TREE names no checkout of an earlier version');

/** The newest version programs of this checkout speak with a node. It was one number for nodes and peers up to 6. */
const versionOf = async ({ top }) => {
  const proto = await readFile(join(top, 'shared/proto/src/lib.rs'), 'utf8');
  return Number(/^pub const (?:NODE|PROTOCOL)_VERSION: u16 = (\d+);/m.exec(proto)[1]);
};

/** The command `mv-host` that reads a published list twice a second. */
const EAGER = { ...NEW, host: fileURLToPath(new URL('./fixtures/eager-host.mjs', import.meta.url)) };
/** Whether to wait until everybody has let go of what they held by the older list, and how long that is, in milliseconds. */
const WHOLE_GRACE = process.env.MV_WHOLE_GRACE === '1';
const GRACE_MS = 5 * 60_000;

/** How long anything may take to come about, in milliseconds: longer than the longest wait of a client. */
const PATIENCE_MS = 40_000;
/** How long a node is down, and how long everybody is watched once it is back, in milliseconds. */
const DOWN_MS = 2_000;
const WATCH_MS = 2_000;
/**
 * How long after somebody came both nodes have surely introduced them, in milliseconds. Each node does so at its next
 * flush, a fraction of a second later, and whoever came since then through the one that dies has to be introduced anew.
 */
const SETTLE_MS = 1_000;
/** The block's size, and the places of its visitors inside it, from its corner. */
const SIZE = [8, 5, 8];
const PLACES = [[2, 2], [6, 6], [2, 6], [6, 2]];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const told = (who, name) => who.out.map((line) => JSON.parse(line)).filter((event) => event.event === name);
const last = (who, name) => told(who, name).at(-1);
const words = (who) => `${who.out.join('\n')}\n${who.err.join('\n')}`;

/** Waits until `test()` is true, and says `what` did not happen, and all that `who` said, if it does not. */
const wait = (what, who, test) => until(test, PATIENCE_MS).catch(() => assert.fail(`gave up waiting until ${what}:\n${words(who)}`));

/** The corner of a block in some district whose first and second node, by the list `ids`, are ones that `test` takes. */
function cornerWhere(ids, test) {
  for (let district = 0; district < 400; district += 1) {
    const corner = [(district % 20) * 256 + 20, Math.floor(district / 20) * 256 + 20];
    if (test(...district_nodes(ids, ...corner))) return corner;
  }
  return assert.fail('no district has such nodes');
}

/** The ids of `nodes` without this one's: what a node is told of a list. */
const others = (id, ids) => ids.filter((other) => other !== id);

/** Starts a node for each of `trees`, all with the same list. */
async function startNodes(t, trees) {
  const ids = trees.map((_, index) => nodeId(index));
  return Promise.all(trees.map(({ node }, index) => startNode(t, { id: ids[index], bin: node, world: others(ids[index], ids) })));
}

/**
 * A street for a test: a block at `corner` whose host and visitors are started as the test asks. Whoever is
 * started goes by the world file of that moment, which `list(nodes)` writes, and by the list published at `page`
 * if there is one.
 */
async function street(t, corner, page) {
  const top = await tempDir(t);
  const file = join(top, 'world.json');
  const folder = join(top, 'block');
  await mkdir(folder);
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: 1, size: SIZE }));
  await writeFile(join(folder, 'main.js'), 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n');
  const list = (nodes) => writeFile(file, listOf(nodes, page));

  /** Starts the block's host, always with the same key, and waits until its block is live. */
  const host = async (tree = NEW, { unsupported = false } = {}) => {
    const control = join(top, 'host.sock');
    const started = start(t, tree.host, ['run', folder, '--world', file, '--corner', corner.join(), '--key', join(top, 'host.key'), '--control', control, '--json'], { HOME: top });
    if (unsupported) {
      await wait('both nodes refuse the standalone host', started, () => new Set(told(started, 'node-lost').map(({ node }) => node)).size === 2);
      assert.ok(nodesLost(started).every((reason) => reason === 'rejected: UnsupportedVersion'), words(started));
      assert.equal(told(started, 'node-ready').length, 0);
      return started;
    }
    await wait('the block is live', started, () => told(started, 'block-live').length === 1 && told(started, 'scene-loaded').length === 1);
    return started;
  };

  let count = 0;
  /**
   * Starts a visitor in the block and waits until it visits, is linked to the host and has the block's files, and both nodes
   * know of it. `only` is the list it goes by, if not everybody's.
   */
  const visitor = async (tree = NEW, { only, relayed = false, incompatible = false } = {}) => {
    const mine = join(top, `world-${count}.json`);
    if (only) await writeFile(mine, listOf(only));
    const [x, z] = PLACES[count % PLACES.length];
    count += 1;
    const started = start(t, VISITOR, [tree.top, only ? mine : file, `${corner[0] + x},${corner[1] + z}`, ...(relayed ? ['--relay-players'] : [])], {});
    if (incompatible) {
      await wait('an old visitor is refused the direct visit', started, () => last(started, 'visit')?.status === 'incompatible');
      assert.equal(told(started, 'scene').length, 0);
      return started;
    }
    await wait('it visits the block', started, () => visits(started) && told(started, 'scene').length === 1);
    await sleep(SETTLE_MS);
    return started;
  };
  return { file, list, host, visitor };
}

/** Whether this visitor is let in to the one block and linked to its host. */
function visits(visitor) {
  const visit = last(visitor, 'visit');
  if (visit?.status !== 'visiting') return false;
  const links = visitor.out.map((line) => JSON.parse(line)).filter((event) => event.peer === visit.host);
  return links.findLast((event) => event.event === 'joined' || event.event === 'left')?.event === 'joined';
}

/** Whether the block is live and, by the host's own word, at the first of its nodes. */
const firstHolds = (host) => told(host, 'block-first-node').at(-1)?.holds !== false;

/** What somebody says that is a loss: of the block, of its preview, of the visit, of a link, or of a second of somebody's poses. */
const isLoss = ({ event, status, bytes }) => ['block-gone', 'left', 'late', 'block-suspended', 'block-refused', 'visitor-left', 'stopping'].includes(event)
  || (event === 'visit' && status !== 'visiting') || (event === 'preview' && bytes === 0);

/**
 * How soon a link that went with the node that relayed it is back through another. For relayed links,
 * a node that goes away ends the links it carried, and each opens again at once through the next node the two share:
 * that is no loss, as long as nothing else goes with it.
 */
const RELINK_MS = 2000;

/** Whether `event` is a link that ended and opened again within `RELINK_MS`, by what came after it in `events`. */
const relinked = (event, events) => event.event === 'left'
  && events.some(({ event: then, peer, t }) => then === 'joined' && peer === event.peer && t >= event.t && t - event.t <= RELINK_MS);

/** Runs `what` and some seconds more, in which nobody of `everybody` may lose anything but `gone`, a visitor whose visit ends. */
async function nobodyNotices(everybody, what, gone) {
  const from = everybody.map((who) => who.out.length);
  await what();
  await sleep(WATCH_MS);
  const key = gone && last(gone, 'ready').key;
  const lost = everybody.flatMap((who, index) => {
    const events = who.out.slice(from[index]).map((line) => JSON.parse(line));
    return events.filter((event) => isLoss(event) && !(gone && event.peer === key) && !relinked(event, events));
  });
  assert.deepEqual(lost, [], everybody.map(words).join('\n---\n'));
}

/** Takes a node down for a while and starts it again with `changed`, and waits until everybody is signed in there again. */
async function restart(node, everybody, changed) {
  const signIns = (who) => told(who, 'node-ready').filter((event) => event.node === node.id).length;
  const before = everybody.map(signIns);
  await node.stop();
  await sleep(DOWN_MS);
  const again = await node.again(changed);
  for (const [index, who] of everybody.entries()) await wait(`it is signed in to ${node.url} again`, who, () => signIns(who) > before[index]);
  return again;
}

async function stop(who) {
  who.child.kill('SIGTERM');
  assert.equal((await who.ended).status, 0, words(who));
}

test('people in a block notice nothing when the first of its two nodes dies, and the block is held there again once it is back', { skip }, async (t) => {
  const nodes = await startNodes(t, [NEW, NEW]);
  const corner = [20, 20];
  const [first] = district_nodes(nodes.map((node) => node.id), ...corner).map((id) => nodes.find((node) => node.id === id));
  const { list, host, visitor } = await street(t, corner);
  await list(nodes);
  const hosting = await host();
  const people = [await visitor(), await visitor()];
  await wait('the two are linked', people[0], () => told(people[0], 'joined').length === 2);
  for (const who of people) await wait('it has the preview', who, () => last(who, 'preview')?.bytes > 0);

  await nobodyNotices([hosting, ...people], async () => {
    await first.stop();
    await wait('the host misses it', hosting, () => !firstHolds(hosting));
    // Longer than a link may be silent, so that one that had gone with the node would be missed.
    await sleep(17_000);
  });
  assert.equal(last(hosting, 'block-first-node').node, first.id);

  let again;
  await nobodyNotices([hosting, ...people], async () => {
    again = await first.again();
    await wait('the claim is at the first again', hosting, () => firstHolds(hosting));
  });
  // Somebody who knows of no node but that one is told of the block there, and let in.
  await visitor(NEW, { only: [again] });
});

test('while the first node of its ground is down a host is visited at the second before it calls its block live, and serves it', { skip }, async (t) => {
  const nodes = await startNodes(t, [NEW, NEW]);
  const corner = [20, 20];
  const [first] = district_nodes(nodes.map((node) => node.id), ...corner).map((id) => nodes.find((node) => node.id === id));
  await first.stop();
  const { list, host, visitor } = await street(t, corner);
  await list(nodes);
  const [hosting, early] = await Promise.all([host(), visitor()]);
  // The host waits ten seconds for the node that is down, and the second has listed the block meanwhile.
  assert.ok(last(early, 'scene').t < last(hosting, 'block-live').t, `${words(hosting)}\n${words(early)}`);
  await nobodyNotices([hosting, early], async () => {
    await first.again();
    await wait('the claim is at the first too', hosting, () => firstHolds(hosting) && told(hosting, 'node-ready').length === 2);
  });
});

test('every node started again, one after the other, costs nobody in a block anything', { skip }, async (t) => {
  const nodes = await startNodes(t, [NEW, NEW]);
  const { list, host, visitor } = await street(t, [20, 20]);
  await list(nodes);
  const hosting = await host();
  const people = [await visitor(), await visitor()];
  for (const node of nodes) {
    let again;
    await nobodyNotices([hosting, ...people], async () => { again = await restart(node, [hosting, ...people]); });
    // It holds the block by itself before the next one goes.
    await stop(await visitor(NEW, { only: [again] }));
  }
});

/** Starts each visitor again, one after the other, which nobody else may notice but for their going, and gives back who runs then. */
async function visitorsAgain(hosting, people, visitor) {
  const now = [...people];
  for (const [index, gone] of people.entries()) {
    const rest = [hosting, ...now.filter((who) => who !== gone)];
    await nobodyNotices(rest, async () => {
      await stop(gone);
      now[index] = await visitor();
    }, gone);
  }
  return now;
}

for (const added of [true, false]) {
  test(`a list that ${added ? 'gains' : 'loses'} a node while everybody starts again in turn costs the rest nothing`, { skip }, async (t) => {
    // The node that comes or goes would be the first of the block's two.
    const long = [0, 1, 2].map(nodeId);
    const [changing, ...short] = long;
    const corner = cornerWhere(long, (first) => first === changing);
    const [before, after] = added ? [short, long] : [long, short];
    const { list, host, visitor } = await street(t, corner);
    const start = (id, ids) => startNode(t, { id, world: others(id, ids) });
    const nodes = new Map(await Promise.all(before.map(async (id) => [id, await start(id, before)])));
    const everyNode = (ids) => ids.map((id) => nodes.get(id));
    await list(everyNode(before));
    let hosting = await host();
    let people = [await visitor(), await visitor()];

    // Nodes decide over more ground by the shorter list, so they have it for as long as anybody has either.
    const nodesAgain = async () => {
      for (const id of short) {
        const everybody = [hosting, ...people];
        await nobodyNotices(everybody, async () => { nodes.set(id, await restart(nodes.get(id), everybody, { world: others(id, after) })); });
      }
    };
    const othersAgain = async () => {
      await stop(hosting);
      hosting = await host();
      for (const each of people) await wait('it is in the block again', each, () => visits(each));
      people = await visitorsAgain(hosting, people, visitor);
    };
    if (added) nodes.set(changing, await start(changing, after));
    await list(everyNode(after));
    if (added) {
      await othersAgain();
      await nodesAgain();
    } else {
      await nodesAgain();
      await othersAgain();
      await nobodyNotices([hosting, ...people], () => nodes.get(changing).stop());
    }
    assert.ok(people.every(visits) && firstHolds(hosting));
    // The first node by the new list holds the block, for somebody who knows of no other.
    const [first] = district_nodes(after, ...corner);
    await visitor(NEW, { only: [nodes.get(first)] });
  });
}

test('a published list that gains a node and then loses one is taken by everybody who runs, and costs nobody in a block anything', { skip }, async (t) => {
  // Both the node that comes and the one that goes arbitrate the block's ground while all three are listed.
  const ids = [0, 1, 2].map(nodeId);
  const corner = cornerWhere(ids, (first, second) => first === ids[2] && second === ids[0]);
  const page = await servePage(t, '');
  const { file, list, host, visitor } = await street(t, corner, page.page);
  const ports = new Map();
  for (const id of ids) ports.set(id, await freePort());
  const address = (id) => ({ id, url: `ws://127.0.0.1:${ports.get(id)}` });
  const [goes, stays, comes] = ids;
  // Everybody has the file of the first two, and nobody's file is ever changed.
  const before = [goes, stays].map(address);
  page.body = listOf(before);
  await list(before);
  const start = (id) => startNode(t, { id, port: ports.get(id), file });
  const nodes = [await start(goes), await start(stays)];
  const hosting = await host(EAGER);
  const people = [await visitor(), await visitor()];
  // One whose traffic goes through a node. It holds that node for up to 15 minutes.
  const relayed = WHOLE_GRACE ? [] : [await visitor(NEW, { relayed: true })];
  const everybody = [hosting, ...people, ...relayed];
  for (const each of people) await wait('everybody there is linked', each, () => told(each, 'joined').length === everybody.length - 1);
  nodes.push(await start(comes));

  /** Publishes the list of these, and waits until everybody who runs goes by it and is signed in to all of them. */
  const publish = async (listed) => {
    const heard = nodes.map(({ out }) => out.length);
    const changes = everybody.map((who) => told(who, 'world-changed').length);
    page.body = listOf(listed.map(address));
    for (const [index, node] of nodes.entries()) {
      await wait('the node takes the list', { out: node.out, err: [] }, () => node.out.slice(heard[index]).some((line) => line.startsWith('took the list') && line.includes(`: ${listed.length} in all`)));
    }
    for (const [index, who] of everybody.entries()) {
      await wait('it takes the list', who, () => told(who, 'world-changed').length > changes[index]);
      await wait('it is signed in to every node', who, () => listed.every((id) => told(who, 'node-ready').some(({ node }) => node === id)));
    }
    if (WHOLE_GRACE) await sleep(GRACE_MS + 10_000);
  };
  /**
   * Whether somebody who knows of no node but this one is told of the block there, and let in. Everybody who was linked
   * to them has seen them go before it is over, since a link through a node may hear of it a little later.
   */
  const holds = async (id) => {
    const one = await visitor(NEW, { only: [address(id)] });
    const key = last(one, 'ready').key;
    await stop(one);
    for (const who of everybody) {
      if (told(who, 'joined').some(({ peer }) => peer === key)) await wait('it sees them go', who, () => told(who, 'left').some(({ peer }) => peer === key));
    }
  };

  await nobodyNotices(everybody, () => publish([goes, stays, comes]));
  await holds(comes);
  await holds(goes);

  await nobodyNotices(everybody, () => publish([stays, comes]));
  await holds(stays);
  await holds(comes);
  for (const who of everybody) {
    const { added, removed } = last(who, 'world-changed');
    assert.deepEqual([added, removed], [[], [goes]]);
    // They leave the node by themselves once the time is over, and not before.
    assert.deepEqual(told(who, 'node-lost').map(({ node, reason }) => [node, reason]), WHOLE_GRACE ? [[goes, 'removed']] : [], words(who));
  }

  // The node that went is switched off. Only whoever's traffic it may still pass on may notice.
  const away = told(hosting, 'node-lost').length;
  await nobodyNotices([hosting, ...people], async () => {
    await nodes[0].stop();
    if (!WHOLE_GRACE) await wait('the host misses it', hosting, () => told(hosting, 'node-lost').length > away);
  }, relayed[0]);
  // Nobody comes back to it, and whoever comes with the old file finds the block by the list that is published.
  assert.ok(firstHolds(hosting) && people.every(visits));
  await visitor();
});

test('a list that loses a node together with a restart of the node beside the page costs nobody anything if it is held back until everybody is back', { skip }, async (t) => {
  // Where the page and the first node are one machine, to publish a list is to start it anew. The block's other node is
  // the one that goes, so for that long it is the only one that holds the block.
  const ids = [0, 1, 2].map(nodeId);
  const [beside, goes, stays] = ids;
  const corner = cornerWhere(ids, (first, second) => first === beside && second === goes);
  const page = await servePage(t, '');
  const { file, list, host, visitor } = await street(t, corner, page.page);
  const ports = new Map();
  for (const id of ids) ports.set(id, await freePort());
  const listed = (those) => those.map((id) => ({ id, url: `ws://127.0.0.1:${ports.get(id)}` }));
  page.body = listOf(listed(ids));
  await list(listed(ids));
  const nodes = [];
  for (const id of ids) nodes.push(await startNode(t, { id, port: ports.get(id), file }));
  const hosting = await host(EAGER);
  const everybody = [hosting, await visitor(), await visitor()];
  for (const who of everybody.slice(1)) await wait('everybody there is linked', who, () => told(who, 'joined').length === 2);

  await nobodyNotices(everybody, async () => {
    const changes = everybody.map((who) => told(who, 'world-changed').length);
    page.answer = (response) => response.destroy();
    const again = restart(nodes[0], everybody);
    await sleep(DOWN_MS);
    Object.assign(page, { answer: undefined, status: 404, body: listOf(listed([beside, stays])) });
    await again;
    await wait('the claim is at the first again', hosting, () => firstHolds(hosting));
    await sleep(SETTLE_MS);
    assert.deepEqual(everybody.map((who) => told(who, 'world-changed').length), changes, 'nobody goes by a list that is not there');
    page.status = 200;
    for (const [index, who] of everybody.entries()) await wait('it takes the list', who, () => told(who, 'world-changed').length > changes[index]);
  });
  assert.ok(everybody.slice(1).every(visits));
  await stop(await visitor(NEW, { only: listed([stays]) }));
});

/** How often somebody lost a node, by the node, and why each time. */
const nodesLost = (who) => told(who, 'node-lost').map(({ reason }) => reason);

for (const [name, nodesOf, firstIs] of [
  ['two nodes of the version before', [OLD, OLD]],
  ['two nodes of this version', [NEW, NEW]],
  ['a first node of the version before and a second of this one', [OLD, NEW], 0],
  ['a first node of this version and a second of the version before', [NEW, OLD], 0],
]) {
  for (const [by, hostOf] of [['this version', NEW], ['the version before', OLD]]) {
    test(`with ${name}, a host of ${by} admits only compatible visitors`, { skip: noOld }, async (t) => {
      const nodes = await startNodes(t, nodesOf);
      const ids = nodes.map((node) => node.id);
      const corner = firstIs === undefined ? [20, 20] : cornerWhere(ids, (first) => first === ids[firstIs]);
      const { list, host, visitor } = await street(t, corner);
      await list(nodes);
      if (hostOf === NEW && await versionOf(OLD) < 3) {
        const unsupported = nodesOf.every((tree) => tree === OLD);
        const hosting = await host(NEW, { unsupported });
        if (!unsupported) {
          await visitor(OLD, { incompatible: true });
          await visitor(NEW, { relayed: true });
          assert.equal(told(hosting, 'node-ready').length, nodesOf.filter((tree) => tree === NEW).length);
        }
        return;
      }
      const hosting = await host(hostOf);
      const people = [];
      for (const tree of [NEW, OLD]) for (const relayed of [false, true]) people.push(await visitor(tree, { relayed }));
      for (const each of people) await wait('it is linked to everybody', each, () => told(each, 'joined').length === people.length);
      // Longer than a node may be silent, so that somebody who waits in vain for a sign of life would be gone.
      await nobodyNotices([hosting, ...people], () => sleep(18_000));
      // Nobody was turned away but for the newer versions offered first, and for each only once.
      const newer = (await versionOf(NEW)) - (await versionOf(OLD));
      for (const [index, who] of [hosting, ...people].entries()) {
        const isNew = index === 0 ? hostOf === NEW : index <= 2;
        const older = isNew ? newer * nodesOf.filter((tree) => tree === OLD).length : 0;
        assert.deepEqual(nodesLost(who), Array(older).fill('older'), words(who));
        assert.equal(told(who, 'node-ready').length, nodes.length);
      }
    });
  }
}

test('two nodes of the version before are replaced one after the other, the one that is second for the block first', { skip: noOld }, async (t) => {
  const nodes = await startNodes(t, [OLD, OLD]);
  const { list, host, visitor } = await street(t, [20, 20]);
  await list(nodes);
  const hosting = await host(OLD);
  const people = [await visitor(NEW), await visitor(OLD)];
  const [first, second] = district_nodes(nodes.map((node) => node.id), 20, 20).map((id) => nodes.find((node) => node.id === id));
  const everybody = [hosting, ...people];
  await nobodyNotices(everybody, async () => { await restart(second, everybody, { bin: NEW.node }); });
  // The second holds the block now, so the host and a visitor of this version notice nothing when the first goes. A visitor
  // of the version before visits at the first alone, and its visit ends with it.
  await nobodyNotices([hosting, people[0]], async () => {
    await restart(first, everybody, { bin: NEW.node });
    await wait('the claim is at the first again', hosting, () => firstHolds(hosting));
  }, people[1]);
  await wait('the visitor of the version before is back', people[1], () => visits(people[1]));
  // The host published to each as it was brought up to date.
  await wait('the visitor of this version has the preview', people[0], () => last(people[0], 'preview')?.bytes > 0);
});
