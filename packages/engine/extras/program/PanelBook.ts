// What a block's program shows on its panels now (the wire's rule 13), as it passed the gate: each panel's nodes and
// their props, and what changed since whoever draws them last looked (`take`). It keeps no more than the panels are,
// however long nobody looks: changes are laid into the nodes they change, and a panel made anew is taken whole.
//
// It is plain data and draws nothing: ./ProgramPanels makes the page's nodes of it while the visitor is inside.

import type { Item, PanelNode, PanelProps } from '../../sandbox/wire';

/** What changed of a panel since it was last taken: the whole of it, or the props and handlers of some nodes. */
export type PanelTaken = { whole: readonly PanelNode[] } | { set: ReadonlyMap<number, { v: PanelProps; e?: number }> };

interface Kept {
  nodes: Map<number, PanelNode>;
  /** In the order they came: a parent before its boxes. */
  order: PanelNode[];
  whole: boolean;
  set: Map<number, { v: PanelProps; e?: number }>;
}

export class PanelBook {
  readonly #panels = new Map<number, Kept>();
  /** Panels dropped since the last `take`. */
  readonly #gone = new Set<number>();

  /** Takes in a `panel`, a `panelset` or a drop of panels; anything else is not this book's. */
  apply(item: Item): void {
    if (item.k === 'panel') {
      // Leave the id in #gone if it was reused before this draw. The old panel still has to lose focus.
      const order = item.nodes.map((node) => ({ ...node, v: { ...node.v } }));
      this.#panels.set(item.id, { nodes: new Map(order.map((node) => [node.h, node])), order, whole: true, set: new Map() });
    } else if (item.k === 'panelset') {
      const kept = this.#panels.get(item.id);
      if (!kept) return;
      for (const change of item.set) {
        const node = kept.nodes.get(change.h);
        if (!node) continue;
        Object.assign(node.v, change.v);
        if (change.e !== undefined) node.e = change.e;
        if (kept.whole) continue;
        const was = kept.set.get(change.h);
        if (!was) kept.set.set(change.h, { v: { ...change.v }, e: change.e });
        else {
          Object.assign(was.v, change.v);
          if (change.e !== undefined) was.e = change.e;
        }
      }
    } else if (item.k === 'drop' && item.what === 'panel') {
      for (const id of item.ids) if (this.#panels.delete(id)) this.#gone.add(id);
    }
  }

  /** The panels there are. */
  ids(): IterableIterator<number> {
    return this.#panels.keys();
  }

  /** What changed of the panel `id` since this was last asked, or null for nothing. */
  take(id: number): PanelTaken | null {
    const kept = this.#panels.get(id);
    if (!kept) return null;
    if (kept.whole) {
      kept.whole = false;
      kept.set.clear();
      return { whole: kept.order };
    }
    if (kept.set.size === 0) return null;
    const set = new Map(kept.set);
    kept.set.clear();
    return { set };
  }

  /** Whoever draws the panels starts over: every panel is taken whole next. */
  again(): void {
    for (const kept of this.#panels.values()) kept.whole = true;
    this.#gone.clear();
  }

  /** The panels dropped since this was last asked. */
  gone(): number[] {
    const ids = [...this.#gone];
    this.#gone.clear();
    return ids;
  }

  /** The kind and props of a node now, for whoever needs one that was not taken. */
  node(id: number, h: number): PanelNode | undefined {
    return this.#panels.get(id)?.nodes.get(h);
  }
}
