// What ../sandbox/inside/css.js reads of the CSS a program writes for its panels: every family of values it
// takes, what it refuses and what it says when it does, and that every value it gives keeps the wire's rule
// for it (../sandbox/panelRules.ts), which is what the gate holds.
//
// css.js is a classic script of the sandbox; it is evaluated here in a context of its own, with nothing of a
// browser in it, and handed the tables of ../sandbox/wire.ts as a sandbox is.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const wire = await import('../sandbox/wire.ts');
const PANEL_EASED_COUNT = wire.PANEL_EASED.length;
const { panelValue } = await import('../sandbox/panelRules.ts');

const self = createContext({});
runInContext('var self = this;', self);
runInContext(readFileSync(new URL('../sandbox/inside/css.js', import.meta.url), 'utf8'), self);
const css = self.__mv_css(wire.APP_TABLES);

/** Values made in the context are of its realm: read them back as this one's, to compare them. */
const plain = (value) => JSON.parse(JSON.stringify(value));

/** Every pair a write gives keeps its rule. */
function kept(kind, pairs) {
  for (const [name, value] of plain(pairs)) assert.equal(panelValue(kind, name, value), null, `${kind}.${name} = ${JSON.stringify(value)}`);
  return pairs;
}

/** One write, as [name, value] pairs, each held to its rule. */
const set = (kind, name, value, props = {}) => plain(kept(kind, css.set(kind, props, name, value)));
/** One write that sets one prop: its value. */
function one(kind, name, value, props) {
  const pairs = set(kind, name, value, props);
  assert.equal(pairs.length, 1, `${name} gives one prop`);
  return pairs[0][1];
}
/** An object of writes read from nothing, every prop held to its rule. */
function all(kind, writes) {
  const props = plain(css.readAll(kind, writes));
  for (const [name, value] of Object.entries(props)) assert.equal(panelValue(kind, name, value), null, `${kind}.${name} = ${JSON.stringify(value)}`);
  return props;
}
/** A write that is refused, with a message that matches. */
function refused(kind, name, value, message) {
  assert.throws(() => css.set(kind, {}, name, value), (error) => {
    assert.match(error.message, message);
    assert.match(error.message, /^panel: /);
    return true;
  });
}

const near = (actual, expected, what = '') => {
  assert.equal(actual.length, expected.length, what);
  actual.forEach((n, i) => {
    if (Array.isArray(expected[i])) near(n, expected[i], what);
    else assert.ok(Math.abs(n - expected[i]) < 1e-6, `${what} ${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`);
  });
};

test('lengths: pixels, percents, auto', () => {
  assert.equal(one('uiview', 'width', 120), 120);
  assert.equal(one('uiview', 'width', '120px'), 120);
  assert.equal(one('uiview', 'width', ' 120.5PX '), 120.5);
  assert.equal(one('uiview', 'width', '0'), 0);
  assert.equal(one('uiview', 'width', '.5px'), 0.5);
  assert.deepEqual(one('uiview', 'width', '50%'), [50]);
  assert.equal(one('uiview', 'width', 'auto'), null);
  assert.equal(one('uiview', 'height', null), null);
  assert.equal(one('uiview', 'maxWidth', 'none'), null);
  assert.equal(one('uiview', 'minHeight', 'auto'), null);
  assert.equal(one('uiview', 'flexBasis', 'auto'), null);
  refused('uiview', 'width', '12pt', /^panel: width: '12pt' is not a length: use pixels \('12px' or 12\) or a percent \('50%'\), or 'auto'$/);
  refused('uiview', 'width', '2em', /is not a length/);
  refused('uiview', 'width', -1, /out of range: from 0 to 16384 pixels/);
  refused('uiview', 'width', '-5%', /out of range: from 0% to 1000%/);
  refused('uiview', 'width', '2000%', /out of range/);
  refused('uiview', 'width', NaN, /is not a length/);
  refused('uiview', 'width', 'min-content', /not supported/);
  refused('uiview', 'width', 'calc(100% - 8px)', /calc\(\) is not supported/);
  refused('uiview', 'width', 'inherit', /inherits nothing/);
  refused('uiview', 'width', '10px !important', /!important/);
  refused('uiview', 'width', 'x'.repeat(2001), /at most 2000/);
  refused('uiview', 'width', true, /is not a length/);
});

test('edges: padding, margin, inset and their sides', () => {
  assert.deepEqual(one('uiview', 'padding', 12), [12, 12, 12, 12]);
  assert.deepEqual(one('uiview', 'padding', '12px 16px'), [12, 16, 12, 16]);
  assert.deepEqual(one('uiview', 'padding', '1px 2px 3px'), [1, 2, 3, 2]);
  assert.deepEqual(one('uiview', 'padding', '1px 2px 3px 4px'), [1, 2, 3, 4]);
  assert.deepEqual(one('uiview', 'padding', [8, '10%']), [8, [10], 8, [10]]);
  assert.deepEqual(one('uiview', 'margin', '-4px 0'), [-4, 0, -4, 0]);
  assert.deepEqual(one('uiview', 'paddingTop', 20, { padding: [1, 2, 3, 4] }), [20, 2, 3, 4]);
  assert.deepEqual(one('uiview', 'paddingLeft', '5%'), [0, 0, 0, [5]]);
  assert.deepEqual(one('uiview', 'marginBottom', -8, { margin: [1, 1, 1, 1] }), [1, 1, -8, 1]);
  assert.deepEqual(one('uiview', 'inset', '0'), [0, 0, 0, 0]);
  assert.deepEqual(one('uiview', 'top', 10, { inset: [0, 5, 0, 5] }), [10, 5, 0, 5]);
  // A side not written is CSS's auto, and stays to layout.
  assert.deepEqual(one('uiview', 'top', 10), [10, null, null, null]);
  assert.deepEqual(one('uiview', 'inset', '10px auto'), [10, null, 10, null]);
  assert.deepEqual(one('uiview', 'left', '50%'), [null, null, null, [50]]);
  assert.deepEqual(all('uiview', { padding: 8, paddingRight: 16 }).padding, [8, 16, 8, 8]);
  refused('uiview', 'padding', '1px 2px 3px 4px 5px', /has 5 values: CSS takes 1 to 4/);
  refused('uiview', 'padding', -1, /out of range/);
  refused('uiview', 'padding', '-10%', /out of range: from 0%/);
  refused('uiview', 'paddingTop', '12pt', /^panel: paddingTop: '12pt' is not a length: use pixels \('12px' or 12\) or a percent \('50%'\)$/);
  refused('uiview', 'margin', '0 auto', /'auto' is not supported for margin: place a box with justifyContent/);
});

