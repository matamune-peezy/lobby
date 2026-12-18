// Where the boxes of a panel go: CSS's flexbox, in pixels of the panel, for the whole of `BoxStyle` (./panelStyle). It
// runs when a panel changed, and never because it moved: sizes are measured from the inside out, and then places are
// given from the outside in.
//
// It is CSS's flexbox as a page has it with `box-sizing: border-box` on every box, which is how most pages set it: a
// `width`, a `height` and their bounds are of the box with its padding and border, and what is in it has what is left.
// What else differs from a page, each on purpose:
// - A box does not shrink unless it is told to (`flexShrink` is 0 by default), so what does not fit overflows.
// - A box that clips or scrolls (`overflow` other than 'visible') takes no size from what is in it along the main axis
//   of the box it is in: it is as long as its `width` or `height`, its `flexBasis` or its `flexGrow` make it, and what
//   it holds scrolls within that. Its least size there is 0, as in a page.
// - A line break in a text always breaks it (see ../../nodes/UIText).
// Lengths are pixels or a share of what holds the box (`[percent]`), as CSS's: of the width of what holds it for a
// width, a padding, a margin and an inset left or right; of its height for a height and an inset at the top or bottom,
// where that height is known, and else as if not set (CSS's `auto`). An absolute box is placed against the padding
// box of the box it is in, which in a panel is always one that is positioned.
//
// A box's `box` is where the layout put it, in pixels from the top left of the panel, before any scrolling of the
// boxes it is in: whoever draws a box or finds the one under a point moves what is in a box that scrolls by its
// `scrollTop` and `scrollLeft` themselves. Its `contentBox` is the part within its border and padding, where its text
// stands. `scrolled` tells it how large what is in it is, as CSS's `scrollWidth` and `scrollHeight` (the padding box,
// or what is in it with the padding after it, whichever is larger) and how large the part of it is that shows
// (`clientWidth`, `clientHeight`: the box within its border).

import type { BoxStyle, Edges, Length, PaintStyle } from './panelStyle';

export type { BoxStyle, Edges, Length } from './panelStyle';

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Size {
  left: number;
  top: number;
}

export interface LayoutBox {
  /** The style it is laid out by: its own, with the states it is in laid over. A border takes room, as in a page. */
  readonly look: BoxStyle & Partial<Pick<PaintStyle, 'borderWidth'>>;
  readonly boxes: readonly LayoutBox[];
  /** The size of its own content, for a box that has text in it and no boxes, at most `maxWidth` wide where it can be. */
  measure?(maxWidth: number): Size;
  /** Written by `layout`: the box with its padding and border, from the top left of the panel. */
  readonly box: Rect;
  /** Written by `layout`: the box within its border and padding. */
  readonly contentBox: Rect;
  /** Told by `layout` how large what is in it is, and how large the part that shows is. */
  scrolled?(scrollWidth: number, scrollHeight: number, clientWidth: number, clientHeight: number): void;
}

type Four = [top: number, right: number, bottom: number, left: number];

/** A length in pixels, of `whole` if it is a share; null where it is not set, or is a share of what is not known. */
export const length = (value: Length | null | undefined, whole: number | null): number | null =>
  value === null || value === undefined ? null : typeof value === 'number' ? value : whole === null ? null : (value[0] * whole) / 100;

/** The four sides of an `Edges` in pixels, top, right, bottom, left, its shares of `whole` (as CSS's of the width of what holds the box). */
export function sides(edges: Edges, whole: number | null = 0): Four {
  const four = Array.isArray(edges) && edges.length === 4 ? (edges as readonly Length[]) : [edges as Length, edges as Length, edges as Length, edges as Length];
  return four.map((side) => length(side, whole) ?? 0) as Four;
}

const borders = (widths: PaintStyle['borderWidth'] | undefined): Four =>
  widths === undefined ? [0, 0, 0, 0] : typeof widths === 'number' ? [widths, widths, widths, widths] : [...widths];

/** What a box keeps round what is in it: its padding and border, each way and in all. */
interface Frame {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Across and down, both sides together. */
  x: number;
  y: number;
  border: Four;
}

