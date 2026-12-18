// What the page says of the room its person is in, and the sign over a block with people inside
// (../systems/ClientRooms.ts), without a renderer or a network. `network.test.mjs` has what the network makes of it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { ClientEntities } = await import('../systems/ClientEntities.ts');
const { UI } = await import('../nodes/UI.ts');
const { ClientRooms } = await import('../systems/ClientRooms.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');

const [HOST, OWNER] = ['a1', 'c1'].map((head) => head.padEnd(64, '0'));

function page() {
  const told = [];
  const heard = new Map();
  const network = { on: (event, does) => heard.set(event, does), setInside: (host) => told.push(host) };
  const world = { time: 0, programs: { knows: () => false }, interiors: {}, network };
  world.stage = new ClientStage(world);
  world.entities = new ClientEntities(world);
  world.entities.player = { avatar: undefined };
  world.rooms = new ClientRooms(world);
  world.rooms.start();
  const signs = (host) => world.entities.blocks.get(host).root.children.filter((one) => one instanceof UI);
  return { ...world, told, say: heard.get('peopleInside'), signs, picture: () => world.stage.gather(null) };
}

test('the person is in the block whose inside is drawn, and else on the street', () => {
  const { rooms, interiors, told } = page();
  rooms.postUpdate();
  interiors.drawn = HOST;
  rooms.postUpdate();
  interiors.drawn = undefined;
  rooms.postUpdate();
  assert.deepEqual(told, [undefined, HOST, undefined]);
});

test('a sign hangs over a block while somebody is inside, moves with it and goes with it', () => {
  const { entities, say, signs, picture } = page();
  say(HOST, 3);
  entities.blockSeen(HOST, OWNER, Int32Array.of(10, 20, 8, 6, 4, 2));
  assert.equal(signs(HOST).length, 0);
  say(HOST, 3);
  const [sign] = signs(HOST);
  const place = () => (picture(), new THREE.Vector3().setFromMatrixPosition(sign.matrixWorld));
  assert.deepEqual([place().x, place().z], [14, 23]);
  assert.ok(place().y > 4);
  const [text] = sign.children;
  assert.equal(text.value, '3 inside');
  say(HOST, 4);
  assert.deepEqual([signs(HOST), text.value], [[sign], '4 inside']);
  entities.blockSeen(HOST, OWNER, Int32Array.of(40, 20, 8, 6, 9, 2));
  assert.deepEqual([place().x, place().y > 9], [44, true]);
  say(HOST, 0);
  assert.deepEqual([signs(HOST), sign.mounted], [[], false]);
  say(HOST, 1);
  const [again] = signs(HOST);
  entities.blockGone(HOST);
  assert.equal(again.mounted, false);
});
