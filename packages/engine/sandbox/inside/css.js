// What a program writes as CSS for its panels, read into the plain values the wire carries (rule 13 of
// ../wire.ts, `PANEL_PROPS`). Only those values cross: no CSS text, no colour name, no string but the names
// of the wire's fixed sets and the text of a `uitext`.
//
// A classic script of the sandbox worker and of the host's child. It leaves one function behind:
//
//   __mv_css(wire) -> { set(kind, props, name, value), readAll(kind, writes), names(kind) }
//
// `wire` is APP_TABLES of ../wire.ts.
//
//   set(kind, props, name, value)   one write of a program, `name` in camelCase as a style object in a
//                                   page has it, `value` as CSS writes it (a bare number is pixels). `props`
//                                   is what the node holds now, as it crosses; it is only read. Gives the
//                                   wire's props to set, as [name, value] pairs: a shorthand may set several,
//                                   and a longhand of one side (`paddingTop`) gives the whole four sides.
//   readAll(kind, writes)           the writes of one object, in order, from nothing: the props as they cross.
//   names(kind)                     every name a node of that kind takes, shorthands and aliases too. Of a
//                                   `ui`, `position`, `rotation`, `scale` and `visible` stay its Object3D's,
//                                   and the place of a box in what holds it (`top`, `inset` ...) means nothing.
//
// What cannot be read throws an Error whose message the author reads at their own line: what is wrong and
// what is taken instead. Nothing is ever read into something else than CSS would draw: what is not
// supported is said so. Every value given keeps its rule (../panelRules.ts), which the tests hold.
//
// The text is a stranger's, though only in their own sandbox: every string is at most MAX_CHARS long, read
// by plain scans from left to right, and every list has a bound.
self.__mv_css = function (wire) {
  'use strict';
  const { PANEL_KINDS, PANEL_PROPS, PANEL_LIMITS, PANEL_EASINGS, PANEL_EASED } = wire;
  const own = (table, key) => Object.prototype.hasOwnProperty.call(table, key);

  /** The longest CSS text read. */
  const MAX_CHARS = 2000;
  /** As the wire's rules say them (../panelRules.ts). */
  const MAX_TRANSITIONS = wire.PANEL_EASED.length;
  const MAX_SHADOWS = 2;
  const MAX_STOPS = 4;
  const PERCENT = 1000;
  const SHADOW_REACH = 1024;
  const TRANSLATE = 16384;
  const MAX_SCALE = 100;
  const MAX_STROKE = 64;
  const MAX_MS = 60000;
  /** The most writes a state (`hover` ...) may hold. */
  const MAX_STATE_KEYS = 64;
  /** The font size a `uitext` has until one is set, to read `em` and pixels of a line height by. */
  const FONT_SIZE = 16;
  const BLACK = [0, 0, 0, 1];
  const WHITE = [1, 1, 1, 1];

  // ---- messages ----

  function wrong(at, message) {
    return new Error(`panel: ${at}: ${message}`);
  }

  /** A value as a message shows it. */
  function shown(value) {
    if (typeof value === 'string') return `'${value.length > 60 ? `${value.slice(0, 57)}...` : value}'`;
    if (typeof value === 'number') return String(value);
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (Array.isArray(value)) return 'an array';
    return `a ${typeof value}`;
  }

  // ---- reading CSS text ----

  const white = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

  /** The CSS text of a value, trimmed and in lower case (CSS's names and units take any case). */
  function cssText(at, value, what) {
    if (typeof value !== 'string') throw wrong(at, `${shown(value)} is not ${what}`);
    return value.trim().toLowerCase();
  }

  /**
   * Splits CSS text where `sep` stands outside brackets: ',' and '/' give every piece trimmed, ' ' splits
   * at white space and drops what is empty.
   */
  function split(at, text, sep) {
    const out = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth < 0) throw wrong(at, `${shown(text)} has a ')' with no '(' before it`);
      } else if (depth === 0 && (sep === ' ' ? white(ch) : ch === sep)) {
        out.push(text.slice(start, i));
        start = i + 1;
      }
    }
    if (depth !== 0) throw wrong(at, `${shown(text)} has a '(' that is never closed`);
    out.push(text.slice(start));
    return sep === ' ' ? out.filter((piece) => piece !== '') : out.map((piece) => piece.trim());
  }

  const digit = (ch) => ch >= '0' && ch <= '9';
  const letter = (ch) => ch >= 'a' && ch <= 'z';

  /** A number and its unit ('', 'px', '%', 'deg' ...), as CSS writes a dimension, or null if it is none. */
  function dimension(token) {
    let i = 0;
    if (token[i] === '+' || token[i] === '-') i += 1;
    let digits = 0;
    while (i < token.length && digit(token[i])) { i += 1; digits += 1; }
    if (token[i] === '.') {
      i += 1;
      while (i < token.length && digit(token[i])) { i += 1; digits += 1; }
    }
    if (digits === 0) return null;
    if (token[i] === 'e' && (digit(token[i + 1] || '') || ((token[i + 1] === '+' || token[i + 1] === '-') && digit(token[i + 2] || '')))) {
      i += 2;
      while (i < token.length && digit(token[i])) i += 1;
    }
    const n = Number(token.slice(0, i));
    const unit = token.slice(i);
    if (!Number.isFinite(n)) return null;
    if (unit !== '%') for (let j = 0; j < unit.length; j += 1) if (!letter(unit[j])) return null;
    return { n, unit };
  }

  /** A function as CSS writes one, `name(arguments)`, or null if the token is none. */
  function call(at, token) {
    const open = token.indexOf('(');
    if (open <= 0) return null;
    if (!token.includes(')')) throw wrong(at, `${shown(token)} has a '(' that is never closed`);
    if (token[token.length - 1] !== ')') throw wrong(at, `${shown(token)} goes on after its ')'`);
    return { fn: token.slice(0, open), inside: token.slice(open + 1, -1).trim() };
  }

  // ---- lengths and numbers ----

  /**
   * A length: a number of pixels, 'Npx', a bare number in text, or a percent of what holds the box as `[n]`.
   * `auto` reads 'auto' as null; `percent` false takes pixels alone.
   */
  function lengthOf(at, value, min, max, { percent = true, auto = false } = {}) {
    let n;
    let isPercent = false;
    if (typeof value === 'number') n = value;
    else if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (auto && text === 'auto') return null;
      const d = dimension(text);
      if (d && (d.unit === '' || d.unit === 'px')) n = d.n;
      else if (d && d.unit === '%' && percent) { n = d.n; isPercent = true; }
    }
    if (n === undefined || !Number.isFinite(n)) {
      const ways = percent ? "use pixels ('12px' or 12) or a percent ('50%')" : "use pixels ('12px' or 12)";
      throw wrong(at, `${shown(value)} is not a length: ${ways}${auto ? ", or 'auto'" : ''}`);
    }
    if (isPercent) {
      const least = min < 0 ? -PERCENT : 0;
      if (n < least || n > PERCENT) throw wrong(at, `${shown(value)} is out of range: from ${least}% to ${PERCENT}%`);
      return [n];
    }
    if (n < min || n > max) throw wrong(at, `${shown(value)} is out of range: from ${min} to ${max} pixels`);
    return n;
  }

  /** A plain number, or one written as text with no unit; whole if `int`. */
  function numberOf(at, value, min, max, int = false) {
    let n = value;
    if (typeof value === 'string') {
      const d = dimension(value.trim());
      n = d && d.unit === '' ? d.n : NaN;
    }
    if (typeof n !== 'number' || !Number.isFinite(n)) throw wrong(at, `${shown(value)} is not a number`);
    if (int && !Number.isInteger(n)) throw wrong(at, `${shown(value)} is not a whole number`);
    if (n < min || n > max) throw wrong(at, `${shown(value)} is out of range: from ${min} to ${max}`);
    return n;
  }

  /** One of a fixed set of words, with CSS's other names for some of them (`aliases`). */
  function wordOf(at, value, words, aliases = {}) {
    const text = cssText(at, value, `one of ${words.map((w) => `'${w}'`).join(', ')}`);
    if (own(aliases, text)) return aliases[text];
    if (words.includes(text)) return text;
    throw wrong(at, `${shown(value)} is not one of ${words.map((w) => `'${w}'`).join(', ')}`);
  }

  /** A time as a transition takes it, in milliseconds: '150ms', '0.15s', or 0. Null if the token is no time. */
  function timeOf(token) {
    const d = dimension(token);
    if (!d) return null;
    if (d.unit === 'ms') return d.n;
    if (d.unit === 's') return d.n * 1000;
    if (d.unit === '' && d.n === 0) return 0;
    return null;
  }

  /** An angle in degrees: deg, grad, rad or turn, or a bare 0. Null if the token is no angle. */
  function angleOf(token) {
    const d = dimension(token);
    if (!d) return null;
    if (d.unit === 'deg') return d.n;
    if (d.unit === 'grad') return d.n * 0.9;
    if (d.unit === 'rad') return (d.n * 180) / Math.PI;
    if (d.unit === 'turn') return d.n * 360;
    if (d.unit === '' && d.n === 0) return 0;
    return null;
  }

  // ---- colours ----

  // Every colour CSS names, by name and #rrggbb.
  const NAMED = {};
  (
    'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 '
    + 'blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 '
    + 'chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b '
    + 'darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b '
    + 'darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f '
    + 'darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 '
    + 'deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 '
    + 'fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f '
    + 'grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa '
    + 'lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff '
    + 'lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a '
    + 'lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de '
    + 'lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa '
    + 'mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee '
    + 'mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa '
    + 'mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 '
    + 'orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee '
    + 'palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 '
    + 'purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 '
    + 'sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd '
    + 'slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 '
    + 'tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32'
  ).split(' ').forEach((word, i, all) => {
    if (i % 2 === 0) NAMED[word] = [0, 2, 4].map((at) => parseInt(all[i + 1].slice(at, at + 2), 16) / 255).concat(1);
  });

  const COLOUR_WAYS = "write it as CSS does: '#a5d6ff', 'rgba(0, 0, 0, 0.5)', 'hsl(210 80% 60%)' or a name such as 'white'";
  const HEX = '0123456789abcdef';

  /** A colour, as [r, g, b, a] from 0 to 1. */
  function colourOf(at, value) {
    const text = cssText(at, value, `a colour: ${COLOUR_WAYS}`);
    if (text === 'transparent') return [0, 0, 0, 0];
    if (text === 'currentcolor') throw wrong(at, 'currentColor is not known here: write the colour itself');
    if (text[0] === '#') {
      const digits = text.slice(1);
      if (![3, 4, 6, 8].includes(digits.length) || [...digits].some((ch) => !HEX.includes(ch))) {
        throw wrong(at, `${shown(value)} is not a colour: a hex colour has 3, 4, 6 or 8 digits, 0 to 9 and a to f`);
      }
      const short = digits.length <= 4;
      const channel = (i) => (short ? parseInt(digits[i] + digits[i], 16) : parseInt(digits.slice(i * 2, i * 2 + 2), 16)) / 255;
      const count = short ? digits.length : digits.length / 2;
      return [channel(0), channel(1), channel(2), count === 4 ? channel(3) : 1];
    }
    const fn = call(at, text);
    if (fn) {
      if (fn.inside.includes('(')) throw wrong(at, `${shown(value)}: calc(), var() and colours within colours are not supported: write the numbers`);
      if (fn.fn === 'rgb' || fn.fn === 'rgba') return rgbOf(at, value, fn.inside);
      if (fn.fn === 'hsl' || fn.fn === 'hsla') return hslOf(at, value, fn.inside);
      throw wrong(at, `${fn.fn}() is not a colour this reads: use '#rrggbb', rgb(), rgba(), hsl(), hsla() or a colour's name`);
    }
    if (own(NAMED, text)) return NAMED[text].slice();
    throw wrong(at, `${shown(value)} is not a colour: ${COLOUR_WAYS}`);
  }

  /** The colour a text is, or null. */
  function tryColour(text) {
    try { return colourOf('', text); } catch { return null; }
  }

  /** The three channels and the alpha of rgb() or hsl(), with commas or with spaces and '/ alpha'. */
  function channels(at, value, inside) {
    let parts;
    let alpha;
    if (inside.includes(',')) {
      parts = split(at, inside, ',');
      if (parts.length === 4) alpha = parts.pop();
    } else {
      const halves = split(at, inside, '/');
      if (halves.length > 2) throw wrong(at, `${shown(value)} has more than one '/'`);
      parts = split(at, halves[0], ' ');
      alpha = halves[1];
    }
    if (parts.length !== 3 || parts.some((part) => part === '') || alpha === '') {
      throw wrong(at, `${shown(value)} is not a colour: it takes three channels and maybe an alpha, as 'rgb(255 128 0 / 50%)' or 'rgba(255, 128, 0, 0.5)'`);
    }
    return { parts, a: alpha === undefined ? 1 : alphaOf(at, value, alpha) };
  }

  function alphaOf(at, value, token) {
    const d = dimension(token);
    if (d && d.unit === '' && d.n >= 0 && d.n <= 1) return d.n;
    if (d && d.unit === '%' && d.n >= 0 && d.n <= 100) return d.n / 100;
    throw wrong(at, `${shown(value)}: the alpha ${shown(token)} is not from 0 to 1 or 0% to 100%`);
  }

  function rgbOf(at, value, inside) {
    const { parts, a } = channels(at, value, inside);
    const rgb = parts.map((token) => {
      const d = dimension(token);
      if (d && d.unit === '' && d.n >= 0 && d.n <= 255) return d.n / 255;
      if (d && d.unit === '%' && d.n >= 0 && d.n <= 100) return d.n / 100;
      throw wrong(at, `${shown(value)}: the channel ${shown(token)} is not from 0 to 255 or 0% to 100%`);
    });
    return [rgb[0], rgb[1], rgb[2], a];
  }

  function hslOf(at, value, inside) {
    const { parts, a } = channels(at, value, inside);
    const d = dimension(parts[0]);
    const hue = d && d.unit === '' ? d.n : angleOf(parts[0]);
    if (hue === null) throw wrong(at, `${shown(value)}: the hue ${shown(parts[0])} is not an angle ('210' or '210deg')`);
    const [s, l] = parts.slice(1).map((token) => {
      const p = dimension(token);
      if (p && (p.unit === '%' || p.unit === '') && p.n >= 0 && p.n <= 100) return p.n / 100;
      throw wrong(at, `${shown(value)}: ${shown(token)} is not a percent from 0% to 100%`);
    });
    const h = (((hue % 360) + 360) % 360) / 30;
    const k = (n) => (n + h) % 12;
    const f = (n) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0), f(8), f(4), a];
  }

  // ---- the four sides and corners ----

  /** The 1 to 4 values of a shorthand: CSS text split at its spaces, a number, or an array of either. */
  function sidesOf(at, value, what) {
    let items;
    if (Array.isArray(value)) items = value.slice(0, 5);
    else if (typeof value === 'number') items = [value];
    else items = split(at, cssText(at, value, what), ' ');
    if (items.length < 1 || items.length > 4) throw wrong(at, `${shown(value)} has ${items.length} values: CSS takes 1 to 4`);
    return items;
  }

  /** CSS's way of four from fewer: top, right, bottom, left (or top left, top right, bottom right, bottom left). */
  const four = ([a, b = a, c = a, d = b]) => [a, b, c, d];

  const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];

  /** A prop's four values as the node holds them now, or `blank` four times. */
  function current(props, name, blank) {
    const held = props[name];
    return Array.isArray(held) && held.length === 4 ? held.slice() : [blank, blank, blank, blank];
  }

  // Whether a side of `inset` may be `auto`, CSS's way of leaving it to layout. The wire's rule for `inset`
  // says so (`null` in its rule); until it does, a side not written is 0 and 'auto' is refused.
  const INSET_AUTO = PANEL_PROPS.inset.rule.null === true;
  const INSET_UNSET = INSET_AUTO ? null : 0;

  function edgeOf(at, wireName, item) {
    const rule = PANEL_PROPS[wireName].rule;
    if (wireName === 'margin' && typeof item === 'string' && item.trim().toLowerCase() === 'auto') {
      throw wrong(at, "'auto' is not supported for margin: place a box with justifyContent, alignItems or alignSelf");
    }
    return lengthOf(at, item, rule.min, rule.max, { auto: wireName === 'inset' && INSET_AUTO });
  }

  function edges(wireName) {
    return (value, c) => [[wireName, four(sidesOf(c.at, value, 'a length or 1 to 4 of them').map((item) => edgeOf(c.at, wireName, item)))]];
  }

  function edge(wireName, index) {
    return (value, c) => {
      const all = current(c.props, wireName, wireName === 'inset' ? INSET_UNSET : 0);
      all[index] = edgeOf(c.at, wireName, value);
      return [[wireName, all]];
    };
  }

  function cornerOf(at, item) {
    if (typeof item === 'string' && split(at, item, ' ').length > 1) {
      throw wrong(at, `${shown(item)}: a corner with two radii (an ellipse) is not supported: one length for each corner`);
    }
    const rule = PANEL_PROPS.borderRadius.rule;
    return lengthOf(at, item, rule.min, rule.max);
  }

  function radii(value, c) {
    if (typeof value === 'string' && value.includes('/')) {
      throw wrong(c.at, `${shown(value)}: the '/' form (corners as ellipses) is not supported: one length for each corner`);
    }
    return [['borderRadius', four(sidesOf(c.at, value, 'a length or 1 to 4 of them').map((item) => cornerOf(c.at, item)))]];
  }

  function radius(index) {
    return (value, c) => {
      const all = current(c.props, 'borderRadius', 0);
      all[index] = cornerOf(c.at, value);
      return [['borderRadius', all]];
    };
  }

  // ---- borders ----

  const WIDTH_WORDS = { thin: 1, medium: 3, thick: 5 };
  const STYLE_WORDS = ['dashed', 'dotted', 'double', 'groove', 'ridge', 'inset', 'outset'];

  function borderWidthOf(at, item) {
    if (typeof item === 'string' && own(WIDTH_WORDS, item.trim().toLowerCase())) return WIDTH_WORDS[item.trim().toLowerCase()];
    const rule = PANEL_PROPS.borderWidth.rule;
    return lengthOf(at, item, rule.min, rule.max, { percent: false });
  }

  /** 'solid' or 'none' ('hidden' is none). */
  function borderStyleOf(at, item) {
    const text = cssText(at, item, "a border's style: 'solid' or 'none'");
    if (text === 'solid') return 'solid';
    if (text === 'none' || text === 'hidden') return 'none';
    if (STYLE_WORDS.includes(text)) throw wrong(at, `a ${text} border is not drawn here: a border is 'solid' or 'none'`);
    throw wrong(at, `${shown(item)} is not a border's style: 'solid' or 'none'`);
  }

  /**
   * The `border` shorthand of all sides or one: '1px solid #fff', in any order, or 'none' or 0. A border with
   * no style is none in CSS and draws nothing, so one written with a width and no style is refused rather
   * than read as nothing. Without a colour, the colour stays as it is (CSS's would be the text's colour,
   * which a box has not).
   */
  function borderOf(at, value) {
    if (value === 0 || (typeof value === 'string' && (value.trim() === '0' || value.trim().toLowerCase() === 'none'))) return { width: 0, colour: undefined };
    const tokens = split(at, cssText(at, value, "a border: '1px solid #fff'"), ' ');
    if (tokens.length > 3) throw wrong(at, `${shown(value)} has more than a width, a style and a colour`);
    let width;
    let style;
    let colour;
    for (const token of tokens) {
      if (token === 'solid' || token === 'none' || token === 'hidden' || STYLE_WORDS.includes(token)) {
        if (style !== undefined) throw wrong(at, `${shown(value)} has two styles`);
        style = borderStyleOf(at, token);
      } else if (own(WIDTH_WORDS, token) || dimension(token)) {
        if (width !== undefined) throw wrong(at, `${shown(value)} has two widths`);
        width = borderWidthOf(at, token);
      } else {
        if (colour !== undefined) throw wrong(at, `${shown(value)} has two colours`);
        colour = colourOf(at, token);
      }
    }
    if (style === undefined) {
      if (width === 0) return { width: 0, colour };
      throw wrong(at, `${shown(value)} has no style: write '1px solid #fff' (in CSS a border with no style is none, and draws nothing)`);
    }
    return { width: style === 'none' ? 0 : width === undefined ? WIDTH_WORDS.medium : width, colour };
  }

  /** `border`, or one side of it if `index` is given. */
  function border(index) {
    return (value, c) => {
      const { width, colour } = borderOf(c.at, value);
      const widths = current(c.props, 'borderWidth', 0);
      const colours = current(c.props, 'borderColor', BLACK);
      for (let i = 0; i < 4; i += 1) {
        if (index !== undefined && i !== index) continue;
        widths[i] = width;
        if (colour) colours[i] = colour;
      }
      return colour ? [['borderWidth', widths], ['borderColor', colours]] : [['borderWidth', widths]];
    };
  }

  function borderWidths(value, c) {
    return [['borderWidth', four(sidesOf(c.at, value, 'a width or 1 to 4 of them').map((item) => borderWidthOf(c.at, item)))]];
  }

  function borderColours(value, c) {
    return [['borderColor', four(sidesOf(c.at, value, 'a colour or 1 to 4 of them').map((item) => colourOf(c.at, item)))]];
  }

  /**
   * `borderStyle`: 'none' takes the border of those sides away; 'solid' leaves them as they are. (In CSS a
   * solid border with no width written is 3 pixels wide; here a width is what is written, 0 until it is.)
   */
  function borderStyles(index) {
    return (value, c) => {
      const styles = index === undefined ? four(sidesOf(c.at, value, "'solid' or 'none', or 1 to 4 of them").map((item) => borderStyleOf(c.at, item))) : null;
      const one = index === undefined ? null : borderStyleOf(c.at, value);
      const widths = current(c.props, 'borderWidth', 0);
      let changed = false;
      for (let i = 0; i < 4; i += 1) {
        const style = styles ? styles[i] : i === index ? one : 'solid';
        if (style === 'none' && widths[i] !== 0) { widths[i] = 0; changed = true; }
      }
      return changed ? [['borderWidth', widths]] : [];
    };
  }

  function borderSide(wireName, index, read) {
    return (value, c) => {
      const all = current(c.props, wireName, wireName === 'borderColor' ? BLACK : 0);
      all[index] = read(c.at, value);
      return [[wireName, all]];
    };
  }

  // ---- backgrounds ----

  /** Where `to top right` and the like point, as CSS's angles. A corner is taken as if the box were square. */
  function sideAngle(at, text) {
    const words = split(at, text, ' ').slice(1);
    let x = 0;
    let y = 0;
    for (const word of words) {
      if ((word === 'left' || word === 'right') && x === 0) x = word === 'left' ? -1 : 1;
      else if ((word === 'top' || word === 'bottom') && y === 0) y = word === 'top' ? -1 : 1;
      else throw wrong(at, `${shown(text)} is not a direction: 'to right', 'to bottom left' and the like`);
    }
    if (words.length === 0) throw wrong(at, `${shown(text)} is not a direction: 'to right', 'to bottom left' and the like`);
    return (((Math.atan2(x, -y) * 180) / Math.PI) + 360) % 360;
  }

  const GRADIENT_WAYS = "linear-gradient(180deg, #a5d6ff, #7cc4ff 60%) or radial-gradient(#fff, #000)";

  /**
   * A gradient: linear at an angle (CSS's default is to the bottom, 180 degrees) or radial from the middle,
   * of 2 to 4 stops, each a colour and where along it, as a percent. Stops with no place are spread evenly,
   * as CSS does.
   */
  function gradientOf(at, value) {
    const text = cssText(at, value, `a gradient: ${GRADIENT_WAYS}`);
    const fn = call(at, text);
    if (!fn) throw wrong(at, `${shown(value)} is not a gradient: ${GRADIENT_WAYS}`);
    if (fn.fn.startsWith('repeating-')) throw wrong(at, `repeating gradients are not supported: ${GRADIENT_WAYS}`);
    if (fn.fn !== 'linear-gradient' && fn.fn !== 'radial-gradient') throw wrong(at, `${fn.fn}() is not supported: ${GRADIENT_WAYS}`);
    if (fn.inside.length === 0) throw wrong(at, `${shown(value)} has no stops`);
    const args = split(at, fn.inside, ',');
    if (args.length > MAX_STOPS + 1) throw wrong(at, `${shown(value)} has more than ${MAX_STOPS} stops`);
    if (args.some((arg) => arg === '')) throw wrong(at, `${shown(value)} has an empty part between its commas`);
    let angle = 180;
    let first = 0;
    if (fn.fn === 'linear-gradient') {
      if (args[0] === 'to' || args[0].startsWith('to ')) { angle = sideAngle(at, args[0]); first = 1; }
      else {
        const turned = angleOf(args[0]);
        if (turned !== null) { angle = turned; first = 1; }
      }
    } else {
      angle = 0;
      if (tryColour(split(at, args[0], ' ')[0]) === null) { radialShape(at, args[0]); first = 1; }
    }
    return { g: fn.fn === 'linear-gradient' ? 'linear' : 'radial', angle: ((angle % 360) + 360) % 360, stops: stopsOf(at, value, args.slice(first)) };
  }

  /** What a radial gradient may say of its shape: CSS's default alone, an ellipse from the middle to the corners. */
  function radialShape(at, text) {
    const words = split(at, text, ' ');
    let i = 0;
    while (i < words.length && (words[i] === 'ellipse' || words[i] === 'farthest-corner')) i += 1;
    if (words[i] === 'at') {
      const centre = words.slice(i + 1).join(' ');
      if (centre === 'center' || centre === 'center center' || centre === '50% 50%') i = words.length;
    }
    if (i !== words.length) {
      throw wrong(at, `${shown(text)}: a radial gradient here is CSS's default, an ellipse from the middle to the corners, as radial-gradient(#fff, #000); circles, sizes and other centres are not supported`);
    }
  }

  function stopsOf(at, value, args) {
    const stops = [];
    for (const arg of args) {
      const tokens = split(at, arg, ' ');
      let colour = null;
      const places = [];
      for (const token of tokens) {
        const d = dimension(token);
        if (d) {
          if (d.unit !== '%' && !(d.unit === '' && d.n === 0)) throw wrong(at, `${shown(token)}: a stop's place is a percent here, as '50%'`);
          places.push(d.n / 100);
        } else if (colour) throw wrong(at, `${shown(arg)} has two colours`);
        else colour = colourOf(at, token);
      }
      if (!colour) throw wrong(at, `${shown(arg)}: a colour hint, a place with no colour, is not supported`);
      if (places.length > 2) throw wrong(at, `${shown(arg)} has more than two places`);
      if (places.length === 0) stops.push([colour, null]);
      for (const place of places) stops.push([colour, place]);
    }
    if (stops.length < 2 || stops.length > MAX_STOPS) throw wrong(at, `${shown(value)} has ${stops.length} stops: a gradient has 2 to ${MAX_STOPS}`);
    // CSS's way with the places: the first is 0 and the last 1 unless written, none is before the one before
    // it, and those not written are spread evenly between those that are.
    if (stops[0][1] === null) stops[0][1] = 0;
    if (stops[stops.length - 1][1] === null) stops[stops.length - 1][1] = 1;
    let most = 0;
    for (const stop of stops) if (stop[1] !== null) most = stop[1] = Math.max(stop[1], most);
    for (let i = 1; i < stops.length; i += 1) {
      if (stops[i][1] !== null) continue;
      let j = i;
      while (stops[j][1] === null) j += 1;
      const from = stops[i - 1][1];
      const step = (stops[j][1] - from) / (j - i + 1);
      for (let k = i; k < j; k += 1) stops[k][1] = from + step * (k - i + 1);
    }
    for (const stop of stops) if (stop[1] < 0 || stop[1] > 1) throw wrong(at, `${shown(value)}: a stop's place is from 0% to 100% here`);
    return stops.map(([colour, place]) => [colour[0], colour[1], colour[2], colour[3], place]);
  }

  const isGradient = (token) => token.endsWith(')') && token.includes('-gradient(');

  /** `background`: a colour, a gradient, both (the colour under it) or 'none'. Images are not supported. */
  function background(value, c) {
    const text = cssText(c.at, value, `a colour or a gradient: '#0a0e14' or ${GRADIENT_WAYS}`);
    if (text === 'none') return [['background', null], ['backgroundColor', null]];
    if (split(c.at, text, ',').length > 1) throw wrong(c.at, `${shown(value)}: a background is one layer here: one gradient, a colour, or both`);
    let gradient = null;
    let colour = null;
    for (const token of split(c.at, text, ' ')) {
      if (isGradient(token)) {
        if (gradient) throw wrong(c.at, `${shown(value)} has two gradients`);
        gradient = gradientOf(c.at, token);
      } else if (token.startsWith('url(')) throw wrong(c.at, 'a picture as a background is not supported: put a uiimage in the box');
      else {
        if (colour) throw wrong(c.at, `${shown(value)} has two colours, or something that is neither colour nor gradient`);
        colour = colourOf(c.at, token);
      }
    }
    return [['background', gradient], ['backgroundColor', colour && colour[3] === 0 ? null : colour]];
  }

  function backgroundColour(value, c) {
    const text = cssText(c.at, value, `a colour: ${COLOUR_WAYS}`);
    if (text === 'none' || text === 'transparent') return [['backgroundColor', null]];
    return [['backgroundColor', colourOf(c.at, value)]];
  }

  function backgroundImage(value, c) {
    const text = cssText(c.at, value, `a gradient: ${GRADIENT_WAYS}`);
    return [['background', text === 'none' ? null : gradientOf(c.at, text)]];
  }

  // ---- shadows ----

  /**
   * One shadow: `[inset] x y [blur [spread]] colour`, the lengths together and the rest on either side, as CSS
   * allows. `box` says it is a box's (spread and inset) rather than a text's. With no colour, `blank`.
   */
  function shadowOf(at, text, box, blank) {
    const lengths = [];
    let inset = 0;
    let colour = null;
    let closed = false;
    for (const token of split(at, text, ' ')) {
      if (token === 'inset' && box) {
        if (inset) throw wrong(at, `${shown(text)} says inset twice`);
        inset = 1;
        if (lengths.length) closed = true;
      } else if (dimension(token)) {
        if (closed) throw wrong(at, `${shown(text)}: a shadow's lengths are written together`);
        lengths.push(token);
      } else {
        if (colour) throw wrong(at, `${shown(text)} has two colours`);
        colour = colourOf(at, token);
        if (lengths.length) closed = true;
      }
    }
    const most = box ? 4 : 3;
    if (lengths.length < 2 || lengths.length > most) {
      throw wrong(at, `${shown(text)}: a shadow has 2 to ${most} lengths, ${box ? "x, y, blur and spread: '0 4px 12px rgba(0, 0, 0, 0.4)'" : "x, y and blur: '0 1px 2px #000'"}`);
    }
    const [x, y, blur = 0, spread = 0] = lengths.map((token, i) => lengthOf(at, token, i === 2 ? 0 : -SHADOW_REACH, SHADOW_REACH, { percent: false }));
    const [r, g, b, a] = colour || blank;
    return box ? [x, y, blur, spread, r, g, b, a, inset] : [x, y, blur, r, g, b, a];
  }

  function shadows(box) {
    const wireName = box ? 'boxShadow' : 'textShadow';
    return (value, c) => {
      const text = cssText(c.at, value, box ? "a shadow: '0 4px 12px rgba(0, 0, 0, 0.4)', or 'none'" : "a shadow: '0 1px 2px #000', or 'none'");
      if (text === 'none') return [[wireName, []]];
      const items = split(c.at, text, ',');
      if (items.length > MAX_SHADOWS) throw wrong(c.at, `${shown(value)} has ${items.length} shadows: at most ${MAX_SHADOWS}`);
      // CSS's shadow with no colour is the colour of the text; a box has none, and is given black.
      const blank = box ? BLACK : c.props.color || WHITE;
      return [[wireName, items.map((item) => shadowOf(c.at, item, box, blank))]];
    };
  }

  // ---- transform and transition ----

  const TURNS = ['rotate', 'rotatex', 'rotatey', 'rotatez', 'rotate3d', 'skew', 'skewx', 'skewy'];

  /**
   * `transform`: translate and scale, as many as are written, in CSS's order (each one after those before it
   * in the box's own frame), made into one move and one scale about the middle. A move in percent of the box
   * and one in pixels on the same axis cannot be one, and are refused.
   */
  function transform(value, c) {
    const at = c.at;
    const text = cssText(at, value, "a transform: 'translate(0, -2px) scale(1.04)', or 'none'");
    if (text === 'none') return [['transform', [0, 0, 1, 1]]];
    const tx = { px: 0, pct: 0 };
    const ty = { px: 0, pct: 0 };
    let sx = 1;
    let sy = 1;
    const tokens = split(at, text, ' ');
    if (tokens.length > 16) throw wrong(at, `${shown(value)} has more than 16 parts`);
    for (const token of tokens) {
      const fn = call(at, token);
      if (!fn) throw wrong(at, `${shown(token)} is not a transform's part: translate(), translateX(), translateY(), scale(), scaleX() or scaleY()`);
      if (TURNS.includes(fn.fn)) throw wrong(at, `${fn.fn}() is not supported yet: turns of boxes come later (a turned box is harder to point at)`);
      const args = fn.inside === '' ? [] : split(at, fn.inside, ',');
      const move = (axis, arg, scale) => {
        const n = lengthOf(at, arg, -TRANSLATE, TRANSLATE);
        if (Array.isArray(n)) axis.pct += n[0] * scale;
        else axis.px += n * scale;
      };
      const factor = (arg) => {
        const d = dimension(arg);
        const n = d && d.unit === '' ? d.n : d && d.unit === '%' ? d.n / 100 : NaN;
        if (!(n >= 0 && n <= MAX_SCALE)) throw wrong(at, `${shown(arg)} is not a scale from 0 to ${MAX_SCALE} (a mirror, below 0, is not supported)`);
        return n;
      };
      const count = (least, most) => {
        if (args.length < least || args.length > most) throw wrong(at, `${fn.fn}() takes ${least === most ? least : `${least} or ${most}`} value${most > 1 ? 's' : ''}`);
      };
      // Each part is after those before it: a move is scaled by the scale so far, and a scale multiplies it.
      if (fn.fn === 'translate') { count(1, 2); move(tx, args[0], sx); if (args[1] !== undefined) move(ty, args[1], sy); }
      else if (fn.fn === 'translatex') { count(1, 1); move(tx, args[0], sx); }
      else if (fn.fn === 'translatey') { count(1, 1); move(ty, args[0], sy); }
      else if (fn.fn === 'scale') { count(1, 2); const s = factor(args[0]); sx *= s; sy *= args[1] === undefined ? s : factor(args[1]); }
      else if (fn.fn === 'scalex') { count(1, 1); sx *= factor(args[0]); }
      else if (fn.fn === 'scaley') { count(1, 1); sy *= factor(args[0]); }
      else throw wrong(at, `${fn.fn}() is not supported: translate(), translateX(), translateY(), scale(), scaleX() and scaleY() are`);
    }
    const axis = (a, name) => {
      if (a.px !== 0 && a.pct !== 0) throw wrong(at, `${shown(value)} moves along ${name} by pixels and by a percent at once, which cannot be one move here: use one or the other`);
      if (a.pct !== 0) {
        if (Math.abs(a.pct) > PERCENT) throw wrong(at, `${shown(value)} moves by more than ${PERCENT}%`);
        return [a.pct];
      }
      if (Math.abs(a.px) > TRANSLATE) throw wrong(at, `${shown(value)} moves by more than ${TRANSLATE} pixels`);
      return a.px;
    };
    if (sx > MAX_SCALE || sy > MAX_SCALE) throw wrong(at, `${shown(value)} scales by more than ${MAX_SCALE}`);
    return [['transform', [axis(tx, 'x'), axis(ty, 'y'), sx, sy]]];
  }

  /** The eased props by CSS's own names, and those a style object writes. */
  const EASED_NAMES = {};
  for (const name of PANEL_EASED) {
    EASED_NAMES[name.toLowerCase()] = name;
    EASED_NAMES[name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)] = name;
  }
  EASED_NAMES['-webkit-text-stroke'] = 'textStroke';
  EASED_NAMES.webkittextstroke = 'textStroke';
  const kebab = (name) => name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);

  /**
   * `transition`: 'background-color 150ms ease-out, transform 100ms', each a prop that is eased (paint,
   * opacity and transform: a change of layout jumps), a time, an easing and a delay, as CSS writes them.
   * 'all' is every eased prop the kind takes. A prop named again takes the place of what was before.
   */
  function transition(value, c) {
    const at = c.at;
    const text = cssText(at, value, "a transition: 'background-color 150ms ease-out, transform 100ms', or 'none'");
    if (text === 'none') return [['transition', []]];
    const items = split(at, text, ',');
    if (items.length > 2 * MAX_TRANSITIONS) throw wrong(at, `${shown(value)} has more than ${MAX_TRANSITIONS} transitions`);
    const out = [];
    for (const item of items) {
      if (item === '') throw wrong(at, `${shown(value)} has an empty part between its commas`);
      let prop = null;
      let easing = null;
      const times = [];
      for (const token of split(at, item, ' ')) {
        const time = timeOf(token);
        if (PANEL_EASINGS.includes(token)) {
          if (easing) throw wrong(at, `${shown(item)} has two easings`);
          easing = token;
        } else if (time !== null) {
          if (times.length === 2) throw wrong(at, `${shown(item)} has more than a time and a delay`);
          if (time < 0 || time > MAX_MS) throw wrong(at, `${shown(token)} is out of range: from 0 to ${MAX_MS / 1000}s`);
          times.push(time);
        } else if (token.includes('(') || token.startsWith('step')) {
          throw wrong(at, `${shown(token)} is not supported: the easings are ${PANEL_EASINGS.join(', ')}`);
        } else {
          if (prop) throw wrong(at, `${shown(item)} names two props, or something that is not a time or an easing: write one transition as 'transform 100ms ease-out'`);
          prop = token;
        }
      }
      let props;
      if (prop === null || prop === 'all') props = PANEL_EASED.filter((name) => takes(c.kind, name));
      else {
        const name = EASED_NAMES[prop];
        if (!name) {
          const known = own(PANEL_PROPS, prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()));
          throw wrong(at, `${shown(prop)} ${known ? 'is not eased: a change of layout jumps' : 'is not a prop'}; a transition eases ${PANEL_EASED.map(kebab).join(', ')}`);
        }
        if (!takes(c.kind, name)) throw wrong(at, `a ${c.kind} has no prop ${kebab(name)} to ease`);
        props = [name];
      }
      for (const name of props) {
        const was = out.findIndex((one) => one[0] === name);
        if (was >= 0) out.splice(was, 1);
        out.push([name, times[0] || 0, easing || 'ease', times[1] || 0]);
      }
    }
    if (out.length > MAX_TRANSITIONS) {
      throw wrong(at, `${shown(value)} eases ${out.length} props: at most ${MAX_TRANSITIONS}${text.includes('all') ? `; 'all' is every one a ${c.kind} takes, so name them instead` : ''}`);
    }
    return [['transition', out]];
  }

  // ---- layout ----

  function size(wireName, none) {
    return (value, c) => {
      const rule = PANEL_PROPS[wireName].rule;
      if (typeof value === 'string') {
        const text = value.trim().toLowerCase();
        if (none && text === 'none') return [[wireName, null]];
        if (text.endsWith('content')) throw wrong(c.at, `${shown(value)} is not supported: a size is pixels, a percent or 'auto'`);
      }
      return [[wireName, lengthOf(c.at, value, rule.min, rule.max, { auto: true })]];
    };
  }

  function gapOf(at, item, wireName) {
    if (typeof item === 'string' && item.trim().toLowerCase() === 'normal') return 0;
    const rule = PANEL_PROPS[wireName].rule;
    return lengthOf(at, item, rule.min, rule.max, { percent: false });
  }

  function gap(value, c) {
    const items = Array.isArray(value) ? value.slice(0, 3) : typeof value === 'number' ? [value] : split(c.at, cssText(c.at, value, 'a gap: 8 or \'8px 16px\''), ' ');
    if (items.length < 1 || items.length > 2) throw wrong(c.at, `${shown(value)}: a gap is one length, or a row gap and a column gap`);
    return [['rowGap', gapOf(c.at, items[0], 'rowGap')], ['columnGap', gapOf(c.at, items[1] === undefined ? items[0] : items[1], 'columnGap')]];
  }

  /** `flex`: 'none', 'auto', a number (grow, with shrink 1 and basis 0) or 'grow [shrink] [basis]'. */
  function flex(value, c) {
    const at = c.at;
    const grow = PANEL_PROPS.flexGrow.rule;
    const shrink = PANEL_PROPS.flexShrink.rule;
    const basis = PANEL_PROPS.flexBasis.rule;
    if (typeof value === 'number') return [['flexGrow', numberOf(at, value, grow.min, grow.max)], ['flexShrink', 1], ['flexBasis', 0]];
    const text = cssText(at, value, "a flex: 1, 'none', 'auto' or '1 1 0'");
    if (text === 'none') return [['flexGrow', 0], ['flexShrink', 0], ['flexBasis', null]];
    if (text === 'auto') return [['flexGrow', 1], ['flexShrink', 1], ['flexBasis', null]];
    if (text === 'initial') return [['flexGrow', 0], ['flexShrink', 1], ['flexBasis', null]];
    const tokens = split(at, text, ' ');
    if (tokens.length > 3) throw wrong(at, `${shown(value)} has more than grow, shrink and basis`);
    const factors = [];
    let base;
    for (const token of tokens) {
      const d = dimension(token);
      if (d && d.unit === '' && factors.length < 2 && base === undefined) factors.push(token);
      else if (base === undefined) base = lengthOf(at, token, basis.min, basis.max, { auto: true });
      else throw wrong(at, `${shown(value)} has two bases`);
    }
    return [
      ['flexGrow', factors.length ? numberOf(at, factors[0], grow.min, grow.max) : 1],
      ['flexShrink', factors.length > 1 ? numberOf(at, factors[1], shrink.min, shrink.max) : 1],
      ['flexBasis', base === undefined ? 0 : base],
    ];
  }

  function flexFlow(value, c) {
    const out = [];
    for (const token of split(c.at, cssText(c.at, value, "a flex flow: 'row wrap'"), ' ')) {
      const isWrap = PANEL_PROPS.flexWrap.rule.of.includes(token);
      const name = isWrap ? 'flexWrap' : 'flexDirection';
      if (out.some((pair) => pair[0] === name)) throw wrong(c.at, `${shown(value)} has two ${isWrap ? 'wraps' : 'directions'}`);
      out.push([name, wordOf(c.at, token, PANEL_PROPS[name].rule.of)]);
    }
    if (!out.length) throw wrong(c.at, `${shown(value)} is empty`);
    return out;
  }

  /** A prop of the wire's fixed words, with CSS's other names for some. */
  function word(wireName, aliases = {}, hints = {}) {
    return (value, c) => {
      const text = typeof value === 'string' ? value.trim().toLowerCase() : value;
      if (own(hints, text)) throw wrong(c.at, `${shown(value)} ${hints[text]}`);
      return [[wireName, wordOf(c.at, value, PANEL_PROPS[wireName].rule.of, aliases)]];
    };
  }

  const START_END = { start: 'flex-start', end: 'flex-end', 'self-start': 'flex-start', 'self-end': 'flex-end' };

  function number(wireName, words = {}) {
    return (value, c) => {
      const rule = PANEL_PROPS[wireName].rule;
      if (typeof value === 'string' && own(words, value.trim().toLowerCase())) return [[wireName, words[value.trim().toLowerCase()]]];
      return [[wireName, numberOf(c.at, value, rule.min, rule.max, rule.t === 'int')]];
    };
  }

  function overflow(value, c) {
    const words = split(c.at, cssText(c.at, value, "'visible', 'hidden' or 'scroll'"), ' ');
    if (words.length === 2 && words[0] !== words[1]) throw wrong(c.at, `${shown(value)}: overflow is the same both ways here`);
    if (words.length < 1 || words.length > 2) throw wrong(c.at, `${shown(value)} is not one of 'visible', 'hidden', 'scroll'`);
    return [['overflow', wordOf(c.at, words[0], PANEL_PROPS.overflow.rule.of, { auto: 'scroll', clip: 'hidden' })]];
  }

  function aspectRatio(value, c) {
    const rule = PANEL_PROPS.aspectRatio.rule;
    if (typeof value === 'number') return [['aspectRatio', numberOf(c.at, value, rule.min, rule.max)]];
    const text = cssText(c.at, value, "a ratio: 1.5 or '16 / 9'");
    if (text === 'auto') return [['aspectRatio', null]];
    const parts = split(c.at, text, '/');
    if (parts.length > 2) throw wrong(c.at, `${shown(value)} is not a ratio: 1.5 or '16 / 9'`);
    const width = numberOf(c.at, parts[0], 0, 1e6);
    const height = parts.length === 2 ? numberOf(c.at, parts[1], 0, 1e6) : 1;
    if (height === 0) throw wrong(c.at, `${shown(value)} is not a ratio: the height is 0`);
    const ratio = width / height;
    if (ratio < rule.min || ratio > rule.max) throw wrong(c.at, `${shown(value)} is out of range: from ${rule.min} to ${rule.max}`);
    return [['aspectRatio', ratio]];
  }

  // ---- text ----

  const fontSizeNow = (props) => (typeof props.fontSize === 'number' ? props.fontSize : FONT_SIZE);

  function fontWeight(value, c) {
    const rule = PANEL_PROPS.fontWeight.rule;
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (text === 'normal') return [['fontWeight', 400]];
      if (text === 'bold') return [['fontWeight', 700]];
      if (text === 'bolder' || text === 'lighter') throw wrong(c.at, `${shown(value)} is not supported: write the weight, 100 to 900, 'normal' or 'bold'`);
    }
    return [['fontWeight', numberOf(c.at, value, rule.min, rule.max, true)]];
  }

  const MONO = ['mono', 'courier', 'consolas', 'menlo', 'monaco', 'source code'];
  const SERIF = ['georgia', 'times', 'garamond', 'palatino', 'baskerville', 'cambria', 'didot', 'bodoni', 'book antiqua'];
  const SANS = ['sans', 'system-ui', 'ui-rounded', 'arial', 'helvetica', 'inter', 'roboto', 'segoe', 'verdana', 'tahoma', 'trebuchet', 'apple-system', 'blinkmacsystemfont', 'lato', 'noto'];

  /**
   * `fontFamily`, read to the wire's three: the first family that is clearly monospace, serif or sans-serif
   * decides, and sans-serif if none is. The page draws each with a family of its own. (A block's own fonts
   * come later.)
   */
  function fontFamily(value, c) {
    const text = cssText(c.at, value, "a font family: 'sans-serif', 'serif' or 'monospace'");
    for (const piece of split(c.at, text, ',')) {
      const family = piece.replace(/["']/g, '').trim();
      if (MONO.some((hint) => family.includes(hint))) return [['fontFamily', 'monospace']];
      if ((family.includes('serif') && !family.includes('sans')) || SERIF.some((hint) => family.includes(hint))) return [['fontFamily', 'serif']];
      if (SANS.some((hint) => family.includes(hint))) return [['fontFamily', 'sans-serif']];
    }
    return [['fontFamily', 'sans-serif']];
  }

  /** `lineHeight`: a number of the font size; '24px' is divided by the font size as it is when written; 'normal' is 1.2. */
  function lineHeight(value, c) {
    const rule = PANEL_PROPS.lineHeight.rule;
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (text === 'normal') return [['lineHeight', 1.2]];
      const d = dimension(text);
      let n = null;
      if (d && (d.unit === '' || d.unit === 'em')) n = d.n;
      else if (d && d.unit === '%') n = d.n / 100;
      else if (d && d.unit === 'px') n = d.n / fontSizeNow(c.props);
      if (n === null) throw wrong(c.at, `${shown(value)} is not a line height: a number of the font size (1.4), a percent, pixels ('24px') or 'normal'`);
      if (n < rule.min || n > rule.max) throw wrong(c.at, `${shown(value)} is out of range: from ${rule.min} to ${rule.max} times the font size`);
      return [['lineHeight', n]];
    }
    return [['lineHeight', numberOf(c.at, value, rule.min, rule.max)]];
  }

  /** `letterSpacing`: pixels, or em of the font size as it is when written; 'normal' is 0. */
  function letterSpacing(value, c) {
    const rule = PANEL_PROPS.letterSpacing.rule;
    if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (text === 'normal') return [['letterSpacing', 0]];
      const d = dimension(text);
      if (d && d.unit === 'em') {
        const n = d.n * fontSizeNow(c.props);
        if (n < rule.min || n > rule.max) throw wrong(c.at, `${shown(value)} is out of range: from ${rule.min} to ${rule.max} pixels`);
        return [['letterSpacing', n]];
      }
    }
    return [['letterSpacing', lengthOf(c.at, value, rule.min, rule.max, { percent: false })]];
  }

  function maxLines(ellipsis) {
    return (value, c) => {
      const rule = PANEL_PROPS.maxLines.rule;
      if (typeof value === 'string' && value.trim().toLowerCase() === 'none') return [['maxLines', null]];
      const n = numberOf(c.at, value, rule.min, rule.max, true);
      // A clamp of lines ends in an ellipsis in a page.
      return ellipsis ? [['maxLines', n], ['textOverflow', 'ellipsis']] : [['maxLines', n]];
    };
  }

  /** `textStroke`: '2px #000', in either order, or 'none'. With no colour, the text's own. */
  function textStroke(value, c) {
    const at = c.at;
    const text = typeof value === 'number' ? String(value) : cssText(at, value, "an outline: '2px #000'");
    if (text === 'none' || text === '0') return [['textStroke', [0, 0, 0, 0, 0]]];
    let width;
    let colour;
    for (const token of split(at, text, ' ')) {
      if (dimension(token) || own(WIDTH_WORDS, token)) {
        if (width !== undefined) throw wrong(at, `${shown(value)} has two widths`);
        width = own(WIDTH_WORDS, token) ? WIDTH_WORDS[token] : lengthOf(at, token, 0, MAX_STROKE, { percent: false });
      } else {
        if (colour) throw wrong(at, `${shown(value)} has two colours`);
        colour = colourOf(at, token);
      }
    }
    const [r, g, b, a] = colour || c.props.color || WHITE;
    return [['textStroke', [width === undefined ? 0 : width, r, g, b, a]]];
  }

  function strokeWidth(value, c) {
    const was = c.props.textStroke || [0].concat(c.props.color || WHITE);
    const width = typeof value === 'string' && own(WIDTH_WORDS, value.trim().toLowerCase()) ? WIDTH_WORDS[value.trim().toLowerCase()] : lengthOf(c.at, value, 0, MAX_STROKE, { percent: false });
    return [['textStroke', [width, was[1], was[2], was[3], was[4]]]];
  }

  function strokeColour(value, c) {
    const was = c.props.textStroke || [0];
    return [['textStroke', [was[0]].concat(colourOf(c.at, value))]];
  }

  function textValue(value, c) {
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (typeof value !== 'string') throw wrong(c.at, `${shown(value)} is not a text: a string, or a number`);
    if (value.length > PANEL_LIMITS.value) throw wrong(c.at, `the text is ${value.length} characters: at most ${PANEL_LIMITS.value}`);
    return [['value', value]];
  }

  // ---- the panel ----

  /** A point of a panel: [x, y] from 0, 0 at the top left to 1, 1 at the bottom right, or 'top-left' ... 'center'. */
  function point(wireName) {
    return (value, c) => {
      const rule = PANEL_PROPS[wireName].rule;
      if (Array.isArray(value)) {
        if (value.length !== 2) throw wrong(c.at, `${wireName} is [x, y]: two numbers from 0 to 1`);
        return [[wireName, value.map((n) => numberOf(c.at, n, rule.min, rule.max))]];
      }
      const text = cssText(c.at, value, "[x, y] from 0 to 1, or a place such as 'top-right' or 'center'");
      let x = null;
      let y = null;
      const words = text.replace(/-/g, ' ').split(' ').filter((w) => w !== '');
      if (words.length < 1 || words.length > 2) throw wrong(c.at, `${shown(value)} is not a place: 'top-left', 'top', 'center', 'bottom-right' and the like, or [x, y]`);
      for (const w of words) {
        if ((w === 'left' || w === 'right') && x === null) x = w === 'left' ? 0 : 1;
        else if ((w === 'top' || w === 'bottom') && y === null) y = w === 'top' ? 0 : 1;
        else if (w !== 'center') throw wrong(c.at, `${shown(value)} is not a place: 'top-left', 'top', 'center', 'bottom-right' and the like, or [x, y]`);
      }
      return [[wireName, [x === null ? 0.5 : x, y === null ? 0.5 : y]]];
    };
  }

  function offset(value, c) {
    const rule = PANEL_PROPS.offset.rule;
    const items = Array.isArray(value) ? value : typeof value === 'string' ? split(c.at, value.trim().toLowerCase(), ' ') : null;
    if (!items || items.length !== 2) throw wrong(c.at, `${shown(value)} is not an offset: [x, y] in CSS pixels, as [-16, 16]`);
    return [['offset', items.map((item) => lengthOf(c.at, item, rule.min, rule.max, { percent: false }))]];
  }

  function pointerEvents(value, c) {
    if (value === true) return [['pointerEvents', 'auto']];
    if (value === false) return [['pointerEvents', 'none']];
    return [['pointerEvents', wordOf(c.at, value, PANEL_PROPS.pointerEvents.rule.of)]];
  }

  function bool(wireName) {
    return (value, c) => {
      if (typeof value !== 'boolean') throw wrong(c.at, `${shown(value)} is not true or false`);
      return [[wireName, value]];
    };
  }

  function src(value, c) {
    const rule = PANEL_PROPS.src.rule;
    if (value === 'none') return [['src', null]];
    return [['src', numberOf(c.at, value, rule.min, rule.max, true)]];
  }

  // ---- states ----

  /** A plain object, as `{ ... }` writes it, of this realm or another's: no array, no instance of a class. */
  function isPlain(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || (Object.getPrototypeOf(proto) === null && Object.prototype.toString.call(value) === '[object Object]');
  }

  /**
   * `hover`, `active` and `disabledStyle`: a plain object of writes, read as the node's own are, into the props
   * laid over its own while it is so. A longhand reads what the state already says, or else the node's own.
   */
  function state(wireName) {
    return (value, c) => {
      if (value === null || value === undefined) return [[wireName, {}]];
      if (c.depth > 0) throw wrong(c.at, 'a state holds no state');
      if (!isPlain(value)) {
        throw wrong(c.at, `${shown(value)} is not a style: a plain object of props, as { backgroundColor: '#2a3a4a' }`);
      }
      const keys = Object.keys(value);
      if (keys.length > MAX_STATE_KEYS) throw wrong(c.at, `holds ${keys.length} props: at most ${MAX_STATE_KEYS}`);
      const out = {};
      for (const key of keys) {
        if (key === 'value' || key === 'transition' || (own(PROPS, key) && PROPS[key].state)) {
          throw wrong(`${c.at}.${key}`, `a state cannot hold ${key}: ${key === 'value' ? 'a text is the same in every state' : key === 'transition' ? 'a transition is the node\'s own, for every state' : 'states are not held in states'}`);
        }
        const pairs = one(c.kind, Object.assign({}, c.props, out), key, value[key], c.depth + 1, `${c.at}.${key}`);
        for (const [name, read] of pairs) out[name] = read;
      }
      return [[wireName, out]];
    };
  }

  // ---- the names a program writes ----

  /**
   * Every name a program may write: the wire's props it sets (`to`, all of which the kind must take), how it is
   * read, and what null or undefined means, if anything (`nil`, read as that CSS word).
   */
  const PROPS = {};
  function def(name, to, read, nil) {
    PROPS[name] = { to, read, nil, state: false };
  }
  const plain = (wireName, read, nil) => def(wireName, [wireName], read, nil);

  // Layout.
  plain('display', word('display', {}, { block: "is not supported: every box is a flex box ('flex'), or not shown ('none')", grid: 'is not supported: a panel is laid out with flexbox', 'inline-flex': "is not supported: write 'flex'", inline: "is not supported: every box is a flex box ('flex')", 'inline-block': "is not supported: every box is a flex box ('flex')" }));
  plain('position', word('position', {}, { static: "is not supported: 'relative' is a box in the flow", fixed: "is not supported: a screen panel ('space: screen') stays on the screen", sticky: 'is not supported' }));
  def('inset', ['inset'], edges('inset'), INSET_AUTO ? 'auto' : undefined);
  SIDES.forEach((side, i) => def(side.toLowerCase(), ['inset'], edge('inset', i), INSET_AUTO ? 'auto' : undefined));
  for (const name of ['width', 'height', 'minWidth', 'minHeight']) plain(name, size(name, false), 'auto');
  for (const name of ['maxWidth', 'maxHeight']) plain(name, size(name, true), 'none');
  plain('aspectRatio', aspectRatio, 'auto');
  for (const name of ['padding', 'margin']) {
    def(name, [name], edges(name));
    SIDES.forEach((side, i) => def(name + side, [name], edge(name, i)));
  }
  def('gap', ['rowGap', 'columnGap'], gap);
  plain('rowGap', (value, c) => [['rowGap', gapOf(c.at, value, 'rowGap')]]);
  plain('columnGap', (value, c) => [['columnGap', gapOf(c.at, value, 'columnGap')]]);
  def('flex', ['flexGrow', 'flexShrink', 'flexBasis'], flex, 'none');
  def('flexFlow', ['flexDirection', 'flexWrap'], flexFlow);
  plain('flexDirection', word('flexDirection'));
  plain('flexWrap', word('flexWrap'));
  plain('flexGrow', number('flexGrow'));
  plain('flexShrink', number('flexShrink'));
  plain('flexBasis', size('flexBasis', false), 'auto');
  plain('justifyContent', word('justifyContent', { start: 'flex-start', end: 'flex-end', normal: 'flex-start' }, { left: "is not supported: write 'flex-start'", right: "is not supported: write 'flex-end'" }));
  plain('alignItems', word('alignItems', { ...START_END, normal: 'stretch' }, { baseline: 'is not supported' }));
  plain('alignSelf', word('alignSelf', { ...START_END, normal: 'stretch' }, { baseline: 'is not supported' }));
  plain('alignContent', word('alignContent', { start: 'flex-start', end: 'flex-end', normal: 'stretch' }, { baseline: 'is not supported' }));
  plain('overflow', overflow);
  plain('zIndex', number('zIndex', { auto: 0 }), 'auto');

  // Paint.
  def('background', ['background', 'backgroundColor'], background, 'none');
  plain('backgroundColor', backgroundColour, 'none');
  def('backgroundImage', ['background'], backgroundImage, 'none');
  def('border', ['borderWidth', 'borderColor'], border(), 'none');
  plain('borderWidth', borderWidths);
  plain('borderColor', borderColours);
  def('borderStyle', ['borderWidth'], borderStyles());
  SIDES.forEach((side, i) => {
    def(`border${side}`, ['borderWidth', 'borderColor'], border(i), 'none');
    def(`border${side}Width`, ['borderWidth'], borderSide('borderWidth', i, borderWidthOf));
    def(`border${side}Color`, ['borderColor'], borderSide('borderColor', i, colourOf));
    def(`border${side}Style`, ['borderWidth'], borderStyles(i));
  });
  plain('borderRadius', radii);
  CORNERS.forEach((corner, i) => def(`border${corner}Radius`, ['borderRadius'], radius(i)));
  plain('boxShadow', shadows(true), 'none');
  plain('opacity', (value, c) => {
    if (typeof value === 'string') {
      const d = dimension(value.trim());
      if (d && d.unit === '%') {
        if (d.n < 0 || d.n > 100) throw wrong(c.at, `${shown(value)} is out of range: from 0 to 1, or 0% to 100%`);
        return [['opacity', d.n / 100]];
      }
    }
    return [['opacity', numberOf(c.at, value, 0, 1)]];
  });
  plain('transform', transform, 'none');
  plain('transition', transition, 'none');
  plain('pointerEvents', pointerEvents);
  plain('disabled', bool('disabled'));
  for (const name of ['hover', 'active', 'disabledStyle']) {
    plain(name, state(name));
    PROPS[name].state = true;
  }

  // Text.
  plain('value', textValue);
  plain('fontSize', (value, c) => {
    const rule = PANEL_PROPS.fontSize.rule;
    return [['fontSize', lengthOf(c.at, value, rule.min, rule.max, { percent: false })]];
  });
  plain('fontWeight', fontWeight);
  plain('fontStyle', word('fontStyle', { oblique: 'italic' }));
  plain('fontFamily', fontFamily);
  plain('color', (value, c) => [['color', colourOf(c.at, value)]]);
  plain('lineHeight', lineHeight);
  plain('letterSpacing', letterSpacing);
  plain('textAlign', word('textAlign', { start: 'left', end: 'right' }, { justify: "is not supported: 'left', 'center' or 'right'" }));
  plain('textTransform', word('textTransform'));
  plain('whiteSpace', word('whiteSpace', {}, { pre: "is not supported: 'pre-wrap' keeps the spaces and breaks, and wraps", 'pre-line': "is not supported: 'normal' or 'pre-wrap'", 'break-spaces': "is not supported: 'pre-wrap'" }));
  plain('maxLines', maxLines(false), 'none');
  def('lineClamp', ['maxLines', 'textOverflow'], maxLines(true), 'none');
  def('WebkitLineClamp', ['maxLines', 'textOverflow'], maxLines(true), 'none');
  plain('textOverflow', word('textOverflow'));
  plain('textShadow', shadows(false), 'none');
  plain('textStroke', textStroke, 'none');
  def('WebkitTextStroke', ['textStroke'], textStroke, 'none');
  def('WebkitTextStrokeWidth', ['textStroke'], strokeWidth);
  def('WebkitTextStrokeColor', ['textStroke'], strokeColour);

  // The panel.
  plain('space', word('space'));
  plain('size', number('size'));
  plain('billboard', word('billboard'));
  plain('pivot', point('pivot'));
  plain('anchor', point('anchor'));
  plain('offset', offset);
  plain('interaction', word('interaction'));

  // A picture.
  plain('src', src, 'none');
  plain('objectFit', word('objectFit'));

  /** What a `ui` does not take of the names above: where a box stands in what holds it. A `ui` is placed in the scene, or on the screen by `anchor` and `offset`. */
  const NOT_UI = new Set(['position', 'inset', 'top', 'right', 'bottom', 'left']);

  /** What CSS has and panels have not, and what to write instead. */
  const UNSUPPORTED = {
    grid: 'grid is not supported: a panel is laid out with flexbox',
    filter: 'filters are not supported',
    backdropFilter: 'filters are not supported',
    clipPath: 'clip-path is not supported: overflow: hidden and borderRadius clip a box',
    mask: 'masks are not supported',
    mixBlendMode: 'blend modes are not supported',
    rotate: 'turns are not supported yet',
    className: 'classes are not supported: a style is a plain object, so share one by spreading it',
    class: 'classes are not supported: a style is a plain object, so share one by spreading it',
    font: "the font shorthand is not supported: write fontSize, fontWeight and fontFamily",
    outline: "outlines are not supported: use border, or boxShadow: '0 0 0 2px #fff'",
    textDecoration: 'text decoration is not supported',
    cursor: 'the cursor is the page\'s',
  };

  // ---- the API ----

  /** Whether a kind of node takes a prop of the wire (as ../panelRules.ts says it). */
  function takes(kind, wireName) {
    if (!own(PANEL_PROPS, wireName)) return false;
    const on = PANEL_PROPS[wireName].on;
    return on === 'all' || (on === 'ui' && kind === 'ui') || (on === 'text' && kind === 'uitext') || (on === 'image' && kind === 'uiimage');
  }

  const WHOSE = { ui: "a ui's (the panel's own)", text: "a uitext's", image: "a uiimage's" };

  function names(kind) {
    return Object.keys(PROPS).filter((name) => PROPS[name].to.every((to) => takes(kind, to)) && !(kind === 'ui' && NOT_UI.has(name)));
  }

  /** The name most like `name` of those a kind takes, if one is near, for a message. */
  function nearest(kind, name) {
    let best = null;
    let least = 3;
    const lower = name.toLowerCase();
    for (const known of names(kind)) {
      const d = distance(lower, known.toLowerCase(), least);
      if (d < least) { least = d; best = known; }
    }
    return best;
  }

  /** How many letters differ between two short names, or `bound` once it is that many. */
  function distance(a, b, bound) {
    if (Math.abs(a.length - b.length) >= bound) return bound;
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      const next = [i];
      for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return Math.min(row[b.length], bound);
  }

  function one(kind, props, name, value, depth, at) {
    if (typeof name !== 'string' || name.length === 0 || name.length > 64) throw new Error(`panel: ${shown(name)} is not a prop's name`);
    if (!own(PROPS, name)) {
      if (own(UNSUPPORTED, name) || name.startsWith('grid')) throw wrong(name, UNSUPPORTED[name] || UNSUPPORTED.grid);
      if (name.includes('-')) {
        const camel = name.replace(/^-/, '').replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        throw new Error(`panel: a style object writes names in camelCase: '${name.startsWith('-') ? camel[0].toUpperCase() + camel.slice(1) : camel}', not '${name}'`);
      }
      const near = nearest(kind, name);
      throw new Error(`panel: a ${kind} has no prop '${name}'${near ? ` (did you mean '${near}'?)` : ''}`);
    }
    const prop = PROPS[name];
    if (kind === 'ui' && NOT_UI.has(name)) {
      throw new Error(`panel: a ui has no prop '${name}': it stands where it is in the scene, or on the screen by anchor and offset; ${name} is for the boxes in it`);
    }
    const missing = prop.to.find((to) => !takes(kind, to));
    if (missing) throw new Error(`panel: a ${kind} has no prop '${name}': it is ${WHOSE[PANEL_PROPS[missing].on]}`);
    if (value === null || value === undefined) {
      if (prop.state) return prop.read(value, { kind, props, at, depth });
      if (!prop.nil) throw wrong(at, `${shown(value)} is not a value it takes: write one`);
      value = prop.nil;
    }
    if (typeof value === 'string' && name !== 'value') {
      if (value.length > MAX_CHARS) throw wrong(at, `the text is ${value.length} characters long: at most ${MAX_CHARS}`);
      const text = value.trim().toLowerCase();
      if (text === 'inherit' || text === 'initial' || text === 'unset' || text === 'revert') throw wrong(at, `'${text}' is not supported: a node inherits nothing; write the value`);
      if (text.includes('!important')) throw wrong(at, '!important means nothing here: a node has one style');
      for (const fn of ['calc(', 'var(', 'env(', 'clamp(', 'min(', 'max(']) {
        if (text.includes(fn)) throw wrong(at, `${fn}) is not supported: work the number out in the program`);
      }
    }
    return prop.read(value, { kind, props, at, depth });
  }

  function set(kind, props, name, value) {
    if (!PANEL_KINDS.includes(kind)) throw new Error(`panel: ${shown(kind)} is not a kind of node: ${PANEL_KINDS.join(', ')}`);
    return one(kind, props || {}, name, value, 0, String(name));
  }

  function readAll(kind, writes) {
    const props = {};
    if (writes === null || writes === undefined) return props;
    if (!isPlain(writes)) throw new Error("panel: props are an object, as a style is: { padding: 12, color: '#fff' }");
    for (const name of Object.keys(writes)) {
      for (const [key, read] of set(kind, props, name, writes[name])) props[key] = read;
    }
    return props;
  }

  return { set, readAll, names };
};