function frame(look: LayoutBox['look'], whole: number | null): Frame {
  const [pt, pr, pb, pl] = sides(look.padding, whole);
  const border = borders(look.borderWidth);
  const [left, top, right, bottom] = [pl + border[3], pt + border[0], pr + border[1], pb + border[2]];
  return { left, top, right, bottom, x: left + right, y: top + bottom, border };
}

/** CSS's clamp of a size between its bounds, in which the least wins. */
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, max));

/** What a line may be longer than its room by: a line made to fit its items must not break for a rounding. */
const SLACK = 1e-6;

/** What a box is measured in. */
interface Room {
  /** The size its parent settled for it, with its padding and border, or null for what it says itself. */
  width: number | null;
  height: number | null;
  /** How wide it may be at most where its width is that of what is in it: CSS's fit-content. Infinity for as wide as that wants. */
  fit: number;
  /** The content box of what holds it, for its shares: null where that is not known. */
  cbWidth: number | null;
  cbHeight: number | null;
  /** Measures it that way by what is in it alone, whatever its own size and bounds there: for CSS's flex base size and content size suggestion. */
  content?: 'width' | 'height';
}

/** What was measured in this layout, by box and room. Measuring is free of side effects but for text, which is measured again where it is placed. */
let measured: Map<LayoutBox, Map<string, Size>> | null = null;

/** Gives `root` and everything in it a place. What it does not say of its own size is that of its content. */
export function layout(root: LayoutBox): void {
  measured = new Map();
  try {
    const { look } = root;
    if (look.display === 'none') {
      hide(root, 0, 0);
      return;
    }
    const { width, height } = size(root, { width: null, height: null, fit: Infinity, cbWidth: null, cbHeight: null });
    const known = length(look.height, null) !== null || (look.aspectRatio !== null && length(look.width, null) !== null);
    place(root, { left: 0, top: 0, width, height }, null, null, known);
  } finally {
    measured = null;
  }
}

/** The least and the most a box may be one way, never less than its padding and border. */
function bounds(min: Length | null, max: Length | null, whole: number | null, frame: number): [number, number] {
  return [Math.max(frame, length(min, whole) ?? 0), length(max, whole) ?? Infinity];
}

/** How large a box is, with its padding and border, in the room it has. */
function size(node: LayoutBox, room: Room): Size {
  const key = `${room.width} ${room.height} ${room.fit} ${room.cbWidth} ${room.cbHeight} ${room.content}`;
  let known = measured!.get(node);
  if (!known) measured!.set(node, (known = new Map()));
  const was = known.get(key);
  if (was) return was;
  const { look } = node;
  const f = frame(look, room.cbWidth);
  let [minWidth, maxWidth] = bounds(look.minWidth, look.maxWidth, room.cbWidth, f.x);
  let [minHeight, maxHeight] = bounds(look.minHeight, look.maxHeight, room.cbHeight, f.y);
  const ratio = look.aspectRatio;
  // What holds the size of a box measured by what is in it alone: nothing, but the bounds of the other way through its ratio.
  let [leastWidth, mostWidth, leastHeight, mostHeight] = [0, Infinity, 0, Infinity];
  if (ratio) {
    // The bounds of one way hold the other through the ratio, where that other is not set.
    const [ownWidth, ownHeight] = [room.width ?? length(look.width, room.cbWidth), room.height ?? length(look.height, room.cbHeight)];
    if (ownWidth === null) [leastWidth, mostWidth] = [minHeight * ratio, maxHeight * ratio];
    if (ownHeight === null) [leastHeight, mostHeight] = [minWidth / ratio, maxWidth / ratio];
    [minWidth, maxWidth] = [Math.max(minWidth, leastWidth), Math.max(minWidth, Math.min(maxWidth, mostWidth))];
    [minHeight, maxHeight] = [Math.max(minHeight, leastHeight), Math.max(minHeight, Math.min(maxHeight, mostHeight))];
  }
  // A box sized by its aspect ratio is still never smaller than what is in it at its narrowest, as CSS's automatic
  // least size has it, unless it is told a least size or clips.
  const overflows = look.overflow === 'visible';
  let height = room.height ?? (room.content === 'height' ? null : length(look.height, room.cbHeight));
  if (height !== null) height = clamp(height, minHeight, maxHeight);
  let width = room.width ?? (room.content === 'width' ? null : length(look.width, room.cbWidth));
  const inner = height === null ? null : Math.max(0, height - f.y);
  // A column that wraps breaks its lines in its height, or else its most height, as browsers have it.
  const lineRoom = inner ?? Math.max(0, maxHeight - f.y);
  const contentWidth = (fit: number) => (node.measure ? node.measure(fit).width : flexWidth(node, fit, inner, lineRoom)) + f.x;
  if (width === null && height !== null && ratio) {
    width = height * ratio;
    if (look.minWidth === null && overflows) width = Math.max(width, Math.min(contentWidth(0), maxWidth));
  }
  if (width === null) width = contentWidth(Math.max(0, (room.content === 'width' ? room.fit : clamp(room.fit, minWidth, maxWidth)) - f.x));
  width = room.content === 'width' ? clamp(width, leastWidth, mostWidth) : clamp(width, minWidth, maxWidth);
  if (height === null) {
    const inner = Math.max(0, width - f.x);
    const content = () => (node.measure ? node.measure(inner).height : flex(node, inner, null, null, maxHeight - f.y, null).height) + f.y;
    if (ratio) {
      height = width / ratio;
      if (look.minHeight === null && overflows) height = Math.max(height, Math.min(content(), maxHeight));
    } else height = content();
    height = room.content === 'height' ? clamp(height, leastHeight, mostHeight) : clamp(height, minHeight, maxHeight);
  }
  const result = { width, height };
  known.set(key, result);
  return result;
}

