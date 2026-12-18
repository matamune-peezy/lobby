// A panel: boxes (./UIView) and text (./UIText) on a flat rectangle that stands where its node does, or turns to
// whoever looks, or is fixed on the screen. It is itself the outermost of its boxes, as large as what is in it unless
// told otherwise.
//
// It draws nothing. It comes down to a list of rectangles in pixels of the panel (`quads`, of the kinds
// ../extras/panels/PanelMesh draws), made anew only when something in it changed, and ../systems/ClientPanels draws
// those of all panels at once. They are in the order CSS paints a page: the boxes in a box by their `zIndex`, and of
// each box its shadows outside, its background colour and then its gradient, its shadows inside, its border, then
// what is in it, which moves with its transform, is moved by its scrolling and is clipped where it is told to be. A
// text's letters come with its shadows first, then its outline, then the letters themselves.

import { Quaternion, Vector3 } from 'three';
import { GLYPH_SIZE, type GlyphAtlas } from '../extras/panels/GlyphAtlas';
import { layout } from '../extras/panels/panelLayout';
import { faded, panelColor, type PanelColor } from '../extras/panels/panelColor';
import { QUAD, type Clip, type Four, type PanelQuad } from '../extras/panels/PanelMesh';
import { PANEL_DEFAULTS, type Colour, type Corners, type Length, type NodeStyle, type PanelPlace } from '../extras/panels/panelStyle';
import type { PanelGradient, PanelShadow, PanelTextShadow } from '../sandbox/wire';
import { UIText } from './UIText';
import { UIView, defineStyle, type UIViewData } from './UIView';

export interface UIData extends UIViewData, Partial<PanelPlace> {}

const DEFAULTS: PanelPlace = PANEL_DEFAULTS;

/** A rectangle of a panel, as ../extras/panels/PanelMesh draws it. */
export type Quad = PanelQuad;

/** A rectangle of CSS pixels on the screen, from its top left. */
export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The thumb that shows where a box that scrolls is: its width, its gap from the box's edge, its least length and its colour. */
const THUMB = { width: 4, inset: 2, least: 24, color: [1, 1, 1, 0.3] as PanelColor };

/** What a box is painted with: its look, its style with the states it is in laid over (./UIView). */
const lookOf = (view: UIView): Partial<NodeStyle> => view.look as unknown as Partial<NodeStyle>;

/** A length of `whole`, in pixels. */
const length = (value: Length | null | undefined, whole: number): number => (Array.isArray(value) ? (value[0] / 100) * whole : ((value as number | null | undefined) ?? 0));

const NONE: Four = [0, 0, 0, 0];

/** Where a box's pixels are drawn: so many times as large and moved by so much, from the panel's pixels. Its transforms make it. */
interface Frame {
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
}

const position = new Vector3();
const turn = new Quaternion();
const scale = new Vector3();
const back = new Vector3();
const UP = new Vector3(0, 1, 0);

export interface UI extends PanelPlace {}
export class UI extends UIView {
  /** In the order they are painted. */
  quads: Quad[] = [];
  /**
   * The top left corner, and what a pixel to the right and a pixel down are, as of the last `face`: in the world, or
   * for a panel on the screen, as of the last `place`, in CSS pixels of the screen with y up.
   */
  readonly corner = new Vector3();
  readonly right = new Vector3();
  readonly down = new Vector3();
  /** For a panel on the screen, where it stood when it was last drawn, in CSS pixels from the top left of the screen. */
  readonly screenRect: ScreenRect = { left: 0, top: 0, width: 0, height: 0 };
  /** How much of it is seen, from 0 to 1, over what its own style says. Whoever writes it does so right before the picture. */
  opacity = 1;
  /**
   * A block's program made it. Its letters are from the programs' atlas, apart from those the page writes names with,
   * so that no block can crowd those out, and it draws nothing past its own box.
   */
  program = false;
  #laidOut = false;

  constructor(data: UIData = {}, defaults: object = {}) {
    super(data, { ...DEFAULTS, ...defaults });
  }

  override get isPanel(): boolean {
    return true;
  }

  /** The letters it is written with. A world without panels has none, and the panel is then never laid out. */
  get atlas(): GlyphAtlas | undefined {
    const panels = this.ctx?.world.panels;
    return this.program ? panels?.programAtlas : panels?.atlas;
  }

  protected override mount(): void {
    this.ui = this;
    this.ctx!.world.panels?.add(this);
    this.relayout();
  }

