// Text in a panel (../nodes/UIText.ts): how it is broken into lines, run together, cut and written, as CSS sets the
// text of a box. Letters here are 24 wide at the atlas's size and a space 12, as is '…', and the text is set at the
// atlas's size, so a pixel of the atlas is one of the panel.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { layout } = await import('../extras/panels/panelLayout.ts');
const { UIView } = await import('../nodes/UIView.ts');
const { UIText } = await import('../nodes/UIText.ts');

/** An atlas that measures every letter 24 wide and a space 12, and says which fonts it was asked for. */
function atlas() {
  return {
    fonts: new Set(),
    width(font, text) {
      this.fonts.add(font);
      let width = 0;
      for (const letter of text) width += letter === ' ' || letter === '…' ? 12 : 24;
      return width;
    },
    line: () => ({ ascent: 40, descent: 10 }),
  };
}

/** Lays out text in a panel of `style`, and gives its lines. */
function set(value, text = {}, style = {}) {
  const ui = { atlas: atlas(), relayout() {} };
  const node = new UIText({ value, fontSize: 48, ...text });
  const root = new UIView(style);
  root.add(node);
  root.ui = node.ui = ui;
  layout(root);
  return { node, root, ui, lines: node.lines() };
}
const texts = ({ lines }) => lines.map((line) => line.text);
const close = (actual, expected) => actual.forEach((x, i) => assert.ok(Math.abs(x - expected[i]) < 1e-9, `${actual} is not ${expected}`));

test('text breaks between words where its box is narrower than it, and its spaces run together', () => {
  const wrapped = set('ab cd ef', {}, { width: 110 });
  assert.deepEqual(texts(wrapped), ['ab cd', 'ef']);
  assert.deepEqual(wrapped.node.box, { left: 0, top: 0, width: 110, height: 2 * 48 * 1.2 });
  assert.deepEqual(wrapped.lines.map(({ width }) => width), [108, 48]);
  // Each baseline is half a line's leading below its line's top, as a page sets it: (57.6 + (40 - 10)) / 2.
  close(wrapped.lines.map(({ x, y }) => [x, y]).flat(), [0, 43.8, 0, 101.4]);
  const centred = set('ab cd ef', { textAlign: 'center' }, { width: 120, padding: [0, 0, 0, 10] });
  close(centred.lines.map(({ x }) => x), [10 + 1, 10 + 31]);
  const spaced = set('  ab   cd  ');
  assert.deepEqual([texts(spaced), spaced.root.box.width], [['ab cd'], 108]);
});

test('pre-wrap keeps every space and still breaks, its spaces hanging at the ends of lines', () => {
  assert.deepEqual(set('  ab   cd', { whiteSpace: 'pre-wrap' }).root.box.width, 156);
  const wrapped = set('  ab   cd', { whiteSpace: 'pre-wrap' }, { width: 100 });
  assert.deepEqual(texts(wrapped), ['  ab   ', 'cd']);
  assert.deepEqual(wrapped.lines.map(({ width }) => width), [72, 48]);
});

test('nowrap never breaks but at a line break, which breaks text however it is set', () => {
  const one = set('ab cd ef', { whiteSpace: 'nowrap' }, { width: 50 });
  assert.deepEqual([texts(one), one.lines[0].width, one.node.box.width], [['ab cd ef'], 168, 50]);
  for (const whiteSpace of ['normal', 'nowrap', 'pre-wrap']) assert.deepEqual(texts(set('ab\ncd', { whiteSpace })), ['ab', 'cd'], whiteSpace);
});

test('a word longer than a line breaks between its letters, on a line of its own', () => {
  assert.deepEqual(texts(set('abcdefgh', {}, { width: 100 })), ['abcd', 'efgh']);
  assert.deepEqual(texts(set('xy abcdefgh', {}, { width: 100 })), ['xy', 'abcd', 'efgh']);
  // So a row that lets text shrink can make it as narrow as a letter.
  const row = set('abc', {}, { width: 30, flexDirection: 'row' });
  assert.deepEqual([texts(row), row.node.box.width], [['abc'], 72], 'a box that may not shrink overflows');
  const shrinks = set('abc', { flexShrink: 1 }, { width: 30, flexDirection: 'row' });
  assert.deepEqual([texts(shrinks), shrinks.node.box.width], [['a', 'b', 'c'], 30]);
});

test('letter spacing comes after every letter, and text is changed by its transform', () => {
  assert.equal(set('ab cd', { letterSpacing: 2 }).root.box.width, 118);
  assert.equal(set('ab', { letterSpacing: -4 }).root.box.width, 40);
  assert.deepEqual(texts(set('ab', { textTransform: 'uppercase' })), ['AB']);
  assert.deepEqual(texts(set('AB', { textTransform: 'lowercase' })), ['ab']);
  assert.deepEqual(texts(set('hello world', { textTransform: 'capitalize' })), ['Hello World']);
});

test('text is cut at its most lines, the last kept ending in an ellipsis that fits', () => {
  const cut = set('ab cd ef gh ij', { maxLines: 2, textOverflow: 'ellipsis' }, { width: 110 });
  assert.deepEqual([texts(cut), cut.lines[1].width, cut.node.box.height], [['ab cd', 'ef g…'], 96, 2 * 48 * 1.2]);
  assert.deepEqual(texts(set('ab cd ef gh ij', { maxLines: 2 }, { width: 110 })), ['ab cd', 'ef gh']);
  assert.deepEqual(texts(set('ab cd ef gh', { maxLines: 2, textOverflow: 'ellipsis' }, { width: 110 })), ['ab cd', 'ef gh'], 'nothing was cut');
  // A line that never breaks is cut to its box, which is still as wide as the whole line would be.
  const line = set('abcdef', { whiteSpace: 'nowrap', textOverflow: 'ellipsis' }, { width: 100 });
  assert.deepEqual([texts(line), line.lines[0].width], [['abc…'], 84]);
  assert.equal(set('abcdef', { whiteSpace: 'nowrap', textOverflow: 'ellipsis' }).root.box.width, 144);
});

test('its font is its style, weight and family, a program\'s family being the page\'s font for it', () => {
  const { ui, node } = set('a', { fontStyle: 'italic', fontWeight: 700 });
  assert.equal(node.font, 'italic 700 system-ui, sans-serif');
  assert.ok(ui.atlas.fonts.has(node.font));
  assert.equal(set('a', { fontFamily: 'serif' }).node.font, '400 Georgia, "Times New Roman", serif');
});

test('an empty text takes no room, and a hover style changes how text is set', () => {
  const empty = set('', {}, { padding: 3 });
  assert.deepEqual([empty.node.box.width, empty.node.box.height, empty.lines], [0, 0, []]);
  const { node, root } = set('ab', { hover: { fontSize: 24 } });
  node.hovered = true;
  layout(root);
  assert.deepEqual([node.box.width, node.box.height], [24, 24 * 1.2]);
});