test('gap, flex and the words of layout', () => {
  assert.deepEqual(set('uiview', 'gap', 8), [['rowGap', 8], ['columnGap', 8]]);
  assert.deepEqual(set('uiview', 'gap', '8px 16px'), [['rowGap', 8], ['columnGap', 16]]);
  assert.equal(one('uiview', 'rowGap', 'normal'), 0);
  refused('uiview', 'gap', '10%', /use pixels \('12px' or 12\)$/);
  refused('uiview', 'gap', '1px 2px 3px', /a gap is one length/);
  assert.deepEqual(set('uiview', 'flex', 1), [['flexGrow', 1], ['flexShrink', 1], ['flexBasis', 0]]);
  assert.deepEqual(set('uiview', 'flex', '1'), [['flexGrow', 1], ['flexShrink', 1], ['flexBasis', 0]]);
  assert.deepEqual(set('uiview', 'flex', '2 0 100px'), [['flexGrow', 2], ['flexShrink', 0], ['flexBasis', 100]]);
  assert.deepEqual(set('uiview', 'flex', '1 1 0'), [['flexGrow', 1], ['flexShrink', 1], ['flexBasis', 0]]);
  assert.deepEqual(set('uiview', 'flex', '100px'), [['flexGrow', 1], ['flexShrink', 1], ['flexBasis', 100]]);
  assert.deepEqual(set('uiview', 'flex', 'none'), [['flexGrow', 0], ['flexShrink', 0], ['flexBasis', null]]);
  assert.deepEqual(set('uiview', 'flex', 'auto'), [['flexGrow', 1], ['flexShrink', 1], ['flexBasis', null]]);
  assert.deepEqual(set('uiview', 'flexFlow', 'row wrap'), [['flexDirection', 'row'], ['flexWrap', 'wrap']]);
  assert.equal(one('uiview', 'flexDirection', 'column-reverse'), 'column-reverse');
  assert.equal(one('uiview', 'justifyContent', 'start'), 'flex-start');
  assert.equal(one('uiview', 'justifyContent', 'end'), 'flex-end');
  assert.equal(one('uiview', 'justifyContent', 'space-between'), 'space-between');
  assert.equal(one('uiview', 'alignItems', 'end'), 'flex-end');
  assert.equal(one('uiview', 'alignItems', 'normal'), 'stretch');
  assert.equal(one('uiview', 'alignSelf', 'auto'), 'auto');
  assert.equal(one('uiview', 'alignContent', 'space-around'), 'space-around');
  refused('uiview', 'alignItems', 'baseline', /not supported/);
  refused('uiview', 'flexDirection', 'up', /is not one of 'row', 'column', 'row-reverse', 'column-reverse'/);
  assert.equal(one('uiview', 'display', 'none'), 'none');
  refused('uiview', 'display', 'block', /every box is a flex box/);
  refused('uiview', 'display', 'grid', /flexbox/);
  assert.equal(one('uiview', 'position', 'absolute'), 'absolute');
  refused('uiview', 'position', 'fixed', /screen panel/);
  assert.equal(one('uiview', 'overflow', 'hidden'), 'hidden');
  assert.equal(one('uiview', 'overflow', 'auto'), 'scroll');
  assert.equal(one('uiview', 'overflow', 'scroll scroll'), 'scroll');
  refused('uiview', 'overflow', 'hidden scroll', /same both ways/);
  assert.equal(one('uiview', 'zIndex', 3), 3);
  assert.equal(one('uiview', 'zIndex', 'auto'), 0);
  refused('uiview', 'zIndex', 1.5, /whole number/);
  refused('uiview', 'zIndex', 5000, /out of range: from -1000 to 1000/);
  assert.equal(one('uiview', 'aspectRatio', '16 / 9'), 16 / 9);
  assert.equal(one('uiview', 'aspectRatio', '4/3'), 4 / 3);
  assert.equal(one('uiview', 'aspectRatio', 1.5), 1.5);
  assert.equal(one('uiview', 'aspectRatio', 'auto'), null);
  refused('uiview', 'aspectRatio', '1 / 0', /height is 0/);
  refused('uiview', 'aspectRatio', 1000, /out of range/);
});

