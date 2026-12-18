// A box in a panel (./UI), with other boxes or text in it, laid out as CSS's flexbox does it (../extras/panels/panelLayout). It
// has no place in the world of its own: where it goes is the layout's to say. Writing any of its properties has the
// panel laid out anew, once, before the next picture.
//
// Its `style` is what it was told, every prop of a box (../extras/panels/panelStyle) with CSS's defaults where it was
// told nothing. Its `look` is what it is laid out and painted with: the style with its states laid over it as CSS lays
// `:hover`, `:active` and `:disabled` over a page's rules, the hover style first, then the active one, then the
// disabled one last. The page keeps the states: the pointer (../systems/ClientPointer) says when a box is `hovered`
// and `pressed`, and a box is disabled while its `disabled` is set.
//
// Two of a box's props have names a node has already, `position` (where a node stands) and `active` (whether it is in
// the world). A box is given CSS's `position` ('relative' or 'absolute') and its pressed style `active` (an object, or
// null) in its data or with `set`, which tell them from the node's by their values.

import { Node, type NodeData } from './Node';
import type { UI } from './UI';
import type { LayoutBox } from '../extras/panels/panelLayout';
import { BOX_DEFAULTS, PAINT_DEFAULTS, type BoxStyle, type NodeStyle, type PaintStyle } from '../extras/panels/panelStyle';

/** What a box is styled with. */
export type ViewStyle = BoxStyle & PaintStyle;

/** The props whose names a node already has for itself. */
const NODE_NAMES = new Set(['position', 'active']);

export interface UIViewData extends Omit<NodeData, 'position' | 'active'>, Partial<Omit<ViewStyle, 'position' | 'active'>> {
  /** Where the node stands under its parent, or CSS's `position` of the box. */
  position?: NodeData['position'] | ViewStyle['position'];
  /** Whether the node is in the world, or the style laid over the box's own while it is pressed. */
  active?: boolean | ViewStyle['active'];
}

/** Gives the nodes of a class a property for every name in `defaults`, kept in their `style`, but those a node has already. */
export function defineStyle(kind: { prototype: UIView }, defaults: object): void {
  for (const name of Object.keys(defaults)) {
    if (NODE_NAMES.has(name)) continue;
    Object.defineProperty(kind.prototype, name, {
      get(this: UIView) {
        return (this.style as unknown as Record<string, unknown>)[name];
      },
      set(this: UIView, value: unknown) {
        const style = this.style as unknown as Record<string, unknown>;
        if (style[name] === value) return;
        style[name] = value;
        this.restyle();
      },
    });
  }
}

/** The data a node takes for itself, the rest being its style's. */
function nodeData(data: UIViewData): NodeData {
  const { position, active, ...rest } = data as UIViewData & Record<string, unknown>;
  const own: NodeData = { ...(rest as NodeData) };
  if (Array.isArray(position)) own.position = position as NodeData['position'];
  if (typeof active === 'boolean') own.active = active;
  return own;
}

export interface UIView extends Omit<ViewStyle, 'position' | 'active'> {}
export class UIView extends Node implements LayoutBox {
  /** What it was told, with the defaults of its kind where it was told nothing. */
  readonly style: ViewStyle;
  readonly box = { left: 0, top: 0, width: 0, height: 0 };
  readonly contentBox = { left: 0, top: 0, width: 0, height: 0 };
  /** The panel it is drawn in, while it is in the world. */
  ui: UI | null = null;
  /**
   * As of the last layout: how large what is in it is, its padding with it (CSS's `scrollWidth` and `scrollHeight`), and
   * how large the part of it that shows is, the box within its border (`clientWidth`, `clientHeight`).
   */
  scrollWidth = 0;
  scrollHeight = 0;
  clientWidth = 0;
  clientHeight = 0;
  #scrollTop = 0;
  #scrollLeft = 0;
  #hovered = false;
  #pressed = false;
  #look: ViewStyle | null = null;

