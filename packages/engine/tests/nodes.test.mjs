// The nodes of an entity (../nodes) and the panels among them (../systems/ClientPanels.ts), with the stage that brings
// them up to date, without a renderer. Letters here are 24 wide at the atlas's size, a space 12.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const pen = {
  measureText: (text) => ({ width: text === ' ' ? 12 : 24, actualBoundingBoxLeft: 0, actualBoundingBoxRight: text === ' ' ? 0 : 20, actualBoundingBoxAscent: 30, actualBoundingBoxDescent: 2, fontBoundingBoxAscent: 40, fontBoundingBoxDescent: 10 }),
  clearRect() {}, fillText() {}, getImageData: (x, y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(255) }),
};
globalThis.document = { createElement: () => ({ getContext: () => pen }) };
const { Node } = await import('../nodes/Node.ts');
const { Root } = await import('../nodes/Root.ts');
const { UI } = await import('../nodes/UI.ts');
const { UIView } = await import('../nodes/UIView.ts');
const { UIText } = await import('../nodes/UIText.ts');
const { Nametag } = await import('../nodes/Nametag.ts');
const { ClientPanels } = await import('../systems/ClientPanels.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');
const { panelColor } = await import('../extras/panels/panelColor.ts');

function street() {
  const world = { time: 0, graphics: { view: new THREE.PerspectiveCamera() }, programs: { knows: () => false } };
  world.entities = { player: {}, people: new Map(), blockAt: () => null };
  world.stage = new ClientStage(world);
  world.panels = new ClientPanels(world);
  world.panels.init();
  const inside = { block: { host: 'h', min: { x: 10, z: 10 }, size: { x: 4, y: 3, z: 4 } }, people: new THREE.Group(), known: new THREE.Group() };
  const mesh = (scene) => scene.children.find(({ name }) => name === 'panels');
  return { world, inside, picture: (of = null) => world.stage.gather(of), drawn: () => mesh(world.stage.scene), within: () => mesh(inside.people) };
}
const count = (mesh) => (mesh?.visible ? mesh.geometry.instanceCount : 0);
const close = (a, b) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-5, `${a} is not ${b}`));
const at = (node) => new THREE.Vector3().setFromMatrixPosition(node.matrixWorld).toArray();

class Told extends Node {
  told = [];
  mount() { this.told.push('mount'); }
  commit(moved) { this.told.push(moved ? 'moved' : 'changed'); }
  unmount() { this.told.push('unmount'); }
}

test('a node goes where its parents go, and is told once before the picture however often they moved', () => {
  const { world, picture } = street();
  const root = new Root(world);
  const [middle, leaf, aside] = [new Node({ position: [0, 2, 0] }), new Told({ position: [1, 0, 0] }), new Told()];
  root.add(middle.add(leaf)).add(aside);
  assert.deepEqual(leaf.told, ['mount']);
  leaf.setDirty();
  root.position.x = 4;
  root.position.x = 5;
  middle.rotation.y = Math.PI / 2;
  assert.deepEqual(at(leaf), [1, 2, 0], 'nothing is worked out before the picture');
  picture();
  close(at(leaf), [5, 2, -1]);
  assert.deepEqual(leaf.told, ['mount', 'moved']);
  middle.scale.setScalar(3);
  picture();
  close(at(leaf), [5, 2, -3]);
  assert.deepEqual(aside.told, ['mount', 'moved'], 'what did not move is not told');
  leaf.setDirty();
  picture();
  picture();
  assert.deepEqual(leaf.told, ['mount', 'moved', 'moved', 'changed']);
});

test('a node is cleaned also where only one far above it changed as well, and did not move', () => {
  const { world, picture } = street();
  const root = new Root(world);
  const [top, middle, leaf] = [new Told(), new Node(), new Told()];
  root.add(top.add(middle.add(leaf)));
  leaf.setDirty();
  top.setDirty();
  picture();
  assert.deepEqual([top.told, leaf.told], [['mount', 'changed'], ['mount', 'changed']]);
});

