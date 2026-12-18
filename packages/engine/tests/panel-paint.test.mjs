// How a panel (../nodes/UI.ts) comes down to the rectangles that ../extras/panels/PanelMesh.ts draws, and how those are
// written for the shader, without a renderer: the order CSS paints in, clipping, transforms, opacity, borders, shadows,
// text, scrolling, and panels on the screen. Letters here are 24 wide at the atlas's size, a space 12.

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
const { Root } = await import('../nodes/Root.ts');
const { UI } = await import('../nodes/UI.ts');
const { UIView } = await import('../nodes/UIView.ts');
const { UIText } = await import('../nodes/UIText.ts');
const { ClientPanels } = await import('../systems/ClientPanels.ts');
const { ClientStage } = await import('../systems/ClientStage.ts');
const { QUAD } = await import('../extras/panels/PanelMesh.ts');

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

/** A box with these style values. */
const styled = (node, style) => node.set(style);

const kinds = (panel) => panel.quads.map(({ kind }) => Object.keys(QUAD).find((name) => QUAD[name] === kind));
const close = (a, b, message) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-5, message ?? `${a} is not ${b}`));
const WHITE = [1, 1, 1, 1];

test('a box is painted as CSS paints it: shadows outside, colour, gradient, shadows inside, border, then what is in it', () => {
  const { world, picture } = street();
  const child = styled(new UIView({ width: 10, height: 10 }), { backgroundColor: '#f00' });
  const panel = styled(new UI({ width: 100, height: 50, padding: 10 }), {
    backgroundColor: '#fff', background: { g: 'linear', angle: 90, stops: [[1, 0, 0, 1, 0], [0, 0, 1, 1, 1]] },
    boxShadow: [[0, 4, 12, 0, 0, 0, 0, 0.5, 0], [0, 0, 0, 2, 1, 1, 1, 1, 1], [2, 2, 8, 0, 0, 0, 0, 1, 0]],
    borderWidth: 2, borderColor: '#000',
  });
  new Root(world).add(panel.add(child));
  picture();
  assert.deepEqual(kinds(panel), ['shadow', 'shadow', 'fill', 'linear', 'inset', 'border', 'fill']);
  // The first shadow is on top, so it is painted last of them.
  assert.deepEqual(panel.quads[1].more[0], [0, 4, 0, 6]);
  assert.deepEqual(panel.quads[0].more[0], [2, 2, 0, 4]);
  assert.deepEqual(panel.quads.at(-1).color, [1, 0, 0, 1]);
});

test('an outer shadow is a rectangle of its own, grown by its blur, with the box in it', () => {
  const { world, picture } = street();
  const panel = styled(new UI({ width: 100, height: 50 }), { borderRadius: 8, boxShadow: [[4, 6, 10, 2, 0, 0, 0, 0.5, 0]] });
  new Root(world).add(panel);
  picture();
  const [shadow] = panel.quads;
  // Sigma is half the blur, and the shadow reaches three of them and a pixel past its spread.
  const reach = 3 * 5 + 1;
  assert.deepEqual([shadow.x, shadow.y, shadow.x + shadow.width, shadow.y + shadow.height], [4 - 2 - reach, 6 - 2 - reach, 100 + 4 + 2 + reach, 50 + 6 + 2 + reach]);
  assert.deepEqual(shadow.params, [14, 12, 114, 62], 'the box, from the shadow\'s top left');
  assert.deepEqual(shadow.shape, [8, 8, 8, 8]);
  assert.deepEqual(shadow.more[0], [4, 6, 2, 5]);
});

test('a border has its widths and a colour for each side, on corners rounded as CSS has them', () => {
  const { world, picture } = street();
  const panel = styled(new UI({ width: 100, height: 40 }), {
    borderWidth: [1, 2, 3, 4], borderColor: ['#f00', '#0f0', '#00f', '#fff'], borderRadius: [30, 30, 30, [50]],
  });
  new Root(world).add(panel);
  picture();
  const [border] = panel.quads;
  assert.equal(border.kind, QUAD.border);
  assert.deepEqual(border.params, [1, 2, 3, 4]);
  assert.deepEqual([border.color, ...border.more], [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 1, 1], WHITE]);
  // 50% of the shorter side is 20; along the right side 30 and 30 would overlap on 40, so all are made 2/3 as large.
  close(border.shape, [20, 20, 20, 40 / 3]);
  styled(panel, { borderColor: '#0000' });
  picture();
  assert.equal(panel.quads.length, 0, 'a border nobody can see is not drawn');
});