test('colours: hex, rgb, hsl, every name', () => {
  const colour = (value) => one('uitext', 'color', value);
  assert.deepEqual(colour('#fff'), [1, 1, 1, 1]);
  near(colour('#f008'), [1, 0, 0, 0x88 / 255]);
  near(colour('#A5D6FF'), [0xa5 / 255, 0xd6 / 255, 1, 1]);
  near(colour('#00000080'), [0, 0, 0, 0x80 / 255]);
  near(colour('rgb(255, 128, 0)'), [1, 128 / 255, 0, 1]);
  near(colour('rgba(10, 14, 20, 0.85)'), [10 / 255, 14 / 255, 20 / 255, 0.85]);
  near(colour('rgb(255 128 0 / 50%)'), [1, 128 / 255, 0, 0.5]);
  near(colour('rgb(100% 50% 0%)'), [1, 0.5, 0, 1]);
  near(colour('RGBA(0,0,0,.4)'), [0, 0, 0, 0.4]);
  near(colour('hsl(0, 100%, 50%)'), [1, 0, 0, 1]);
  near(colour('hsl(120deg 100% 25% / 0.5)'), [0, 0.5, 0, 0.5]);
  near(colour('hsla(240, 100%, 50%, 1)'), [0, 0, 1, 1]);
  near(colour('hsl(0.5turn 100% 50%)'), [0, 1, 1, 1]);
  near(colour('rebeccapurple'), [0x66 / 255, 0x33 / 255, 0x99 / 255, 1]);
  assert.deepEqual(colour('transparent'), [0, 0, 0, 0]);
  near(colour('White'), [1, 1, 1, 1]);
  refused('uitext', 'color', 'currentColor', /currentColor is not known here/);
  refused('uitext', 'color', '#ffff1', /3, 4, 6 or 8 digits/);
  refused('uitext', 'color', '#ggg', /3, 4, 6 or 8 digits/);
  refused('uitext', 'color', 'rgb(300, 0, 0)', /not from 0 to 255/);
  refused('uitext', 'color', 'rgb(0, 0)', /three channels/);
  refused('uitext', 'color', 'rgba(0, 0, 0, 2)', /alpha/);
  refused('uitext', 'color', 'lab(50% 40 59)', /lab\(\) is not a colour this reads/);
  refused('uitext', 'color', 'bluish', /^panel: color: 'bluish' is not a colour: write it as CSS does/);
  refused('uitext', 'color', 0xffffff, /is not a colour/);
  refused('uitext', 'color', 'rgb(0 0 0', /never closed/);
});

test('every colour CSS names', () => {
  const names = ['aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black', 'blanchedalmond', 'blue',
    'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse', 'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan',
    'darkblue', 'darkcyan', 'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta', 'darkolivegreen', 'darkorange',
    'darkorchid', 'darkred', 'darksalmon', 'darkseagreen', 'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet',
    'deeppink', 'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen', 'fuchsia', 'gainsboro',
    'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow', 'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory', 'khaki',
    'lavender', 'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan', 'lightgoldenrodyellow', 'lightgray',
    'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon', 'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey',
    'lightsteelblue', 'lightyellow', 'lime', 'limegreen', 'linen', 'magenta', 'maroon', 'mediumaquamarine', 'mediumblue', 'mediumorchid',
    'mediumpurple', 'mediumseagreen', 'mediumslateblue', 'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue',
    'mintcream', 'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange', 'orangered', 'orchid',
    'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred', 'papayawhip', 'peachpuff', 'peru', 'pink', 'plum', 'powderblue',
    'purple', 'rebeccapurple', 'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown', 'seagreen', 'seashell', 'sienna',
    'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen', 'steelblue', 'tan', 'teal', 'thistle', 'tomato',
    'turquoise', 'violet', 'wheat', 'white', 'whitesmoke', 'yellow', 'yellowgreen'];
  assert.equal(names.length, 148);
  for (const name of names) assert.equal(one('uitext', 'color', name).length, 4, name);
  near(one('uitext', 'color', 'cornflowerblue'), [0x64 / 255, 0x95 / 255, 0xed / 255, 1]);
  near(one('uitext', 'color', 'lightgoldenrodyellow'), [0xfa / 255, 0xfa / 255, 0xd2 / 255, 1]);
});