test('nodes come and go with what they are under, from the top down and back up', () => {
  const { world, picture } = street();
  const root = new Root(world, { active: false });
  const [outer, inner] = [new Told(), new Told({ position: [0, 1, 0] })];
  root.add(outer.add(inner));
  root.position.x = 3;
  assert.deepEqual([outer.told, world.stage.dirtyNodes.size], [[], 0]);
  root.active = true;
  assert.deepEqual(at(inner), [3, 1, 0], 'it is in its place from the first');
  outer.active = false;
  root.position.x = 6;
  picture();
  outer.active = true;
  assert.deepEqual(at(inner), [6, 1, 0]);
  inner.position.x = 1;
  root.destroy();
  picture();
  assert.deepEqual(inner.told, ['mount', 'unmount', 'mount', 'unmount']);
  const other = new Node();
  other.add(inner);
  assert.deepEqual([outer.children, inner.parent], [[], other]);
});

test('a panel is as large as what is in it, and lays it out as it is told', () => {
  const { world, picture } = street();
  const [a, b] = [new UIText({ value: 'ab c', fontSize: 48, lineHeight: 1 }), new UIView({ height: 10, width: 10, margin: [0, 0, 0, 5] })];
  const panel = new UI({ padding: 10, gap: 4 });
  new Root(world).add(panel.add(a).add(b));
  picture();
  assert.deepEqual(panel.box, { left: 0, top: 0, width: 104, height: 82 });
  assert.deepEqual([a.box, b.box], [{ left: 10, top: 10, width: 84, height: 48 }, { left: 15, top: 62, width: 10, height: 10 }]);
  assert.equal(panel.quads.length, 3, 'a space is not drawn, nor a box without a colour');
  Object.assign(panel, { flexDirection: 'row', width: 200, justifyContent: 'space-between', alignItems: 'center' });
  picture();
  assert.deepEqual([a.box.left, b.box.left, b.box.top], [10, 180, 29]);
  panel.flexDirection = 'column';
  panel.width = 80;
  picture();
  assert.deepEqual([a.box.width, a.box.height, panel.box.height], [48, 96, 130], 'the text wraps');
  b.display = 'none';
  picture();
  assert.equal(panel.box.height, 116);
  assert.throws(() => panel.add(new Node()), /only boxes and text/);
  assert.throws(() => panel.add(new UI()), /only boxes and text/);
});

test('a panel changes only when something in it did, and stands by its pivot, turned as it is told', () => {
  const { world, picture } = street();
  const { view } = world.graphics;
  const panel = new UI({ width: 100, height: 50, size: 0.02, backgroundColor: '#fff', position: [0, 3, 0] });
  const root = new Root(world).add(panel);
  picture();
  const { quads } = panel;
  close(panel.corner.toArray(), [-1, 3.5, 0]);
  root.position.x = 5;
  picture();
  assert.equal(panel.quads, quads);
  close(panel.corner.toArray(), [4, 3.5, 0]);
  view.rotation.set(0.5, Math.PI / 2, 0, 'YXZ');
  view.updateMatrixWorld();
  panel.billboard = 'y';
  picture();
  close(panel.corner.toArray(), [5, 3.5, 1]);
  panel.pivot = [0, 1];
  picture();
  close(panel.corner.toArray(), [5, 4, 0]);
  panel.billboard = 'full';
  picture();
  close(panel.down.clone().normalize().toArray(), new THREE.Vector3(0, -1, 0).applyQuaternion(view.quaternion).toArray());
});

