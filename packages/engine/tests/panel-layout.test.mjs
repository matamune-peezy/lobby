// Where the boxes of a panel go (../extras/panels/panelLayout.ts), against what a browser gives for the same boxes with
// `box-sizing: border-box` and `flex-shrink: 0` on every one: each number here was worked out from CSS's flexbox and
// then checked in Chromium. And the boxes of the page (../nodes/UIView.ts): their states, their scrolling, and the
// two props whose names a node has already.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { layout } = await import('../extras/panels/panelLayout.ts');
const { BOX_DEFAULTS } = await import('../extras/panels/panelStyle.ts');
const { UIView } = await import('../nodes/UIView.ts');

/** A box as the layout takes it, with the defaults of a page's panel where `style` says nothing. */
function box(style = {}, ...boxes) {
  return {
    look: { ...BOX_DEFAULTS, ...style }, boxes, box: {}, contentBox: {}, scroll: null,
    scrolled(...sizes) { this.scroll = sizes; },
  };
}
const at = ({ box: { left, top, width, height } }) => [left, top, width, height];
const close = (actual, expected) => actual.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 1e-3, `${actual} is not ${expected}`));

test('a box is as large as what is in it, its padding and its border, and what is in it stretches across', () => {
  const [a, b] = [box({ width: 30, height: 20 }), box({ height: 10, margin: [0, 0, 0, 5] })];
  const root = box({ padding: 10, borderWidth: 2, gap: 4 }, a, b);
  layout(root);
  assert.deepEqual([at(root), at(a), at(b)], [[0, 0, 54, 58], [12, 12, 30, 20], [17, 36, 25, 10]]);
  assert.deepEqual(root.contentBox, { left: 12, top: 12, width: 30, height: 34 });
});

test('shares are of what holds the box, and a share of a height not known is no height', () => {
  const [a, b] = [box({ width: [25], height: [50], padding: [5] }), box({ width: [50], margin: [0, 0, 0, [10]] })];
  layout(box({ width: 200, height: 100, flexDirection: 'row' }, a, b));
  assert.deepEqual([at(a), at(b)], [[0, 0, 50, 50], [70, 0, 100, 100]]);
  assert.deepEqual(a.contentBox, { left: 10, top: 10, width: 30, height: 30 }, 'a padding is a share of the width, top and bottom too');
  // A least height does not make a height known, and a box whose height is set as a share is not stretched.
  const c = box({ height: [50], width: 10 });
  const row = box({ width: 100, flexDirection: 'row', minHeight: 40 }, c);
  layout(row);
  assert.deepEqual([at(row), at(c)], [[0, 0, 100, 40], [0, 0, 10, 0]]);
});

test('a box keeps within its least and most size, and the least wins', () => {
  const [a, b, c] = [box({ height: 10, maxWidth: 40 }), box({ height: 10, minWidth: 150 }), box({ width: 50, minWidth: 60, maxWidth: 20, height: 5 })];
  layout(box({ width: 100 }, a, b, c));
  assert.deepEqual([a.box.width, b.box.width, c.box.width], [40, 150, 60]);
  const tall = box({ height: 50, width: 5 });
  const root = box({ maxHeight: 30 }, tall);
  layout(root);
  assert.deepEqual([root.box.height, tall.box.height], [30, 50], 'what does not fit overflows, as nothing shrinks unless told');
});

test('an aspect ratio gives one size from the other', () => {
  const [a, b] = [box({ aspectRatio: 2 }), box({ height: 30, aspectRatio: 2, alignSelf: 'flex-start' })];
  const root = box({ width: 120 }, a, b);
  layout(root);
  assert.deepEqual([at(root), at(a), at(b)], [[0, 0, 120, 90], [0, 0, 120, 60], [0, 60, 60, 30]]);
});

test('margins may be less than nothing, and gaps are both ways or each its own', () => {
  const [a, b] = [box({ width: 50, height: 10, margin: [0, -10, 0, 0] }), box({ width: 30, height: 10 })];
  const row = box({ flexDirection: 'row' }, a, b);
  layout(row);
  assert.deepEqual([row.box.width, b.box.left], [70, 40]);
  const items = [1, 2, 3].map(() => box({ width: 40, height: 10 }));
  const wrapped = box({ width: 100, flexDirection: 'row', flexWrap: 'wrap', gap: 10, rowGap: 4 }, ...items);
  layout(wrapped);
  assert.deepEqual(items.map(at), [[0, 0, 40, 10], [50, 0, 40, 10], [0, 14, 40, 10]]);
  assert.equal(wrapped.box.height, 24);
  const column = box({ gap: 6, columnGap: 100 }, box({ height: 10 }), box({ height: 10 }));
  layout(column);
  assert.equal(column.box.height, 26, 'a column\'s items are a row gap apart');
});

