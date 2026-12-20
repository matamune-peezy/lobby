// The pointer on panels (../extras/panels/panelHit.ts, which ../systems/ClientPointer.ts points with): where a ray or a
// point of the screen meets a panel, the box under it through scrolling, clipping and boxes the pointer goes through,
// scrolling by the wheel, and the order enter, leave, down and up are called in. Boxes are given their places by hand,
// as a layout would, so nothing here is drawn or laid out.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
globalThis.document = { createElement: () => ({ getContext: () => ({}) }) };
const { UI } = await import('../nodes/UI.ts');
const { UIView } = await import('../nodes/UIView.ts');
const { rayPanel, screenRect, screenPanel, findNodeAt, scrollAt, scrollerOf, interactive, PointerPath } = await import('../extras/panels/panelHit.ts');

/** A box at a place in its panel's pixels, with these style props and these other fields (scrolling, as a layout would say it). */
function box(kind, [left, top, width, height], style = {}, fields = {}) {
  const view = new kind();
  Object.assign(view.box, { left, top, width, height });
  Object.assign(view.style, style);
  for (const [name, value] of Object.entries(fields)) Object.defineProperty(view, name, { value, writable: true, configurable: true });
  return view;
}
const panel = (size, style, fields) => box(UI, [0, 0, ...size], style, fields);
const view = (place, style, fields) => box(UIView, place, style, fields);

/** Has every box record what it is called with, by its name. */
function listen(said, named) {
  for (const [name, node] of Object.entries(named)) {
    for (const [handler, type] of [['onPointerEnter', 'enter'], ['onPointerLeave', 'leave'], ['onPointerDown', 'down'], ['onPointerUp', 'up']]) {
      node[handler] = (event) => said.push(`${type} ${name}`);
    }
  }
}

test('a ray meets a panel in the world in its pixels, from either side, and misses past its edges', () => {
  const ui = panel([100, 50]);
  ui.corner.set(0, 2, 0);
  ui.right.set(0.01, 0, 0);
  ui.down.set(0, -0.01, 0);
  const hit = rayPanel(ui, new THREE.Vector3(0.5, 1.75, 5), new THREE.Vector3(0, 0, -1));
  assert.ok(Math.abs(hit.x - 50) < 1e-9 && Math.abs(hit.y - 25) < 1e-9 && Math.abs(hit.distance - 5) < 1e-9);
  const behind = rayPanel(ui, new THREE.Vector3(0.1, 1.9, -3), new THREE.Vector3(0, 0, 1));
  assert.ok(Math.abs(behind.x - 10) < 1e-9 && Math.abs(behind.y - 10) < 1e-9 && Math.abs(behind.distance - 3) < 1e-9);
  assert.equal(rayPanel(ui, new THREE.Vector3(1.5, 1.75, 5), new THREE.Vector3(0, 0, -1)), null, 'past its right edge');
  assert.equal(rayPanel(ui, new THREE.Vector3(0.5, 1.75, 5), new THREE.Vector3(0, 0, 1)), null, 'behind the eye');
  assert.equal(rayPanel(ui, new THREE.Vector3(0.5, 1.75, 5), new THREE.Vector3(1, 0, 0)), null, 'along its plane');
});

test('a panel on the screen stands by its anchor, offset and pivot, and a CSS pixel is one of its own', () => {
  const ui = panel([200, 100], { space: 'screen', anchor: [1, 0], offset: [-16, 16], pivot: [1, 0] });
  const rect = screenRect(ui, 1000, 800);
  assert.deepEqual(rect, { left: 784, top: 16, width: 200, height: 100 });
  assert.deepEqual(screenPanel(ui, rect, 884, 66), { x: 100, y: 50, distance: 0 });
  assert.equal(screenPanel(ui, rect, 700, 66), null);
  assert.equal(screenPanel(ui, rect, 884, 117), null);
  const middle = screenRect(panel([200, 100], { anchor: [0.5, 0.5], offset: [0, 0], pivot: [0.5, 0.5] }), 1000, 800);
  assert.deepEqual(middle, { left: 400, top: 350, width: 200, height: 100 });
});

test('the box under a point is the innermost there, through what a box has scrolled and never past a box that clips', () => {
  const ui = panel([200, 200]);
  const list = view([0, 0, 200, 100], { overflow: 'scroll' }, { scrollTop: 60, scrollHeight: 240 });
  const [one, two, three] = [view([0, 0, 200, 80]), view([0, 80, 200, 80]), view([0, 160, 200, 80])];
  const below = view([0, 100, 200, 100]);
  ui.add(list.add(one).add(two).add(three)).add(below);
  assert.equal(findNodeAt(ui, 10, 10), one, 'scrolled by 60, the first row still shows at the top');
  assert.equal(findNodeAt(ui, 10, 30), two, 'and the second from 20 down');
  assert.equal(findNodeAt(ui, 10, 150), below, 'the third row is scrolled into the list, which clips it, and not here');
  list.scrollTop = 0;
  assert.equal(findNodeAt(ui, 10, 90), two);
  assert.equal(findNodeAt(ui, 10, 300), null, 'off the panel');
  assert.equal(scrollerOf(two), list);
  assert.equal(scrollerOf(below), null);
});