test('all panels are in one mesh, the farthest first, and only those of the picture that is drawn', () => {
  const { world, inside, picture, drawn, within } = street();
  const roots = [-5, -30, -10].map((z) => {
    const root = new Root(world, { position: [0, 0, z] });
    root.add(new UI({ width: 10, height: 10, backgroundColor: '#fff' }));
    return root;
  });
  picture();
  const depths = () => [0, 1, 2].map((i) => drawn().geometry.getAttribute('panelCorner').array[i * 4 + 2]);
  assert.deepEqual([count(drawn()), depths()], [3, [-30, -10, -5]]);
  roots[2].picture = 'inside';
  picture();
  assert.equal(count(drawn()), 2);
  picture(inside);
  assert.equal(count(within()), 1);
  assert.deepEqual(new THREE.Vector3().setFromMatrixPosition((inside.people.updateMatrixWorld(), within().matrixWorld)).toArray(), [-12, 0, -12], 'it is in the frame of the block');
  picture();
  assert.deepEqual([within(), count(drawn())], [undefined, 2]);
  for (const root of roots) root.destroy();
  picture();
  assert.equal(drawn().visible, false);
});

test('a tick in which nobody looked elsewhere and nothing changed writes nothing', () => {
  const { world, picture, drawn } = street();
  const root = new Root(world).add(new UI({ width: 10, height: 10, backgroundColor: '#fff', billboard: 'full' }));
  const version = () => drawn().geometry.getAttribute('panelCorner').version;
  picture();
  const first = version();
  picture();
  assert.equal(version(), first);
  world.graphics.view.position.x = 1;
  world.graphics.view.updateMatrixWorld();
  picture();
  assert.equal(version(), first + 1);
  root.position.x = 1;
  picture();
  assert.equal(version(), first + 2);
});

test('more panels than there is room for get more room', () => {
  const { world, picture, drawn } = street();
  for (let i = 0; i < 400; i += 1) new Root(world, { position: [i, 0, 0] }).add(new UI({ width: 1, height: 1, backgroundColor: '#fff' }));
  picture();
  assert.equal(count(drawn()), 400);
  assert.ok(drawn().geometry.getAttribute('panelShape').count >= 400);
});

test('the nearest twenty names within fifty metres are seen, and none in one\'s face', () => {
  const { world, picture } = street();
  const tags = [1, 4, ...Array.from({ length: 22 }, (_, i) => 10 + i), 60].map((z) => {
    const tag = new Nametag({ label: 'ab' });
    new Root(world, { position: [0, 0, -z] }).add(tag);
    return tag;
  });
  picture();
  assert.equal(tags[0].opacity, 0);
  assert.ok(tags[1].opacity > 0 && tags[1].opacity < 1);
  assert.deepEqual(tags.slice(2, 20).map(({ opacity }) => opacity), Array(18).fill(1));
  assert.deepEqual(tags.slice(20).map(({ opacity }) => opacity), Array(5).fill(0));
});

test('an atlas that is full starts over, and every panel is written with the new one', () => {
  const { world, picture } = street();
  const text = new UIText({ value: 'a' });
  const panel = new UI().add(text);
  new Root(world).add(panel);
  picture();
  const letters = (from, many) => Array.from({ length: many }, (_, i) => String.fromCodePoint(from + i)).join('');
  text.value = letters(0x4e00, 800);
  picture();
  assert.equal(world.panels.atlas.full, true);
  assert.ok(panel.quads.length < 800);
  text.value = letters(0x5e00, 100);
  world.panels.update();
  picture();
  assert.deepEqual([world.panels.atlas.full, panel.quads.length], [false, 100]);
  text.value = letters(0x4e00, 800);
  picture();
  world.panels.update();
  assert.equal(world.panels.atlas.full, true, 'but not in every tick');
  world.time = 6;
  world.panels.update();
  assert.equal(world.panels.atlas.full, false);
});

test('the colours of a panel are those of CSS', () => {
  assert.deepEqual(panelColor('#f00'), [1, 0, 0, 1]);
  assert.deepEqual(panelColor('#00ff0000'), [0, 1, 0, 0]);
  assert.deepEqual(panelColor('rgba(0, 51, 255, 0.5)'), [0, 0.2, 1, 0.5]);
  assert.throws(() => panelColor('blue-ish'), /not a colour/);
});
