// The panels of the block the visitor is inside (the wire's rule 13), drawn as the page draws its own: what the
// program shows on them (./PanelBook) becomes the page's own nodes (../../nodes/UI, UIView, UIText), under a root of
// their own that stands where the block's frame has its origin, in the inside's picture. ../../systems/ClientPanels
// draws them with every other panel, and ../../systems/ClientPointer points at them.
//
// Made when the visitor steps in and destroyed when they step out (../../systems/ClientInteriors); `update` once a frame
// in between, before the stage cleans. Each panel stands where its place in the mirror stands (`Interior.panelAt`), and
// is shown while that is. A pointer handler the program set becomes one here that tells the program (`Interior.pointer`):
// down and up go to the deepest node that has one, and the program passes them on to what that node is in.
//
// Nothing here reads a program's word but through the gate: every prop is of a shape the gate held to the wire, and a
// `uitext`'s `value` is drawn as letters.

import * as THREE from 'three';
import { Root } from '../../nodes/Root';
import { UI } from '../../nodes/UI';
import { UIText } from '../../nodes/UIText';
import { UIView } from '../../nodes/UIView';
import type { NodePointerEvent } from '../../nodes/Node';
import type { Interior } from '../../systems/ClientInteriors';
import type { World } from '../../World';
import { PANEL_EVENT } from '../../sandbox/wire';
import type { PanelEventType, PanelNode, PanelProps, PanelTick } from '../../sandbox/wire';
import { BOX_DEFAULTS, PAINT_DEFAULTS, PANEL_DEFAULTS, PROGRAM_FONTS } from '../panels/panelStyle';

interface Drawn {
  ui: UI;
  nodes: Map<number, UIView>;
  /** The place last written, to write it again only when it moved. */
  placed: THREE.Matrix4;
}

/** Where a node is, for the pointer's word about it. */
const named = new WeakMap<UIView, { id: number; h: number }>();

const _position = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _scale = new THREE.Vector3();

/** A prop as the page's nodes take it: the program's three font families are the page's own fonts. */
function style(v: PanelProps): Record<string, unknown> {
  const out: Record<string, unknown> = { ...v };
  if (typeof v.fontFamily === 'string') out.fontFamily = PROGRAM_FONTS[v.fontFamily] ?? PROGRAM_FONTS['sans-serif'];
  // Pictures come in the second pass: a `uiimage` is a box until then.
  delete out.src;
  delete out.objectFit;
  return out;
}

export class ProgramPanels {
  readonly #world: World;
  readonly #interior: Interior;
  readonly #root: Root;
  readonly #drawn = new Map<number, Drawn>();

  /** `center` is where the block's frame has its origin in the world: the middle of its floor. */
  constructor(world: World, interior: Interior, center: { x: number; z: number }) {
    this.#world = world;
    this.#interior = interior;
    this.#root = new Root(world, { position: [center.x, 0, center.z] });
    this.#root.picture = 'inside';
    interior.panels.again();
  }

  /** Brings the panels up to date with what the program shows, puts them where they stand, and says what the next tick says of them. */
  update(): void {
    const book = this.#interior.panels;
    for (const id of book.gone()) this.#drop(id);
    for (const id of book.ids()) {
      const taken = book.take(id);
      if (!taken) continue;
      if ('whole' in taken) this.#make(id, taken.whole);
      else {
        const drawn = this.#drawn.get(id);
        if (!drawn) continue;
        for (const [h, change] of taken.set) {
          const node = drawn.nodes.get(h);
          if (!node) continue;
          node.set(style(change.v));
          if (change.e !== undefined) this.#handlers(node, id, h, change.e);
        }
      }
    }
    for (const [id, drawn] of this.#drawn) this.#place(id, drawn);
    this.#interior.ui(this.#tick());
  }

  /** Takes everything out of the world. */
  destroy(): void {
    this.#drawn.clear();
    this.#root.destroy();
    this.#interior.ui(null);
  }

  #make(id: number, nodes: readonly PanelNode[]): void {
    // Changing the children sends the whole panel again. Keep the mounted root that owns the cursor.
    const previous = this.#drawn.get(id);
    const made = new Map<number, UIView>();
    let ui: UI | null = null;
    for (const node of nodes) {
      const v = style(node.v);
      const view = node.n === 'ui' ? previous?.ui ?? new UI(v) : node.n === 'uitext' ? new UIText(v) : new UIView(v);
      if (view instanceof UI) {
        ui = view;
        if (previous) {
          for (const child of ui.children.slice()) ui.remove(child);
          ui.set({ ...BOX_DEFAULTS, ...PAINT_DEFAULTS, ...PANEL_DEFAULTS, ...v });
        } else {
          ui.program = true;
          ui.active = false;
          this.#root.add(ui);
        }
      } else made.get(node.p)?.add(view);
      named.set(view, { id, h: node.h });
      this.#handlers(view, id, node.h, node.e);
      made.set(node.h, view);
    }
    if (previous) previous.nodes = made;
    else if (ui) this.#drawn.set(id, { ui, nodes: made, placed: new THREE.Matrix4().set(NaN, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0) });
  }

  #drop(id: number): void {
    const drawn = this.#drawn.get(id);
    if (!drawn) return;
    this.#root.remove(drawn.ui);
    this.#drawn.delete(id);
  }

  /** Gives a node the handlers the program set on it, each of which tells the program. */
  #handlers(view: UIView, id: number, h: number, e: number): void {
    const tell = (type: PanelEventType, stop: boolean) => (event: NodePointerEvent) => {
      // Down and up go to the program's deepest node with a handler, which passes them on itself.
      if (stop) event.stopPropagation();
      this.#interior.pointer(id, h, type);
    };
    view.onPointerDown = e & PANEL_EVENT.down ? tell('down', true) : null;
    view.onPointerUp = e & PANEL_EVENT.up ? tell('up', true) : null;
    view.onPointerEnter = e & PANEL_EVENT.enter ? tell('enter', false) : null;
    view.onPointerLeave = e & PANEL_EVENT.leave ? tell('leave', false) : null;
  }

  /** Stands the panel where its place in the mirror stands, and shows it while that is shown. */
  #place(id: number, drawn: Drawn): void {
    const at = this.#interior.panelAt(id);
    const shown = !!at && at.visible;
    if (drawn.ui.active !== shown) drawn.ui.active = shown;
    if (!at || drawn.placed.equals(at.matrix)) return;
    drawn.placed.copy(at.matrix);
    at.matrix.decompose(_position, _turn, _scale);
    drawn.ui.position.copy(_position);
    drawn.ui.quaternion.copy(_turn);
    drawn.ui.scale.copy(_scale);
  }

  /** The screen's size in CSS pixels, and the program's node the pointer is over, where in its panel. */
  #tick(): PanelTick | null {
    if (this.#drawn.size === 0) return null;
    const screen: [number, number] = [window.innerWidth, window.innerHeight];
    const hit = (this.#world as World & { pointer?: { hit: { node: unknown; x: number; y: number } | null } }).pointer?.hit;
    const where = hit && hit.node instanceof UIView ? named.get(hit.node) : undefined;
    return { screen, pointer: where && hit ? [where.id, where.h, hit.x, hit.y] : null };
  }
}
