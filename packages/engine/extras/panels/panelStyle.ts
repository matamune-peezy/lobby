// What a box of a panel is styled with, on the page: the props of the wire's rule 13 (../../sandbox/wire.ts,
// `PANEL_PROPS`) in the shapes they cross in, and the few forms the page's own panels write more easily (a CSS
// colour as text, one number for four sides or corners, a `gap` for both ways, any font the page has). A
// program's panel comes as the first; the page's names and signs as the second; every reader takes both.

import type { PanelColor, PanelGradient, PanelShadow, PanelTextShadow, PanelTransform, PanelTransition } from '../../sandbox/wire';

/** Pixels of the panel, or a share of what holds the box as `[percent]`. */
export type Length = number | readonly [percent: number];
/** One length for all four sides, or top, right, bottom and left. */
export type Edges = Length | readonly [top: Length, right: Length, bottom: Length, left: Length];
/** One length for all four corners, or top left, top right, bottom right and bottom left. */
export type Corners = Length | readonly [topLeft: Length, topRight: Length, bottomRight: Length, bottomLeft: Length];
/** A colour as CSS writes it (`#rgb`, `#rrggbbaa`, `rgb()`, `rgba()`), or as the wire carries it. */
export type Colour = string | Readonly<PanelColor>;

export type Align = 'flex-start' | 'flex-end' | 'center' | 'stretch';
export type Justify = 'flex-start' | 'flex-end' | 'center' | 'space-between' | 'space-around' | 'space-evenly';

/** How a box is laid out. Null is CSS's `auto`. */
export interface BoxStyle {
  display: 'flex' | 'none';
  position: 'relative' | 'absolute';
  /** Top, right, bottom and left of an absolute box, from the padding box of what holds it; a relative box is moved by them after layout. */
  inset: readonly [top: Length | null, right: Length | null, bottom: Length | null, left: Length | null];
  width: Length | null;
  height: Length | null;
  minWidth: Length | null;
  minHeight: Length | null;
  maxWidth: Length | null;
  maxHeight: Length | null;
  aspectRatio: number | null;
  padding: Edges;
  margin: Edges;
  /** Both gaps at once, where `rowGap` or `columnGap` is null. */
  gap: number;
  rowGap: number | null;
  columnGap: number | null;
  flexDirection: 'row' | 'column' | 'row-reverse' | 'column-reverse';
  flexWrap: 'nowrap' | 'wrap' | 'wrap-reverse';
  flexGrow: number;
  flexShrink: number;
  flexBasis: Length | null;
  justifyContent: Justify;
  alignItems: Align;
  alignSelf: 'auto' | Align;
  alignContent: Justify | 'stretch';
  overflow: 'visible' | 'hidden' | 'scroll';
  zIndex: number;
}

/** How a box is painted, after layout. */
export interface PaintStyle {
  backgroundColor: Colour | null;
  background: PanelGradient | null;
  borderWidth: number | readonly [top: number, right: number, bottom: number, left: number];
  borderColor: Colour | readonly [top: Colour, right: Colour, bottom: Colour, left: Colour];
  borderRadius: Corners;
  boxShadow: readonly PanelShadow[];
  opacity: number;
  transform: PanelTransform | null;
  transition: readonly PanelTransition[];
  pointerEvents: 'auto' | 'none';
  disabled: boolean;
  /** Laid over the rest while the pointer is over the box, while it is pressed, and while it is `disabled`. */
  hover: Partial<NodeStyle> | null;
  active: Partial<NodeStyle> | null;
  disabledStyle: Partial<NodeStyle> | null;
}

/** How the text of a `uitext` is set. */
export interface TextStyle {
  value: string;
  fontSize: number;
  fontWeight: string | number;
  fontStyle: 'normal' | 'italic';
  /** A CSS font family as the page writes it; a program's is one of the wire's three, which the page maps to its own. */
  fontFamily: string;
  color: Colour;
  lineHeight: number;
  letterSpacing: number;
  textAlign: 'left' | 'center' | 'right';
  textTransform: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
  whiteSpace: 'normal' | 'nowrap' | 'pre-wrap';
  maxLines: number | null;
  textOverflow: 'clip' | 'ellipsis';
  textShadow: readonly PanelTextShadow[];
  textStroke: readonly [width: number, r: number, g: number, b: number, a: number] | null;
}

/** How a whole panel stands. */
export interface PanelPlace {
  /** In the world where its node stands, or on the screen. */
  space: 'world' | 'screen';
  /** Metres to a pixel of the panel, in the world. */
  size: number;
  /** Whether it turns to whoever looks: not at all, about the upright alone, or wholly. In the world. */
  billboard: 'none' | 'y' | 'full';
  /** The point of the panel that stands where it is placed, from 0, 0 at the top left to 1, 1 at the bottom right. */
  pivot: readonly [x: number, y: number];
  /** On the screen: where, from 0, 0 at the top left to 1, 1 at the bottom right, and moved from there by `offset` CSS pixels. */
  anchor: readonly [x: number, y: number];
  offset: readonly [x: number, y: number];
  /** `cursor`: aiming offers it and a click hands out a cursor for it; `reticle`: aiming at it presses it. */
  interaction: 'cursor' | 'reticle';
}

/** Everything any node may hold; a kind reads its own part. */
export type NodeStyle = BoxStyle & PaintStyle & TextStyle & PanelPlace;

export const BOX_DEFAULTS: BoxStyle = {
  display: 'flex', position: 'relative', inset: [null, null, null, null], width: null, height: null, minWidth: null, minHeight: null,
  maxWidth: null, maxHeight: null, aspectRatio: null, padding: 0, margin: 0, gap: 0, rowGap: null, columnGap: null,
  flexDirection: 'column', flexWrap: 'nowrap', flexGrow: 0, flexShrink: 0, flexBasis: null, justifyContent: 'flex-start',
  alignItems: 'stretch', alignSelf: 'auto', alignContent: 'flex-start', overflow: 'visible', zIndex: 0,
};

export const PAINT_DEFAULTS: PaintStyle = {
  backgroundColor: null, background: null, borderWidth: 0, borderColor: '#000000', borderRadius: 0, boxShadow: [], opacity: 1,
  transform: null, transition: [], pointerEvents: 'auto', disabled: false, hover: null, active: null, disabledStyle: null,
};

export const TEXT_DEFAULTS: TextStyle = {
  value: '', fontSize: 16, fontWeight: 400, fontStyle: 'normal', fontFamily: 'system-ui, sans-serif', color: '#fff', lineHeight: 1.2,
  letterSpacing: 0, textAlign: 'left', textTransform: 'none', whiteSpace: 'normal', maxLines: null, textOverflow: 'clip', textShadow: [],
  textStroke: null,
};

export const PANEL_DEFAULTS: PanelPlace = {
  space: 'world', size: 0.01, billboard: 'none', pivot: [0.5, 0.5], anchor: [0, 0], offset: [0, 0], interaction: 'cursor',
};

/** The font the page draws a program's family with. */
export const PROGRAM_FONTS: Record<string, string> = {
  'sans-serif': 'system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  monospace: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
};