test('reversed directions lay out from the far end', () => {
  const [a, b] = [box({ width: 20, height: 10 }), box({ width: 30, height: 10 })];
  const row = box({ width: 100, flexDirection: 'row-reverse' }, a, b);
  layout(row);
  assert.deepEqual([a.box.left, b.box.left], [80, 50]);
  row.look.justifyContent = 'flex-end';
  layout(row);
  assert.deepEqual([a.box.left, b.box.left], [30, 0], 'the end of a reversed row is its left');
  const [c, d] = [box({ height: 20 }), box({ height: 30 })];
  layout(box({ height: 100, width: 10, flexDirection: 'column-reverse' }, c, d));
  assert.deepEqual([c.box.top, d.box.top], [80, 50]);
});

test('lines wrap, in reverse too, and are shared out across as align-content says', () => {
  const lines = (style, ...sizes) => {
    const items = sizes.map((height) => box({ width: 60, height }));
    layout(box({ width: 100, height: 100, flexDirection: 'row', flexWrap: 'wrap', ...style }, ...items));
    return items.map((item) => item.box.top);
  };
  assert.deepEqual(lines({ flexWrap: 'wrap-reverse' }, 20, 30), [80, 50]);
  assert.deepEqual(lines({ flexWrap: 'wrap-reverse', alignContent: 'space-between' }, 20, 30), [80, 0]);
  assert.deepEqual(lines({ alignContent: 'center' }, 20, 30), [25, 45]);
  assert.deepEqual(lines({ alignContent: 'flex-end' }, 20, 30), [50, 70]);
  assert.deepEqual(lines({ alignContent: 'space-around' }, 20, 30), [12.5, 57.5]);
  close(lines({ alignContent: 'space-evenly' }, 20, 30), [50 / 3, 20 + 100 / 3]);
  // Stretched lines share what is left, and a box with no height of its own takes its line's.
  const [a, b] = [box({ width: 60 }), box({ width: 60, height: 30 })];
  layout(box({ width: 100, height: 100, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'stretch' }, a, b));
  assert.deepEqual([at(a), at(b)], [[0, 0, 60, 35], [0, 35, 60, 30]]);
});

test('boxes grow into what is left and shrink only when told, by their sizes within their padding', () => {
  const [a, b] = [box({ flexBasis: 20, flexGrow: 1 }), box({ width: 10, flexGrow: 3 })];
  layout(box({ width: 100, flexDirection: 'row' }, a, b));
  assert.deepEqual([a.box.width, b.box.width], [37.5, 62.5]);
  const [c, d] = [box({ width: 80, flexShrink: 1 }), box({ width: 60, flexShrink: 1, padding: [0, 10, 0, 10] })];
  layout(box({ width: 100, flexDirection: 'row' }, c, d));
  close([c.box.width, d.box.width], [160 / 3, 140 / 3]);
  const [e, f] = [box({ width: 80 }), box({ width: 60 })];
  layout(box({ width: 100, flexDirection: 'row' }, e, f));
  assert.deepEqual([e.box.width, f.box.left], [80, 80], 'nothing shrinks by default');
  const [g, h] = [box({ flexGrow: 1, maxWidth: 30 }), box({ flexGrow: 1 })];
  layout(box({ width: 100, flexDirection: 'row' }, g, h));
  assert.deepEqual([g.box.width, h.box.width], [30, 70]);
  // A box shrinks no further than what is in it.
  const [i, j] = [box({ width: 80, flexShrink: 1 }, box({ width: 70 })), box({ width: 60 })];
  layout(box({ width: 100, flexDirection: 'row' }, i, j));
  assert.deepEqual([i.box.width, j.box.left], [70, 70]);
});