test('the pointer goes through a box that is not shown or whose pointerEvents is none, and everything in it', () => {
  const ui = panel([200, 200]);
  const cover = view([0, 0, 200, 200], { position: 'absolute' });
  const inner = view([10, 10, 50, 50]);
  const under = view([0, 0, 100, 100]);
  ui.add(under).add(cover.add(inner));
  assert.equal(findNodeAt(ui, 20, 20), inner);
  cover.style.pointerEvents = 'none';
  assert.equal(findNodeAt(ui, 20, 20), under);
  cover.style.pointerEvents = 'auto';
  cover.style.display = 'none';
  assert.equal(findNodeAt(ui, 20, 20), under);
  assert.equal(findNodeAt(ui, 150, 150), ui, 'where no box is, the panel itself');
  ui.style.pointerEvents = 'none';
  assert.equal(findNodeAt(ui, 20, 20), null);
});

test('of boxes over each other the topmost is under the pointer: by zIndex, an absolute box over the rest, then the later', () => {
  const ui = panel([100, 100]);
  const [first, second] = [view([0, 0, 100, 100]), view([0, 0, 100, 100])];
  ui.add(first).add(second);
  assert.equal(findNodeAt(ui, 50, 50), second);
  first.style.position = 'absolute';
  assert.equal(findNodeAt(ui, 50, 50), first);
  second.style.zIndex = 2;
  assert.equal(findNodeAt(ui, 50, 50), second);
  // A box that overflows a box that does not clip is still under the pointer where it is drawn.
  const small = view([0, 0, 10, 10]);
  const wide = view([0, 0, 60, 10]);
  second.style.zIndex = 0;
  second.add(small.add(wide));
  first.style.position = 'relative';
  assert.equal(findNodeAt(ui, 40, 5), wide);
});

test('a box is pointed at where its transform draws it', () => {
  const ui = panel([200, 200]);
  const moved = view([0, 0, 50, 50], { transform: [100, [100], 1, 1] });
  ui.add(moved);
  assert.equal(findNodeAt(ui, 25, 25), ui);
  assert.equal(findNodeAt(ui, 125, 75), moved);
  moved.style.transform = [0, 0, 2, 2];
  assert.equal(findNodeAt(ui, 60, 60), moved, 'scaled twice about its middle, it reaches to 75');
});

test('the wheel scrolls the innermost box under the pointer that can still go that way, and is a box\'s even at its end', () => {
  const ui = panel([200, 200]);
  const outer = view([0, 0, 200, 200], { overflow: 'scroll' }, { scrollTop: 0, scrollHeight: 400 });
  const inner = view([0, 0, 200, 100], { overflow: 'scroll' }, { scrollTop: 0, scrollHeight: 150 });
  const plain = view([0, 100, 200, 100]);
  ui.add(outer.add(inner).add(plain));
  assert.equal(scrollAt(ui, 10, 10, 0, 30), true);
  assert.deepEqual([inner.scrollTop, outer.scrollTop], [30, 0]);
  assert.equal(scrollAt(ui, 10, 10, 0, 100), true);
  assert.deepEqual([inner.scrollTop, outer.scrollTop], [50, 0], 'held within what it has');
  assert.equal(scrollAt(ui, 10, 10, 0, 100), true);
  assert.deepEqual([inner.scrollTop, outer.scrollTop], [50, 100], 'at its end, the one it is in goes');
  outer.scrollTop = 200;
  assert.equal(scrollAt(ui, 10, 10, 0, 100), true, 'nothing moves, and the wheel is still the boxes\'');
  assert.deepEqual([inner.scrollTop, outer.scrollTop], [50, 200]);
  // As much as layout found it holds: how far what is in it reaches, with its padding.
  const measured = view([0, 0, 100, 100], { overflow: 'scroll', padding: 10 }, { scrollTop: 0, scrollHeight: 270 });
  const tall = panel([100, 100]);
  tall.add(measured.add(view([10, 10, 80, 250])));
  assert.equal(scrollAt(tall, 50, 50, 0, 500), true);
  assert.equal(measured.scrollTop, 170);
  const still = panel([100, 100]);
  still.add(view([0, 0, 100, 100]));
  assert.equal(scrollAt(still, 10, 10, 0, 100), false, 'over a panel that does not scroll, the wheel goes on to the camera');
});

