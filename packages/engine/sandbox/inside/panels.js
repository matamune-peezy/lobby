// A program's panels (the wire's rule 13): the nodes `panel` of 'mv' makes, and what of them goes to the page.
//
// A classic script of the sandbox worker and of the host's child. It leaves one function behind:
//
//   __mv_panels(THREE, { wire, css, fail }) -> { panel, isPanel, take(o, whole), bind(o, id), unbind(o), pointer(d), tick(ui, frame) }
//
// `css` is what ./css.js gave: it reads what a program writes as CSS into the plain values of the wire, and
// throws, at the program's own line, what it cannot read. `fail(error)` reports what a program's handler threw.
//
// THE NODES. `panel('ui', props)` is a `Panel`, an Object3D: it is shown once it is in the scene, and stands where
// it is in it, so ./remote.js finds it when it walks the scene and sends it with a slot of its own, as any object.
// `panel('uiview' | 'uitext' | 'uiimage', props)` is a box: no Object3D, it goes into a panel or a `uiview` with
// `add`. Every prop the kind takes (`css.names(kind)`) is a property of the node: setting it reads it at once, so a
// mistake throws where it was made, and getting it gives back what was written. The pointer handlers
// `onPointerDown`, `onPointerUp`, `onPointerEnter` and `onPointerLeave` are properties too.
//
// WHAT GOES. Each node of a panel has a handle, whole from 1, the panel itself 1; one given up is not given out
// again until the panel went whole once more. A panel goes whole (`take(o, true)`, or when its shape changed: a
// node added or taken away) or as the props and handlers that changed since (`panelset`). Nothing is sent from
// here: ./remote.js asks, once a sync.
self.__mv_panels = function (THREE, deps) {
  'use strict';
  const { wire, css, fail } = deps;
  const { PANEL_EVENT, PANEL_LIMITS } = wire;
  const HANDLERS = { onPointerDown: 'down', onPointerUp: 'up', onPointerEnter: 'enter', onPointerLeave: 'leave' };
  /** Of a `ui`, the names that stay those of an Object3D. */
  const OBJECT_NAMES = new Set(['position', 'rotation', 'scale', 'quaternion', 'visible', 'name', 'renderOrder', 'userData']);
  /** Of a `ui`, the props three's Object3D has a field of its own by (`pivot`): they are given in `panel` or `set`, and the field stays three's. */
  const probe = new THREE.Object3D();
  const THREES = new Set(css.names('ui').filter((name) => !OBJECT_NAMES.has(name) && name in probe));

  /** What the program cannot reach of a node: its kind, its props as they cross, what was written, its boxes, where it is. */
  const inner = new WeakMap();
  const of = (node) => {
    const rec = inner.get(node);
    if (!rec) throw new Error('panel: that is not a node a panel can hold: make one with panel(\'uiview\'), panel(\'uitext\') or panel(\'uiimage\')');
    return rec;
  };
  // How many nodes all panels hold together is the gate's to count (`PANEL_LIMITS.nodes`): a panel the program let go
  // of is not known to be gone here until ./remote.js stops finding it in the scene.

  function record(kind, node) {
    const rec = { kind, node, v: {}, written: {}, boxes: [], parent: null, panel: null, h: 0, e: 0, handlers: { down: null, up: null, enter: null, leave: null } };
    inner.set(node, rec);
    return rec;
  }

  /** Writes one prop as the program wrote it, and notes what changed for the page. */
  function write(rec, name, value) {
    const pairs = css.set(rec.kind, rec.v, name, value);
    rec.written[name] = value;
    for (const [key, read] of pairs) {
      rec.v[key] = read;
      if (rec.panel) changed(rec).v[key] = read;
    }
  }

  function changed(rec) {
    const p = rec.panel;
    let change = p.changes.get(rec.h);
    if (!change) p.changes.set(rec.h, (change = { h: rec.h, v: {} }));
    return change;
  }

  function handler(rec, type, fn) {
    if (fn !== null && fn !== undefined && typeof fn !== 'function') throw new Error(`panel: a pointer handler is a function or null, not ${typeof fn}`);
    rec.handlers[type] = fn || null;
    const e = Object.keys(PANEL_EVENT).reduce((bits, key) => (rec.handlers[key] ? bits | PANEL_EVENT[key] : bits), 0);
    if (e === rec.e) return;
    rec.e = e;
    if (rec.panel) changed(rec).e = e;
  }

  /** Gives a kind's nodes their props and handlers as properties. */
  function properties(prototype, kind) {
    for (const name of css.names(kind)) {
      if (kind === 'ui' && (OBJECT_NAMES.has(name) || THREES.has(name))) continue;
      Object.defineProperty(prototype, name, {
        get() { return of(this).written[name]; },
        set(value) { write(of(this), name, value); },
        configurable: false, enumerable: false,
      });
    }
    for (const [name, type] of Object.entries(HANDLERS)) {
      Object.defineProperty(prototype, name, {
        get() { return of(this).handlers[type]; },
        set(fn) { handler(of(this), type, fn); },
        configurable: false, enumerable: false,
      });
    }
  }

  /** Sets what `panel(kind, props)` was handed, in order. */
  function setAll(node, kind, props) {
    if (props === undefined || props === null) return;
    if (typeof props !== 'object' || Array.isArray(props)) throw new Error('panel: props are an object, as a style is: { padding: 12, color: \'#fff\' }');
    for (const name of Object.keys(props)) {
      const value = props[name];
      if (kind === 'ui' && THREES.has(name)) write(of(node), name, value);
      else if (kind === 'ui' && OBJECT_NAMES.has(name)) {
        if (name === 'position' || name === 'scale') setVector(node[name], value, name);
        else if (name === 'rotation') { if (Array.isArray(value)) node.rotation.set(value[0] || 0, value[1] || 0, value[2] || 0); else node.rotation.copy(value); }
        else if (name === 'quaternion') node.quaternion.copy(value);
        else node[name] = value;
      } else if (Object.prototype.hasOwnProperty.call(HANDLERS, name)) node[name] = value;
      else write(of(node), name, value);
    }
  }

  function setVector(vector, value, name) {
    if (Array.isArray(value) && value.length === 3) vector.set(value[0], value[1], value[2]);
    else if (value && value.isVector3) vector.copy(value);
    else throw new Error(`panel: a ui's ${name} is [x, y, z] or a Vector3`);
  }

  // ---- the tree ----

  /** Puts the record `into` under the record `parent`, in the panel `parent` is in, if any. */
  function attach(parent, into) {
    if (into.kind === 'ui') throw new Error('panel: a ui never goes into another: add its boxes instead');
    if (parent.kind === 'uitext' || parent.kind === 'uiimage') throw new Error(`panel: a ${parent.kind} holds nothing`);
    for (let up = parent; up; up = up.parent) if (up === into) throw new Error('panel: a box cannot go into itself or into what is in it');
    if (into.parent) detach(into);
    if (depthOf(parent) + heightOf(into) > PANEL_LIMITS.depth) throw new Error(`panel: boxes nest at most ${PANEL_LIMITS.depth} deep`);
    if (parent.panel) {
      const more = countOf(into);
      if (parent.panel.nextHandle + more - 1 > PANEL_LIMITS.handles && parent.panel.free.length < more) throw new Error(`panel: a panel holds at most ${PANEL_LIMITS.handles} handles`);
    }
    into.parent = parent;
    parent.boxes.push(into);
    if (parent.panel) join(parent.panel, into);
  }

  function detach(rec) {
    const parent = rec.parent;
    if (!parent) return;
    parent.boxes.splice(parent.boxes.indexOf(rec), 1);
    rec.parent = null;
    if (rec.panel) leave(rec.panel, rec);
  }

  function join(p, rec) {
    rec.panel = p;
    rec.h = p.free.length ? p.free.pop() : p.nextHandle++;
    p.nodes.set(rec.h, rec);
    p.shaped = true;
    for (const box of rec.boxes) join(p, box);
  }

  function leave(p, rec) {
    for (const box of rec.boxes) leave(p, box);
    p.nodes.delete(rec.h);
    p.freed.push(rec.h);
    p.changes.delete(rec.h);
    p.shaped = true;
    rec.panel = null;
    rec.h = 0;
  }

  const depthOf = (rec) => { let depth = 1; for (let up = rec.parent; up; up = up.parent) depth += 1; return depth; };
  const heightOf = (rec) => 1 + rec.boxes.reduce((most, box) => Math.max(most, heightOf(box)), 0);
  const countOf = (rec) => 1 + rec.boxes.reduce((sum, box) => sum + countOf(box), 0);

  // ---- the kinds ----

  class Box {
    constructor(kind) { record(kind, this); }
    /** Puts boxes into this one, after those it has. */
    add(...nodes) { const rec = of(this); for (const node of nodes) attach(rec, of(node)); return this; }
    remove(...nodes) {
      const rec = of(this);
      for (const node of nodes) { const child = of(node); if (child.parent === rec) detach(child); }
      return this;
    }
    /** The boxes in it, in order. */
    get boxes() { return of(this).boxes.map((box) => box.node); }
    get kind() { return of(this).kind; }
    /** Sets several props at once, as `panel` does. */
    set(props) { setAll(this, of(this).kind, props); return this; }
  }
  class View extends Box { constructor() { super('uiview'); } }
  class Text extends Box { constructor() { super('uitext'); } }
  class Image extends Box { constructor() { super('uiimage'); } }
  properties(View.prototype, 'uiview');
  properties(Text.prototype, 'uitext');
  properties(Image.prototype, 'uiimage');

  /** A panel: an Object3D that holds boxes. `add` takes a box into it, or an Object3D as three's own does. */
  class Panel extends THREE.Object3D {
    constructor() {
      super();
      const rec = record('ui', this);
      rec.panel = { rec, nodes: new Map([[1, rec]]), nextHandle: 2, free: [], freed: [], changes: new Map(), shaped: true, id: 0 };
      rec.h = 1;
    }
    get isPanel() { return true; }
    get boxes() { return of(this).boxes.map((box) => box.node); }
    get kind() { return 'ui'; }
    /** Sets several props at once, as `panel` does: the one way to change a panel's `pivot` after it is made. */
    set(props) { setAll(this, 'ui', props); return this; }
    add(...nodes) {
      for (const node of nodes) {
        if (inner.has(node)) attach(of(this), of(node));
        else super.add(node);
      }
      return this;
    }
    remove(...nodes) {
      const rec = of(this);
      for (const node of nodes) {
        if (!inner.has(node)) super.remove(node);
        else if (of(node).parent === rec) detach(of(node));
      }
      return this;
    }
  }
  properties(Panel.prototype, 'ui');

  const KINDS = { ui: Panel, uiview: View, uitext: Text, uiimage: Image };

  /** `panel` of 'mv'. */
  function panel(kind, props) {
    if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(KINDS, kind)) {
      throw new Error(`panel: a node is 'ui', 'uiview', 'uitext' or 'uiimage', not ${typeof kind === 'string' ? `'${kind.slice(0, 40)}'` : typeof kind}`);
    }
    const node = new KINDS[kind]();
    setAll(node, kind, props);
    return node;
  }

  // ---- what goes to the page (./remote.js) ----

  /**
   * What of the panel `o` goes in this sync: its nodes whole, if `whole` or its shape changed, else the props and
   * handlers that changed, or null for nothing.
   */
  function take(o, whole) {
    const p = of(o).panel;
    if (whole || p.shaped) {
      p.shaped = false;
      p.changes.clear();
      while (p.freed.length) p.free.push(p.freed.pop());
      const nodes = [];
      const walk = (rec) => {
        nodes.push({ h: rec.h, n: rec.kind, p: rec.parent ? rec.parent.h : 0, v: { ...rec.v }, e: rec.e });
        for (const box of rec.boxes) walk(box);
      };
      walk(p.rec);
      return { nodes };
    }
    if (p.changes.size === 0) return null;
    const set = [...p.changes.values()].slice(0, PANEL_LIMITS.changes);
    for (const change of set) p.changes.delete(change.h);
    return { set };
  }

  /** The id the panel went with, for the pointer's word about it, and its end. */
  const byId = new Map();
  function bind(o, id) { of(o).panel.id = id; byId.set(id, o); }
  function unbind(o) { const p = of(o).panel; byId.delete(p.id); p.id = 0; p.shaped = true; }

  // ---- the pointer ----

  /** An event a handler is handed. */
  function event(type) {
    const made = { type, stopped: false };
    made.stopPropagation = () => { made.stopped = true; };
    return made;
  }

  /**
   * The page's `pointer`: down and up go to the node and then to what it is in, until a handler stops them; enter and
   * leave to the node alone (the page says them of each node the pointer comes into or leaves).
   */
  function pointer(d) {
    const o = byId.get(d.id);
    if (!o) return;
    const rec = of(o).panel.nodes.get(d.h);
    if (!rec) return;
    const happened = event(`pointer${d.type}`);
    for (let at = rec; at; at = d.type === 'enter' || d.type === 'leave' ? null : at.parent) {
      const fn = at.handlers[d.type];
      if (!fn) continue;
      try { fn.call(at.node, happened); } catch (error) { fail(error); }
      if (happened.stopped) break;
    }
  }

  /** What a tick says of panels, written into the frame the program is handed: `f.screen` and `f.pointer`. */
  function tick(ui, frame) {
    if (!ui) return;
    frame.screen.width = ui.screen[0];
    frame.screen.height = ui.screen[1];
    const at = ui.pointer;
    const o = at ? byId.get(at[0]) : undefined;
    const rec = o ? of(o).panel.nodes.get(at[1]) : undefined;
    frame.pointer = rec ? { panel: o, node: rec.node, x: at[2], y: at[3] } : null;
  }

  return { panel, isPanel: (o) => o instanceof Panel, take, bind, unbind, pointer, tick };
};