test('a gradient has four stops, the last said again, and its way across the box', () => {
  const { world, picture } = street();
  const panel = styled(new UI({ width: 100, height: 50 }), { background: { g: 'linear', angle: 180, stops: [[1, 0, 0, 1, 0.2], [0, 0, 1, 0.5, 0.1]] } });
  new Root(world).add(panel);
  picture();
  const [gradient] = panel.quads;
  assert.equal(gradient.kind, QUAD.linear);
  assert.deepEqual(gradient.params, [0.2, 0.2, 0.2, 0.2], 'no stop comes before the one before it');
  assert.deepEqual(gradient.more, [[0, 0, 1, 0.5], [0, 0, 1, 0.5], [0, 0, 1, 0.5]]);
  // 180 degrees is down the box, which is 50 high.
  close(gradient.vector, [0, 1 / 50]);
  styled(panel, { background: { g: 'radial', angle: 0, stops: [[1, 1, 1, 1, 0], [0, 0, 0, 1, 1]] } });
  picture();
  assert.equal(panel.quads[0].kind, QUAD.radial);
  close(panel.quads[0].vector, [1 / (50 * Math.SQRT2), 1 / (25 * Math.SQRT2)]);
});

test('boxes are painted by their zIndex, an absolute one over the rest, and otherwise as they come', () => {
  const { world, picture } = street();
  const box = (color, style = {}) => styled(new UIView({ width: 10, height: 10 }), { backgroundColor: color, ...style });
  const panel = new UI();
  panel.add(box('#100', { zIndex: 2 })).add(box('#200')).add(box('#300', { position: 'absolute' })).add(box('#400', { zIndex: -1 })).add(box('#500'));
  new Root(world).add(panel);
  picture();
  assert.deepEqual(panel.quads.map(({ color }) => Math.round(color[0] * 255 / 17)), [4, 2, 5, 3, 1]);
});

test('opacity is laid on everything in a box, and a panel\'s own on all of it as it is written', () => {
  const { world, picture, drawn } = street();
  const inner = styled(new UIView({ width: 10, height: 10 }), { backgroundColor: 'rgba(0, 0, 0, 0.5)', opacity: 0.5 });
  const panel = styled(new UI({ padding: 5 }), { backgroundColor: '#fff', opacity: 0.8, borderWidth: 1, borderColor: '#000' });
  new Root(world).add(panel.add(inner));
  picture();
  close(panel.quads.map(({ color }) => color[3]), [0.8, 0.8, 0.2]);
  close(panel.quads[1].more.map((color) => color[3]), [0.8, 0.8, 0.8]);
  panel.opacity = 0.5;
  world.panels.changed();
  picture();
  const alpha = (name, i) => drawn().geometry.getAttribute(name).getW(i);
  close([alpha('panelColor', 0), alpha('panelColor', 1), alpha('panelColor', 2), alpha('panelMore', 1)], [0.4, 0.4, 0.1, 0.4]);
  styled(panel, { opacity: 0 });
  picture();
  assert.equal(panel.quads.length, 0, 'nothing is painted of what is not seen');
});

test('a transform moves and scales a box about its middle, and what is in it with it', () => {
  const { world, picture } = street();
  const inner = styled(new UIView({ width: 20, height: 10 }), { backgroundColor: '#fff', borderRadius: 4, boxShadow: [[2, 0, 4, 0, 0, 0, 0, 1, 0]] });
  const middle = styled(new UIView({ padding: 10 }), { backgroundColor: '#000', transform: [5, [50], 2, 0.5] });
  const panel = new UI({ padding: 0 });
  new Root(world).add(panel.add(middle.add(inner)));
  picture();
  // The middle box is 40 by 30, about (20, 15): twice as wide, half as high, moved 5 across and half its height down.
  const [own, shadow, fill] = panel.quads;
  assert.deepEqual([own.x, own.y, own.width, own.height], [-15, 22.5, 80, 15]);
  assert.deepEqual([fill.x, fill.y, fill.width, fill.height], [5, 27.5, 40, 5]);
  assert.deepEqual(fill.shape, [2, 2, 2, 2], 'corners are scaled by the lesser scale');
  assert.deepEqual(shadow.more[0], [1, 0, 0, 1]);
});