test('only a panel with something for the pointer is pointed at', () => {
  const ui = panel([100, 100]);
  const inner = view([0, 0, 50, 50]);
  ui.add(inner);
  assert.equal(interactive(ui), false);
  inner.style.hover = { opacity: 0.5 };
  assert.equal(interactive(ui), true);
  inner.style.hover = null;
  inner.onPointerDown = () => {};
  assert.equal(interactive(ui), true);
  inner.style.pointerEvents = 'none';
  assert.equal(interactive(ui), false);
});

test('leave goes from the innermost out, then enter from the outermost in, and hovered follows', () => {
  const ui = panel([100, 100]);
  const [a, b, c] = [view([0, 0, 50, 50]), view([0, 0, 20, 20]), view([50, 50, 50, 50])];
  ui.add(a.add(b)).add(c);
  const said = [];
  listen(said, { ui, a, b, c });
  const path = new PointerPath();
  path.set(b);
  assert.deepEqual(said.splice(0), ['enter ui', 'enter a', 'enter b']);
  assert.deepEqual([ui.hovered, a.hovered, b.hovered], [true, true, true]);
  path.set(b);
  assert.deepEqual(said, [], 'nothing is said while it stays');
  path.set(c);
  assert.deepEqual(said.splice(0), ['leave b', 'leave a', 'enter c']);
  assert.deepEqual([ui.hovered, a.hovered, b.hovered, c.hovered], [true, false, false, true]);
  // Enter and leave go to each box alone: stopping one stops nothing.
  a.onPointerEnter = (event) => { said.push('enter a'); event.stopPropagation(); };
  path.set(b);
  assert.deepEqual(said.splice(0), ['leave c', 'enter a', 'enter b']);
  path.set(null);
  assert.deepEqual(said.splice(0), ['leave b', 'leave a', 'leave ui']);
  assert.equal(ui.hovered, false);
});

test('down goes from the innermost out until a handler stops it, and up after it through the same boxes, wherever the pointer is', () => {
  const ui = panel([100, 100]);
  const [a, b, c] = [view([0, 0, 50, 50]), view([0, 0, 20, 20]), view([50, 50, 50, 50])];
  ui.add(a.add(b)).add(c);
  const said = [];
  listen(said, { ui, a, b, c });
  const path = new PointerPath();
  path.set(b);
  said.length = 0;
  assert.equal(path.press(), true);
  assert.deepEqual(said.splice(0), ['down b', 'down a', 'down ui']);
  assert.deepEqual([ui.pressed, a.pressed, b.pressed, c.pressed], [true, true, true, false]);
  path.set(c);
  said.length = 0;
  path.release();
  assert.deepEqual(said.splice(0), ['up b', 'up a', 'up ui']);
  assert.deepEqual([ui.pressed, a.pressed, b.pressed], [false, false, false]);
  path.release();
  assert.deepEqual(said, [], 'a press is lifted once');

  a.onPointerDown = (event) => { said.push('down a'); event.stopPropagation(); };
  b.onPointerUp = (event) => { said.push('up b'); event.stopPropagation(); };
  path.set(b);
  said.length = 0;
  path.press();
  path.release();
  assert.deepEqual(said, ['down b', 'down a', 'up b']);
});

test('a press that nothing takes is no press, unless it is to show all the same; a disabled box takes none', () => {
  const ui = panel([100, 100]);
  const [a, b] = [view([0, 0, 50, 50]), view([0, 0, 20, 20])];
  ui.add(a.add(b));
  const path = new PointerPath();
  path.set(b);
  assert.equal(path.takes, false);
  assert.equal(path.press(), false);
  assert.equal(b.pressed, false, 'nothing shows it pressed');
  assert.equal(path.pressing, false);
  assert.equal(path.press(true), false, 'the cursor presses where nothing takes it');
  assert.equal(b.pressed, true);
  path.release();
  const said = [];
  b.onPointerDown = () => said.push('down b');
  b.style.disabled = true;
  assert.equal(path.press(), false);
  assert.deepEqual(said, []);
  a.onPointerDown = () => said.push('down a');
  assert.equal(path.press(), true);
  assert.deepEqual(said, ['down a']);
  assert.deepEqual([a.pressed, b.pressed], [true, false]);
  path.clear();
  assert.deepEqual([a.pressed, a.hovered, b.hovered], [false, false, false]);
});

