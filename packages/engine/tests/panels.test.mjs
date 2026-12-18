// Panels (the wire's rule 13): what a program's `panel` makes and sends (../sandbox/inside/panels.js with
// ./css.js), what the gate (../sandbox/checks.ts, with the real ../sandbox/ops.ts) hands on, refuses or lets go,
// and the rules both read (../sandbox/panelRules.ts). Layout, paint and the pointer of the page have their
// own tests (panel-*.test.mjs).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import './resolve-ts.mjs';

const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { panelValue, panelTakes } = await import('../sandbox/panelRules.ts');
const { PANEL_LIMITS, PANEL_EVENT } = wire;
const { Object3D } = await import('three');

/** panels.js and css.js as the sandbox runs them, over a stand-in for three's Object3D. */
function sandbox() {
  const self = {};
  self.self = self;
  createContext(self);
  for (const name of ['css', 'panels']) runInContext(readFileSync(new URL(`../sandbox/inside/${name}.js`, import.meta.url), 'utf8'), self);
  // A program's objects are of the sandbox's own realm.
  const own = (props) => runInContext(`(${JSON.stringify(props)})`, self);
  const failed = [];
  const made = self.__mv_panels({ Object3D }, { wire: wire.APP_TABLES, css: self.__mv_css(wire.APP_TABLES), fail: (error) => failed.push(error) });
  return { ...made, failed, own };
}

/** The real gate before one visitor's sandbox: `send` posts a make, `take` is the page's next frame. */
function gate({ now = () => 0 } = {}) {
  const downs = [];
  const port = { onmessage: null, postMessage: (m) => downs.push(m), close() {} };
  const batches = [], ended = [];
  const scope = { onmessage: null, postMessage: (m) => (m.t === 'batch' ? batches : ended).push(m) };
  runGate(scope, ops, now);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role: 'visitor', main: 'main.js', files: [], size: [32, 32, 32], limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } });
  const send = (items) => port.onmessage({ data: { t: 'make', items }, ports: [] });
  const take = (ui) => {
    tell({ t: 'frame', n: 0, entered: 'h', f: new Float32Array(wire.TICK.LENGTH), ui });
    const out = batches.splice(0);
    return { items: out.flatMap((b) => b.items), reports: out.flatMap((b) => b.reports.map((r) => r.message)) };
  };
  return { tell, downs, ended, send, take, make: (items) => (send(items), take()) };
}

/** What the sandbox made, as plain values of this realm. */
const plain = (value) => JSON.parse(JSON.stringify(value));
const tree = (...nodes) => nodes.map(([h, n, p, v = {}, e = 0]) => ({ h, n, p, v, e }));

test('the rules read what the wire carries and nothing else', () => {
  assert.equal(panelValue('uiview', 'width', 120), null);
  assert.equal(panelValue('uiview', 'width', [50]), null);
  assert.match(panelValue('uiview', 'width', 'auto') ?? '', /./);
  assert.equal(panelTakes('uiview', 'value'), false);
  assert.equal(panelTakes('uitext', 'value'), true);
  assert.match(panelValue('uitext', 'value', 'x'.repeat(PANEL_LIMITS.value + 1)) ?? '', /./);
  assert.equal(panelValue('uiview', 'backgroundColor', [1, 0, 0, 1]), null);
  assert.match(panelValue('uiview', 'backgroundColor', [2, 0, 0, 1]) ?? '', /./);
  assert.equal(panelValue('uiview', 'hover', { backgroundColor: [1, 1, 1, 1] }), null);
  assert.match(panelValue('uiview', 'hover', { hover: {} }) ?? '', /./, 'a state holds no state');
  assert.match(panelValue('uiview', 'hover', { transition: [] }) ?? '', /./, 'a state holds no transition');
});