test('free room is shared along a line as justify-content says, and overflows safely', () => {
  const lefts = (justifyContent, width, count) => {
    const items = Array.from({ length: count }, () => box({ width, height: 5 }));
    layout(box({ width: 100, flexDirection: 'row', justifyContent }, ...items));
    return items.map((item) => item.box.left);
  };
  assert.deepEqual(lefts('flex-start', 20, 2), [0, 20]);
  assert.deepEqual(lefts('flex-end', 20, 2), [60, 80]);
  assert.deepEqual(lefts('center', 20, 2), [30, 50]);
  assert.deepEqual(lefts('space-between', 20, 2), [0, 80]);
  assert.deepEqual(lefts('space-around', 20, 2), [15, 65]);
  assert.deepEqual(lefts('space-evenly', 20, 2), [20, 60]);
  assert.deepEqual(lefts('center', 50, 3), [-25, 25, 75]);
  assert.deepEqual(lefts('space-between', 50, 3), [0, 50, 100]);
  assert.deepEqual(lefts('space-around', 50, 3), [0, 50, 100]);
  assert.deepEqual(lefts('space-evenly', 50, 3), [0, 50, 100]);
});

test('boxes are aligned across their line by align-items, or their own align-self', () => {
  const tops = (alignItems, ...styles) => {
    const items = styles.map((style) => box({ width: 10, ...style }));
    layout(box({ width: 100, height: 50, flexDirection: 'row', alignItems }, ...items));
    return items.map(at);
  };
  assert.deepEqual(tops('flex-start', { height: 10 })[0], [0, 0, 10, 10]);
  assert.deepEqual(tops('center', { height: 10 })[0], [0, 20, 10, 10]);
  assert.deepEqual(tops('flex-end', { height: 10 })[0], [0, 40, 10, 10]);
  assert.deepEqual(tops('stretch', {}, { margin: [5, 0, 5, 0] }), [[0, 0, 10, 50], [10, 5, 10, 40]]);
  assert.deepEqual(tops('center', { height: 10, alignSelf: 'flex-end' })[0], [0, 40, 10, 10]);
});

test('an absolute box stands against the padding box of what holds it, and where it would have flowed where its insets do not say', () => {
  const [a, b, c, d, e, f] = [
    box({ position: 'absolute', inset: [5, null, null, 6], width: 20, height: 10 }),
    box({ position: 'absolute', inset: [null, 4, 3, null], width: 20, height: 10 }),
    box({ position: 'absolute', inset: [0, 0, 0, 0] }),
    box({ position: 'absolute', inset: [[50], null, null, [25]], width: 10, height: 10 }),
    box({ position: 'absolute', width: 10, height: 10 }),
    box({ height: 10, width: 30 }),
  ];
  layout(box({ width: 100, height: 80, padding: 10, borderWidth: 2, justifyContent: 'center', alignItems: 'flex-end' }, a, b, c, d, e, f));
  assert.deepEqual([a, b, c, d, e, f].map(at), [[8, 7, 20, 10], [74, 65, 20, 10], [2, 2, 96, 76], [26, 40, 10, 10], [78, 35, 10, 10], [58, 35, 30, 10]]);
});

test('a relative box is moved by its inset after layout, and what comes after it is not', () => {
  const [g, h] = [box({ width: 10, height: 10, inset: [5, null, null, 10] }), box({ width: 10, height: 10, inset: [null, 3, 4, null] })];
  layout(box({ flexDirection: 'row' }, g, h));
  assert.deepEqual([at(g), at(h)], [[10, 5, 10, 10], [7, -4, 10, 10]]);
});

test('a box that scrolls takes the size it is given, and says how large what is in it is', () => {
  const items = [1, 2, 3].map(() => box({ height: 20 }));
  const wide = box({ height: 20, width: 60, margin: [0, 3, 0, 0] });
  const list = box({ overflow: 'scroll', flexGrow: 1, padding: 5, borderWidth: 1 }, ...items, wide);
  layout(box({ width: 40, height: 50 }, list));
  assert.deepEqual(at(list), [0, 0, 40, 50]);
  assert.deepEqual(items.map((item) => item.box.top), [6, 26, 46]);
  // As a page's scrollWidth, scrollHeight, clientWidth and clientHeight.
  assert.deepEqual(list.scroll, [73, 90, 38, 48]);
  const alone = box({ overflow: 'hidden' }, box({ height: 100 }));
  const root = box({ width: 40 }, alone, box({ height: 10 }));
  layout(root);
  assert.deepEqual([alone.box.height, root.box.height], [0, 10], 'it is as high as it is told, and nothing when it is not');
});