test('a box that clips has what is in it drawn within its border, and nothing wholly outside is drawn at all', () => {
  const { world, picture } = street();
  const kids = [0, 1, 2].map(() => styled(new UIView({ width: 30, height: 30 }), { backgroundColor: '#fff' }));
  const box = styled(new UIView({ width: 50, height: 40, padding: 0 }), { overflow: 'hidden', borderWidth: 2, borderColor: '#000', borderRadius: 6 });
  const panel = new UI({ padding: 10 });
  for (const kid of kids) box.add(kid);
  new Root(world).add(panel.add(box));
  picture();
  assert.deepEqual(kinds(panel), ['border', 'fill', 'fill'], 'the third is below the box');
  assert.deepEqual(panel.quads[1].clip, { left: 12, top: 12, right: 58, bottom: 48, radius: 4 });
  assert.equal(panel.quads[0].clip, null, 'the box itself is not clipped by itself');
});

test('a box that scrolls moves what is in it and shows a thumb where it is', () => {
  const { world, picture } = street();
  const kids = [0, 1, 2, 3].map(() => styled(new UIView({ width: 30, height: 25 }), { backgroundColor: '#fff' }));
  const box = styled(new UIView({ width: 40, height: 50 }), { overflow: 'scroll' });
  for (const kid of kids) box.add(kid);
  const panel = new UI();
  new Root(world).add(panel.add(box));
  picture();
  assert.equal(kinds(panel).length, 3, 'two boxes and the thumb, at the top');
  box.scrollTop = 30;
  picture();
  assert.equal(box.scrollTop, 30);
  box.scrollTop = 25;
  picture();
  const fills = panel.quads.filter(({ kind }) => kind === QUAD.fill);
  // The first has gone up out of the box and the last is still below it; the thumb is half the box high, halfway down what it can go.
  assert.deepEqual(fills.slice(0, -1).map(({ y, clip }) => [y, clip.top, clip.bottom]), [[0, 0, 50], [25, 0, 50]]);
  assert.deepEqual(kids.map((kid) => kid.box.top), [0, 25, 50, 75], 'the layout does not scroll');
  const thumb = fills.at(-1);
  assert.deepEqual([thumb.x, thumb.y, thumb.width, thumb.height], [34, 12.5, 4, 25]);
  assert.deepEqual(thumb.clip, { left: 0, top: 0, right: 40, bottom: 50, radius: 0 });
});