/** The place `layout` gives a box that is not shown: none, where it would have been. */
function hide(node: LayoutBox, left: number, top: number): void {
  Object.assign(node.box, { left, top, width: 0, height: 0 });
  Object.assign(node.contentBox, { left, top, width: 0, height: 0 });
  node.scrolled?.(0, 0, 0, 0);
}

/**
 * Puts a box at `rect` and lays out what is in it. `cbWidth` and `cbHeight` are the size of the content box of what
 * holds it, for its shares, where known; `known` says whether its own height counts as known to the shares of what is
 * in it, as CSS has it.
 */
function place(node: LayoutBox, rect: Rect, cbWidth: number | null, cbHeight: number | null, known: boolean): void {
  Object.assign(node.box, rect);
  const { look } = node;
  const f = frame(look, cbWidth);
  const inner: Rect = { left: rect.left + f.left, top: rect.top + f.top, width: Math.max(0, rect.width - f.x), height: Math.max(0, rect.height - f.y) };
  Object.assign(node.contentBox, inner);
  const [bt, br, bb, bl] = f.border;
  const client = { width: Math.max(0, rect.width - bl - br), height: Math.max(0, rect.height - bt - bb) };
  if (node.measure) {
    const content = node.measure(inner.width);
    node.scrolled?.(Math.max(client.width, content.width + f.x - bl - br), Math.max(client.height, content.height + f.y - bt - bb), client.width, client.height);
    return;
  }
  // A column breaks into lines in its height where that is known, and else only in its most height.
  const room = known ? inner.height : Math.max(0, (length(look.maxHeight, cbHeight) ?? Infinity) - f.y);
  flex(node, inner.width, inner.height, known ? inner.height : null, room, inner);
  for (const child of node.boxes) if (child.look.display === 'none') hide(child, inner.left, inner.top);
  const padding: Rect = { left: rect.left + bl, top: rect.top + bt, ...client };
  for (const child of node.boxes) if (child.look.display !== 'none' && child.look.position === 'absolute') placeAbsolute(node, child, padding, inner);
  // What is in it reaches as far as the margin boxes of what flows in it, with its own padding after them, and as far as its absolute boxes.
  let [right, bottom] = [client.width, client.height];
  for (const child of node.boxes) {
    const { look: own, box } = child;
    if (own.display === 'none') continue;
    right = Math.max(right, box.left + box.width - padding.left);
    bottom = Math.max(bottom, box.top + box.height - padding.top);
    if (own.position === 'absolute') continue;
    const [, mr, mb] = sides(own.margin, inner.width);
    right = Math.max(right, box.left + box.width + mr + f.right - br - padding.left);
    bottom = Math.max(bottom, box.top + box.height + mb + f.bottom - bb - padding.top);
  }
  node.scrolled?.(right, bottom, client.width, client.height);
}