  protected override unmount(): void {
    this.ctx!.world.panels?.remove(this);
    this.ui = null;
  }

  /** Something in it changed. However often this is said, it is laid out once. */
  relayout(): void {
    this.#laidOut = false;
    this.setDirty();
  }

  protected override commit(): void {
    if (!this.#laidOut) this.#layOut();
    this.ctx!.world.panels?.changed();
  }

  #layOut(): void {
    const { atlas } = this;
    if (!atlas) return;
    this.#laidOut = true;
    layout(this);
    this.quads = [];
    const { width, height } = this.box;
    // A program's panel draws nothing past its own box, rounded as its corners are: a shadow of its own that would
    // reach out is cut there.
    const radius = this.program ? Math.min(...corners(lookOf(this).borderRadius ?? 0, width, height, 1)) : 0;
    const clip = this.program ? { left: 0, top: 0, right: width, bottom: height, radius } : null;
    this.#paint(this, { scaleX: 1, scaleY: 1, x: 0, y: 0 }, 1, clip, atlas);
  }

  /** Adds a rectangle, unless nothing of it would be seen. */
  #push(quad: Quad): void {
    const { x, y, width, height, clip } = quad;
    if (!(width > 0 && height > 0)) return;
    if (clip && (x >= clip.right || y >= clip.bottom || x + width <= clip.left || y + height <= clip.top)) return;
    this.quads.push(quad);
  }

  /** Paints a box and what is in it, in the frame of what holds it, as seen as `opacity` and within `clip`. */
  #paint(view: UIView, outer: Frame, opacity: number, clip: Clip | null, atlas: GlyphAtlas): void {
    const look = lookOf(view);
    if (look.display === 'none') return;
    const seen = opacity * (look.opacity ?? 1);
    if (seen <= 0) return;
    const { box } = view;
    // The box's transform moves it, and scales it about its middle, after layout.
    let frame = outer;
    if (look.transform) {
      const [tx, ty, sx, sy] = look.transform;
      const [cx, cy] = [box.left + box.width / 2, box.top + box.height / 2];
      frame = {
        scaleX: outer.scaleX * sx,
        scaleY: outer.scaleY * sy,
        x: outer.x + outer.scaleX * (cx + length(tx, box.width) - sx * cx),
        y: outer.y + outer.scaleY * (cy + length(ty, box.height) - sy * cy),
      };
    }
    const [x0, x1] = [frame.x + frame.scaleX * box.left, frame.x + frame.scaleX * (box.left + box.width)];
    const [y0, y1] = [frame.y + frame.scaleY * box.top, frame.y + frame.scaleY * (box.top + box.height)];
    const [x, y, width, height] = [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)];
    const grown = Math.min(Math.abs(frame.scaleX), Math.abs(frame.scaleY));
    const radii = corners(look.borderRadius ?? 0, box.width, box.height, grown);
    const widths = borderWidths(look.borderWidth ?? 0, grown);
    const shadows = look.boxShadow ?? [];
    // CSS paints the first shadow on top.
    for (let i = shadows.length - 1; i >= 0; i -= 1) if (!shadows[i][8]) this.#shadow(shadows[i], x, y, width, height, radii, grown, seen, clip);
    if (look.backgroundColor) {
      const color = faded(panelColor(look.backgroundColor), seen);
      if (color[3] > 0) this.#push({ kind: QUAD.fill, x, y, width, height, color, shape: radii, clip, params: NONE, more: null, vector: null });
    }
    if (look.background) this.#gradient(look.background, x, y, width, height, radii, seen, clip);
    const padding = { left: x + widths[3], top: y + widths[0], right: x + width - widths[1], bottom: y + height - widths[2] };
    const innerRadii = innerCorners(radii, widths);
    for (let i = shadows.length - 1; i >= 0; i -= 1) if (shadows[i][8]) this.#inset(shadows[i], padding, innerRadii, grown, seen, clip);
    if (widths.some((side) => side > 0)) this.#border(look.borderColor ?? '#000000', x, y, width, height, radii, widths, seen, clip);
    if (view instanceof UIText) this.#write(view, look, frame, seen, clip, atlas);

    // What is in it: clipped to within its border where it does not let it overflow, and moved by what it has scrolled.
    const overflow = look.overflow ?? 'visible';
    let inner = clip;
    if (overflow !== 'visible') inner = meet(clip, { ...padding, radius: Math.min(...innerRadii) });
    let within = frame;
    const [scrollLeft, scrollTop] = overflow === 'scroll' ? [view.scrollLeft, view.scrollTop] : [0, 0];
    if (scrollLeft || scrollTop) within = { ...frame, x: frame.x - frame.scaleX * scrollLeft, y: frame.y - frame.scaleY * scrollTop };
    for (const child of stacked(view)) this.#paint(child, within, seen, inner, atlas);
    if (overflow === 'scroll') this.#thumbs(view, padding, frame, seen, inner);
  }

  #shadow(shadow: PanelShadow, x: number, y: number, width: number, height: number, radii: Four, grown: number, seen: number, clip: Clip | null): void {
    const [ox, oy, blur, spread, r, g, b, a] = shadow;
    const color: PanelColor = [r, g, b, a * seen];
    if (color[3] <= 0) return;
    const [dx, dy, s, sigma] = [ox * grown, oy * grown, spread * grown, (blur * grown) / 2];
    if (width + 2 * s <= 0 || height + 2 * s <= 0) return;
    // The shadow with its blur, and a pixel more for the smoothing of its edge.
    const reach = 3 * sigma + 1;
    const left = Math.min(x, x + dx - s - reach);
    const top = Math.min(y, y + dy - s - reach);
    const right = Math.max(x + width, x + dx + width + s + reach);
    const bottom = Math.max(y + height, y + dy + height + s + reach);
    this.#push({
      kind: QUAD.shadow, x: left, y: top, width: right - left, height: bottom - top, color, shape: radii, clip,
      params: [x - left, y - top, x + width - left, y + height - top], more: [[dx, dy, s, sigma]], vector: null,
    });
  }

  #inset(shadow: PanelShadow, padding: Edges, radii: Four, grown: number, seen: number, clip: Clip | null): void {
    const [ox, oy, blur, spread, r, g, b, a] = shadow;
    const color: PanelColor = [r, g, b, a * seen];
    if (color[3] <= 0) return;
    const { left, top, right, bottom } = padding;
    this.#push({
      kind: QUAD.inset, x: left, y: top, width: right - left, height: bottom - top, color, shape: radii, clip,
      params: NONE, more: [[ox * grown, oy * grown, spread * grown, (blur * grown) / 2]], vector: null,
    });
  }

  #gradient(gradient: PanelGradient, x: number, y: number, width: number, height: number, radii: Four, seen: number, clip: Clip | null): void {
    const { stops } = gradient;
    if (stops.length === 0) return;
    // Four stops, the last said again where there are fewer, each no earlier than the one before it.
    const colors: Four[] = [];
    const places: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const [r, g, b, a, at] = stops[Math.min(i, stops.length - 1)];
      colors.push([r, g, b, a * seen]);
      places.push(Math.max(at, places[i - 1] ?? 0));
    }
    let vector: readonly [number, number];
    if (gradient.g === 'radial') {
      // CSS's ellipse to the farthest corner, from the middle.
      vector = [1 / Math.max((width / 2) * Math.SQRT2, 1e-6), 1 / Math.max((height / 2) * Math.SQRT2, 1e-6)];
    } else {
      // CSS's angle: 0 is to the top and 90 to the right, and the line is as long as the box is seen along it, corner to corner.
      const angle = (gradient.angle * Math.PI) / 180;
      const [ax, ay] = [Math.sin(angle), -Math.cos(angle)];
      const along = Math.max(Math.abs(width * ax) + Math.abs(height * ay), 1e-6);
      vector = [ax / along, ay / along];
    }
    this.#push({
      kind: gradient.g === 'radial' ? QUAD.radial : QUAD.linear, x, y, width, height, color: colors[0], shape: radii, clip,
      params: places as unknown as Four, more: [colors[1], colors[2], colors[3]], vector,
    });
  }

  #border(colour: NonNullable<NodeStyle['borderColor']>, x: number, y: number, width: number, height: number, radii: Four, widths: Four, seen: number, clip: Clip | null): void {
    const one = typeof colour === 'string' || typeof colour[0] === 'number';
    const sides = (one ? [colour, colour, colour, colour] : colour) as readonly Colour[];
    const [top, right, bottom, left] = sides.map((side) => faded(panelColor(side), seen));
    if (top[3] <= 0 && right[3] <= 0 && bottom[3] <= 0 && left[3] <= 0) return;
    this.#push({ kind: QUAD.border, x, y, width, height, color: top, shape: radii, clip, params: widths, more: [right, bottom, left], vector: null });
  }

  /** The thumbs of a box that scrolls, at its right and its bottom, where it has more in it than it shows. */
  #thumbs(view: UIView, padding: Edges, frame: Frame, seen: number, clip: Clip | null): void {
    const { scrollWidth, scrollHeight, clientWidth, clientHeight, scrollTop, scrollLeft } = view;
    const color = faded(THUMB.color, seen);
    const grown = Math.min(Math.abs(frame.scaleX), Math.abs(frame.scaleY));
    const [thick, inset, least] = [THUMB.width * grown, THUMB.inset * grown, THUMB.least * grown];
    const radius = thick / 2;
    const shape: Four = [radius, radius, radius, radius];
    const down = scrollHeight - clientHeight;
    if (down > 0.5) {
      const room = padding.bottom - padding.top;
      const long = Math.min(room, Math.max(least, (room * clientHeight) / scrollHeight));
      const along = Math.min(1, Math.max(0, scrollTop / down));
      this.#push({ kind: QUAD.fill, x: padding.right - thick - inset, y: padding.top + (room - long) * along, width: thick, height: long, color, shape, clip, params: NONE, more: null, vector: null });
    }
    const across = scrollWidth - clientWidth;
    if (across > 0.5) {
      const room = padding.right - padding.left;
      const long = Math.min(room, Math.max(least, (room * clientWidth) / scrollWidth));
      const along = Math.min(1, Math.max(0, scrollLeft / across));
      this.#push({ kind: QUAD.fill, x: padding.left + (room - long) * along, y: padding.bottom - thick - inset, width: long, height: thick, color, shape, clip, params: NONE, more: null, vector: null });
    }
  }

  /** The letters of a text where its lines are: all its shadows first, the last of them lowest, then its outline, then the letters. */
  #write(text: UIText, look: Partial<NodeStyle>, frame: Frame, seen: number, clip: Clip | null, atlas: GlyphAtlas): void {
    const { font } = text;
    const size = (look.fontSize ?? text.fontSize) / GLYPH_SIZE;
    const spacing = look.letterSpacing ?? 0;
    const placed: { x: number; y: number; width: number; height: number; uv: Four }[] = [];
    for (const line of text.lines()) {
      let { x } = line;
      for (const letter of line.text) {
        const glyph = atlas.glyph(font, letter);
        if (!glyph) continue;
        if (glyph.width > 0) {
          const [left, top] = [frame.x + frame.scaleX * (x + glyph.x * size), frame.y + frame.scaleY * (line.y + glyph.y * size)];
          const [width, height] = [frame.scaleX * glyph.width * size, frame.scaleY * glyph.height * size];
          placed.push({ x: Math.min(left, left + width), y: Math.min(top, top + height), width: Math.abs(width), height: Math.abs(height), uv: glyph.uv });
        }
        x += glyph.advance * size + spacing;
      }
    }
    if (placed.length === 0) return;
    const kind = this.program ? QUAD.programLetter : QUAD.letter;
    const grown = Math.min(Math.abs(frame.scaleX), Math.abs(frame.scaleY));
    // Pixels of the panel to one of the atlas, and how far from an outline the atlas knows, in pixels of the panel.
    const perGlyph = size * grown;
    const reach = atlas.reach * perGlyph;
    const letters = (color: PanelColor, dx: number, dy: number, grow: number, blur: number) => {
      if (color[3] <= 0) return;
      // A letter grown and blurred past what the atlas knows of it would show the edge of its square.
      const out = Math.min(grow, reach * 0.9);
      const params: Four = [out, Math.max(0, Math.min(blur, reach * 0.95 - out)), perGlyph, atlas.reach];
      for (const { x, y, width, height, uv } of placed) this.#push({ kind, x: x + dx, y: y + dy, width, height, color, shape: uv, clip, params, more: null, vector: null });
    };
    const shadows: readonly PanelTextShadow[] = look.textShadow ?? [];
    for (let i = shadows.length - 1; i >= 0; i -= 1) {
      const [dx, dy, blur, r, g, b, a] = shadows[i];
      letters([r, g, b, a * seen], dx * grown, dy * grown, 0, blur * grown);
    }
    // An outline is as wide as CSS's, whose half within the letters the letters cover.
    const stroke = look.textStroke;
    if (stroke && stroke[0] > 0) letters([stroke[1], stroke[2], stroke[3], stroke[4] * seen], 0, 0, (stroke[0] / 2) * grown, 0);
    letters(faded(panelColor(look.color ?? text.color), seen), 0, 0, 0, 0);
  }

  /** Works out where its corner and its sides are in the world, seen by an eye with this rotation. A panel on the screen is placed by `place` instead. */
  face(eye: Quaternion): void {
    if (this.space === 'screen') return;
    this.matrixWorld.decompose(position, turn, scale);
    if (this.billboard === 'full') turn.copy(eye);
    else if (this.billboard === 'y') {
      back.set(0, 0, 1).applyQuaternion(eye);
      turn.setFromAxisAngle(UP, Math.atan2(back.x, back.z));
    }
    this.right.set(this.size * scale.x, 0, 0).applyQuaternion(turn);
    this.down.set(0, -this.size * scale.y, 0).applyQuaternion(turn);
    const [x, y] = this.pivot;
    this.corner.copy(position).addScaledVector(this.right, -x * this.box.width).addScaledVector(this.down, -y * this.box.height);
  }

  /**
   * Places a panel on a screen of `width` by `height` CSS pixels, of which a device pixel is `1 / ratio`: by its
   * `anchor` on the screen, moved by `offset`, with its `pivot` there. A pixel of the panel is a CSS pixel, and its
   * corner falls on a device pixel, so that its letters are as sharp as they can be. Whether it moved.
   */
  place(width: number, height: number, ratio = 1): boolean {
    const [ax, ay] = this.anchor;
    const [ox, oy] = this.offset;
    const [px, py] = this.pivot;
    const { width: w, height: h } = this.box;
    const left = Math.round((ax * width + ox - px * w) * ratio) / ratio;
    const top = Math.round((ay * height + oy - py * h) * ratio) / ratio;
    const rect = this.screenRect;
    const moved = rect.left !== left || rect.top !== top || rect.width !== w || rect.height !== h;
    Object.assign(rect, { left, top, width: w, height: h });
    // The screen's camera has y up, as the world has.
    this.corner.set(left, -top, 0);
    this.right.set(1, 0, 0);
    this.down.set(0, -1, 0);
    return moved;
  }
}
defineStyle(UI, DEFAULTS);