test('text is painted with its shadows, then its outline, then its letters, each grown and blurred no farther than the atlas knows', () => {
  const { world, picture } = street();
  const text = styled(new UIText({ value: 'ab', fontSize: 48 }), {
    textShadow: [[1, 2, 3, 0, 0, 0, 1], [0, 0, 40, 1, 0, 0, 1]], textStroke: [4, 0, 0, 0, 1], color: '#0f0',
  });
  const panel = new UI();
  new Root(world).add(panel.add(text));
  picture();
  assert.equal(panel.quads.length, 8);
  assert.ok(panel.quads.every(({ kind }) => kind === QUAD.letter));
  const [far, near, outline, fill] = [0, 2, 4, 6].map((i) => panel.quads[i]);
  assert.deepEqual([far.color, near.color, outline.color, fill.color], [[1, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [0, 1, 0, 1]]);
  assert.deepEqual([near.x - fill.x, near.y - fill.y, near.params[0], near.params[1]], [1, 2, 0, 3]);
  // At 48 pixels a pixel of the panel is one of the atlas, which knows 8 of them from an outline.
  assert.deepEqual([outline.params[0], outline.params[2], outline.params[3]], [2, 1, 8]);
  assert.ok(far.params[1] <= 8 * 0.95, 'a blur wider than the atlas knows is cut');
});

test('a program\'s panel writes with the programs\' letters and draws nothing past its own box', () => {
  const { world, picture } = street();
  const text = new UIText({ value: 'abc' });
  const wide = styled(new UIView({ width: 300, height: 10, margin: [0, 0, 0, 80] }), { backgroundColor: '#fff' });
  const panel = new UI({ width: 100, height: 40 });
  panel.program = true;
  new Root(world).add(panel.add(text).add(wide));
  picture();
  assert.equal(panel.atlas, world.panels.programAtlas);
  assert.ok(panel.quads.filter(({ kind }) => kind !== QUAD.fill).every(({ kind }) => kind === QUAD.programLetter));
  assert.ok(panel.quads.every(({ clip }) => clip && clip.right === 100 && clip.bottom === 40));
});

test('every rectangle is written with its clip from its own top left, and the radius of the clip with a gradient\'s way', () => {
  const { world, picture, drawn } = street();
  const kid = styled(new UIView({ width: 30, height: 30 }), { backgroundColor: '#fff' });
  const box = styled(new UIView({ width: 20, height: 20 }), { overflow: 'hidden', borderRadius: 5 });
  const panel = new UI({ padding: 4 });
  new Root(world).add(panel.add(box.add(kid)));
  picture();
  const attribute = (name) => {
    const of = drawn().geometry.getAttribute(name);
    return [of.getX(0), of.getY(0), of.getZ(0), of.getW(0)];
  };
  assert.deepEqual(attribute('panelClip'), [0, 0, 20, 20]);
  assert.deepEqual(attribute('panelExtra').slice(0, 1), [5]);
  const [{ width, height }] = panel.quads;
  assert.deepEqual([attribute('panelCorner')[3], attribute('panelRight')[3], attribute('panelDown')[3]], [QUAD.fill, width, height]);
});

test('inside a block panels come before what else is seen through and leave their depth, on the street after it', () => {
  const { world, inside, picture, drawn, within } = street();
  const panel = styled(new UI({ width: 100, height: 40 }), { backgroundColor: '#fff' });
  const root = new Root(world).add(panel);
  picture();
  assert.equal(drawn().renderOrder, 2, 'names over the veils of people on the street');
  assert.equal(drawn().children.length, 0, 'and no depth');
  root.picture = 'inside';
  picture(inside);
  const [depth] = within().children;
  assert.ok(within().visible);
  assert.deepEqual([within().renderOrder, depth.renderOrder], [-2, -1], 'the colours, then the depth, then people and what else is seen through');
  assert.equal(depth.geometry, within().geometry, 'the same rectangles');
  assert.deepEqual([depth.material.colorWrite, depth.material.depthWrite, within().material.depthWrite], [false, true, false]);
});

test('a panel on the screen stands by its anchor, offset and pivot in CSS pixels, only over an inside, drawn into a picture of its own for the inside to lay over its own', () => {
  const { world, inside, picture, drawn, within } = street();
  const panel = styled(new UI({ width: 100, height: 40 }), { backgroundColor: '#fff', space: 'screen', anchor: [1, 0], offset: [-16, 16], pivot: [1, 0] });
  const root = new Root(world).add(panel);
  picture();
  assert.equal(world.panels.onScreen.length, 0, 'never on the street');
  assert.equal(drawn().visible, false);
  root.picture = 'inside';
  picture(inside);
  assert.deepEqual([world.panels.onScreen, within().visible], [[panel], false], 'not in the inside\'s own picture');
  const told = [];
  const renderer = {
    autoClear: false, target: 'kept', clear: [0x123456, 1],
    getSize: (size) => size.set(800, 600), getPixelRatio: () => 2,
    getRenderTarget() { return this.target; }, setRenderTarget(target) { this.target = target; },
    getClearColor(color) { return color.setHex(this.clear[0]); }, getClearAlpha() { return this.clear[1]; },
    setClearColor(color, alpha) { this.clear = [typeof color === 'number' ? color : color.getHex(), alpha]; },
    render(scene, camera) { told.push([this.autoClear, this.target.width, this.target.height, this.clear[1], scene.children[0].geometry.instanceCount, camera.right, camera.bottom]); },
  };
  const map = world.panels.drawScreen(renderer);
  assert.deepEqual(panel.screenRect, { left: 684, top: 16, width: 100, height: 40 });
  close(panel.corner.toArray(), [684, -16, 0]);
  // Cleared to nothing, in a target of the canvas's size in device pixels.
  assert.deepEqual(told, [[true, 1600, 1200, 0, 1, 800, -600]]);
  assert.ok(map && map.isTexture, 'the picture the inside lays over its own');
  assert.deepEqual([renderer.autoClear, renderer.target, renderer.clear], [false, 'kept', [0x123456, 1]], 'the renderer is left as it was');
  picture();
  told.length = 0;
  assert.equal(world.panels.drawScreen(renderer), null);
  assert.deepEqual(told, [], 'nothing is drawn on the street');
});