test('a program\'s panel is a tree of nodes, sent whole and then as what changed', () => {
  const p = sandbox();
  const board = p.panel('ui', { width: 400, padding: '8px 16px', background: 'linear-gradient(#fff, #000)', borderRadius: 12 });
  const button = p.panel('uiview', { height: 48, hover: p.own({ backgroundColor: '#fff' }) });
  const label = p.panel('uitext', { value: 'Play', fontSize: 18, fontFamily: 'monospace' });
  button.add(label);
  board.add(button);
  assert.equal(p.isPanel(board), true);
  assert.equal(p.isPanel(button), false);
  assert.deepEqual([...board.boxes], [button]);
  assert.equal(label.value, 'Play');

  const first = plain(p.take(board, false));
  assert.deepEqual(first.nodes.map(({ h, n, p: parent }) => [h, n, parent]), [[1, 'ui', 0], [2, 'uiview', 1], [3, 'uitext', 2]]);
  assert.deepEqual(first.nodes[0].v.padding, [8, 16, 8, 16]);
  assert.equal(first.nodes[0].v.background.g, 'linear');
  assert.equal(p.take(board, false), null, 'nothing changed');

  label.value = 'Stop';
  button.onPointerDown = () => {};
  const then = plain(p.take(board, false));
  assert.deepEqual(then.set, [{ h: 3, v: { value: 'Stop' } }, { h: 2, v: {}, e: PANEL_EVENT.down }]);

  // A box taken away changes the shape: the panel goes whole again.
  button.remove(label);
  assert.deepEqual(plain(p.take(board, false)).nodes.map((n) => n.h), [1, 2]);
  // Every node it sends passes the rules.
  for (const node of first.nodes) for (const [name, value] of Object.entries(node.v)) assert.equal(panelValue(node.n, name, value), null, `${node.n}.${name}`);
});

test('a ui keeps three\'s own names, and takes the panel\'s pivot in its props or with set', () => {
  const p = sandbox();
  const board = p.panel('ui', { position: [1, 2, 3], pivot: 'top-left' });
  assert.equal(board.pivot, null, 'three\'s Object3D.pivot');
  assert.equal(board.position.y, 2);
  assert.deepEqual(plain(p.take(board, true)).nodes[0].v.pivot, [0, 0]);
  board.set({ pivot: [1, 1], width: 100 });
  assert.deepEqual(plain(p.take(board, false)).set[0].v, { pivot: [1, 1], width: 100 });
  const box = p.panel('uiview').set({ padding: 4 });
  assert.equal(box.padding, 4);
});

test('a program\'s mistakes throw where they are made', () => {
  const p = sandbox();
  const board = p.panel('ui');
  const text = p.panel('uitext');
  assert.throws(() => p.panel('div'), /'ui', 'uiview', 'uitext' or 'uiimage'/);
  assert.throws(() => text.add(p.panel('uiview')), /holds nothing/);
  assert.throws(() => p.panel('uiview').add({}), /not a node a panel can hold/);
  assert.throws(() => p.panel('uiview').add(p.panel('ui')), /never goes into another/);
  assert.throws(() => { board.width = 'wide'; }, /./);
  assert.throws(() => { text.value = 'x'.repeat(PANEL_LIMITS.value + 1); }, /./);
  // Nesting stops at the limit.
  let at = p.panel('uiview');
  board.add(at);
  for (let depth = 2; depth < PANEL_LIMITS.depth; depth += 1) { const next = p.panel('uiview'); at.add(next); at = next; }
  assert.throws(() => at.add(p.panel('uiview')), /deep/);
  // A box does not go into itself.
  const outer = p.panel('uiview'), inner = p.panel('uiview');
  outer.add(inner);
  assert.throws(() => inner.add(outer), /itself/);
});