test('a box that is not shown takes no room', () => {
  const [a, b] = [box({ height: 10, display: 'none' }), box({ height: 10 })];
  const root = box({ gap: 5 }, a, b);
  layout(root);
  assert.deepEqual([root.box.height, b.box.top, a.box.width, a.box.height], [10, 0, 0, 0]);
});

test('a box of a row is as wide as what is in it wants, each as far as it may flex to it', () => {
  // Grown from no basis to as wide as it wants; held at a basis it may not shrink from.
  const [a, b] = [box({ flexBasis: 0, flexGrow: 1, width: 30 }), box({ flexGrow: 0.5 })];
  const row = box({ flexDirection: 'row' }, a, b);
  layout(row);
  assert.deepEqual([row.box.width, a.box.width, b.box.width], [30, 20, 10]);
  const held = box({ flexDirection: 'row' }, box({ flexBasis: 100, width: 20 }));
  layout(held);
  assert.equal(held.box.width, 100);
});

/** A panel that counts how often it is laid out, for a box that is not in the world. */
const panel = () => ({ relayouts: 0, relayout() { this.relayouts += 1; } });

test('a box looks as its states say, in CSS\'s order, and is laid out again only where a state has a style', () => {
  const view = new UIView({ backgroundColor: '#000', hover: { backgroundColor: '#111', padding: 4 }, active: { backgroundColor: '#222' }, disabledStyle: { backgroundColor: '#333', opacity: 0.5 } });
  const ui = panel();
  view.ui = ui;
  assert.equal(view.look, view.style, 'with no state on, it looks as it is told');
  view.hovered = true;
  assert.deepEqual([view.look.backgroundColor, view.look.padding, ui.relayouts], ['#111', 4, 1]);
  assert.equal(view.look, view.look, 'what it looks like is kept until something changes');
  view.pressed = true;
  assert.equal(view.look.backgroundColor, '#222');
  view.disabled = true;
  assert.deepEqual([view.look.backgroundColor, view.look.opacity, view.look.padding], ['#333', 0.5, 4], 'disabled is laid over the rest');
  assert.equal(view.style.backgroundColor, '#000', 'its own style is untouched');
  const plain = new UIView();
  plain.ui = panel();
  plain.hovered = true;
  plain.pressed = true;
  assert.equal(plain.ui.relayouts, 0, 'a box without hover or active styles is not laid out again for them');
});

test('a box tells CSS\'s position and its pressed style from a node\'s own by their values', () => {
  const view = new UIView({ position: [1, 2, 3], active: { opacity: 0.5 } });
  assert.deepEqual([view.position.toArray(), view.active, view.style.position, view.style.active], [[1, 2, 3], true, 'relative', { opacity: 0.5 }]);
  const absolute = new UIView({ position: 'absolute', active: false });
  assert.deepEqual([absolute.style.position, absolute.active, absolute.style.active], ['absolute', false, null]);
  const ui = panel();
  absolute.ui = ui;
  absolute.set({ position: 'relative', active: { opacity: 0.2 }, width: 10 });
  assert.deepEqual([absolute.style.position, absolute.style.active, absolute.width, absolute.active, ui.relayouts], ['relative', { opacity: 0.2 }, 10, false, 1]);
  absolute.set({ width: 10 });
  assert.equal(ui.relayouts, 1, 'setting what it is already changes nothing');
  assert.throws(() => absolute.set({ value: 'a' }), /has no value/);
  absolute.flexGrow = 2;
  assert.deepEqual([absolute.style.flexGrow, ui.relayouts], [2, 2]);
});

test('a box scrolls no further than it has more than it shows, and the layout holds it there', () => {
  const view = new UIView();
  view.ui = panel();
  view.scrolled(73, 90, 38, 48);
  view.scrollTop = 100;
  view.scrollLeft = -5;
  assert.deepEqual([view.scrollTop, view.scrollLeft, view.ui.relayouts], [42, 0, 1]);
  view.scrollLeft = 20;
  assert.equal(view.scrollLeft, 20);
  view.scrolled(38, 60, 38, 48);
  assert.deepEqual([view.scrollTop, view.scrollLeft, view.ui.relayouts], [12, 0, 2], 'its content shrank, and nothing is laid out for that');
});