test('backgrounds: colours and gradients', () => {
  near(one('uiview', 'backgroundColor', 'rgba(10, 14, 20, 0.85)'), [10 / 255, 14 / 255, 20 / 255, 0.85]);
  assert.equal(one('uiview', 'backgroundColor', 'transparent'), null);
  assert.equal(one('uiview', 'backgroundColor', 'none'), null);
  assert.equal(one('uiview', 'backgroundColor', null), null);
  assert.deepEqual(set('uiview', 'background', '#000'), [['background', null], ['backgroundColor', [0, 0, 0, 1]]]);
  assert.deepEqual(set('uiview', 'background', 'none'), [['background', null], ['backgroundColor', null]]);

  const [[, g], [, under]] = set('uiview', 'background', 'linear-gradient(#a5d6ff, #7cc4ff)');
  assert.equal(under, null);
  assert.equal(g.g, 'linear');
  assert.equal(g.angle, 180);
  near(g.stops, [[0xa5 / 255, 0xd6 / 255, 1, 1, 0], [0x7c / 255, 0xc4 / 255, 1, 1, 1]]);

  const gradient = (text) => set('uiview', 'background', text)[0][1];
  assert.equal(gradient('linear-gradient(90deg, red, blue)').angle, 90);
  assert.equal(gradient('linear-gradient(0.25turn, red, blue)').angle, 90);
  assert.ok(Math.abs(gradient(`linear-gradient(${Math.PI}rad, red, blue)`).angle - 180) < 1e-9);
  assert.equal(gradient('linear-gradient(-90deg, red, blue)').angle, 270);
  assert.equal(gradient('linear-gradient(to right, red, blue)').angle, 90);
  assert.equal(gradient('linear-gradient(to top, red, blue)').angle, 0);
  assert.equal(gradient('linear-gradient(to left, red, blue)').angle, 270);
  assert.equal(gradient('linear-gradient(to bottom left, red, blue)').angle, 225);
  assert.equal(gradient('linear-gradient(to right top, red, blue)').angle, 45);
  near(gradient('linear-gradient(red, lime, blue)').stops.map((s) => s[4]), [0, 0.5, 1]);
  near(gradient('linear-gradient(red 10%, lime, blue, white 70%)').stops.map((s) => s[4]), [0.1, 0.3, 0.5, 0.7]);
  near(gradient('linear-gradient(red 40%, blue 20%)').stops.map((s) => s[4]), [0.4, 0.4]);
  near(gradient('linear-gradient(red 0% 50%, blue 50%)').stops.map((s) => s[4]), [0, 0.5, 0.5]);
  near(gradient('linear-gradient(rgba(0, 0, 0, 0.5), transparent)').stops[0], [0, 0, 0, 0.5, 0]);

  const radial = gradient('radial-gradient(#fff, #000)');
  assert.equal(radial.g, 'radial');
  assert.equal(radial.angle, 0);
  assert.equal(gradient('radial-gradient(ellipse at center, #fff, #000)').g, 'radial');

  const both = set('uiview', 'background', '#123 linear-gradient(red, blue)');
  assert.equal(both[0][1].g, 'linear');
  near(both[1][1], [0x11 / 255, 0x22 / 255, 0x33 / 255, 1]);
  assert.equal(one('uiview', 'backgroundImage', 'linear-gradient(red, blue)').g, 'linear');
  assert.equal(one('uiview', 'backgroundImage', 'none'), null);

  refused('uiview', 'background', 'linear-gradient(red)', /has 1 stops: a gradient has 2 to 4/);
  refused('uiview', 'background', 'linear-gradient(red, lime, blue, white, black)', /has 5 stops: a gradient has 2 to 4/);
  refused('uiview', 'background', 'linear-gradient(red 10px, blue)', /a stop's place is a percent/);
  refused('uiview', 'background', 'linear-gradient(red 120%, blue)', /from 0% to 100%/);
  refused('uiview', 'background', 'linear-gradient(red, 30%, blue)', /colour hint/);
  refused('uiview', 'background', 'linear-gradient(to middle, red, blue)', /not a direction/);
  refused('uiview', 'background', 'radial-gradient(circle, red, blue)', /circles, sizes and other centres are not supported/);
  refused('uiview', 'background', 'radial-gradient(at top left, red, blue)', /not supported/);
  refused('uiview', 'background', 'repeating-linear-gradient(red, blue)', /repeating gradients are not supported/);
  refused('uiview', 'background', 'conic-gradient(red, blue)', /conic-gradient\(\) is not supported/);
  refused('uiview', 'background', 'url(a.png)', /put a uiimage in the box/);
  refused('uiview', 'background', 'linear-gradient(red, blue), linear-gradient(red, blue)', /one layer/);
});

test('borders and radii', () => {
  assert.deepEqual(set('uiview', 'border', '1px solid #fff'), [['borderWidth', [1, 1, 1, 1]], ['borderColor', [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]]]]);
  const translucent = set('uiview', 'border', 'solid rgba(255,255,255,0.2) 2px');
  assert.deepEqual(translucent[0][1], [2, 2, 2, 2]);
  near(translucent[1][1][0], [1, 1, 1, 0.2]);
  assert.deepEqual(set('uiview', 'border', 'none'), [['borderWidth', [0, 0, 0, 0]]]);
  assert.deepEqual(set('uiview', 'border', 0), [['borderWidth', [0, 0, 0, 0]]]);
  assert.deepEqual(set('uiview', 'border', 'thin solid'), [['borderWidth', [1, 1, 1, 1]]]);
  assert.deepEqual(set('uiview', 'border', 'solid red')[0][1], [3, 3, 3, 3]);
  assert.deepEqual(set('uiview', 'borderBottom', '2px solid red', { borderWidth: [1, 1, 1, 1] }),
    [['borderWidth', [1, 1, 2, 1]], ['borderColor', [[0, 0, 0, 1], [0, 0, 0, 1], [1, 0, 0, 1], [0, 0, 0, 1]]]]);
  assert.deepEqual(one('uiview', 'borderWidth', '1px 2px'), [1, 2, 1, 2]);
  assert.deepEqual(one('uiview', 'borderWidth', 'thick'), [5, 5, 5, 5]);
  assert.deepEqual(one('uiview', 'borderColor', 'red blue'), [[1, 0, 0, 1], [0, 0, 1, 1], [1, 0, 0, 1], [0, 0, 1, 1]]);
  assert.deepEqual(one('uiview', 'borderTopColor', 'transparent'), [[0, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1]]);
  assert.deepEqual(one('uiview', 'borderLeftWidth', 4), [0, 0, 0, 4]);
  assert.deepEqual(set('uiview', 'borderStyle', 'none', { borderWidth: [2, 2, 2, 2] }), [['borderWidth', [0, 0, 0, 0]]]);
  assert.deepEqual(set('uiview', 'borderStyle', 'solid none', { borderWidth: [2, 2, 2, 2] }), [['borderWidth', [2, 0, 2, 0]]]);
  assert.deepEqual(set('uiview', 'borderTopStyle', 'none', { borderWidth: [2, 2, 2, 2] }), [['borderWidth', [0, 2, 2, 2]]]);
  assert.deepEqual(set('uiview', 'borderStyle', 'solid', { borderWidth: [2, 2, 2, 2] }), []);
  refused('uiview', 'border', '1px dashed red', /a dashed border is not drawn here: a border is 'solid' or 'none'/);
  refused('uiview', 'border', '1px red', /has no style: write '1px solid #fff'/);
  refused('uiview', 'border', '1px 2px solid', /two widths/);
  refused('uiview', 'borderWidth', 300, /out of range: from 0 to 256/);
  refused('uiview', 'borderWidth', '10%', /use pixels \('12px' or 12\)$/);

  assert.deepEqual(one('uiview', 'borderRadius', 12), [12, 12, 12, 12]);
  assert.deepEqual(one('uiview', 'borderRadius', '50%'), [[50], [50], [50], [50]]);
  assert.deepEqual(one('uiview', 'borderRadius', '1px 2px'), [1, 2, 1, 2]);
  assert.deepEqual(one('uiview', 'borderRadius', '1px 2px 3px'), [1, 2, 3, 2]);
  assert.deepEqual(one('uiview', 'borderRadius', '1px 2px 3px 4px'), [1, 2, 3, 4]);
  assert.deepEqual(one('uiview', 'borderBottomLeftRadius', 9, { borderRadius: [1, 1, 1, 1] }), [1, 1, 1, 9]);
  refused('uiview', 'borderRadius', '10px / 20px', /the '\/' form/);
  refused('uiview', 'borderTopLeftRadius', '10px 20px', /two radii/);
});

