// The people and the blocks nearby as the network tells of them (../systems/ClientEntities.ts), and the scene
// they come into and go from (../systems/ClientStage.ts), without a renderer. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { Block } = await import('../entities/Block.ts');
const { ClientEntities } = await import('../systems/ClientEntities.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');

const hex = (head) => head.padEnd(64, '0');
const [A, B, OWNER, OTHER] = ['a1', 'b1', 'c1', 'c2'].map(hex);

function nearby() {
  const world = { time: 0, programs: { knows: () => false }, network: {} };
  world.stage = new ClientStage(world);
  world.entities = new ClientEntities(world);
  world.entities.player = { avatar: undefined };
  const placed = [];
  world.entities.on('placed', (host) => placed.push(host));
  return { ...world, world, placed, named: (name) => world.stage.scene.children.filter((one) => one.name === name) };
}
const look = (block) => block.object.children[0].userData;

test('a block that changes is the same entity with another box, and whoever kept the box it had still has it', () => {
  const { entities, placed, named } = nearby();
  entities.blockSeen(A, OWNER, Int32Array.of(0, 0, 8, 6, 4, 2));
  const block = entities.blocks.get(A);
  const { min, size } = block;
  entities.visitsChanged(new Map([[A, 'visiting']]));
  entities.blockSeen(A, OWNER, Int32Array.of(20, 0, 10, 12, 5, 3));
  assert.equal(entities.blocks.get(A), block);
  assert.deepEqual([min, size], [{ x: 0, z: 0 }, { x: 8, y: 4, z: 6 }]);
  assert.deepEqual([block.min, block.size, block.maxVisitors, block.visit], [{ x: 20, z: 0 }, { x: 10, y: 5, z: 12 }, 3, 'visiting']);
  assert.deepEqual(block.object.position.toArray(), [25, 0, 6]);
  assert.equal(look(block).visiting, 0, 'the look of a visited one is eased into');
  assert.equal(entities.blockAt({ x: 4, y: 1, z: 3 }), null);
  assert.equal(entities.blockAt({ x: 21, y: 1, z: 3 }), block);
  assert.deepEqual(placed, [A, A]);
  entities.blockGone(A);
  assert.deepEqual([entities.blocks.size, named(`block ${A}`).length, placed.length], [0, 0, 3]);
});

test('a block that changes hands has the new colour and its look at once, and is listed last', () => {
  const { entities, named } = nearby();
  entities.blockSeen(A, OWNER, Int32Array.of(0, 0, 8, 8, 4, 2));
  entities.blockSeen(B, OWNER, Int32Array.of(20, 0, 8, 8, 4, 2));
  const block = entities.blocks.get(A);
  entities.visitsChanged(new Map([[A, 'full']]));
  entities.blockSeen(A, OTHER, Int32Array.of(0, 0, 8, 8, 4, 2));
  assert.deepEqual([...entities.blocks.keys()], [B, A]);
  assert.equal(entities.blocks.get(A), block);
  assert.equal(named(`block ${A}`).length, 1);
  const fresh = new Block({ stage: { add() {}, dirtyNodes: new Set() } }, B, OTHER, Int32Array.of(0, 0, 1, 1, 1, 0));
  assert.deepEqual(look(block).tint, look(fresh).tint);
  assert.equal(look(block).closed, 1);
});

test('people hang in the street or inside the block that is drawn, the host of it never inside, and nobody is left behind', () => {
  const { entities, stage, named } = nearby();
  entities.blockSeen(A, OWNER, Int32Array.of(0, 0, 8, 8, 4, 2));
  const pose = new Float32Array(29);
  pose.set([4, 0, 4], 0);
  pose.set([4, 1.6, 4, 0, 0, 0, 1], 6);
  for (const peer of [A, B]) {
    entities.peerJoined(peer, OWNER);
    entities.peerPose(peer, pose, 0, 100);
  }
  entities.peerPose(OTHER, pose, 0, 100);
  assert.equal(entities.takePoseCount(), 3, 'also a pose of somebody who has not joined counts');
  stage.world.time = performance.now() / 1000;
  for (const person of entities.people.values()) person.lateUpdate(0.016);
  const people = new THREE.Group();
  const known = new THREE.Group();
  people.add(known);
  stage.gather({ block: entities.blocks.get(A), people, known });
  const [host, guest] = [entities.people.get(A).avatar.object, entities.people.get(B).avatar.object];
  assert.deepEqual([host.parent === stage.scene, guest.parent === people, people.position.toArray()], [true, true, [-4, 0, -4]]);
  stage.lateUpdate();
  assert.deepEqual(people.position.toArray(), [0, 0, 0]);
  entities.peerLeft(B);
  assert.equal(guest.parent, null);
  entities.peerJoined(A, OTHER);
  assert.deepEqual([named(`avatar ${A}`).length, host.parent, entities.people.get(A).identity], [1, null, OTHER]);
  stage.gather(null);
  assert.equal(named(`avatar ${A}`).length, 1);
});

test('the figure of a host is not drawn while its person is about as themselves', () => {
  const { entities, world } = nearby();
  const pose = new Float32Array(29);
  pose.set([4, 1.6, 4, 0, 0, 0, 1], 6);
  const drawn = () => {
    world.time = performance.now() / 1000;
    for (const person of entities.people.values()) person.lateUpdate(0.016);
    return [...entities.people.values()].filter(({ avatar }) => avatar.object.visible).map(({ id }) => id);
  };
  const come = (peer, identity) => {
    entities.peerJoined(peer, identity);
    entities.peerPose(peer, pose, 0, 100);
  };
  entities.blockSeen(A, OWNER, Int32Array.of(0, 0, 8, 8, 4, 2));
  come(A, OWNER);
  assert.deepEqual(drawn(), [A], 'a host whose person is nowhere stands in its block');
  come(B, OWNER);
  assert.deepEqual(drawn(), [B]);
  entities.blockSeen(B, OWNER, Int32Array.of(20, 0, 8, 8, 4, 2));
  assert.deepEqual(drawn(), [A, B], 'two hosts of one person are nobody who walks around');
  world.network.identity = OWNER;
  assert.deepEqual(drawn(), [], 'the person at this page sees themselves once');
  entities.blockGone(B);
  assert.deepEqual(drawn(), [B], 'another page of theirs is somebody to see');
});