/** A box in the flow of a flex container, as the algorithm of CSS's flexbox goes through it. */
interface Item {
  node: LayoutBox;
  look: LayoutBox['look'];
  /** Its margins, top, right, bottom, left, and along the main axis and across it in all. */
  margin: Four;
  mainMargin: number;
  crossMargin: number;
  align: BoxStyle['alignItems'];
  /** Whether it is stretched across its line. */
  stretch: boolean;
  /** Its own size along the main axis and across it, and its flex basis, where it says them. */
  mainSize: number | null;
  basis: number | null;
  crossSize: number | null;
  /** Its size across, where that is known before its line's is: its own, or that of the container's one line it is stretched to. */
  preCross: number | null;
  crossMin: number;
  crossMax: number;
  /** CSS's flex base size, hypothetical main size, and the least and most it may be along the main axis. */
  base: number;
  /** Its padding and border along the main axis: its base size within them is what it shrinks by. */
  frameMain: number;
  /** Whether its base size is that of what is in it, for want of a basis or a size of its own. */
  fromContent: boolean;
  hypo: number;
  min: number;
  max: number;
  grow: number;
  shrink: number;
  /** Its main size once it is flexed, and its size across. */
  target: number;
  cross: number;
  frozen: boolean;
  violation: number;
}

/** How a container's items flow. */
interface Flow {
  row: boolean;
  wrap: boolean;
  alignItems: BoxStyle['alignItems'];
  /** Its content box, for the shares of what is in it: null where it is not known. */
  cbWidth: number | null;
  cbHeight: number | null;
  /** Its size across, where it is known: what an item on its one line is stretched to. */
  innerCross: number | null;
  /** The width an item in a column may take at most where it is as wide as its content. */
  fit: number;
}

const isRow = (look: BoxStyle) => look.flexDirection === 'row' || look.flexDirection === 'row-reverse';
const inFlow = (node: LayoutBox) => node.boxes.filter((child) => child.look.display !== 'none' && child.look.position !== 'absolute');
const rowGap = (look: BoxStyle) => look.rowGap ?? look.gap;
const columnGap = (look: BoxStyle) => look.columnGap ?? look.gap;

/** Works out what CSS's flexbox knows of an item before it is flexed. */
function item(node: LayoutBox, flow: Flow): Item {
  const { look } = node;
  const { row } = flow;
  const f = frame(look, flow.cbWidth);
  const margin = sides(look.margin, flow.cbWidth);
  const mainMargin = row ? margin[1] + margin[3] : margin[0] + margin[2];
  const crossMargin = row ? margin[0] + margin[2] : margin[1] + margin[3];
  const [cbMain, cbCross] = row ? [flow.cbWidth, flow.cbHeight] : [flow.cbHeight, flow.cbWidth];
  const [frameMain, frameCross] = row ? [f.x, f.y] : [f.y, f.x];
  const [minMain, maxMain] = row ? [look.minWidth, look.maxWidth] : [look.minHeight, look.maxHeight];
  const [crossMin, crossMax] = bounds(row ? look.minHeight : look.minWidth, row ? look.maxHeight : look.maxWidth, cbCross, frameCross);
  const align = look.alignSelf === 'auto' ? flow.alignItems : look.alignSelf;
  const mainSize = length(row ? look.width : look.height, cbMain);
  const crossSize = length(row ? look.height : look.width, cbCross);
  // Only a box whose size across is not set is stretched, even where it is set as a share of what is not known.
  const stretch = align === 'stretch' && (row ? look.height : look.width) === null;
  const preCross =
    crossSize !== null ? clamp(crossSize, crossMin, crossMax) : stretch && !flow.wrap && flow.innerCross !== null ? clamp(flow.innerCross - crossMargin, crossMin, crossMax) : null;
  const at = (main: number | null, fit: number, content?: 'width' | 'height') =>
    size(node, { width: row ? main : preCross, height: row ? preCross : main, fit, cbWidth: flow.cbWidth, cbHeight: flow.cbHeight, content });
  const along = (measured: Size) => (row ? measured.width : measured.height);
  const fit = row ? Infinity : Math.max(0, flow.fit - crossMargin);
  const clips = look.overflow !== 'visible';
  const basis = length(look.flexBasis, cbMain);
  // A basis that is a share of a length not known is CSS's `content`: what is in it, whatever its own size.
  const fromContent = basis === null && (mainSize === null || look.flexBasis !== null);
  // Its flex base size: its basis, else its own size, else what is in it, as wide as that wants in a row.
  let base = basis ?? (fromContent ? (clips ? 0 : along(at(null, fit, row ? 'width' : 'height'))) : mainSize!);
  base = Math.max(base, frameMain);
  const max = length(maxMain, cbMain) ?? Infinity;
  // CSS's automatic least size: no less than what is in it at its narrowest, nor than its own size, unless it clips.
  let min = length(minMain, cbMain);
  if (min === null) min = clips ? 0 : Math.min(along(at(null, row ? 0 : fit, row ? 'width' : 'height')), mainSize ?? Infinity, max);
  min = Math.max(min, frameMain);
  const hypo = clamp(base, min, max);
  return {
    node, look, margin, mainMargin, crossMargin, align, stretch, mainSize, basis, crossSize, preCross, crossMin, crossMax, base, frameMain, fromContent, hypo, min, max,
    grow: look.flexGrow, shrink: look.flexShrink, target: hypo, cross: 0, frozen: false, violation: 0,
  };
}