test('the pointer bubbles down and up until a handler stops it, and the frame says where it is', () => {
  const p = sandbox();
  const board = p.panel('ui');
  const row = p.panel('uiview');
  const button = p.panel('uiview');
  row.add(button);
  board.add(row);
  p.take(board, true);
  p.bind(board, 7);
  const heard = [];
  board.onPointerDown = (e) => heard.push(['board', e.type]);
  row.onPointerDown = (e) => { heard.push(['row', e.type]); e.stopPropagation(); };
  button.onPointerDown = (e) => heard.push(['button', e.type]);
  button.onPointerEnter = () => heard.push(['button', 'enter']);
  row.onPointerEnter = () => heard.push(['row', 'enter']);
  p.pointer({ id: 7, h: 3, type: 'down' });
  p.pointer({ id: 7, h: 3, type: 'enter' });
  assert.deepEqual(heard, [['button', 'pointerdown'], ['row', 'pointerdown'], ['button', 'enter']]);
  button.onPointerUp = () => { throw new Error('a handler that throws'); };
  p.pointer({ id: 7, h: 3, type: 'up' });
  assert.equal(p.failed.length, 1);

  const frame = { screen: { width: 0, height: 0 }, pointer: null };
  p.tick({ screen: [1280, 720], pointer: [7, 3, 10, 20] }, frame);
  assert.deepEqual([frame.screen.width, frame.screen.height], [1280, 720]);
  assert.equal(frame.pointer.panel, board);
  assert.equal(frame.pointer.node, button);
  p.tick({ screen: [1280, 720], pointer: null }, frame);
  assert.equal(frame.pointer, null);
});

test('the gate hands on a panel and its changes, merging what waits', () => {
  const g = gate();
  const nodes = tree([1, 'ui', 0, { width: 100 }], [2, 'uitext', 1, { value: 'hi' }, PANEL_EVENT.down]);
  // What is sent after the first hand of a frame waits for the next.
  g.send([{ k: 'panel', id: 9, slot: 9, nodes: tree([1, 'ui', 0]) }]);
  g.send([{ k: 'panel', id: 1, slot: 0, nodes }]);
  g.send([{ k: 'panelset', id: 1, set: [{ h: 2, v: { value: 'there' } }] }]);
  const { items, reports } = g.take();
  assert.deepEqual(reports, []);
  const ones = items.filter((i) => i.id === 1);
  assert.equal(ones.length, 1, 'the change went into the panel that waited');
  assert.equal(ones[0].k, 'panel');
  assert.equal(ones[0].nodes[1].v.value, 'there');
  g.make([{ k: 'panelset', id: 1, set: [{ h: 2, v: { color: [1, 0, 0, 1] } }] }]);
  g.send([{ k: 'panelset', id: 1, set: [{ h: 1, v: { width: 50 } }] }]);
  g.send([{ k: 'panelset', id: 1, set: [{ h: 1, v: { width: 60 } }] }]);
  const joined = g.take().items;
  assert.equal(joined.filter((i) => i.k === 'panelset').length, 1, 'changes that wait are joined');
  const dropped = g.make([{ k: 'drop', what: 'panel', ids: [1] }]).items;
  assert.deepEqual(dropped.map((i) => i.k), ['drop']);
  assert.deepEqual(g.ended, []);
});

test('the gate ends a sandbox whose panel breaks the rules', () => {
  const cases = [
    ['a first node that is no ui', tree([1, 'uiview', 0])],
    ['a node before its parent', tree([1, 'ui', 0], [3, 'uitext', 2], [2, 'uiview', 1])],
    ['a text that holds a node', tree([1, 'ui', 0], [2, 'uitext', 1], [3, 'uiview', 2])],
    ['a handle twice', tree([1, 'ui', 0], [2, 'uiview', 1], [2, 'uiview', 1])],
    ['a prop its kind does not take', tree([1, 'ui', 0], [2, 'uiview', 1, { value: 'x' }])],
    ['a prop that is no wire value', tree([1, 'ui', 0, { width: 'wide' }])],
    ['a kind there is none of', tree([1, 'ui', 0], [2, 'div', 1])],
  ];
  for (const [what, nodes] of cases) {
    const g = gate();
    g.make([{ k: 'panel', id: 1, slot: 0, nodes }]);
    assert.equal(g.ended.length, 1, what);
  }
  const g = gate();
  g.make([{ k: 'panel', id: 1, slot: 0, nodes: tree([1, 'ui', 0]) }]);
  const missing = g.make([{ k: 'panelset', id: 1, set: [{ h: 9, v: {} }] }]);
  assert.ok(missing.reports.some((r) => /no node 9/.test(r)), 'a change of a node that is not there is dropped and said');
});

