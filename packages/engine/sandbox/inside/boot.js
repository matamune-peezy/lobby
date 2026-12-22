// The runtime of the sandbox worker: what runs a block's program for the whole visit.
//
// This file is one function. ./assemble.ts wraps it and calls it with the texts of the other parts
// (three core, the node kit, ./remote.js, ./app.js, ./things.js, ./mv.js, ./physics.js, ./writer.js, ./modules.js, ./outside.js)
// and the tables of ../wire.ts, so that nothing of the runtime is a global a program can read by
// name. The worker is a CLASSIC worker started from a blob: URL by the sandboxed frame (../runtime.ts):
// a module worker from a blob: URL does not start inside a sandboxed frame in Chromium. Modules are
// loaded with import(), which a classic worker has.
//
// WHAT HOLDS THE WALL, AND WHAT THIS FILE HOLDS
//
// The frame's policy keeps a program from the network and from every origin's storage, and the gate
// (../gate.ts) checks every message that goes up. This file proves nothing to the page: the program
// shares this realm with three, the kit and everything below, and can replace any built-in after its
// first line has run. So nothing here is a check the page relies on. What this file does hold:
//
// 1. No graphics context of the program's own. The policy does not cover OffscreenCanvas, and a
//    WebGL or WebGPU context in a worker is the program's own shaders on the visitor's GPU with no
//    page in between. getContext is replaced, before any stranger's code runs, by a function that
//    gives a '2d' context and null for everything else. It calls the original through a Reflect.apply
//    held in this closure and passes the literal '2d', never the caller's value, so replacing
//    Function.prototype.call or handing in an object that changes its mind does nothing. The
//    replacement cannot be written over or deleted, and the original function is held nowhere a
//    program can reach: a worker has no other realm to fetch a fresh one from (no frames, and Worker
//    is taken away below). navigator.gpu and navigator.ml go with it, and the coders that reach the
//    same hardware.
// 2. The names of the network and of storage are taken away, as the second line behind the policy.
// 3. The worker's own postMessage and close are taken away. The runtime keeps its copies: what goes
//    to the frame's thread (which is the page's thread in most browsers) is two short strings.
//
// THE START, on the worker's own channel, through the frame, which relays and reads nothing:
//   up    'ready'                          once, when three core, the kit and the other parts are evaluated
//   down  { t: 'port' } with a MessagePort  from then on everything is on that port (../wire.ts)
//   down  'stop'                           answered with 'stopped'; the worker then closes itself
//
// ON THE PORT, as ../wire.ts says: 'start' loads the program's modules, runs the outside phase if it
// is asked for, and calls init; 'enter', 'tick' (frame, then what changed is sent: ./remote.js) and
// 'leave' follow.
//
// THE ORDER OF A START, which a program may rely on (the contract, packages/engine/program.d.ts):
//   1. Every file reachable from the main file is loaded, dependencies first. Code at the top level
//      of a file runs now, once.
//   2. If 'start' says `outside`, the outside phase (./outside.js): the main file's `outside` is
//      called once with a mesh writer (./writer.js) and { size, random }, where `random` is seeded
//      from the first four bytes of the `name` of 'start' and from nothing else. It is not handed
//      the backend, `immersive` or the per-visit seed: one version of a program draws one outside
//      everywhere. The phase is answered with one 'outside' message whatever came of it: the mesh,
//      or the failure that says why there is none, or neither because the main file exports no
//      `outside`. A failure of the phase goes up in that message and in no 'fail' of its own, so
//      that the page knows which failure was the outside's. The same message says whether an
//      inside follows (the main file exports `init`).
//   3. If 'start' says `init` and the main file exports one, init(block) is called and awaited,
//      also after an outside that failed. Then what is there is sent, and 'built'.
// A main file that exports neither `outside` nor `init` is the failure no-program. One without
// `init` has no inside, which is no mistake: if the outside was asked for, the 'outside' message has
// said so and nothing more is sent; if only the inside was, it is the failure no-init. Without `init`
// in 'start' the worker does nothing after step 2 and waits to be stopped. If the outside was asked
// for, a program that does not load and one that is none say so in the 'outside' message too: every
// start that asks is answered, so that the page need not wait for the gate's clock to learn of it.
//
// THE CHANNEL AND THE PEOPLE INSIDE are ./app.js, which is the same file at a block's host and at a
// visitor and says what a program is given. This file hands it what comes down and calls it at the
// right moments:
//   'tick'      the visitor's hands and the other people in the box are read from the tick's floats
//               (TICK, HAND and PLAYER of ../wire.ts); who is new and who is gone since the tick
//               before is raised as 'enter' and 'leave'; then frame(f) is called, with f.others the
//               people, f.me.hands the hands and f.input what the visitor steers and presses
//               (CONTROL of ../wire.ts, read by ./mv.js). A frame has no `events`.
//   'leave'     nobody is known any more, then the program's leave; then whatever it held of the
//               visitor is let go (`control` of ./mv.js) and the input is at rest.
//   'welcome', 'patch', 'event', 'offline'
//               handed to ./app.js, which raises the program's handlers; then the scene is sent
//               if it changed.
//   'act'       the visitor used an action: its onTrigger runs, then the scene is sent.
//   'fetched'   the answer to a request of the host's copy: handed to ./app.js at once, also while
//               `init` runs, since an `init` may wait for it.
//   'pointer'   the page's pointer on a panel (./panels.js): its handlers run, then the scene is sent.
//               A tick's `ui` (the screen's size, what the pointer is over) is written into the frame
//               as `f.screen` and `f.pointer` before frame(f).
//
// SHARED THINGS are ./things.js, which is also the same file at both ends. A tick's `near` is handed to it
// first and it puts every thing where it is now, so that 'enter', 'leave' and frame(f) find them there.
// After the frame it says what this copy does with them, and the body it gives goes in the answer to the
// tick. 'things' and 'past' are handed to it, and 'welcome' and 'offline' to both, before ./app.js raises
// anything for them.
//
// After init, after each frame and after each of the messages above, the host's copy sends what
// changed of the shared state. Nothing that comes down is taken before init has returned: 'enter',
// a tick and a trigger that come earlier are dropped, and a welcome, a patch, an event and offline
// wait until the program has had the chance to listen, so a host that answers faster than `init`
// runs is not missed. A welcome and offline each replace what waited before them, and at most
// EARLY_MESSAGES wait beside the things and the entries of the history, of which none may be missing
// (the host sends those at a pace of its own, and init has a minute).
//
// THE ROLE comes with 'start'. A page runs visitors' copies, so `role` is 'visitor' here but in a
// test; the host's process runs the host's copy with ./app.js and a runtime of its own. With the role
// 'host' this runtime does what that one does: frame's `me` is null and its `input` at rest, enter
// and leave are never called, and world.set, audio, action and control do nothing.
//
// MODULES. A program is ES modules as files. Each file's static imports are found by a small scanner
// (./modules.js: comments, strings, templates and regular expressions are stepped over), every
// specifier is replaced by the blob: URL of the module it names, and the files are imported one by
// one, dependencies first, so a failure names its file. 'three', 'three/tsl' and 'mv' are modules made
// here. Nothing is fetched from anywhere: a blob: URL is this worker's own memory. import() with a
// computed name and import.meta are left as written and fail when they run.
//
// FAILURES, by the kinds of the contract (FailureKind): file-missing, import-unknown, import-cycle,
// syntax, no-program, no-init, threw, and of the outside phase async, output and the writer's own
// (vertices, triangles, shapes, not-finite, argument). The place (file, line, column) is
// read from the error's stack where the engine writes one: it does for an error that was thrown,
// and Chromium writes none for a module that does not parse, so `syntax` names the file only there. A throw in init is one 'fail' and no
// interior. A throw in frame, enter, leave, a timer or a promise is sent once for each distinct
// message, and the calls go on.
//
// PHYSICS (the wire's rule 14). PhysX is not part of this worker's text: it is two files of 5 MB each,
// and most programs never load it. The first `physics.start()` asks the gate for them with one
// `physics` message (the gate takes no second), which `physics` answers. The JavaScript module is
// imported from a blob: URL, as a program's modules are, and handed its WebAssembly as bytes, compiled
// here (the frame's policy allows that), so nothing is fetched. ./physics.js, which this worker's text
// has, makes the program's world of it: the facade `mv.physics` of ./mv.js then reaches that world,
// and ./remote.js asks it which drawn objects a dynamic body moves. The time it took goes to the log.
// It counts against nothing of the page: the program's own time and memory are not limited.
//
// HOW MUCH IS SENT. The gate ends a sandbox that sends more than MAX_MESSAGES_A_SECOND. A program
// that logs in a loop or calls flush() a thousand times must not end itself that way, so logs,
// failures and flushes are counted here and dropped past a budget, with one line that says so.
function boot(MV_PARTS, MV_WIRE) {
  'use strict';
  const scope = self;

  // Put aside before any stranger's code runs. A program can replace every one of these names
  // afterwards; the copies here are what the runtime calls.
  const apply = Reflect.apply;
  const post = scope.postMessage.bind(scope);
  const close = scope.close.bind(scope);
  const evaluate = scope.importScripts.bind(scope);
  const urlOf = URL.createObjectURL.bind(URL);
  const forget = URL.revokeObjectURL.bind(URL);
  const BlobOf = Blob;
  const now = performance.now.bind(performance);
  const later = scope.setTimeout.bind(scope);
  const getter = (holder, name) => Object.getOwnPropertyDescriptor(holder, name).get;
  const dataOf = getter(MessageEvent.prototype, 'data');
  const portsOf = getter(MessageEvent.prototype, 'ports');
  const portPost = MessagePort.prototype.postMessage;
  const listen = EventTarget.prototype.addEventListener;
  const prevent = Event.prototype.preventDefault;
  const decoder = new TextDecoder('utf-8');
  const decode = TextDecoder.prototype.decode;
  const SyntaxErrorOf = SyntaxError;
  const consoleOf = scope.console;
  const instantiate = WebAssembly.instantiate;

  const MAX_TEXT = MV_WIRE.MAX_TEXT_CHARS;
  /** What `block.limits` had a number for in earlier releases and there is no limit on: a program that reads one goes on working. */
  const NO_LIMIT = { objects: Infinity, triangles: Infinity, instances: Infinity, materials: Infinity, soundSeconds: Infinity };
  /** Of the gate's MAX_MESSAGES_A_SECOND, what logs, failures and flushes may use in one second. Ticks are always answered. */
  const SOFT_BUDGET = { log: MV_WIRE.MAX_LOGS_A_SECOND - 1, fail: 20, flush: 60 };

  /** The start of anything as text. Whatever a program throws or logs is a stranger's value: reading it may throw. */
  const text = (value) => {
    try { return `${typeof value === 'string' ? value : (value && value.stack && value.message !== undefined ? value.message : value)}`.slice(0, MAX_TEXT); }
    catch (_) { return 'a value that cannot be read'; }
  };

  // ------------------------------------------------------------------------------------------
  // Sending
  // ------------------------------------------------------------------------------------------

  let port = null;
  let stopped = false;
  const timing = { core: 0, ready: 0 };
  const spent = { second: 0, log: 0, fail: 0, flush: 0, saidSo: false };

  /** Whether one more message of a soft kind fits in this second. */
  function afford(kind) {
    const second = Math.floor(now() / 1000);
    if (second !== spent.second) { spent.second = second; spent.log = 0; spent.fail = 0; spent.flush = 0; spent.saidSo = false; }
    if (spent[kind] >= SOFT_BUDGET[kind]) return false;
    spent[kind]++;
    return true;
  }

  function send(message, transfer) {
    if (port === null || stopped) return;
    try { apply(portPost, port, [message, transfer || []]); }
    catch (error) {
      // Something in the message could not be cloned or moved. That is the runtime's fault or a
      // program that changed a built-in under it: say so in a message that always clones.
      try { apply(portPost, port, [{ t: 'log', level: 2, text: `the runtime could not send '${text(message && message.t)}': ${text(error)}` }, []]); } catch (_) { /* nothing left to say it with */ }
    }
  }

  function log(level, value) {
    if (!afford('log')) {
      // The one line that says so is the last of the gate's own count for this second.
      if (!spent.saidSo) { spent.saidSo = true; send({ t: 'log', level: 1, text: `more than ${SOFT_BUDGET.log} lines of the log in one second: the rest of this second's are dropped` }); }
      return;
    }
    send({ t: 'log', level, text: text(value) });
  }

  // ------------------------------------------------------------------------------------------
  // Errors nobody caught: a timer's, a promise's
  // ------------------------------------------------------------------------------------------

  /** Where each module of the program was put: its blob: URL by its path, to find a file in a stack. */
  const urls = new Map();
  /** Messages of failures already sent, so that a frame that throws sixty times a second is one line. */
  const told = new Set();

  /** The first place in an error's stack that lies in a file of the program. */
  function place(error) {
    const found = {};
    let stack = '';
    try { stack = `${error && error.stack}`; } catch (_) { return found; }
    const named = /mv-program:\/\/\/([^\s:()]+):(\d+):(\d+)/.exec(stack);
    if (named) { found.file = named[1].slice(0, MAX_TEXT); found.line = +named[2]; found.column = +named[3]; return found; }
    for (const [path, url] of urls) {
      const at = stack.indexOf(url);
      if (at < 0) continue;
      const numbers = /^:(\d+):(\d+)/.exec(stack.slice(at + url.length, at + url.length + 32));
      found.file = path.slice(0, MAX_TEXT);
      if (numbers) { found.line = +numbers[1]; found.column = +numbers[2]; }
      return found;
    }
    // Firefox and Safari say where a module did not parse on the error itself.
    try { if (typeof error.lineNumber === 'number') { found.line = error.lineNumber; if (typeof error.columnNumber === 'number') found.column = error.columnNumber; } } catch (_) { /* no place */ }
    return found;
  }

  /** A failure as the wire carries one (Failure in ../wire.ts): its kind, what was thrown as text, and the place in the program's files if the stack names one. */
  function failureOf(kind, error, extra) {
    const out = { kind, message: text(error), ...(extra || {}), ...place(error) };
    for (const key of ['line', 'column']) if (!(Number.isInteger(out[key]) && out[key] >= 0 && out[key] < 2 ** 31)) delete out[key];
    if (typeof out.file !== 'string') delete out.file;
    return out;
  }

  /** Sends a failure. `once` drops one whose message was sent before. */
  function fail(kind, error, extra, once) {
    if (once) {
      const message = text(error);
      if (told.has(message) || told.size >= 500 || !afford('fail')) return;
      told.add(message);
    }
    send({ t: 'fail', ...failureOf(kind, error, extra) });
  }

  /**
   * The kinds a failure to load has. What the loader throws names its kind in `mvKind`; a file of
   * the program can throw anything while it loads, also a thing that names a kind, so any other
   * word counts as `threw`. The table inherits from nothing, so no program can add to it.
   */
  const LOAD_KINDS = Object.freeze({ __proto__: null, 'file-missing': true, 'import-unknown': true, 'import-cycle': true, syntax: true, threw: true });

  /** Why a program did not load, as a failure. What was thrown is a stranger's value: reading it may throw. */
  function loadFailure(error) {
    let kind = 'threw';
    let file;
    try {
      if (typeof error.mvKind === 'string' && LOAD_KINDS[error.mvKind] === true) kind = error.mvKind;
      if (typeof error.mvFile === 'string') file = error.mvFile;
    } catch (_) { /* a thrown thing that cannot be read */ }
    return failureOf(kind, error, file === undefined ? null : { file });
  }

  // These listeners are the first, so they hear an error before any listener of the program. An
  // error nobody caught would otherwise be passed on to the frame, on the page's thread.
  apply(listen, scope, ['error', (event) => { apply(prevent, event, []); let error; try { error = event.error === undefined || event.error === null ? event.message : event.error; } catch (_) { error = 'an error that cannot be read'; } fail('threw', error, null, true); }, { capture: true }]);
  apply(listen, scope, ['unhandledrejection', (event) => { apply(prevent, event, []); let reason; try { reason = event.reason; } catch (_) { reason = 'a rejection that cannot be read'; } fail('threw', reason, null, true); }, { capture: true }]);

  // ------------------------------------------------------------------------------------------
  // The parts: three core, the kit, remote, mv
  // ------------------------------------------------------------------------------------------

  const blobOf = (source) => urlOf(new BlobOf([source], { type: 'text/javascript' }));
  /** Evaluates one classic script of the runtime. */
  const run = (source, name) => { const url = blobOf(`${source}\n//# sourceURL=mv-runtime:///${name}`); try { evaluate(url); } finally { forget(url); } };

  /** The names a module of three/webgpu has and three core has not, each given the core class it stands for. */
  const ALIASES = {
    MeshStandardNodeMaterial: 'MeshStandardMaterial', MeshPhysicalNodeMaterial: 'MeshPhysicalMaterial', MeshBasicNodeMaterial: 'MeshBasicMaterial',
    SpriteNodeMaterial: 'SpriteMaterial', PointsNodeMaterial: 'PointsMaterial', LineBasicNodeMaterial: 'LineBasicMaterial',
  };
  const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

  async function start() {
    const t0 = now();
    // three core is an ES module: it is imported as one, from this worker's own memory. Its URL is
    // kept for as long as the worker lives, since the program's modules import it by that URL.
    const coreUrl = blobOf(MV_PARTS.core);
    const THREE = await import(coreUrl);
    timing.core = now() - t0;

    run(MV_PARTS.kit, 'kit/tsl.js');
    const kit = scope.__mv_tsl;
    delete scope.__mv_tsl;
    if (!kit || typeof kit.encode !== 'function' || typeof kit.isNode !== 'function' || !kit.exports) throw new Error('the node kit did not leave __mv_tsl behind');
    run(MV_PARTS.remote, 'inside/remote.js');
    const makeRemote = scope.__mv_remote;
    delete scope.__mv_remote;
    run(MV_PARTS.app, 'inside/app.js');
    const makeApp = scope.__mv_app;
    delete scope.__mv_app;
    run(MV_PARTS.things, 'inside/things.js');
    const makeThings = scope.__mv_things;
    delete scope.__mv_things;
    run(MV_PARTS.mv, 'inside/mv.js');
    const makeMv = scope.__mv_mv;
    delete scope.__mv_mv;
    run(MV_PARTS.css, 'inside/css.js');
    const makeCss = scope.__mv_css;
    delete scope.__mv_css;
    run(MV_PARTS.panels, 'inside/panels.js');
    const makePanels = scope.__mv_panels;
    delete scope.__mv_panels;
    let makePhysics = null;
    if (typeof MV_PARTS.physics === 'string') {
      run(MV_PARTS.physics, 'inside/physics.js');
      makePhysics = scope.__mv_physics;
      delete scope.__mv_physics;
    }
    // The three parts that the host's check of a folder evaluates too: they use nothing but the language.
    run(MV_PARTS.writer, 'inside/writer.js');
    const writer = scope.__mv_writer;
    delete scope.__mv_writer;
    run(MV_PARTS.modules, 'inside/modules.js');
    modules = scope.__mv_modules;
    delete scope.__mv_modules;
    run(MV_PARTS.outside, 'inside/outside.js');
    const outsidePhase = scope.__mv_outside;
    delete scope.__mv_outside;
    if (!writer || typeof writer.MeshBuilder !== 'function' || !modules || typeof modules.plan !== 'function' || !outsidePhase || typeof outsidePhase.run !== 'function') throw new Error('the writer, the module planner or the outside phase did not leave its name behind');

    takeNamesAway();

    /** The modules a program imports by a bare name, each a blob: URL. Made once: every file of the program shares them. */
    const builtin = {};
    const hold = {};
    const HOLD = '__mv_hold';
    scope[HOLD] = hold;
    const aliasLines = Object.entries(ALIASES).filter(([, to]) => to in THREE).map(([name, to]) => `export { ${to} as ${name} } from ${JSON.stringify(coreUrl)};`);
    builtin.three = blobOf(`export * from ${JSON.stringify(coreUrl)};\n${aliasLines.join('\n')}\n`);
    hold.tsl = kit.exports;
    builtin['three/tsl'] = blobOf(`const kit = self.${HOLD}.tsl;\nexport const { ${Object.keys(kit.exports).filter((name) => IDENTIFIER.test(name) && name !== 'default').join(', ')} } = kit;\n`);

    const runtime = { limits: null, remote: null, mv: null, app: null, things: null, panels: null, own: null, host: false, program: null, alive: false, frame: makeFrame(), THREE };
    /** The messages of the channel that came while init still ran, in order. Null once they were handed over. */
    let early = [];
    const EARLY_MESSAGES = 64;
    /** Answers the outside phase, while a start asked for it and it is not answered yet. Null otherwise. */
    let owed = null;

    apply(listen, scope, ['message', (event) => {
      const data = apply(dataOf, event, []);
      if (data === 'stop') { stopped = true; post('stopped'); close(); return; }
      if (port !== null || data === null || typeof data !== 'object' || data.t !== 'port') return;
      const given = apply(portsOf, event, [])[0];
      if (!given) return;
      port = given;
      // For whoever measures: how long this worker took to come up.
      send({ t: 'log', level: 0, text: `runtime: three core evaluated in ${Math.round(timing.core)} ms, ready in ${Math.round(timing.ready)} ms` });
      port.onmessage = (down) => { if (!stopped) onDown(apply(dataOf, down, [])); };
    }]);

    function onDown(d) {
      if (d === null || typeof d !== 'object') return;
      if (d.t === 'start') {
        // A start that fails where nothing foresaw it still answers the outside it was asked for.
        if (runtime.limits === null) begin(d).catch((error) => { if (owed) owed(null, failureOf('threw', error), false); else fail('threw', error); });
        return;
      }
      // The answer to the one ask for PhysX, whenever it comes: also while init still runs.
      if (d.t === 'physics') {
        const waiting = physicsWaits;
        physicsWaits = null;
        if (waiting === null) return;
        if (d.glue instanceof Uint8Array && d.wasm instanceof Uint8Array) waiting.resolve({ glue: d.glue, wasm: d.wasm });
        else waiting.reject(new Error(`physics.start(): ${text(d.failed) || 'PhysX could not be had'}`));
        return;
      }
      // An answer from the web goes to the program at once, also while `init` runs: an `init` may wait for it.
      if (d.t === 'fetched' || d.t === 'walletResult') {
        if (runtime.app) guarded(() => runtime.app.down(d));
        if (runtime.alive) settle();
        return;
      }
      if (!runtime.alive) {
        if (early === null || runtime.limits === null) return;
        // A welcome is a whole state and offline is none: what waited before either means nothing any more.
        if (d.t === 'welcome' || d.t === 'offline') early = [d];
        else if (d.t === 'things' || d.t === 'past' || ((d.t === 'patch' || d.t === 'event') && early.length < EARLY_MESSAGES)) early.push(d);
        return;
      }
      if (d.t === 'enter') { if (!runtime.host) { runtime.mv.control.enter(); runtime.things.enter(); call('enter'); } sync(0); }
      else if (d.t === 'leave') { guarded(runtime.app.gone); if (!runtime.host) { call('leave'); runtime.mv.control.leave(); guarded(runtime.things.leave); } settle(); sync(0); }
      else if (d.t === 'tick') {
        readTick(runtime, d.f);
        if (d.ui) guarded(() => runtime.panels.tick(d.ui, runtime.frame));
        guarded(() => { runtime.things.near(d.near); runtime.things.before(); });
        readPeople(d.f);
        call('frame', runtime.frame);
        settle();
        guarded(() => { runtime.own = runtime.things.after(); });
        sync(d.n);
      } else if (d.t === 'pointer') {
        // The page's pointer on a panel (the wire's rule 13): its handlers run, and what they changed is sent.
        if (!runtime.host) guarded(() => runtime.panels.pointer(d));
        settle();
        drew();
      } else if (HEARD[d.t] === true) {
        hear(d);
        settle();
        // A handler may have changed what is drawn.
        drew();
      }
      // A 'report' is for the author's tools, which read it at the page. Nothing in here needs it.
    }

    /** What comes down the channel and is handed on (a table that inherits from nothing). */
    const HEARD = Object.freeze({ __proto__: null, welcome: true, patch: true, event: true, offline: true, act: true, things: true, past: true });
    function hear(d) {
      if (d.t !== 'patch' && d.t !== 'event' && d.t !== 'act') guarded(() => runtime.things.down(d));
      if (d.t !== 'things' && d.t !== 'past') guarded(() => runtime.app.down(d));
    }

    /** The one ask for PhysX while its answer is awaited, and what it came to: null until a program starts its physics. */
    let physicsWaits = null;
    let physicsMade = null;
    /** What a drawn object is to the writer: whether a dynamic body moves it (./remote.js). */
    const solidity = { dynamic: null };

    /**
     * Has PhysX loaded into this worker and ./physics.js make the program's world of it, once (PHYSICS at
     * the top): what `mv.physics` of ./mv.js calls. Resolves to `{ physics, isDynamicObject }`.
     */
    function loadPhysics() {
      if (physicsMade !== null) return physicsMade;
      physicsMade = (async () => {
        if (typeof makePhysics !== 'function') throw new Error('physics.start(): this runtime has no physics');
        const t0 = now();
        const files = await new Promise((resolve, reject) => { physicsWaits = { resolve, reject }; send({ t: 'physics' }); });
        const t1 = now();
        const url = blobOf(apply(decode, decoder, [files.glue]));
        let factory;
        try { factory = (await import(url)).default; } finally { forget(url); }
        if (typeof factory !== 'function') throw new Error('physics.start(): PhysX did not load');
        let refused;
        const notCompiled = new Promise((_, reject) => { refused = reject; });
        const P = await Promise.race([notCompiled, factory({
          // The module is handed its WebAssembly as bytes: it fetches nothing.
          instantiateWasm(imports, done) { instantiate(files.wasm, imports).then((made) => done(made.instance, made.module), (error) => refused(new Error(`physics.start(): PhysX did not compile: ${text(error)}`))); return {}; },
        })]);
        const made = makePhysics(P, { THREE: runtime.THREE, scene: runtime.mv.mv.scene, role: runtime.host ? 'host' : 'visitor', log });
        if (!made || made.physics === null || typeof made.physics !== 'object') throw new Error('physics.start(): the runtime\'s physics did not start');
        if (typeof made.isDynamicObject === 'function') solidity.dynamic = made.isDynamicObject;
        send({ t: 'log', level: 0, text: `runtime: PhysX came in ${Math.round(t1 - t0)} ms and was compiled in ${Math.round(now() - t1)} ms` });
        return made;
      })();
      return physicsMade;
    }

    /** Sends the scene outside a tick. Within the budget of flushes, so that messages from outside cannot make this worker a flood. */
    function drew() { if (afford('flush')) sync(0); }

    /** Calls into ./app.js and ./things.js. It catches what a program's handlers throw itself; anything else is the runtime's own fault and is said once. */
    function guarded(fn) {
      try { fn(); } catch (error) { fail('threw', new Error(`the runtime could not take a message: ${text(error)}`), null, true); }
    }

    /** The host's copy sends what changed of the shared state, and what was added to the history. */
    function settle() { guarded(runtime.app.settle); guarded(runtime.things.settle); }

    /** What ./remote.js sends with: the body of this copy goes in the answer to the tick that made it. */
    function sendScene(message, transfer) {
      if (message.t === 'state' && message.n !== 0 && runtime.own !== null) { message.s.own = runtime.own; runtime.own = null; }
      send(message, transfer);
    }

    /**
     * The other people of a tick, after its first LENGTH floats. ./app.js raises 'enter' and 'leave'
     * for the difference to the tick before, so this comes when the rest of the frame is written.
     */
    function readPeople(f) {
      const T = MV_WIRE.TICK;
      if (!(f instanceof Float32Array) || f.length < T.LENGTH) return;
      guarded(() => runtime.app.people(f, T.OTHERS + 1, f.length > T.OTHERS ? f[T.OTHERS] : 0, runtime.frame.me));
    }

    /**
     * Calls one of the program's functions. A throw is reported and the visit goes on, but the visitor is
     * let go: a program that broke down half way would leave them standing where they are.
     */
    function call(name, argument) {
      const fn = runtime.program[name];
      if (typeof fn !== 'function') return;
      const failed = (error) => { runtime.mv.control.drop(); fail('threw', error, null, true); };
      try {
        const result = fn(argument);
        if (result && typeof result.then === 'function') result.then(undefined, failed);
      } catch (error) { failed(error); }
    }

    function sync(n) {
      // The actions go with the scene's make: what is new, what changed, what moved, what was removed.
      guarded(() => { for (const item of runtime.app.items()) runtime.mv.state.items.push(item); });
      try { runtime.remote.sync(n); }
      catch (error) { fail('threw', new Error(`the scene could not be sent: ${text(error)}`), null, true); if (n !== 0) send({ t: 'state', n, s: runtime.remote.emptyState() }); }
    }

    async function begin(d) {
      const t1 = now();
      runtime.limits = d.limits;
      const files = new Map();
      for (const pair of d.files) files.set(modules.normal(pair[0]), pair[1]);
      const role = d.role === 'host' ? 'host' : 'visitor';
      runtime.host = role === 'host';
      const size = [d.size[0], d.size[1], d.size[2]];
      const failed = (error) => fail('threw', error, null, true);
      const things = makeThings({ role, wire: MV_WIRE, size, THREE, send, log, fail: failed, now, later, changed: drew });
      runtime.things = things.runtime;
      const app = makeApp({ role, wire: MV_WIRE, size, limits: d.limits, things: things.runtime, saved: role === 'host' ? d.saved : undefined, send, log, fail: failed, now, later });
      runtime.app = app.runtime;
      // The people of a frame are the list ./app.js keeps: always the same array.
      runtime.frame.others = app.runtime.people(new Float32Array(0), 0, 0, null);
      if (runtime.host) runtime.frame.me = null;
      const panels = makePanels(THREE, { wire: MV_WIRE, css: makeCss(MV_WIRE), fail: (error) => fail('threw', error, null, true) });
      runtime.panels = panels;
      const made = makeMv(THREE, { files, flush: () => { if (runtime.remote && afford('flush')) sync(0); }, app: app.mv, things: things.mv, panel: panels.panel, role, wire: MV_WIRE, log, isStep: kit.isStep, emitter: kit.emitter, physics: loadPhysics });
      runtime.mv = made;
      runtime.frame.input = made.control.input;
      runtime.remote = makeRemote(THREE, kit, MV_WIRE, { limits: d.limits, size: d.size, send: sendScene, log, now, mv: made.state, scene: made.mv.scene, panels, solidity });
      hold.mv = made.mv;
      builtin.mv = blobOf(`const mv = self.${HOLD}.mv;\nexport const { ${Object.keys(made.mv).join(', ')} } = mv;\nexport default mv;\n`);

      const asked = d.outside === true;
      /**
       * Answers the outside phase, once: with the mesh, or with why there is none (`failed`, as
       * failureOf makes one), or with neither. A mesh that cannot be sent is a failure too.
       */
      const answer = (mesh, failed, inside) => {
        if (owed === null) return;
        owed = null;
        if (port === null || stopped) return;
        if (mesh !== null) {
          try { apply(portPost, port, [{ t: 'outside', mesh, failed: null, inside }, [mesh.buffer]]); return; }
          catch (error) { failed = failureOf('output', `what outside left behind could not be handed over: ${text(error)}`); }
        }
        send({ t: 'outside', mesh: null, failed, inside });
      };
      if (asked) owed = answer;
      let namespace;
      try { namespace = await load(files, modules.normal(d.main), builtin); }
      catch (error) {
        // Asked for its outside, a program that does not load says so in the answer, and in a failure of its own otherwise.
        const failed = loadFailure(error);
        if (asked) answer(null, failed, false);
        else send({ t: 'fail', ...failed });
        return;
      }
      finally { delete scope[HOLD]; }
      runtime.things.close();
      const has = outsidePhase.exportsOf(namespace);
      if (asked) {
        // The outside phase: after every file is loaded, before init.
        const t2 = now();
        let drawn;
        // The phase runs beside the program, which can replace what the phase is made of (./outside.js
        // says so): if it throws after all, that is a failure of this outside, and it is answered.
        try { drawn = outsidePhase.run(namespace, writer, { size: [d.size[0], d.size[1], d.size[2]], name: d.name }); }
        catch (error) { drawn = { mesh: null, fail: { kind: 'threw', message: text(error), error } }; }
        const failed = drawn.fail ? failureOf(drawn.fail.kind, drawn.fail.message, { ...(drawn.fail.kind === 'no-program' ? { file: text(d.main) } : null), ...place(drawn.fail.error) }) : null;
        if (!failed && drawn.mesh) send({ t: 'log', level: 0, text: `runtime: the outside was drawn in ${Math.round(now() - t2)} ms, ${drawn.mesh.vertices} vertices and ${drawn.mesh.triangles} triangles` });
        answer(failed ? null : drawn.mesh, failed, has.init);
      } else if (!has.outside && !has.init) { fail('no-program', `${d.main} exports neither a function outside nor a function init`, { file: text(d.main) }); return; }
      // The inside is not wanted, or the program is one with no inside.
      if (d.init === false) return;
      if (!has.init) { if (!asked) fail('no-init', `${d.main} exports no function init`, { file: text(d.main) }); return; }
      runtime.program = namespace;
      runtime.things.start();
      const block = { size: [d.size[0], d.size[1], d.size[2]], limits: Object.freeze({ ...NO_LIMIT, ...d.limits }), backend: d.backend, immersive: d.immersive, seed: d.seed };
      try { await namespace.init(Object.freeze(block)); }
      catch (error) { fail('threw', error); return; }
      runtime.alive = true;
      // What the other end said while init ran, now that the program listens.
      const waited = early;
      early = null;
      for (const one of waited) hear(one);
      settle();
      sync(0);
      // Of very many things the matrices go in several states: the page is told of the last before it draws any.
      while (runtime.remote.behind() && !stopped) { await new Promise((resolve) => later(resolve, 0)); sync(0); }
      send({ t: 'built', ms: Math.round(now() - t1) });
    }

    timing.ready = now() - t0;
    post('ready');
  }

  // ------------------------------------------------------------------------------------------
  // Names
  // ------------------------------------------------------------------------------------------

  function takeNamesAway() {
    // No graphics context but '2d' (see the top of the file).
    const Canvas = scope.OffscreenCanvas;
    if (Canvas) {
      const original = Canvas.prototype.getContext;
      const getContext = function getContext(kind) { return kind === '2d' ? apply(original, this, ['2d', arguments.length > 1 ? arguments[1] : undefined]) : null; };
      Object.defineProperty(Canvas.prototype, 'getContext', { value: getContext, writable: false, configurable: false, enumerable: true });
    }
    const TAKEN_AWAY = [
      'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport',
      'RTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport', 'RTCDtlsTransport', 'RTCSctpTransport', 'RTCRtpSender', 'RTCRtpReceiver',
      'RTCRtpScriptTransformer', 'RTCEncodedVideoFrame', 'RTCEncodedAudioFrame', 'webkitRTCPeerConnection',
      'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'importScripts',
      'webkitRequestFileSystem', 'webkitRequestFileSystemSync', 'webkitResolveLocalFileSystemURL', 'webkitResolveLocalFileSystemSyncURL',
      'VideoDecoder', 'VideoEncoder', 'ImageDecoder', 'AudioDecoder', 'AudioEncoder',
      'postMessage', 'close',
    ];
    for (const name of TAKEN_AWAY) remove(scope, name);
    const nav = scope.navigator;
    if (nav) for (const name of ['gpu', 'ml', 'storage', 'locks', 'serviceWorker', 'storageBuckets', 'usb', 'hid', 'serial', 'bluetooth', 'connection', 'permissions']) remove(nav, name);

    // The console becomes the log that goes up. Several values are joined as the console joins them.
    const line = (level) => function () { let joined = ''; for (let i = 0; i < arguments.length && joined.length < MAX_TEXT; i++) joined += (i ? ' ' : '') + text(arguments[i]); log(level, joined); };
    const replaced = { log: line(0), info: line(0), debug: line(0), warn: line(1), error: line(2) };
    for (const name of Object.keys(replaced)) { try { Object.defineProperty(consoleOf, name, { value: replaced[name], writable: true, configurable: true }); } catch (_) { /* the browser's console stays */ } }
  }

  /** Takes a name from an object and from everything it inherits from. A browser that will not let go of one still has the policy. */
  function remove(holder, name) {
    for (let at = holder; at; at = Object.getPrototypeOf(at)) {
      try { delete at[name]; } catch (_) { /* kept */ }
      try { if (Object.prototype.hasOwnProperty.call(at, name)) Object.defineProperty(at, name, { value: undefined, writable: false, configurable: false }); } catch (_) { /* kept */ }
    }
  }

  // ------------------------------------------------------------------------------------------
  // Modules
  // ------------------------------------------------------------------------------------------

  /** What ./modules.js left behind: `normal` and `plan`. Set when the parts are evaluated, before any program is. */
  let modules = null;

  const failure = (kind, message, file) => { const error = new Error(message); error.mvKind = kind; error.mvFile = file; return error; };

  /**
   * Loads the program: ./modules.js resolves every file reachable from `main` and says in which order
   * to load them; here each is given a blob: URL with its imports rewritten, and they are imported
   * dependencies first. Resolves to the main module's namespace. Rejects with an error that carries
   * the failure's kind and file.
   */
  async function load(files, main, builtin) {
    const isBuiltin = (name) => Object.prototype.hasOwnProperty.call(builtin, name);
    let planned;
    try { planned = modules.plan(files, main, isBuiltin, (bytes) => apply(decode, decoder, [bytes])); }
    catch (error) {
      if (!error || !error.mvKind) throw error;
      const told = failure(error.mvKind, error.message, text(error.mvFile));
      // The place of an import at fault, in the form a stack has it.
      if (error.mvLine) told.stack = `mv-program:///${error.mvFile}:${error.mvLine}:1`;
      throw told;
    }
    const { order, sources, imports } = planned;

    let namespace;
    try {
      for (const path of order) {
        let source = sources.get(path);
        const list = imports.get(path);
        // From the last import to the first, so that the places found stay true while text is replaced.
        for (let k = list.length - 1; k >= 0; k--) source = source.slice(0, list[k].from) + (list[k].target === null ? builtin[list[k].name] : urls.get(list[k].target)) + source.slice(list[k].to);
        const url = blobOf(`${source}\n//# sourceURL=mv-program:///${path.replace(/[^\w./-]/g, '_')}`);
        urls.set(path, url);
        try { namespace = await import(url); }
        catch (error) {
          const said = text(error);
          let kind = 'threw';
          if (error instanceof SyntaxErrorOf && !place(error).file) kind = 'syntax';
          // The engine could not resolve a name the scanner did not see as an import.
          else if (/module specifier|Failed to resolve|bare specifier/i.test(said)) kind = 'import-unknown';
          const told = failure(kind, said, path);
          try { told.stack = `${error && error.stack}`; told.lineNumber = error.lineNumber; told.columnNumber = error.columnNumber; } catch (_) { /* no place */ }
          throw told;
        }
      }
    } finally {
      // Loaded or not, nothing imports these again. The names stay in `urls` to find files in stacks.
      for (const url of urls.values()) forget(url);
    }
    return namespace;
  }

  // ------------------------------------------------------------------------------------------
  // The frame a program is handed
  // ------------------------------------------------------------------------------------------

  /**
   * The object `frame` is called with, reused for every tick (the contract says: copy what you keep).
   * `me` is the local visitor, null in the host's copy. `others` is the other people inside the box,
   * as world.players() of ./app.js gives them, and the same objects. `input` is what ./mv.js reads of
   * the visitor's keys; it is put in when the program starts.
   */
  function makeFrame() {
    return {
      time: 0, delta: 0,
      me: { position: [0, 0, 0], velocity: [0, 0, 0], head: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, hands: [null, null], ray: { origin: [0, 0, 0], direction: [0, 0, -1] }, grounded: false },
      others: [], input: null,
      // What the page says of panels: the screen's size in CSS pixels, and the node the pointer is over (./panels.js).
      screen: { width: 0, height: 0 }, pointer: null,
    };
  }

  /** One hand of the local visitor from its floats (HAND in ../wire.ts): null if it is not tracked. */
  function readHand(hands, which, f, at) {
    const H = MV_WIRE.HAND;
    if (!(f[at + H.TRACKED] > 0.5)) { hands[which] = null; return; }
    const hand = hands[which] || (hands[which] = { position: [0, 0, 0], rotation: [0, 0, 0, 1] });
    for (let k = 0; k < 3; k++) hand.position[k] = f[at + H.POSITION + k];
    for (let k = 0; k < 4; k++) hand.rotation[k] = f[at + H.ROTATION + k];
  }

  /** Writes the first LENGTH floats of a tick (TICK in ../wire.ts) into the frame object: the time, and the local visitor and what they press if there is one. */
  function readTick({ frame, mv }, f) {
    const T = MV_WIRE.TICK;
    if (!(f instanceof Float32Array) || f.length < T.LENGTH) return;
    frame.time = f[T.TIME];
    frame.delta = f[T.DELTA];
    const me = frame.me;
    if (me === null) return;
    for (let k = 0; k < 3; k++) { me.position[k] = f[T.FEET + k]; me.velocity[k] = f[T.VELOCITY + k]; me.head.position[k] = f[T.HEAD + k]; me.ray.origin[k] = f[T.HEAD + k]; }
    const x = f[T.HEAD_ROTATION], y = f[T.HEAD_ROTATION + 1], z = f[T.HEAD_ROTATION + 2], w = f[T.HEAD_ROTATION + 3];
    me.head.rotation[0] = x; me.head.rotation[1] = y; me.head.rotation[2] = z; me.head.rotation[3] = w;
    // The head's forward: (0, 0, -1) turned by its rotation.
    me.ray.direction[0] = -2 * (x * z + w * y); me.ray.direction[1] = -2 * (y * z - w * x); me.ray.direction[2] = -(1 - 2 * (x * x + y * y));
    me.grounded = f[T.GROUNDED] > 0.5;
    readHand(me.hands, 0, f, T.HANDS);
    readHand(me.hands, 1, f, T.HANDS + MV_WIRE.HAND.LENGTH);
    mv.control.tick(f, me);
  }

  start().catch((error) => {
    // The runtime itself did not come up. There is no port yet, and the frame is owed one of two
    // strings only, so the page learns of it by 'ready' never coming. Say why where a developer looks.
    try { consoleOf.error('mv runtime:', error); } catch (_) { /* no console */ }
  });
}
