// The 'mv' module of a program: what it is given besides three (the contract's `mv`, the stage-2 part).
//
// A classic script of the sandbox worker. It leaves one function behind, which ./boot.js takes and
// calls once a program starts:
//
//   __mv_mv(THREE, { files, flush, app, things, panel, role, wire, log, isStep, emitter, physics }) -> { mv, state, control }
//
// `mv` is the module's object: scene, flush, asset, world, emitter, audio, control, physics, and what ./app.js and
// ./things.js add, which is written there: world.isHost, world.me, world.players(), app, action, store and fetch;
// person, thing and history; and `panel`, of ./panels.js. `app` and `things` are the `mv` halves of what __mv_app and __mv_things
// gave, `wire` the tables of ../wire.ts, `log(level, text)` writes to the log, and `emitter` is the
// node kit's (../kit/tsl.js), which traces a spawn and packs what an emit carries.
// `state` is what ./remote.js reads when it writes the wire: the world's settings as the program last
// set them, the sounds, voices and actions that wait to be sent, the emitters made, and the hold the
// program has on its visitor. Nothing here sends anything: remote does, once a tick or on flush().
//
// `control` is for ./boot.js, which calls it as the visit goes: `enter()` before the program's
// enter, `tick(f, me)` before its frame, `leave()` after its leave, `drop()` when one of them threw. `control.input` is the object a
// program finds as `f.input`, one for the whole life of the program.
//
// THE HOLD (the wire's rule 10). `control.take()` gives a handle, and from the next tick on every
// answer asks for the visitor with what the handle's `player` and `camera` say. The handle is held
// until the program releases it or throws, the visitor leaves, or a tick says that the page took them
// back for this visit. That the page has not answered yet, or stops giving for a moment because the program
// was silent, does not end it: the program goes on asking. The page decides, always.
//
// In the host's copy of a program (`role` is 'host') nothing is drawn and nothing is heard: the scene
// is there and nobody reads it, world.set and audio do nothing, and an emitter's `emit` gives false
// and starts nothing (its spawn is traced as at a visitor's, so that a mistake throws at both).
// Nobody stands in front of it: `control.take()` gives a handle that holds nothing, and the input
// stays at rest.
//
// PHYSICS (the wire's rule 14). `mv.physics` is there from the start, and everything of it but `start`
// and `ready` throws until `start()` has resolved. `deps.physics()` is the runtime's: it has PhysX
// loaded into this copy (once: a second call gives the first promise) and resolves to what
// ./physics.js made of it, `{ physics, isDynamicObject }`. The `physics` that made is then reached
// through `mv.physics`: each of its own names (methods, numbers, getters and setters) is passed through,
// and its own `start(options)`, if it has one, is awaited once with the program's options before
// `start()` resolves. Without `deps.physics` (a check of the outside) `start()` rejects. `world.push`
// queues a `push` item for ./remote.js, at a visitor's copy while the visitor is inside, within the
// wire's rate; at the host it does nothing.
//
// Everything a program hands over here is its own to get wrong. Numbers are brought into the ranges
// of ../wire.ts before they are queued, since the gate ends a sandbox for a message of the wrong
// shape and a program's mistake in a number must not do that.
self.__mv_mv = function (THREE, deps) {
  'use strict';
  const state = {
    /** The settings of world.set, merged over each other. */
    world: {},
    /** Raised each time an environment is set, so that the page photographs it again. */
    envVersion: 0,
    /** Compute steps to run once, as `world.compute(...steps)` asked: an array of steps for each call, in the order of the calls. */
    computeOnce: [],
    /** The emitters made, as the kit keeps them, for ./remote.js to send, to drain of their emits and to drop once disposed. */
    emitters: [],
    /** Sound and voice items and drops that wait for the next send, and the buffers they move. */
    items: [], transfer: [],
    /** The program's hold on its visitor, for ./remote.js to write as the wire's `ctl`: { player, camera, last }, `last` being what was sent last. Null while it has none or is not told yet where the visitor is. */
    hold: null,
  };
  let nextSound = 1;
  let nextVoice = 1;
  const sounds = new Set();
  const finite = (value, low, high, otherwise) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : otherwise);
  const host = deps.role === 'host';

  const { CONTROL, CTL, KEY_BITS, TICK, CTL_FOV, DOOR_FACES, MAX_DOORS, MAX_PUSH_SPEED, MAX_PUSHES_A_SECOND } = deps.wire;
  /** When the last MAX_PUSHES_A_SECOND pushes were queued, as a ring; whether the drop of one was said. */
  const pushes = new Float64Array(MAX_PUSHES_A_SECOND).fill(-Infinity);
  let pushNext = 0;
  let pushesSaid = false;

  // ---- doors (the wire's rule 12) ----

  /** Which way somebody faces who came in through a door in this wall: away from it, into the box. */
  const INWARD = { '+x': Math.PI / 2, '-x': -Math.PI / 2, '+z': 0, '-z': Math.PI };

  /**
   * The doors of world.set({ doors }), checked: each { name, wall, at, width, height, arrive, yaw }, with what is
   * left out as written here. A door that is no door throws, here and at the host alike. Where they are is the
   * page's to hold to the box.
   */
  function doorsOf(given) {
    if (given === null) return [];
    if (!Array.isArray(given) || given.length > MAX_DOORS) throw new TypeError(`world.set({ doors }) takes an array of at most ${MAX_DOORS} doors`);
    const names = new Set();
    return given.map((door, k) => {
      const what = `world.set({ doors }): door ${k}`;
      if (door === null || typeof door !== 'object') throw new TypeError(`${what} is not an object`);
      const { name, wall, arrive } = door;
      if (typeof name !== 'string' || name.length === 0 || name.length > 64 || names.has(name)) throw new TypeError(`${what} needs a name of its own, of 1 to 64 characters`);
      names.add(name);
      if (!DOOR_FACES.includes(wall)) throw new TypeError(`${what} ('${name}') needs a wall: one of '${DOOR_FACES.join("', '")}'`);
      const number = (value, field, otherwise) => {
        if (value === undefined) return otherwise;
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${what} ('${name}'): ${field} is no number`);
        return value;
      };
      if (!Array.isArray(arrive) || arrive.length !== 3) throw new TypeError(`${what} ('${name}') needs arrive: [x, y, z], where in the box whoever comes in through it stands`);
      return {
        name,
        face: DOOR_FACES.indexOf(wall),
        at: number(door.at, 'at', 0),
        width: number(door.width, 'width', 1.6),
        height: number(door.height, 'height', 2.4),
        arrive: arrive.map((value, axis) => number(value, `arrive[${axis}]`, 0)),
        yaw: number(door.yaw, 'yaw', INWARD[wall]),
      };
    });
  }

  // ---- what the visitor steers and presses ----

  /** The bit of each key the wire names, by its code. */
  const bits = new Map(deps.wire.KEY_CODES.map((code, bit) => [code, bit]));
  /** The keys that are down, and those that were at the tick before, as the wire's floats of bits. */
  let keys = new Uint32Array(CONTROL.LENGTH - CONTROL.KEYS);
  let before = new Uint32Array(CONTROL.LENGTH - CONTROL.KEYS);
  const isDown = (list, name, code) => {
    const bit = bits.get(code);
    if (bit === undefined) {
      let said = 'what was given';
      try { said = `'${code}'`; } catch (_) { /* a value that cannot be read */ }
      throw new TypeError(`input.${name}: ${said} is no key a program can read: a key goes by its KeyboardEvent.code, as in 'KeyE', 'Space' or 'ShiftLeft'`);
    }
    return (list[Math.floor(bit / KEY_BITS)] >>> (bit % KEY_BITS) & 1) === 1;
  };
  const move = [0, 0];
  const input = Object.freeze({
    move,
    down: (code) => isDown(keys, 'down', code),
    pressed: (code) => isDown(keys, 'pressed', code) && !isDown(before, 'pressed', code),
  });
  const rest = () => { move[0] = 0; move[1] = 0; keys.fill(0); before.fill(0); };

  // ---- the hold on the visitor ----

  /** The visitor is inside; the page refused control for this visit; where they are by the last tick of this visit, or null before the first. */
  let inside = false;
  let refused = false;
  let me = null;
  /** The live claim, or null: { live, player, camera, last }. `state.hold` is the same once it is placed. */
  let claim = null;
  const end = () => { if (claim !== null) claim.live = false; claim = null; state.hold = null; };
  const noted = new Set();
  /** Says once why a take gave nothing. */
  const why = (text) => { if (!noted.has(text)) { noted.add(text); deps.log(1, `control.take: ${text}`); } };

  // A place that a program has not written yet is -0 in every number, which no ordinary write leaves
  // behind: so a program that stands its visitor at the origin in enter() is told from one that says nothing.
  const unwritten = (v) => Object.is(v.x, -0) && Object.is(v.y, -0) && Object.is(v.z, -0);

  /** Gives what the program has not written the visitor's own place and look, so that a take alone moves nothing. */
  function settle(made) {
    const { player, camera } = made;
    const [dx, , dz] = me.ray.direction;
    if (unwritten(player.position)) player.position.fromArray(me.position);
    if (Object.is(player.yaw, -0)) player.yaw = Math.atan2(-dx, -dz);
    if (camera.parent === null) {
      if (unwritten(camera.position)) camera.position.fromArray(me.head.position);
      if (unwritten(camera.quaternion)) camera.quaternion.fromArray(me.head.rotation);
    }
    made.last.set(me.position, CTL.PLAYER);
    made.last.set(me.head.position, CTL.CAMERA);
    made.last.set(me.head.rotation, CTL.ROTATION);
    made.last[CTL.FOV] = CTL_FOV[2];
    state.hold = made;
  }

  function take() {
    if (claim !== null) return claim.handle;
    const player = Object.seal(Object.defineProperties({}, {
      position: { value: new THREE.Vector3(-0, -0, -0), enumerable: true },
      yaw: { value: -0, writable: true, enumerable: true },
    }));
    const camera = new THREE.PerspectiveCamera(CTL_FOV[2]);
    camera.position.set(-0, -0, -0);
    camera.quaternion.set(-0, -0, -0, 1);
    const made = { live: false, player, camera, last: new Float32Array(CTL.LENGTH), handle: null };
    made.handle = Object.freeze({
      get held() { return made.live; },
      player, camera,
      release() { if (made.live) end(); },
    });
    if (host) return made.handle;
    if (!inside) { why('the visitor is not inside the box: take control in enter() or later'); return made.handle; }
    if (refused) { why('the program stopped responding too often. Control is available again on the next visit'); return made.handle; }
    made.live = true;
    claim = made;
    if (me !== null) settle(made);
    return made.handle;
  }

  const mv = {
    /** The root of everything the program draws. It is mirrored to the page. */
    scene: new THREE.Scene(),

    /** Sends what the scene holds now, without waiting for init or frame to return. */
    flush() { deps.flush(); },

    /** The bytes of one of the program's files, as a copy of the caller's own. */
    asset(path) {
      const bytes = deps.files.get(`${path}`.split('/').filter((part) => part !== '' && part !== '.').join('/'));
      if (!bytes) throw new Error(`asset('${path}'): the program lists no such file`);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },

    world: {
      /**
       * Changes the settings named and leaves the others: environment (a Scene of meshes with
       * MeshBasicMaterial, or null), environmentIntensity, environmentBlur, toneMapping, exposure,
       * shadows, people, fly, post { bloom { strength, radius, threshold }, vignette, grain, output },
       * compute (an array of compute steps, run in order before every picture; null or [] for none),
       * walls ('solid' or 'open'), spawn with optional yaw, or named doors.
       */
      set(settings) {
        if (settings === null || typeof settings !== 'object') throw new TypeError('world.set takes an object of settings');
        if ('compute' in settings && settings.compute !== null && !(Array.isArray(settings.compute) && settings.compute.every((s) => deps.isStep(s)))) {
          throw new TypeError('world.set({ compute }) takes an array of compute steps, each Fn(() => { ... })().compute(count)');
        }
        if ('walls' in settings && settings.walls !== 'solid' && settings.walls !== 'open') throw new TypeError("world.set({ walls }) takes 'solid' or 'open'");
        if ('spawn' in settings && 'doors' in settings) throw new TypeError('world.set takes spawn or doors, choose one');
        if ('yaw' in settings && !('spawn' in settings)) throw new TypeError('world.set needs spawn with yaw');
        let doors;
        if ('spawn' in settings) {
          const { spawn, yaw = 0 } = settings;
          if (spawn !== null && (!Array.isArray(spawn) || spawn.length !== 3 || !Number.isFinite(spawn[0]) || !Number.isFinite(spawn[1]) || !Number.isFinite(spawn[2]))) {
            throw new TypeError('world.set needs spawn: [x, y, z] or null');
          }
          if (!Number.isFinite(yaw)) throw new TypeError('world.set needs a finite yaw');
          // One unnamed destination uses the same checked record as a legacy arrival.
          doors = spawn === null ? [] : [{ face: 2, at: 0, width: 1.6, height: 2.4, arrive: [...spawn], yaw }];
        } else if ('doors' in settings) doors = doorsOf(settings.doors);
        if (host) return;
        if (doors) state.world.doors = doors;
        for (const key of Object.keys(settings)) {
          if (key === 'post') state.world.post = settings.post === null ? {} : { ...(state.world.post || {}), ...settings.post };
          else if (key === 'doors' || key === 'spawn' || key === 'yaw') continue;
          else state.world[key] = settings[key];
          if (key === 'environment') state.envVersion++;
        }
      },

      /**
       * Returns the visitor to the street at their entry point or a named exit.
       * It does something only while the visitor is inside, and nothing at the host.
       */
      leave(name) {
        let door = -1;
        if (name !== undefined) {
          door = (state.world.doors || []).findIndex((one) => one.name === name);
          if (door < 0 && !host) throw new Error(`world.leave('${String(name).slice(0, 64)}'): world.set({ doors }) names no such door`);
        }
        if (host) return;
        state.items.push({ k: 'leave', door });
      },

      /**
       * Adds a speed to the visitor as the page walks them, in metres a second in the block's frame, in the
       * next tick: [x, y, z], each held to MAX_PUSH_SPEED. Nothing while the visitor is outside, beyond
       * MAX_PUSHES_A_SECOND in a second, or at the host. Whether the page pushes them is the page's choice.
       */
      push(velocity) {
        if (velocity === null || typeof velocity !== 'object' || typeof velocity.length !== 'number' || velocity.length !== 3) throw new TypeError('world.push takes [x, y, z], a speed in metres a second');
        const v = [velocity[0], velocity[1], velocity[2]];
        if (!v.every((n) => typeof n === 'number' && Number.isFinite(n))) throw new TypeError('world.push: each of [x, y, z] is a finite number');
        if (host || !inside) return;
        const at = performance.now();
        if (at - pushes[pushNext] < 1000) {
          if (!pushesSaid) { pushesSaid = true; deps.log(1, `world.push: more than ${MAX_PUSHES_A_SECOND} pushes in a second: the rest are dropped`); }
          return;
        }
        pushes[pushNext] = at;
        pushNext = (pushNext + 1) % pushes.length;
        state.items.push({ k: 'push', v: v.map((n) => finite(n, -MAX_PUSH_SPEED, MAX_PUSH_SPEED, 0)) });
      },

      /** Runs compute steps once, before the next picture, ahead of the steps of every picture: to fill or reset buffers. */
      compute(...steps) {
        if (!steps.every((s) => deps.isStep(s))) throw new TypeError('world.compute takes compute steps, each Fn(() => { ... })().compute(count)');
        if (!host && steps.length > 0) state.computeOnce.push(steps);
      },
    },

    /** Makes an emitter: particles that `emit(count, values)` starts on the GPU before the next picture (the kit's, ../kit/tsl.js). */
    emitter(capacity, params, spawn, options) {
      if (typeof deps.emitter !== 'function') throw new TypeError('mv: emitter(): there are no emitters here');
      return deps.emitter(capacity, params, spawn, options, host ? null : (rec) => { state.emitters.push(rec); });
    },

    audio: {
      /** Hands over samples, one Float32Array for each channel (1 or 2), all of one length. The arrays are MOVED away: the page plays them and the program does not need them again. */
      buffer(channels, sampleRate) {
        if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2 || !channels.every((c) => c instanceof Float32Array && c.length === channels[0].length && c.length > 0)) {
          throw new TypeError('audio.buffer takes one or two Float32Arrays of one length');
        }
        if (!(sampleRate >= 8000 && sampleRate <= 96000)) throw new RangeError('audio.buffer: the sample rate is between 8,000 and 96,000');
        // Nobody hears the host's copy: the samples stay where they are and the number stands for them.
        if (host) { const id = nextSound++; sounds.add(id); return id; }
        // Each channel goes as an array over a buffer of its own: a view into a larger buffer, or two channels over one buffer, are copied.
        const own = channels.map((c, k) => (c.byteOffset === 0 && c.byteLength === c.buffer.byteLength && !(k === 1 && c.buffer === channels[0].buffer) ? c : c.slice()));
        const id = nextSound++;
        sounds.add(id);
        state.items.push({ k: 'sound', id, rate: Math.round(sampleRate), channels: own });
        for (const c of own) state.transfer.push(c.buffer);
        return id;
      },

      /** Plays a buffer. Returns a voice: set({ gain, rate }) changes it, stop() ends it. */
      play(buffer, options) {
        if (!sounds.has(buffer)) throw new Error('audio.play: no such buffer');
        if (host) return { set() {}, stop() {} };
        const o = options || {};
        const voice = { k: 'voice', id: nextVoice++, sound: buffer, loop: o.loop === true, gain: finite(o.gain, 0, 1, 1), rate: finite(o.rate, 0.25, 4, 1) };
        let live = true;
        state.items.push({ ...voice });
        return {
          set(change) {
            if (!live || change === null || typeof change !== 'object') return;
            voice.gain = finite(change.gain, 0, 1, voice.gain);
            voice.rate = finite(change.rate, 0.25, 4, voice.rate);
            state.items.push({ ...voice });
          },
          stop() { if (live) { live = false; state.items.push({ k: 'drop', what: 'voice', ids: [voice.id] }); } },
        };
      },
    },
  };
  /** The one way to hold the visitor: see THE HOLD at the top. */
  mv.control = Object.freeze({ take });
  mv.physics = physicsOf(deps.physics);
  // What ./app.js adds. `world` stays the one object, so `me` is read from the runtime each time.
  if (deps.app) {
    Object.defineProperty(mv.world, 'isHost', { value: deps.app.world.isHost, enumerable: true });
    Object.defineProperty(mv.world, 'me', { get: () => deps.app.world.me, enumerable: true });
    mv.world.players = deps.app.world.players;
    mv.app = deps.app.app;
    mv.action = deps.app.action;
    mv.store = deps.app.store;
    mv.fetch = deps.app.fetch;
    mv.wallet = deps.app.wallet;
    mv.evm = deps.app.evm;
    mv.hyperliquid = deps.app.hyperliquid;
    mv.payments = deps.app.payments;
  }
  if (deps.things) { mv.person = deps.things.person; mv.thing = deps.things.thing; mv.history = deps.things.history; }
  // The panels of ./panels.js (the wire's rule 13). At the host they are made and checked, and drawn nowhere.
  if (deps.panel) mv.panel = deps.panel;
  const control = {
    input,
    enter() { inside = true; refused = false; me = null; pushesSaid = false; },
    /** Reads what a tick says of control, once `visitor`, the frame's `me`, is written. */
    tick(f, visitor) {
      const at = TICK.CONTROL;
      [before, keys] = [keys, before];
      for (let k = 0; k < keys.length; k++) keys[k] = f[at + CONTROL.KEYS + k];
      move[0] = f[at + CONTROL.MOVE]; move[1] = f[at + CONTROL.MOVE + 1];
      me = visitor;
      if (f[at + CONTROL.HELD] === 2) { refused = true; end(); }
      if (claim !== null && state.hold === null) settle(claim);
    },
    /** The program threw: it holds nobody until it takes again. */
    drop: end,
    leave() { end(); rest(); inside = false; refused = false; me = null; },
  };
  return { mv, state, control };

  /** `mv.physics`: PHYSICS at the top. */
  function physicsOf(load) {
    const physics = {};
    let started = null;
    let inner = null;
    const notYet = (name) => function () { throw new Error(`physics.${name}: physics.start() has not resolved yet: await it first`); };
    // What the contract names, until the world is there: each throws.
    for (const name of ['body', 'joint', 'step', 'raycast', 'sweep', 'overlap']) Object.defineProperty(physics, name, { value: notYet(`${name}()`), writable: true, configurable: true, enumerable: true });
    Object.defineProperty(physics, 'gravity', { get: notYet('gravity'), set: notYet('gravity'), configurable: true, enumerable: true });
    Object.defineProperty(physics, 'ready', { get: () => inner !== null, enumerable: true });
    Object.defineProperty(physics, 'start', {
      enumerable: true,
      value: function start(options) {
        if (started !== null) return started;
        started = (async () => {
          if (typeof load !== 'function') throw new Error('physics.start(): there is no physics in this copy of the program');
          const made = await load();
          const own = made && made.physics;
          if (own === null || typeof own !== 'object') throw new Error('physics.start(): the runtime\'s physics did not start');
          if (typeof own.start === 'function') await own.start(options);
          /** One bound function for each function of the world's, so that a method read twice is the same. */
          const bound = new Map();
          for (const key of Object.keys(own)) {
            if (key === 'start' || key === 'ready') continue;
            Object.defineProperty(physics, key, {
              enumerable: true, configurable: false,
              get() { const value = own[key]; if (typeof value !== 'function') return value; let fn = bound.get(value); if (!fn) bound.set(value, (fn = value.bind(own))); return fn; },
              set(value) { own[key] = value; },
            });
          }
          inner = own;
        })();
        return started;
      },
    });
    // Not frozen: the world's own names come onto it once it is there.
    return physics;
  }
};