test('the gate holds panels to their limits', () => {
  // More nodes than all panels may hold together.
  const per = PANEL_LIMITS.nodes / 2 + 1;
  const big = () => tree([1, 'ui', 0], ...Array.from({ length: per - 1 }, (_, at) => [at + 2, 'uiview', 1]));
  const g = gate();
  const first = g.make([{ k: 'panel', id: 1, slot: 0, nodes: big() }]);
  assert.deepEqual(first.reports, []);
  const second = g.make([{ k: 'panel', id: 2, slot: 1, nodes: big() }]);
  assert.ok(g.ended.length === 1 || second.reports.some((r) => /limit/.test(r)), 'a second panel over the limit of nodes is refused');
  // Text beyond the limit, across panels.
  const t = gate();
  const words = (id, slot) => ({ k: 'panel', id, slot, nodes: tree([1, 'ui', 0], ...Array.from({ length: 20 }, (_, at) => [at + 2, 'uitext', 1, { value: 'x'.repeat(PANEL_LIMITS.value) }])) });
  t.make([words(1, 0)]);
  const over = t.make([words(2, 1)]);
  assert.ok(t.ended.length === 1 || over.reports.some((r) => /text/.test(r)), 'text over the limit is refused');
});

test('the gate passes the pointer to a node with that handler, at most so often, only inside', () => {
  let clock = 0;
  const g = gate({ now: () => clock });
  g.make([{ k: 'panel', id: 1, slot: 0, nodes: tree([1, 'ui', 0], [2, 'uiview', 1, {}, PANEL_EVENT.down]) }]);
  const pointers = () => g.downs.filter((d) => d.t === 'pointer');
  g.tell({ t: 'pointer', host: 'h', id: 1, h: 2, type: 'down' });
  assert.equal(pointers().length, 0, 'not inside');
  g.tell({ t: 'enter', host: 'h' });
  g.tell({ t: 'pointer', host: 'h', id: 1, h: 2, type: 'up' });
  g.tell({ t: 'pointer', host: 'h', id: 1, h: 1, type: 'down' });
  g.tell({ t: 'pointer', host: 'h', id: 9, h: 2, type: 'down' });
  assert.equal(pointers().length, 0, 'no handler, no node or no panel');
  for (let at = 0; at < wire.MAX_POINTERS_A_SECOND + 10; at += 1) g.tell({ t: 'pointer', host: 'h', id: 1, h: 2, type: 'down' });
  assert.equal(pointers().length, wire.MAX_POINTERS_A_SECOND);
  clock = 1001;
  g.tell({ t: 'pointer', host: 'h', id: 1, h: 2, type: 'down' });
  assert.equal(pointers().length, wire.MAX_POINTERS_A_SECOND + 1);
  assert.deepEqual(pointers()[0], { t: 'pointer', id: 1, h: 2, type: 'down' });

  // The tick says where the pointer is, if on a node there is.
  g.downs.length = 0;
  clock = 5000;
  g.take({ screen: [800, 600], pointer: [1, 2, 4, 5] });
  const tick = g.downs.find((d) => d.t === 'tick');
  assert.deepEqual(tick.ui, { screen: [800, 600], pointer: [1, 2, 4, 5] });
  g.downs.length = 0;
  clock = 6000;
  g.take({ screen: [800, 600], pointer: [1, 9, 4, 5] });
  assert.equal(g.downs.find((d) => d.t === 'tick').ui.pointer, null);
});

test('the host\'s sandbox sends no panels', () => {
  const downs = [];
  const port = { onmessage: null, postMessage: (m) => downs.push(m), close() {} };
  const ended = [];
  const scope = { onmessage: null, postMessage: (m) => { if (m.t !== 'batch') ended.push(m); } };
  runGate(scope, ops, () => 0);
  scope.onmessage({ data: { t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role: 'host', main: 'main.js', files: [], size: [32, 32, 32], limits: wire.LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) } } });
  port.onmessage({ data: { t: 'make', items: [{ k: 'panel', id: 1, slot: 0, nodes: tree([1, 'ui', 0]) }] }, ports: [] });
  scope.onmessage({ data: { t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) } });
  assert.equal(ended.length, 1);
});