test('shadows of boxes and of text', () => {
  near(one('uiview', 'boxShadow', '0 4px 12px rgba(0,0,0,0.4)')[0], [0, 4, 12, 0, 0, 0, 0, 0.4, 0]);
  near(one('uiview', 'boxShadow', 'inset 0 0 0 2px #fff')[0], [0, 0, 0, 2, 1, 1, 1, 1, 1]);
  near(one('uiview', 'boxShadow', 'red 1px 2px inset')[0], [1, 2, 0, 0, 1, 0, 0, 1, 1]);
  near(one('uiview', 'boxShadow', '1px 2px')[0], [1, 2, 0, 0, 0, 0, 0, 1, 0]);
  assert.equal(one('uiview', 'boxShadow', '0 1px 2px #000, 0 0 20px rgba(124,196,255,0.6)').length, 2);
  assert.deepEqual(one('uiview', 'boxShadow', 'none'), []);
  assert.deepEqual(one('uiview', 'boxShadow', null), []);
  refused('uiview', 'boxShadow', '1px 1px #000, 2px 2px #000, 3px 3px #000', /3 shadows: at most 2/);
  refused('uiview', 'boxShadow', '1px', /2 to 4 lengths/);
  refused('uiview', 'boxShadow', '0 0 -2px #000', /out of range/);
  refused('uiview', 'boxShadow', '0 2000px #000', /out of range: from -1024 to 1024/);
  refused('uiview', 'boxShadow', '1px red 2px', /written together/);

  near(one('uitext', 'textShadow', '0 1px 2px #000')[0], [0, 1, 2, 0, 0, 0, 1]);
  near(one('uitext', 'textShadow', '1px 1px', { color: [1, 0, 0, 1] })[0], [1, 1, 0, 1, 0, 0, 1]);
  refused('uitext', 'textShadow', 'inset 1px 1px #000', /is not a colour/);
  refused('uitext', 'textShadow', '1px 1px 1px 1px #000', /2 to 3 lengths/);
});