/** Left, top, right and bottom, in pixels of the panel. */
interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The boxes in a box in the order they are painted: by `zIndex`, an absolute box over the rest, and of the same, as they come. */
function stacked(view: UIView): UIView[] {
  const boxes = view.boxes;
  const rank = (child: UIView) => {
    const look = lookOf(child);
    return (look.zIndex ?? 0) * 2 + (look.position === 'absolute' ? 1 : 0);
  };
  if (boxes.every((child) => rank(child) === 0)) return boxes as UIView[];
  return boxes
    .map((child, order) => ({ child, order, rank: rank(child) }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map(({ child }) => child);
}

/** The radii of a box's corners in pixels of the panel, made smaller together where two would overlap along a side, as CSS does. */
function corners(radius: Corners, width: number, height: number, grown: number): Four {
  const least = Math.min(width, height);
  const four = (Array.isArray(radius) && radius.length === 4 ? radius : [radius, radius, radius, radius]) as readonly Length[];
  const [tl, tr, br, bl] = four.map((one) => Math.max(0, length(one, least)));
  const fit = Math.min(1, width / (tl + tr || 1), width / (bl + br || 1), height / (tl + bl || 1), height / (tr + br || 1));
  const k = fit * grown;
  return [tl * k, tr * k, br * k, bl * k];
}

/** A border's widths, top, right, bottom and left, in pixels of the panel. */
function borderWidths(widths: number | readonly [number, number, number, number], grown: number): Four {
  const [t, r, b, l] = typeof widths === 'number' ? [widths, widths, widths, widths] : widths;
  return [t * grown, r * grown, b * grown, l * grown];
}

/** The corners within a border, as the shader rounds them (../extras/panels/PanelMesh): by the wider of the two sides each meets. */
function innerCorners([tl, tr, br, bl]: Four, [t, r, b, l]: Four): Four {
  return [Math.max(0, tl - Math.max(l, t)), Math.max(0, tr - Math.max(r, t)), Math.max(0, br - Math.max(r, b)), Math.max(0, bl - Math.max(l, b))];
}

/** Where two clips meet. The rounding is that of the inner one. */
function meet(outer: Clip | null, inner: Clip): Clip {
  if (!outer) return inner;
  return {
    left: Math.max(outer.left, inner.left),
    top: Math.max(outer.top, inner.top),
    right: Math.min(outer.right, inner.right),
    bottom: Math.min(outer.bottom, inner.bottom),
    radius: inner.radius,
  };
}