  /** `defaults` are those of the kind of box that extends this one. */
  constructor(data: UIViewData = {}, defaults: object = {}) {
    super(nodeData(data));
    const style: Record<string, unknown> = { ...BOX_DEFAULTS, ...PAINT_DEFAULTS, ...defaults };
    for (const name of Object.keys(style)) {
      const value = (data as Record<string, unknown>)[name];
      if (value === undefined) continue;
      // The node's own `position` and `active` are not the box's.
      if (name === 'position' && Array.isArray(value)) continue;
      if (name === 'active' && typeof value === 'boolean') continue;
      style[name] = value;
    }
    this.style = style as unknown as ViewStyle;
  }

  /** Sets props of its style by name, its `position` and `active` among them. A name its kind has not is a mistake. */
  set(props: Partial<NodeStyle>): this {
    const style = this.style as unknown as Record<string, unknown>;
    let changed = false;
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined) continue;
      if (!(name in style)) throw new Error(`a ${this.constructor.name} has no ${name}`);
      if (style[name] === value) continue;
      style[name] = value;
      changed = true;
    }
    if (changed) this.restyle();
    return this;
  }

  /** Its style changed: what it looks like is worked out anew, and its panel laid out again. */
  restyle(): void {
    this.#look = null;
    this.ui?.relayout();
  }

  /** What it is laid out and painted with: its style with its states laid over it, in CSS's order. Read it, never write it. */
  get look(): ViewStyle {
    if (!this.#look) {
      const { style } = this;
      const over = [this.#hovered && style.hover, this.#pressed && style.active, style.disabled && style.disabledStyle].filter(Boolean) as Partial<NodeStyle>[];
      if (over.length === 0) this.#look = style;
      else {
        const look = { ...style } as Record<string, unknown>;
        for (const state of over) for (const [name, value] of Object.entries(state)) if (value !== undefined && name in look) look[name] = value;
        this.#look = look as unknown as ViewStyle;
      }
    }
    return this.#look;
  }

  /** Whether the pointer is over it. Its hover style follows. */
  get hovered(): boolean {
    return this.#hovered;
  }

  set hovered(hovered: boolean) {
    if (hovered === this.#hovered) return;
    this.#hovered = hovered;
    if (this.style.hover) this.restyle();
  }

  /** Whether the pointer pressed it and has not let go. Its active style follows. */
  get pressed(): boolean {
    return this.#pressed;
  }

  set pressed(pressed: boolean) {
    if (pressed === this.#pressed) return;
    this.#pressed = pressed;
    if (this.style.active) this.restyle();
  }

  /** How far what is in it has scrolled up and to the left, from 0 to as far as there is more of it than shows. */
  get scrollTop(): number {
    return this.#scrollTop;
  }

  set scrollTop(top: number) {
    const at = Math.min(Math.max(0, this.scrollHeight - this.clientHeight), Math.max(0, top));
    if (at === this.#scrollTop) return;
    this.#scrollTop = at;
    this.ui?.relayout();
  }

  get scrollLeft(): number {
    return this.#scrollLeft;
  }

  set scrollLeft(left: number) {
    const at = Math.min(Math.max(0, this.scrollWidth - this.clientWidth), Math.max(0, left));
    if (at === this.#scrollLeft) return;
    this.#scrollLeft = at;
    this.ui?.relayout();
  }

  /** For the layout: how large what is in it is now, which holds what it has scrolled within that. */
  scrolled(scrollWidth: number, scrollHeight: number, clientWidth: number, clientHeight: number): void {
    Object.assign(this, { scrollWidth, scrollHeight, clientWidth, clientHeight });
    this.#scrollTop = Math.min(Math.max(0, scrollHeight - clientHeight), this.#scrollTop);
    this.#scrollLeft = Math.min(Math.max(0, scrollWidth - clientWidth), this.#scrollLeft);
  }

  get boxes(): readonly UIView[] {
    return (this.children as UIView[]).filter((child) => child.active);
  }

  override add(node: Node): this {
    if (!(node instanceof UIView) || node.isPanel) throw new Error('only boxes and text go into a panel');
    return super.add(node);
  }

  /** Whether this is a whole panel, which no other may have in it. */
  get isPanel(): boolean {
    return false;
  }

  protected override mount(): void {
    this.ui = (this.parent as UIView).ui;
    this.ui?.relayout();
  }

  protected override unmount(): void {
    this.ui?.relayout();
    this.ui = null;
  }
}
defineStyle(UIView, { ...BOX_DEFAULTS, ...PAINT_DEFAULTS });