/** Breaks items into lines no longer than `room`, each with at least one item. */
function breakLines(items: Item[], room: number, gap: number): Item[][] {
  const lines: Item[][] = [];
  let line: Item[] = [];
  let used = 0;
  for (const it of items) {
    const outer = it.hypo + it.mainMargin;
    if (line.length > 0 && used + gap + outer > room + SLACK) {
      lines.push(line);
      line = [];
      used = 0;
    }
    used += (line.length > 0 ? gap : 0) + outer;
    line.push(it);
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/** CSS's resolving of flexible lengths (§9.7): grows or shrinks the items of a line to fill `space`, within their bounds. */
function flexLine(line: Item[], space: number, gap: number): void {
  const gaps = gap * (line.length - 1);
  let hypothetical = gaps;
  for (const it of line) hypothetical += it.hypo + it.mainMargin;
  const growing = hypothetical < space;
  for (const it of line) {
    it.target = it.hypo;
    const factor = growing ? it.grow : it.shrink;
    it.frozen = factor === 0 || (growing ? it.base > it.hypo : it.base < it.hypo);
  }
  const free = () => {
    let left = space - gaps;
    for (const it of line) left -= (it.frozen ? it.target : it.base) + it.mainMargin;
    return left;
  };
  const initial = free();
  for (;;) {
    const open = line.filter((it) => !it.frozen);
    if (open.length === 0) break;
    let left = free();
    const factors = open.reduce((sum, it) => sum + (growing ? it.grow : it.shrink), 0);
    if (factors < 1 && Math.abs(initial * factors) < Math.abs(left)) left = initial * factors;
    if (growing) for (const it of open) it.target = it.base + (left * it.grow) / factors;
    else {
      // Each shrinks by its shrink factor times its base size within its padding and border.
      const scaled = open.reduce((sum, it) => sum + it.shrink * (it.base - it.frameMain), 0);
      for (const it of open) it.target = scaled > 0 ? it.base + (left * it.shrink * (it.base - it.frameMain)) / scaled : it.base;
    }
    let total = 0;
    for (const it of open) {
      const clamped = clamp(it.target, it.min, it.max);
      it.violation = clamped - it.target;
      it.target = clamped;
      total += it.violation;
    }
    for (const it of open) {
      if (Math.abs(total) < SLACK || (total > 0 ? it.violation > 0 : it.violation < 0)) it.frozen = true;
    }
  }
}

/**
 * Where to start, and how much more to leave between, for `free` room shared out as `how` among `count`: CSS's
 * justify-content and align-content, along the way the items flow (`flipped` where that is up or to the left). Where
 * there is too little room to share, the spacing ones fall back as CSS's do: 'space-between' to 'flex-start', and the
 * other two to a safe 'center', which is the top or left of the container where it overflows, whichever way the items
 * flow.
 */
function share(how: BoxStyle['justifyContent'] | 'stretch', free: number, count: number, flipped: boolean): [start: number, between: number] {
  if (count === 0) return [0, 0];
  const safe: [number, number] = [flipped ? free : 0, 0];
  switch (how) {
    case 'flex-end':
      return [free, 0];
    case 'center':
      return [free / 2, 0];
    case 'space-between':
      return free > 0 && count > 1 ? [0, free / (count - 1)] : [0, 0];
    case 'space-around':
      return free >= 0 ? [free / count / 2, free / count] : safe;
    case 'space-evenly':
      return free >= 0 ? [free / (count + 1), free / (count + 1)] : safe;
    default:
      return [0, 0];
  }
}

/**
 * Lays out what flows in a container `innerWidth` wide, and says how large it is together: CSS's flexbox, from the
 * flex base sizes to the lines and their alignment. `innerHeight` is the container's height within its padding where
 * it is settled, and `cbHeight` the same where it counts as known to the shares of what is in it. `roomHeight` is how
 * high a column may be at most before it wraps. With `at`, the container's content box, the items are placed there.
 */
function flex(node: LayoutBox, innerWidth: number, innerHeight: number | null, cbHeight: number | null, roomHeight: number, at: Rect | null): Size {
  const { look } = node;
  const row = isRow(look);
  const reverse = look.flexDirection.endsWith('-reverse');
  const wrap = look.flexWrap !== 'nowrap';
  const [mainGap, crossGap] = row ? [columnGap(look), rowGap(look)] : [rowGap(look), columnGap(look)];
  const innerMain = row ? innerWidth : innerHeight;
  const innerCross = row ? innerHeight : innerWidth;
  // An item is stretched to the container's one line before its own size is worked out only where the container's size across is known.
  const flow: Flow = { row, wrap, alignItems: look.alignItems, cbWidth: innerWidth, cbHeight, innerCross: row ? cbHeight : innerWidth, fit: innerWidth };
  const items = inFlow(node).map((child) => item(child, flow));
  const lines = wrap ? breakLines(items, row ? innerWidth : Math.min(cbHeight ?? Infinity, roomHeight), mainGap) : [items];
  for (const line of lines) if (innerMain !== null) flexLine(line, innerMain, mainGap);
  // Their sizes across, as their content makes them at their main size, and the lines'.
  const crosses: number[] = [];
  let longest = 0;
  for (const line of lines) {
    let lineCross = 0;
    let used = mainGap * (line.length - 1);
    for (const it of line) {
      if (it.preCross !== null) it.cross = it.preCross;
      else {
        const fit = Math.max(0, innerWidth - it.crossMargin);
        // A column's item is as wide as it is whatever its height, as browsers have it, but where its aspect ratio ties the two.
        const height = row || !it.look.aspectRatio ? null : it.target;
        const measured = size(it.node, { width: row ? it.target : null, height, fit, cbWidth: innerWidth, cbHeight });
        it.cross = clamp(row ? measured.height : measured.width, it.crossMin, it.crossMax);
      }
      lineCross = Math.max(lineCross, it.cross + it.crossMargin);
      used += it.target + it.mainMargin;
    }
    crosses.push(!wrap && innerCross !== null ? innerCross : lineCross);
    longest = Math.max(longest, used);
  }
  const across = crosses.reduce((sum, cross) => sum + cross, 0) + crossGap * Math.max(0, lines.length - 1);
  const content = row ? { width: longest, height: across } : { width: across, height: longest };
  if (!at || innerMain === null || innerCross === null) return content;

  // The lines across the container, as align-content has them, the last first where they wrap in reverse.
  const wrapReverse = look.flexWrap === 'wrap-reverse';
  let [lineAt, between] = [0, crossGap];
  if (wrap) {
    const free = innerCross - across;
    if (look.alignContent === 'stretch') {
      if (free > 0) for (let i = 0; i < crosses.length; i += 1) crosses[i] += free / crosses.length;
    } else {
      const [start, more] = share(look.alignContent, free, lines.length, wrapReverse);
      lineAt = start;
      between += more;
    }
  }
  lines.forEach((line, i) => {
    const lineCross = crosses[i];
    let used = mainGap * (line.length - 1);
    for (const it of line) used += it.target + it.mainMargin;
    const [start, more] = share(look.justifyContent, innerMain - used, line.length, reverse);
    let mainAt = start;
    for (const it of line) {
      const [mt, mr, mb, ml] = it.margin;
      // Margins before and after it along the line and across it, as it flows: from the right in a reversed row.
      const [mainBefore, mainAfter] = row ? (reverse ? [mr, ml] : [ml, mr]) : reverse ? [mb, mt] : [mt, mb];
      const crossBefore = row ? (wrapReverse ? mb : mt) : wrapReverse ? mr : ml;
      mainAt += mainBefore;
      const mainPlace = mainAt;
      mainAt += it.target + mainAfter + mainGap + more;
      const cross = it.stretch ? clamp(lineCross - it.crossMargin, it.crossMin, it.crossMax) : it.cross;
      const free = lineCross - it.crossMargin - cross;
      const inLine = it.align === 'flex-end' ? crossBefore + free : it.align === 'center' ? crossBefore + free / 2 : crossBefore;
      const crossPlace = lineAt + inLine;
      const main = reverse ? innerMain - mainPlace - it.target : mainPlace;
      const side = wrapReverse ? innerCross - crossPlace - cross : crossPlace;
      const [width, height] = row ? [it.target, cross] : [cross, it.target];
      let [left, top] = row ? [at.left + main, at.top + side] : [at.left + side, at.top + main];
      // A relative box is moved by its inset after layout, and what is in it with it.
      const [it_, ir, ib, il] = it.look.inset;
      left += length(il, innerWidth) ?? -(length(ir, innerWidth) ?? 0);
      top += length(it_, cbHeight) ?? -(length(ib, cbHeight) ?? 0);
      // Its height counts as known to what is in it where it says one or its basis, where it is stretched, or where it is flexed in a known height.
      const known = row ? it.crossSize !== null || it.stretch : it.mainSize !== null || it.basis !== null || cbHeight !== null;
      place(it.node, { left, top, width, height }, innerWidth, cbHeight, known);
    }
    lineAt += lineCross + between;
  });
  return content;
}

/** How wide what flows in a container is where its width is that of its content, at most `fit` where it can be: CSS's fit-content. */
function flexWidth(node: LayoutBox, fit: number, innerHeight: number | null, lineRoom: number): number {
  const { look } = node;
  const row = isRow(look);
  const wrap = look.flexWrap !== 'nowrap';
  const flow: Flow = { row, wrap, alignItems: look.alignItems, cbWidth: null, cbHeight: innerHeight, innerCross: row ? innerHeight : null, fit };
  const items = inFlow(node).map((child) => item(child, flow));
  if (items.length === 0) return 0;
  if (row) {
    const gaps = columnGap(look) * (items.length - 1);
    // At its narrowest it is as wide as its widest item where it wraps; never less than nothing, and never wider than at its widest.
    const narrowest = Math.max(0, wrap ? Math.max(...items.map((it) => contribution(it, 0) + it.mainMargin)) : intrinsic(items, 0) + gaps);
    const widest = Math.max(narrowest, intrinsic(items, Infinity) + gaps);
    return Math.min(widest, Math.max(narrowest, fit));
  }
  // A column is as wide as its widest item, or as its lines side by side where it wraps in a height it knows; at its
  // narrowest, as its widest item at its narrowest.
  const across = (it: Item, fit: number) => {
    const measured = it.preCross ?? size(it.node, { width: null, height: it.look.aspectRatio ? it.hypo : null, fit, cbWidth: null, cbHeight: innerHeight }).width;
    return clamp(measured, it.crossMin, it.crossMax) + it.crossMargin;
  };
  const lines = wrap ? breakLines(items, lineRoom, rowGap(look)) : [items];
  let widest = columnGap(look) * (lines.length - 1);
  for (const line of lines) widest += Math.max(0, ...line.map((it) => across(it, Infinity)));
  const narrowest = Math.max(0, ...items.map((it) => across(it, 0)));
  return Math.min(Math.max(widest, narrowest), Math.max(narrowest, fit));
}

/** An item's width as wide as its content wants (`fit` Infinity) or at its narrowest (`fit` 0), within its bounds: CSS's max- and min-content contribution. */
function contribution(it: Item, fit: number): number {
  if (it.look.overflow !== 'visible') return it.base;
  const own = it.mainSize ?? size(it.node, { width: null, height: it.preCross, fit, cbWidth: null, cbHeight: null }).width;
  return clamp(own, it.min, it.max);
}

/**
 * How long a row of items is at its widest or narrowest: CSS's intrinsic main size of a flex container (§9.9.1), item
 * by item as browsers work it out. Each item is as wide as it wants where its base size is that of its content, or
 * where it may grow or shrink to that from its flex base size, and else as its base size.
 */
function intrinsic(items: Item[], fit: number): number {
  let length = 0;
  for (const it of items) {
    const want = contribution(it, fit);
    const flexes = it.fromContent || (want > it.base ? it.grow > 0 : it.shrink > 0);
    length += clamp(flexes ? want : it.base, it.min, it.max) + it.mainMargin;
  }
  return length;
}

/** Places an absolute box against the padding box of its container, where its insets say, and where it would have flowed as the one item where they do not. */
function placeAbsolute(container: LayoutBox, node: LayoutBox, padding: Rect, content: Rect): void {
  const { look } = node;
  const own = container.look;
  const [t, r, b, l] = look.inset;
  const [top, right, bottom, left] = [length(t, padding.height), length(r, padding.width), length(b, padding.height), length(l, padding.width)];
  const [mt, mr, mb, ml] = sides(look.margin, padding.width);
  let width = length(look.width, padding.width);
  let height = length(look.height, padding.height);
  if (width === null && left !== null && right !== null) width = Math.max(0, padding.width - left - right - ml - mr);
  // Between both its insets it is stretched, but where its own alignment says otherwise: then it is as high as what is in it.
  const stretched = look.alignSelf === 'auto' || look.alignSelf === 'stretch';
  if (height === null && top !== null && bottom !== null && stretched) height = Math.max(0, padding.height - top - bottom - mt - mb);
  const fit = Math.max(0, padding.width - (left ?? 0) - (right ?? 0) - ml - mr);
  const known = height !== null || (look.aspectRatio !== null && (width !== null || length(look.width, padding.width) !== null));
  const measured = size(node, { width, height, fit, cbWidth: padding.width, cbHeight: padding.height });
  // Where it would have stood as the one item of its container: by justify-content along it, by its alignment across.
  const row = isRow(own);
  const reverse = own.flexDirection.endsWith('-reverse');
  const wrapReverse = own.flexWrap === 'wrap-reverse';
  const align = look.alignSelf === 'auto' ? own.alignItems : look.alignSelf;
  const startOf = (offset: number, room: number, outer: number, flipped: boolean) => (flipped ? room - offset - outer : offset);
  const shifted = (free: number, how: string) =>
    how === 'flex-end' ? free : how === 'center' || how === 'space-around' || how === 'space-evenly' ? free / 2 : 0;
  const staticX = () => {
    const outer = measured.width + ml + mr;
    const free = content.width - outer;
    const flipped = row ? reverse : wrapReverse;
    const offset = shifted(free, row ? own.justifyContent : align);
    return content.left + startOf(offset, content.width, outer, flipped) + ml;
  };
  const staticY = () => {
    const outer = measured.height + mt + mb;
    const free = content.height - outer;
    const flipped = row ? wrapReverse : reverse;
    const offset = shifted(free, row ? align : own.justifyContent);
    return content.top + startOf(offset, content.height, outer, flipped) + mt;
  };
  const x = left !== null ? padding.left + left + ml : right !== null ? padding.left + padding.width - right - mr - measured.width : staticX();
  let y = top !== null ? padding.top + top + mt : bottom !== null ? padding.top + padding.height - bottom - mb - measured.height : staticY();
  if (top !== null && bottom !== null && look.alignSelf !== 'auto') {
    // Held between both its insets and not as high as that room, it goes where its own alignment says in it, and
    // where it is too high for that, within what holds it where it fits and else at its top: CSS's alignment of an
    // absolute box.
    const free = padding.height - top - bottom - mt - mb - measured.height;
    y += look.alignSelf === 'flex-end' ? free : look.alignSelf === 'center' ? free / 2 : 0;
    if (free < 0) {
      const room = padding.height - mt - mb - measured.height;
      y = room >= 0 ? clamp(y, padding.top + mt, padding.top + mt + room) : padding.top + mt;
    }
  }
  place(node, { left: x, top: y, width: measured.width, height: measured.height }, padding.width, padding.height, known);
}