test('opacity and transform', () => {
  assert.equal(one('uiview', 'opacity', 0.5), 0.5);
  assert.equal(one('uiview', 'opacity', '0.25'), 0.25);
  assert.equal(one('uiview', 'opacity', '40%'), 0.4);
  refused('uiview', 'opacity', 1.5, /out of range: from 0 to 1/);
  refused('uiview', 'opacity', '150%', /out of range/);

  assert.deepEqual(one('uiview', 'transform', 'scale(1.04)'), [0, 0, 1.04, 1.04]);
  assert.deepEqual(one('uiview', 'transform', 'translate(10px, -2px)'), [10, -2, 1, 1]);
  assert.deepEqual(one('uiview', 'transform', 'translateY(-50%)'), [0, [-50], 1, 1]);
  assert.deepEqual(one('uiview', 'transform', 'translateX(4px) scale(2, 3)'), [4, 0, 2, 3]);
  assert.deepEqual(one('uiview', 'transform', 'scale(2) translate(10px, 5px)'), [20, 10, 2, 2]);
  assert.deepEqual(one('uiview', 'transform', 'scaleX(0.5) scaleY(150%)'), [0, 0, 0.5, 1.5]);
  assert.deepEqual(one('uiview', 'transform', 'none'), [0, 0, 1, 1]);
  assert.deepEqual(one('uiview', 'transform', null), [0, 0, 1, 1]);
  refused('uiview', 'transform', 'rotate(45deg)', /^panel: transform: rotate\(\) is not supported yet: turns of boxes come later/);
  refused('uiview', 'transform', 'skewX(10deg)', /not supported yet/);
  refused('uiview', 'transform', 'matrix(1, 0, 0, 1, 0, 0)', /matrix\(\) is not supported: translate\(\)/);
  refused('uiview', 'transform', 'translate(10px) translate(50%)', /by pixels and by a percent at once/);
  refused('uiview', 'transform', 'scale(-1)', /a mirror, below 0, is not supported/);
  refused('uiview', 'transform', 'scale(1, 2, 3)', /takes 1 or 2 values/);
  refused('uiview', 'transform', 'translate', /is not a transform's part/);
});

test('transitions', () => {
  assert.deepEqual(one('uiview', 'transition', 'transform 100ms ease-out'), [['transform', 100, 'ease-out', 0]]);
  assert.deepEqual(one('uiview', 'transition', 'background-color 0.15s ease-in-out 50ms, opacity 1s'),
    [['backgroundColor', 150, 'ease-in-out', 50], ['opacity', 1000, 'ease', 0]]);
  assert.deepEqual(one('uiview', 'transition', 'boxShadow 200ms linear'), [['boxShadow', 200, 'linear', 0]]);
  assert.deepEqual(one('uitext', 'transition', '-webkit-text-stroke 1s'), [['textStroke', 1000, 'ease', 0]]);
  assert.deepEqual(one('uiview', 'transition', 'opacity 1s, opacity 2s'), [['opacity', 2000, 'ease', 0]]);
  const every = one('uiview', 'transition', 'all 200ms');
  assert.deepEqual(every.map((t) => t[0]), ['backgroundColor', 'background', 'borderColor', 'boxShadow', 'opacity', 'transform']);
  assert.deepEqual(one('uiview', 'transition', 'none'), []);
  refused('uiview', 'transition', 'width 100ms', /'width' is not eased: a change of layout jumps; a transition eases background-color/);
  refused('uiview', 'transition', 'wobble 100ms', /'wobble' is not a prop/);
  refused('uiview', 'transition', 'color 100ms', /a uiview has no prop color to ease/);
  refused('uiview', 'transition', 'opacity 100ms cubic-bezier(0.1, 0.7, 1, 0.1)', /the easings are linear, ease, ease-in, ease-out, ease-in-out/);
  refused('uiview', 'transition', 'opacity 100ms steps(4)', /the easings are/);
  refused('uiview', 'transition', 'opacity 61s', /out of range: from 0 to 60s/);
  refused('uiview', 'transition', 'opacity 1s, , transform 1s', /empty part/);
  // 'all' on a uitext is every eased prop it takes, as many as the wire allows.
  assert.equal(one('uitext', 'transition', 'all 200ms').length, PANEL_EASED_COUNT);
});

test('text', () => {
  assert.equal(one('uitext', 'value', 'High scores'), 'High scores');
  assert.equal(one('uitext', 'value', 42), '42');
  assert.equal(one('uitext', 'value', 'calc(1) inherit !important'), 'calc(1) inherit !important');
  assert.equal(one('uitext', 'value', 'x'.repeat(1000)).length, 1000);
  refused('uitext', 'value', 'x'.repeat(1001), /1001 characters: at most 1000/);
  refused('uitext', 'value', {}, /is not a text/);
  assert.equal(one('uitext', 'fontSize', 28), 28);
  assert.equal(one('uitext', 'fontSize', '18px'), 18);
  refused('uitext', 'fontSize', '1.2em', /use pixels/);
  refused('uitext', 'fontSize', 0, /out of range: from 1 to 512/);
  assert.equal(one('uitext', 'fontWeight', 'bold'), 700);
  assert.equal(one('uitext', 'fontWeight', 'normal'), 400);
  assert.equal(one('uitext', 'fontWeight', '600'), 600);
  refused('uitext', 'fontWeight', 'bolder', /write the weight/);
  refused('uitext', 'fontWeight', 950, /out of range/);
  assert.equal(one('uitext', 'fontStyle', 'italic'), 'italic');
  assert.equal(one('uitext', 'fontStyle', 'oblique'), 'italic');
  assert.equal(one('uitext', 'fontFamily', 'ui-monospace, Menlo, monospace'), 'monospace');
  assert.equal(one('uitext', 'fontFamily', '"JetBrains Mono", Consolas'), 'monospace');
  assert.equal(one('uitext', 'fontFamily', 'Georgia, "Times New Roman", serif'), 'serif');
  assert.equal(one('uitext', 'fontFamily', 'serif'), 'serif');
  assert.equal(one('uitext', 'fontFamily', 'system-ui, sans-serif'), 'sans-serif');
  assert.equal(one('uitext', 'fontFamily', 'Inter, Georgia'), 'sans-serif');
  assert.equal(one('uitext', 'fontFamily', 'Fancy Display'), 'sans-serif');
  assert.equal(one('uitext', 'lineHeight', 1.4), 1.4);
  assert.equal(one('uitext', 'lineHeight', 'normal'), 1.2);
  assert.equal(one('uitext', 'lineHeight', '150%'), 1.5);
  assert.equal(one('uitext', 'lineHeight', '24px', { fontSize: 16 }), 1.5);
  assert.equal(all('uitext', { fontSize: 20, lineHeight: '30px' }).lineHeight, 1.5);
  refused('uitext', 'lineHeight', 10, /out of range: from 0.5 to 4/);
  refused('uitext', 'lineHeight', '100px', /out of range: from 0.5 to 4 times the font size/);
  assert.equal(one('uitext', 'letterSpacing', '0.1em', { fontSize: 20 }), 2);
  assert.equal(one('uitext', 'letterSpacing', '-1px'), -1);
  assert.equal(one('uitext', 'letterSpacing', 'normal'), 0);
  assert.equal(one('uitext', 'textAlign', 'center'), 'center');
  assert.equal(one('uitext', 'textAlign', 'start'), 'left');
  assert.equal(one('uitext', 'textAlign', 'end'), 'right');
  refused('uitext', 'textAlign', 'justify', /'justify' is not supported: 'left', 'center' or 'right'/);
  assert.equal(one('uitext', 'textTransform', 'uppercase'), 'uppercase');
  assert.equal(one('uitext', 'whiteSpace', 'pre-wrap'), 'pre-wrap');
  refused('uitext', 'whiteSpace', 'pre', /'pre-wrap' keeps the spaces/);
  assert.equal(one('uitext', 'maxLines', 2), 2);
  assert.equal(one('uitext', 'maxLines', 'none'), null);
  assert.deepEqual(set('uitext', 'WebkitLineClamp', 3), [['maxLines', 3], ['textOverflow', 'ellipsis']]);
  assert.deepEqual(set('uitext', 'lineClamp', '2'), [['maxLines', 2], ['textOverflow', 'ellipsis']]);
  refused('uitext', 'maxLines', 0, /out of range/);
  assert.equal(one('uitext', 'textOverflow', 'ellipsis'), 'ellipsis');
  assert.deepEqual(one('uitext', 'textStroke', '2px #000'), [2, 0, 0, 0, 1]);
  assert.deepEqual(one('uitext', 'WebkitTextStroke', 'red 1px'), [1, 1, 0, 0, 1]);
  assert.deepEqual(one('uitext', 'textStroke', '3px', { color: [0, 1, 0, 1] }), [3, 0, 1, 0, 1]);
  assert.deepEqual(one('uitext', 'textStroke', 'none'), [0, 0, 0, 0, 0]);
  assert.deepEqual(one('uitext', 'WebkitTextStrokeWidth', 4, { textStroke: [1, 1, 0, 0, 1] }), [4, 1, 0, 0, 1]);
  assert.deepEqual(one('uitext', 'WebkitTextStrokeColor', 'blue', { textStroke: [2, 1, 0, 0, 1] }), [2, 0, 0, 1, 1]);
  refused('uitext', 'textStroke', '100px #000', /out of range: from 0 to 64/);
});

test('the panel: space, size, billboard, pivot, anchor, offset, interaction', () => {
  assert.equal(one('ui', 'space', 'screen'), 'screen');
  assert.equal(one('ui', 'size', 0.005), 0.005);
  refused('ui', 'size', 1, /out of range: from 0.0005 to 0.1/);
  assert.equal(one('ui', 'billboard', 'y'), 'y');
  assert.deepEqual(one('ui', 'pivot', 'top-right'), [1, 0]);
  assert.deepEqual(one('ui', 'pivot', 'bottom left'), [0, 1]);
  assert.deepEqual(one('ui', 'pivot', 'center'), [0.5, 0.5]);
  assert.deepEqual(one('ui', 'pivot', 'top'), [0.5, 0]);
  assert.deepEqual(one('ui', 'pivot', 'right'), [1, 0.5]);
  assert.deepEqual(one('ui', 'anchor', [1, 0]), [1, 0]);
  assert.deepEqual(one('ui', 'anchor', 'bottom-center'), [0.5, 1]);
  refused('ui', 'anchor', [2, 0], /out of range: from 0 to 1/);
  refused('ui', 'pivot', 'middle', /is not a place/);
  refused('ui', 'pivot', 'top-bottom', /is not a place/);
  assert.deepEqual(one('ui', 'offset', [-16, 16]), [-16, 16]);
  assert.deepEqual(one('ui', 'offset', ['-16px', '8px']), [-16, 8]);
  assert.deepEqual(one('ui', 'offset', '4px 2px'), [4, 2]);
  refused('ui', 'offset', [1], /is not an offset/);
  assert.equal(one('ui', 'interaction', 'reticle'), 'reticle');
  refused('ui', 'interaction', 'touch', /is not one of 'cursor', 'reticle'/);
  assert.equal(one('ui', 'pointerEvents', false), 'none');
  assert.equal(one('uiview', 'pointerEvents', 'none'), 'none');
  assert.equal(one('uiview', 'pointerEvents', true), 'auto');
  assert.equal(one('uiview', 'disabled', true), true);
  refused('uiview', 'disabled', 'yes', /is not true or false/);
  // The design's own example panel reads whole.
  const board = all('ui', { width: 400, padding: 16, gap: 8, backgroundColor: 'rgba(10, 14, 20, 0.85)', borderRadius: 12 });
  assert.deepEqual(board.padding, [16, 16, 16, 16]);
  const hud = all('ui', { space: 'screen', anchor: [1, 0], pivot: 'top-right', offset: [-16, 16], padding: 12, backgroundColor: 'rgba(0, 0, 0, 0.5)', borderRadius: 8 });
  assert.deepEqual(hud.pivot, [1, 0]);
});

test('a picture', () => {
  assert.equal(one('uiimage', 'src', 7), 7);
  assert.equal(one('uiimage', 'src', null), null);
  assert.equal(one('uiimage', 'objectFit', 'cover'), 'cover');
  assert.deepEqual(one('uiimage', 'borderRadius', '50%'), [[50], [50], [50], [50]]);
});

test('states: hover, active, disabledStyle', () => {
  const button = all('uiview', {
    height: 48, borderRadius: 10, background: 'linear-gradient(#a5d6ff, #7cc4ff)', justifyContent: 'center', alignItems: 'center',
    boxShadow: '0 4px 12px rgba(0,0,0,0.4)', transition: 'transform 100ms ease-out', padding: 4,
    hover: { transform: 'scale(1.04)', paddingTop: 10, backgroundColor: '#fff' }, active: { transform: 'scale(0.97)' },
    disabledStyle: { opacity: 0.5 },
  });
  assert.deepEqual(button.hover.transform, [0, 0, 1.04, 1.04]);
  assert.deepEqual(button.hover.paddingTop, undefined);
  assert.deepEqual(button.hover.padding, [10, 4, 4, 4], 'a longhand in a state reads the node\'s own sides');
  assert.deepEqual(button.active, { transform: [0, 0, 0.97, 0.97] });
  assert.deepEqual(button.disabledStyle, { opacity: 0.5 });
  assert.deepEqual(one('uiview', 'hover', { padding: 2, paddingLeft: 9 }), { padding: [2, 2, 2, 9] });
  assert.deepEqual(one('uiview', 'hover', null), {});
  assert.deepEqual(one('uitext', 'hover', { color: 'red', textShadow: '0 0 4px #fff' }).color, [1, 0, 0, 1]);
  refused('uiview', 'hover', { hover: {} }, /^panel: hover\.hover: a state cannot hold hover: states are not held in states/);
  refused('uiview', 'hover', { transition: 'opacity 1s' }, /a state cannot hold transition/);
  refused('uitext', 'hover', { value: 'x' }, /a state cannot hold value/);
  refused('uiview', 'hover', { paddingTop: '12pt' }, /^panel: hover\.paddingTop: '12pt' is not a length/);
  refused('uiview', 'hover', { colour: 'red' }, /a uiview has no prop 'colour'/);
  refused('uiview', 'hover', 'red', /is not a style: a plain object of props/);
  refused('uiview', 'hover', [], /is not a style/);
  const many = {};
  for (let i = 0; i < 65; i += 1) many[`x${i}`] = 1;
  refused('uiview', 'hover', many, /at most 64/);
});

test('names: unknown, misspelled, of another kind, and those a kind takes', () => {
  refused('uitext', 'colour', 'red', /^panel: a uitext has no prop 'colour' \(did you mean 'color'\?\)$/);
  refused('uiview', 'wobble', 1, /^panel: a uiview has no prop 'wobble'$/);
  refused('uiview', 'fontSize', 12, /^panel: a uiview has no prop 'fontSize': it is a uitext's$/);
  refused('uiview', 'color', 'red', /it is a uitext's/);
  refused('uiview', 'anchor', [0, 0], /it is a ui's \(the panel's own\)/);
  refused('uiview', 'src', 1, /a uiimage's/);
  refused('uiview', 'background-color', 'red', /camelCase: 'backgroundColor', not 'background-color'/);
  refused('uitext', '-webkit-line-clamp', 2, /'WebkitLineClamp'/);
  refused('uiview', 'gridTemplateColumns', '1fr', /grid is not supported/);
  refused('uiview', 'filter', 'blur(2px)', /filters are not supported/);
  refused('uiview', 'className', 'x', /spreading it/);
  refused('uiview', 'opacity', undefined, /is not a value it takes/);
  assert.equal(one('uiview', 'width', undefined), null);
  refused('uiview', 'padding', null, /is not a value it takes/);
  refused('nope', 'width', 1, /is not a kind of node/);
  for (const name of ['position', 'top', 'left', 'inset']) refused('ui', name, 0, /a ui has no prop .*: it stands where it is in the scene/);

  const ui = css.names('ui');
  const view = css.names('uiview');
  const text = css.names('uitext');
  const image = css.names('uiimage');
  for (const name of ['position', 'rotation', 'scale', 'visible', 'top', 'inset', 'value', 'color']) assert.ok(!ui.includes(name), `ui: ${name}`);
  for (const name of ['space', 'size', 'billboard', 'pivot', 'anchor', 'offset', 'interaction', 'padding', 'hover']) assert.ok(ui.includes(name), `ui: ${name}`);
  for (const name of ['padding', 'paddingTop', 'border', 'borderTopColor', 'borderTopLeftRadius', 'gap', 'flex', 'position', 'top', 'hover', 'disabledStyle', 'pointerEvents']) assert.ok(view.includes(name), `uiview: ${name}`);
  for (const name of ['value', 'color', 'fontSize', 'WebkitLineClamp', 'lineClamp', 'WebkitTextStroke', 'textStroke']) assert.ok(text.includes(name), `uitext: ${name}`);
  for (const name of ['value', 'color', 'space', 'src']) assert.ok(!view.includes(name), `uiview: ${name}`);
  assert.ok(image.includes('src') && image.includes('objectFit') && !image.includes('value'));
  // Every name a kind takes is one that set takes for it.
  for (const kind of wire.PANEL_KINDS) {
    for (const name of css.names(kind)) {
      try { css.set(kind, {}, name, 'zzz'); } catch (error) { assert.doesNotMatch(error.message, /has no prop/, `${kind}.${name}`); }
    }
  }
});

test('readAll reads in order, and a program\'s whole style keeps every rule', () => {
  const props = all('uitext', {
    value: 'Play', fontSize: 18, fontWeight: 600, color: '#06121d', lineHeight: '27px', letterSpacing: '0.05em',
    textShadow: '0 1px 0 rgba(255,255,255,0.3)', textStroke: '1px', maxLines: 1, textOverflow: 'ellipsis', fontFamily: 'Inter, sans-serif',
    margin: '0 4px', opacity: '90%', transition: 'color 150ms, opacity 150ms',
  });
  assert.equal(props.lineHeight, 1.5);
  assert.ok(Math.abs(props.letterSpacing - 0.9) < 1e-9);
  near(props.textStroke, [1, 6 / 255, 0x12 / 255, 0x1d / 255, 1]);
  assert.deepEqual(plain(css.readAll('uiview', null)), {});
  assert.throws(() => css.readAll('uiview', 'padding: 4px'), /props are an object/);
});

test('whatever a program writes, what comes out keeps its rule or is refused', () => {
  const samples = [0, 1, -1, 0.5, 12, 99999, -99999, NaN, Infinity, true, false, null, undefined, '', ' ', '0', '12px', '-12px', '50%',
    '-50%', '2000%', 'auto', 'none', 'normal', 'red', '#fff', 'transparent', 'rgba(0,0,0,.5)', '1px solid red', '1px 2px 3px 4px',
    'linear-gradient(red, blue)', 'radial-gradient(red, blue)', '0 0 4px red', 'scale(2)', 'translate(50%, 10px)', 'all 1s',
    'opacity 1s linear 2s', 'center', 'top-left', 'bold', '16 / 9', '1 1 0', 'row wrap', 'ellipsis', 'x'.repeat(1500),
    '((((', '))))', '(()', 'rgb(', '#', '%', 'px', '1e3px', '1e400px', '-0', '+3px', [1, 2], [0.5, 0.5], ['1px'], {}, { opacity: 1 }];
  let given = 0;
  for (const kind of wire.PANEL_KINDS) {
    for (const name of css.names(kind)) {
      for (const value of samples) {
        let pairs;
        try { pairs = css.set(kind, {}, name, value); } catch (error) {
          assert.match(error.message, /^panel: /, `${kind}.${name} = ${String(value).slice(0, 40)}`);
          continue;
        }
        kept(kind, pairs);
        given += 1;
      }
    }
  }
  assert.ok(given > 200);
});