test('a handler that throws is told and stops nothing else', () => {
  const ui = panel([100, 100]);
  const a = view([0, 0, 50, 50]);
  ui.add(a);
  const said = [];
  a.onPointerDown = () => { throw new Error('a mistake of its own'); };
  ui.onPointerDown = () => said.push('down ui');
  const told = console.error;
  console.error = () => said.push('told');
  try {
    const path = new PointerPath();
    path.set(a);
    path.press();
  } finally {
    console.error = told;
  }
  assert.deepEqual(said, ['told', 'down ui']);
});

test('rebuilding the contents of a program panel keeps the panel the cursor is using', async (t) => {
  const { PanelBook } = await import('../extras/program/PanelBook.ts');
  const { ProgramPanels } = await import('../extras/program/ProgramPanels.ts');
  const before = globalThis.window;
  globalThis.window = { innerWidth: 800, innerHeight: 600 };
  t.after(() => { if (before) globalThis.window = before; else delete globalThis.window; });
  const book = new PanelBook();
  const mounted = new Set();
  const world = {
    panels: { add: ui => mounted.add(ui), remove: ui => mounted.delete(ui), changed() {} },
    stage: { dirtyNodes: new Set() },
  };
  const at = { visible: true, matrix: new THREE.Matrix4() };
  const mirror = new ProgramPanels(world, { panels: book, panelAt: () => at, ui() {} }, { x: 0, z: 0 });
  function draw(child, props, events) {
    book.apply({ k: 'panel', id: 1, nodes: [
      { n: 'ui', h: 1, p: 0, e: events, v: props },
      { n: 'uiview', h: child, p: 1, e: 0, v: {} },
    ] });
    mirror.update();
    assert.equal(mounted.size, 1);
    return [...mounted][0];
  }
  const focus = draw(2, { width: 100, opacity: 0.5 }, 15);
  const oldButton = focus.children[0];
  assert.ok(focus.onPointerDown);
  const next = draw(3, { width: 200 }, 0);
  assert.ok(focus === next);
  assert.equal(oldButton.mounted, false);
  assert.equal(next.children.length, 1);
  assert.ok(next.children[0].mounted);
  assert.equal(next.style.width, 200);
  assert.equal(next.style.opacity, 1);
  assert.equal(next.onPointerDown, null);
  at.visible = false;
  mirror.update();
  assert.equal(focus.mounted, false);
  at.visible = true;
  mirror.update();
  assert.ok(focus.mounted);
  book.apply({ k: 'drop', what: 'panel', ids: [1] });
  const replacement = draw(2, { width: 100 }, 0);
  assert.equal(focus.mounted, false, 'a new panel can reuse the id before the next draw');
  book.apply({ k: 'drop', what: 'panel', ids: [1] });
  mirror.update();
  assert.equal(replacement.mounted, false);
  mirror.destroy();
});

test('a captured press uses the current cursor position even when the mouse just crossed a gap between panels', async (t) => {
  const { ClientPointer } = await import('../systems/ClientPointer.ts');
  const before = globalThis.window;
  const element = { style: {}, addEventListener() {} };
  globalThis.window = { innerWidth: 800, innerHeight: 600, addEventListener() {} };
  t.after(() => { if (before) globalThis.window = before; else delete globalThis.window; });
  t.mock.property(globalThis, 'document', {
    pointerLockElement: element, body: { append() {} }, addEventListener() {},
    createElement: () => ({ style: {}, dataset: {}, append() {}, replaceChildren() {} }),
  });
  const inWorld = { mounted: true, ctx: { root: { picture: 'street' } } };
  const middle = panel([100, 60], { space: 'screen', anchor: [0.5, 0.5] }, inWorld);
  const right = panel([100, 60], { space: 'screen', anchor: [0.75, 0.5] }, inWorld);
  for (const ui of [middle, right]) Object.assign(ui.screenRect, screenRect(ui, 800, 600));
  const said = [];
  middle.onPointerDown = () => said.push('middle');
  right.onPointerDown = () => said.push('right');
  let controls;
  const pointer = new ClientPointer({
    controls: { bind(binding) { controls = binding; } }, stage: { on() {} },
    graphics: { renderer: { domElement: element } }, interiors: { steering: true },
    panels: { all: [middle, right] },
  });
  pointer.start();
  pointer.update();
  assert.equal(pointer.hint, 'Use panel');
  const click = () => { controls.onKeyDown('Mouse0', false); controls.onKeyUp('Mouse0'); };
  click();
  controls.onPointerMove(100, 0);
  pointer.update();
  assert.equal(pointer.hint, null);
  controls.onPointerMove(100, 0);
  click();
  assert.deepEqual(said, ['right']);
  assert.deepEqual(pointer.cursor, { x: 600, y: 300 });
  controls.onPointerMove(-100, 0);
  click();
  assert.equal(pointer.cursor, null);
});
