// The part of the 'mv' module that keeps things the same in every copy of a block's program: `person`,
// `thing` and `history`. ./mv.js merges it into `mv`. What an author is told of it is SHARED THINGS in
// packages/engine/program.d.ts.
//
// It is the same text at both ends, like ./app.js: the worker of a visitor's sandbox evaluates it
// (./boot.js), and so does the process the host's half runs in (../hostside/child.mjs).
//
//   __mv_things({ role, wire, size, THREE, send, log, fail, now, later, changed }) -> { mv, runtime }
//
// `wire` is APP_TABLES of ../wire.ts, which also has the two layouts of bytes that are written and read
// here (rule 11). `THREE` gives Vector3 and Quaternion. `send(message)` posts one message of the wire's
// `Up`, `log(level, text)` writes the log, `fail(error)` reports what a function of the program threw,
// `now()` is a clock in milliseconds, `later(fn, ms)` a timer, and `changed()` is called when entries of
// the history were handed to the program outside a frame, so that what it drew for them can be sent.
// `mv` is { thing, person, history }. `runtime` is for whoever runs the program:
//
//   runtime.close()      every file is loaded: nothing more can be declared
//   runtime.start()      before `init`: says what was declared, if anything was
//   runtime.down(d)      a message of the wire's `Down`: welcome, offline, things, past
//   runtime.near(list)   what came of other copies: the `near` of a tick
//   runtime.before()     before each frame: what others move is put where it is drawn now
//   runtime.after()      after each frame: claims go out; gives the body for the next packets, or null
//   runtime.settle()     after `init`, each frame and events: the host half sends what it added to the history
//   runtime.enter(), runtime.leave()   the local visitor came in, or stepped out
//   runtime.stateOf(id)  the `state` of the person who goes by that number, always the same object
//   runtime.forget(id)   that person is not known any more
//   runtime.self         what `person` gave, the state of the local visitor
//
// WHO MOVES A THING. In each copy a thing is `mine` or it is not. Where it is, the program moves it, and
// after each frame its place is compared with the last: for as long as it changes, and AWAKE_MS longer,
// it is in the body that goes with this copy's packets. Then it has come to rest, which is claimed once
// and arrives for certain. Where it is not mine, it is drawn from what its owner's bodies said. A body is
// one packet's worth: when more moves than fits, the things take turns, a packet's time each, and whoever
// draws one runs it on with its last speed for as long as its places are apart.
//
// WHOSE IT IS the block's host decides, and says with a turn that goes up at every change. A thing is
// believed only from whom the host last named. `take()` does not wait for that: the thing is mine at
// once, and `expect` holds which owners the host will name for what this copy did, in order, so that its
// word about my own doing changes nothing here and its word about anybody else's does. Claims are
// written at the end of the frame, so that a kick after the `take()` is in the place and speed they carry.
//
// THE BODIES AND THE WORD COME BY DIFFERENT WAYS, in any order. So the last bodies of everybody are
// kept, and when somebody is named the owner, those of theirs that are newer than the word are drawn.
//
// PLAYING ALONE. Until the first `things` after a `welcome`, after `offline`, and in a copy that declared
// something else than the host half did, everything is mine and nothing is sent.
//
// Nothing here is a check anyone relies on: the gate (../checks.ts) checks again what goes up. But what
// comes from another copy was written by a stranger's machine, and this is the only place that reads
// it: every length is compared before a byte is read, a place cannot be outside the box as it is
// written, and a number that is none is the start value.
(() => {
  'use strict';
  // Put aside before any program runs.
  const { stringify, parse } = JSON;
  const { abs, min, max, round, floor, sqrt, imul, acos, sin, cos, fround, SQRT2 } = Math;
  const { isInteger, isFinite } = Number;
  const { freeze, seal, keys: keysOf, defineProperty: define } = Object;
  const isArray = Array.isArray;
  const View = DataView;
  const Bytes = Uint8Array;

  /** How long a thing that lies still is told of until it is said to be at rest, in milliseconds. */
  const AWAKE_MS = 250;
  /** How long a claim may stay unanswered. */
  const ANSWER_MS = 2000;
  /** How long the difference fades when a thing changes its owner. */
  const GLIDE_MS = 200;
  /** How long a thing runs on with its last speed when nothing newer has come; longer, up to the most, by as much as its last two places were further apart than two packets are, when it takes turns. */
  const RUN_ON_MS = 100;
  const MOST_RUN_ON_MS = 400;
  /** What was at rest begins to move this long before the first place that is told of it: the time between two packets. */
  const ROUND_MS = 125;
  /** A step longer than this, in metres, is not faded; and if it was also faster than this, in metres a second, it is a jump and nothing is drawn between its ends. */
  const JUMP_METRES = 5;
  const JUMP_SPEED = 40;
  /** How long the history may keep the worker in one go. */
  const SLICE_MS = 30;
  /** How long what a copy said is kept after the page stopped naming it. */
  const FORGET_MS = 5000;
  /** The most places of one thing that wait to be drawn. */
  const MAX_TRACK = 12;

  /** The start of anything as text. A stranger's value may throw when it is read. */
  const text = (value) => { try { return `${value}`.slice(0, 200); } catch (_) { return 'a value that cannot be read'; } };
  const plain = (value) => value !== null && typeof value === 'object' && !isArray(value);
  const last = (list) => list[list.length - 1];
  const isNumber = (value) => typeof value === 'number' && isFinite(value);

  /** The bytes of a text as UTF-8. What JSON writes holds no half of a surrogate pair. */
  function bytesOf(string) {
    let bytes = 0;
    for (let at = 0; at < string.length; at++) {
      const unit = string.charCodeAt(at);
      if (unit < 0x80) bytes += 1;
      else if (unit < 0x800) bytes += 2;
      else if (unit >= 0xd800 && unit < 0xdc00) { bytes += 4; at++; }
      else bytes += 3;
    }
    return bytes;
  }

  // ---- a state: numbers and booleans by name ----

  /** How a state is laid out, read from its start values. */
  function layoutOf(start, what, most) {
    if (!plain(start)) throw new TypeError(`${what}: a state is an object of numbers and of true and false`);
    const keys = keysOf(start);
    let bytes = 0;
    for (const key of keys) {
      const value = start[key];
      // What does not fit an f32 is no number here.
      if (typeof value === 'number' && isFinite(fround(value))) bytes += 4;
      else if (typeof value === 'boolean') bytes += 1;
      else throw new TypeError(`${what}: '${text(key)}' must start as a number, or as true or false`);
    }
    if (bytes > most) throw new RangeError(`${what}: its state is ${bytes} bytes, over the ${most} it may have (a number is 4, true or false 1)`);
    return { keys, bytes, start: keys.map((key) => start[key]) };
  }

  /** The object a program reads and writes a state by: its names are those of the start, for good. */
  function valuesOf(layout) {
    const out = {};
    layout.keys.forEach((key, n) => define(out, key, { value: layout.start[n], writable: true, enumerable: true, configurable: true }));
    return seal(out);
  }

  function putState(layout, values, view, at) {
    layout.keys.forEach((key, n) => {
      const value = values[key];
      if (typeof layout.start[n] !== 'number') { view.setUint8(at, value ? 1 : 0); at += 1; return; }
      view.setFloat32(at, typeof value === 'number' && isFinite(fround(value)) ? value : layout.start[n], true);
      at += 4;
    });
  }

  function getState(layout, view, at) {
    return layout.start.map((start) => {
      if (typeof start !== 'number') { at += 1; return view.getUint8(at - 1) === 1; }
      const value = view.getFloat32(at, true);
      at += 4;
      return isFinite(value) ? value : start;
    });
  }

  const writeState = (layout, values, from) => { for (let n = 0; n < from.length; n++) values[layout.keys[n]] = from[n]; };

  // ---- a place: x, y, z and a quaternion ----

  /** Between two turns, the short way round. */
  function between(a, b, k) {
    const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const way = dot < 0 ? -1 : 1;
    let from = 1 - k, to = k;
    if (dot * way < 0.9995) { const angle = acos(dot * way), by = sin(angle); from = sin(from * angle) / by; to = sin(to * angle) / by; }
    const q = [0, 1, 2, 3].map((n) => a[n] * from + b[n] * to * way);
    const long = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return q.map((part) => part / long);
  }

  const apart = (a, b) => sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
  const runsOn = (gap) => (gap > 1.5 * ROUND_MS ? min(MOST_RUN_ON_MS, RUN_ON_MS + gap - ROUND_MS) : RUN_ON_MS);
  const isJump = (a, b, ms) => { const metres = apart(a, b); return metres > JUMP_METRES && metres * 1000 > JUMP_SPEED * ms; };

  globalThis.__mv_things = function (deps) {
    const W = deps.wire;
    const { THREE } = deps;
    const isHost = deps.role === 'host';
    const { PLACE_BYTES, SPEED_BYTES } = W;
    const LOW = [-deps.size[0] / 2, 0, -deps.size[2] / 2];
    const SIDE = [deps.size[0], deps.size[1], deps.size[2]];
    const into = (value, axis) => min(LOW[axis] + SIDE[axis], max(LOW[axis], value));

    /** Lines of the log that are said once however often their cause comes. */
    const said = new Set();
    const once = (level, line) => { if (said.has(line) || said.size > 200) return; said.add(line); deps.log(level, line); };

    function putPlace(p, q, view, at) {
      for (let n = 0; n < 3; n++) view.setUint16(at + 2 * n, round(((into(p[n], n) - LOW[n]) / SIDE[n]) * 65535), true);
      let big = 0;
      for (let n = 1; n < 4; n++) if (abs(q[n]) > abs(q[big])) big = n;
      const way = q[big] < 0 ? -1 : 1;
      let bits = big, unit = 4;
      for (let n = 0; n < 4; n++) if (n !== big) { bits += min(1023, max(0, round((q[n] * way * SQRT2 * 0.5 + 0.5) * 1023))) * unit; unit *= 1024; }
      view.setUint32(at + 6, bits, true);
    }

    function getPlace(view, at) {
      const p = [0, 1, 2].map((n) => LOW[n] + (view.getUint16(at + 2 * n, true) / 65535) * SIDE[n]);
      const bits = view.getUint32(at + 6, true), big = bits % 4, q = [0, 0, 0, 0];
      let unit = 4, sum = 0;
      for (let n = 0; n < 4; n++) if (n !== big) { q[n] = ((floor(bits / unit) % 1024) / 1023 - 0.5) * SQRT2; sum += q[n] * q[n]; unit *= 1024; }
      q[big] = sqrt(max(0, 1 - sum));
      // Three parts that are too long together are nothing this file writes. They are a turn all the same.
      const long = sqrt(sum + q[big] * q[big]);
      return { p, q: long > 1 ? q.map((part) => part / long) : q };
    }

    // ----------------------------------------------------------------------------------------
    // What is declared
    // ----------------------------------------------------------------------------------------

    let closed = false;
    const open = (what) => { if (closed) throw new Error(`${what}: call it at the top level of a file, where every copy runs it, and not in init or later`); };

    /** The things in the order declared: each with what the program is given (`it`) and what is kept beside it. */
    const things = [];
    /** The person's layout, and the object the program writes to. */
    let personLayout = null;
    let mine = freeze({});
    /** The one history, or null. */
    let past = null;
    /** What stands for all of it: 0 while nothing is declared. */
    let shape = 0;

    function person(start) {
      open('person()');
      if (personLayout) throw new Error('person() is called once in a program: put everything others must know into that one');
      personLayout = layoutOf(start, 'person()', W.MAX_PERSON_BYTES);
      mine = valuesOf(personLayout);
      return mine;
    }

    function thing(name, start) {
      if (typeof name !== 'string' || name === '' || name.length > 64) throw new TypeError('thing() takes a name of 1 to 64 characters');
      const what = `thing('${name}')`;
      open(what);
      if (things.some((one) => one.it.name === name)) throw new Error(`${what}: there is a thing of that name already`);
      if (things.length >= W.MAX_THINGS) throw new RangeError(`${what}: a program has at most ${W.MAX_THINGS} things`);
      const { position = [0, 0, 0], yaw = 0, state = {} } = start === undefined ? {} : start;
      if (!position || ![0, 1, 2].every((n) => isNumber(position[n]))) throw new TypeError(`${what}: position is [x, y, z]`);
      if (!isNumber(yaw)) throw new TypeError(`${what}: yaw is a number, in radians`);
      const layout = layoutOf(state, what, W.MAX_THING_STATE_BYTES);
      const p = [0, 1, 2].map((n) => into(position[n], n)), q = [0, sin(yaw / 2), 0, cos(yaw / 2)];
      const r = {
        index: things.length, what, layout, it: null,
        owner: 0, mine: true,
        /** The turn the host last named, and what it said then: who has it, and the place it gave. */
        turn: 0, word: { owner: 0, at: { time: -Infinity, p, q, s: layout.start, v: [0, 0, 0], rest: true } },
        /** The claims that wait for the end of the frame: { what, spot, n }, where `n` rises over those of all things. The owners the host will name for what this copy claimed, and when the last of it went up. */
        owe: [], expect: [], asked: 0,
        /** How many takes of this copy somebody else was before, whose refusals are still on their way. */
        stale: 0,
        /** Where it is now as this file last wrote or read it, and whether the program has had the chance to write to it where it is not its own. */
        p, q, s: layout.start, v: [0, 0, 0], wrote: false,
        /** What its owner's copy said, oldest first; and where it was when it last changed hands, for as long as that fades. */
        track: [], glide: null,
        /** Mine: its bytes as they were last told, when they last changed, and whether it was said that it rests. */
        bytes: new Bytes(PLACE_BYTES + layout.bytes), sent: false, movedAt: -Infinity, rested: false, toldAt: -Infinity,
      };
      r.it = freeze({
        name,
        get mine() { return r.mine; },
        get owner() { return r.owner; },
        position: new THREE.Vector3(p[0], p[1], p[2]),
        quaternion: new THREE.Quaternion(q[0], q[1], q[2], q[3]),
        velocity: new THREE.Vector3(),
        state: valuesOf(layout),
        take: () => take(r),
        give: () => give(r),
      });
      things.push(r);
      return r.it;
    }

    /** One number for everything that was declared: the same for the same names, kinds and sizes in the same order. */
    function hash() {
      const kinds = (layout) => layout.keys.map((key, n) => [key, typeof layout.start[n]]);
      const written = stringify([personLayout && kinds(personLayout), things.map((r) => [r.it.name, kinds(r.layout)]), past !== null]);
      let h = 0x811c9dc5;
      for (let at = 0; at < written.length; at++) h = imul(h ^ written.charCodeAt(at), 0x01000193);
      return (h >>> 0) || 1;
    }

    // ----------------------------------------------------------------------------------------
    // Where this copy stands
    // ----------------------------------------------------------------------------------------

    /** Whether there are others to share with: always at the host half, and at a visitor from the first `things` after a welcome. */
    let joined = isHost;
    /** A visitor's copy: the last welcome, while its `things` has not come. */
    let welcome = null;
    let me = 0;
    let epoch = 0;
    let inside = isHost;

    /** What the other copies said, by their number: { moment, namedAt, kept }, where `kept` is their last bodies, each { time, person, things }. */
    const senders = new Map();
    /** The state of everyone this copy knows, by their number. */
    const people = new Map();

    /** How many more claims the gate takes now. */
    const pace = W.CLAIMS[isHost ? 'host' : 'visitor'];
    let claims = pace.saved;
    let claimAt = deps.now();
    /** How many claims were made, so that those of one frame go up in the order the program made them. */
    let made = 0;

    // ----------------------------------------------------------------------------------------
    // A thing
    // ----------------------------------------------------------------------------------------

    /** Puts a thing where `at` says, the program's own objects with it. */
    function lay(r, p, q, s, v) {
      const { position, quaternion, velocity, state } = r.it;
      r.p = p; r.q = q; r.s = s; r.v = v;
      position.x = p[0]; position.y = p[1]; position.z = p[2];
      quaternion.set(q[0], q[1], q[2], q[3]);
      velocity.x = v[0]; velocity.y = v[1]; velocity.z = v[2];
      writeState(r.layout, state, s);
    }

    /** Reads where the program has put a thing of its own, brought into the box. What is no place and no turn is what it was before. */
    function hold(r) {
      const { position, quaternion } = r.it;
      const p = [position.x, position.y, position.z].map((value, n) => (isNumber(value) ? into(value, n) : r.p[n]));
      if (p[0] !== position.x) position.x = p[0];
      if (p[1] !== position.y) position.y = p[1];
      if (p[2] !== position.z) position.z = p[2];
      r.p = p;
      let q = [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
      const long = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
      if (!(long > 1e-6 && long < 1e6)) q = r.q;
      else if (abs(long - 1) > 1e-9) q = q.map((part) => part / long);
      if (q[0] !== quaternion.x || q[1] !== quaternion.y || q[2] !== quaternion.z || q[3] !== quaternion.w) quaternion.set(q[0], q[1], q[2], q[3]);
      r.q = q;
    }

    /** Where a thing of mine is and how fast, as the wire's `Spot`. */
    function spotOf(r) {
      hold(r);
      const spot = new Bytes(PLACE_BYTES + r.layout.bytes + SPEED_BYTES), view = new View(spot.buffer), { velocity } = r.it;
      putPlace(r.p, r.q, view, 0);
      putState(r.layout, r.it.state, view, PLACE_BYTES);
      [velocity.x, velocity.y, velocity.z].forEach((speed, n) => view.setFloat32(spot.length - SPEED_BYTES + 4 * n, isNumber(speed) ? min(W.MAX_THING_SPEED, max(-W.MAX_THING_SPEED, speed)) : 0, true));
      return spot;
    }

    /** A spot of exactly this thing's length, read. */
    function readSpot(r, spot, time, rest) {
      const view = new View(spot.buffer, spot.byteOffset, spot.length);
      const v = [0, 1, 2].map((n) => { const speed = view.getFloat32(spot.length - SPEED_BYTES + 4 * n, true); return isFinite(speed) && !rest ? speed : 0; });
      return { time, ...getPlace(view, 0), s: getState(r.layout, view, PLACE_BYTES), v, rest };
    }

    /** Where a thing is in this copy, whoever moves it: as a sample that stands still. */
    function here(r, time) {
      if (r.mine) hold(r);
      return { time, p: r.p, q: r.q, s: r.layout.keys.map((key) => r.it.state[key]), v: [0, 0, 0], rest: true };
    }

    /** This copy moves it from now on, and says where it is until it has lain still for a while. */
    function becomeMine(r, at) {
      r.mine = true; r.owner = me; r.track = []; r.glide = null; r.wrote = false;
      r.sent = false; r.rested = false; r.movedAt = at;
    }

    /** It is drawn from now on from what the host said last, and from what its owner has said since. */
    function follow(r) {
      const { owner, at } = r.word;
      r.mine = false; r.owner = owner; r.wrote = false;
      r.track = [at];
      const sender = senders.get(owner);
      if (sender) for (const body of sender.kept) if (body.time > at.time && body.things.has(r.index)) r.track.push(body.things.get(r.index));
    }

    /** What was drawn of it until now fades into what is drawn from now on. The host half draws nothing. */
    function fade(r, from, at) {
      r.glide = isHost ? null : { p: from.p, q: from.q, at, off: null };
    }

    function take(r) {
      if (r.mine || !inside) return;
      if (!isHost && things.filter((one) => one.mine).length >= W.MAX_VISITOR_THINGS) {
        return once(1, `limit: ${r.what} was not taken: one visitor has at most ${W.MAX_VISITOR_THINGS} things at a time, so give() one back first`);
      }
      // Given away in this very frame: it was never gone.
      if (r.owe.length > 0 && last(r.owe).what === 1) { r.owe.pop(); r.expect.pop(); }
      else { r.owe.push({ what: 0, spot: null, n: made++ }); r.expect.push(me); }
      becomeMine(r, deps.now());
    }

    function give(r) {
      if (isHost || !joined || !r.mine) return;
      const spot = spotOf(r);
      for (const one of r.owe) one.spot ??= spot;
      r.owe.push({ what: 1, spot, n: made++ });
      r.expect.push(0);
      r.track = [here(r, -Infinity)];
      r.mine = false; r.owner = 0; r.glide = null; r.wrote = false;
    }

    // ----------------------------------------------------------------------------------------
    // The word of the host
    // ----------------------------------------------------------------------------------------

    /** The newest place of a thing that this copy has of whom the host last named. */
    function seen(r, time) {
      const { owner, at } = r.word;
      if (owner === me) return here(r, time);
      let best = at;
      const sender = senders.get(owner);
      if (sender) for (const body of sender.kept) { const one = body.things.get(r.index); if (one && one.time > best.time) best = one; }
      return { ...best, time, v: [0, 0, 0], rest: true };
    }

    /** Somebody else had a hand in it: whatever this copy thought, it is as the host says. */
    function pass(r, word, at) {
      const from = here(r, 0);
      const spot = word.spot.length === 0 ? seen(r, word.time) : readSpot(r, word.spot, word.time, false);
      r.stale = max(0, r.expect.filter((owner) => owner === me).length - r.owe.filter((one) => one.what === 0).length - (word.refused ? 1 : 0));
      r.owe = []; r.expect = []; r.turn = word.turn;
      r.word = { owner: word.owner, at: spot };
      if (word.owner !== me) { follow(r); fade(r, from, at); return; }
      // The host half may have had it all along, as far as it knew: somebody took it and gave it back in one moment, and it is where they left it.
      if (!r.mine || word.spot.length > 0) lay(r, spot.p, spot.q, spot.s, spot.v);
      becomeMine(r, at);
    }

    /** What the host says of one thing after the first time. */
    function told(r, word, at) {
      if (word.turn < r.turn) return;
      const ahead = word.turn - r.turn;
      if (word.refused) {
        if (ahead > 0 || r.stale === 0) return pass(r, word, at);
        // The answer to a take from before the last word: that word has said whose it is, but it may have come to rest since.
        r.stale -= 1;
      }
      // What has not gone up yet is no doing of mine that the host could speak of.
      if (ahead > 0 && ahead <= r.expect.length - r.owe.length && r.expect[ahead - 1] === word.owner) {
        // My own doing, as I said it. What I gave is drawn from now on as the host half moves it.
        r.expect.splice(0, ahead);
        r.turn = word.turn;
        // Claims are answered in order, so whatever was refused before this one has been said.
        r.stale = 0;
        r.word = { owner: word.owner, at: word.spot.length === 0 ? seen(r, word.time) : readSpot(r, word.spot, word.time, false) };
        if (r.expect.length === 0 && !r.mine) follow(r);
        return;
      }
      // The host half has whatever it takes. If this was said before its take was heard, the word of that comes next and gives the thing back as it was taken.
      if (ahead > 0) return pass(r, word, at);
      // It came to rest. While my claim is on its way nothing is drawn of that.
      if (word.owner !== r.word.owner || word.spot.length === 0 || word.time <= r.word.at.time) return;
      r.word.at = readSpot(r, word.spot, word.time, true);
      if (!r.mine && r.expect.length === 0 && word.time > last(r.track).time) r.track.push(r.word.at);
    }

    /** The first word after a welcome: everything is as the host says, whatever this copy had made of it. */
    function settled(r, word) {
      const at = word && word.spot.length > 0 ? readSpot(r, word.spot, word.time, true) : { time: word ? word.time : -Infinity, ...r.declaredAt, v: [0, 0, 0], rest: true };
      r.turn = word ? word.turn : 0;
      r.word = { owner: word ? word.owner : 0, at };
      r.owe = []; r.expect = []; r.stale = 0; r.glide = null;
      lay(r, at.p, at.q, at.s, at.v);
      if (r.word.owner === me) becomeMine(r, deps.now()); else follow(r);
    }

    /** Nobody to share with any more: everything goes on from where it is, by this copy alone. */
    function alone() {
      joined = isHost; welcome = null; me = 0;
      senders.clear();
      for (const r of things) { r.owe = []; r.expect = []; r.stale = 0; becomeMine(r, deps.now()); }
    }

    function down(d) {
      if (d.t === 'things') {
        if (!joined && welcome === null) return;
        if (d.shape !== shape) {
          if (joined) alone();
          welcome = null;
          return once(2, 'the host half of this program declared other shared things than this copy. Call person(), thing() and history() at the top level of a file, in every copy the same and never under `if (world.isHost)`. Until then this copy plays alone.');
        }
        const list = d.list.filter(({ index, spot }) => index < things.length && (spot.length === 0 || spot.length === things[index].bytes.length + SPEED_BYTES));
        if (welcome === null) { const at = deps.now(); for (const word of list) told(things[word.index], word, at); return; }
        ({ me } = welcome);
        // What was added while this copy played alone, or for another run of the host half, is not the history.
        if (past && (past.touched || welcome.epoch !== epoch)) empty();
        ({ epoch } = welcome);
        joined = true; welcome = null;
        senders.clear();
        for (const r of things) settled(r, list.find((word) => word.index === r.index));
        return;
      }
      if (isHost) return;
      if (d.t === 'welcome') welcome = { me: d.me, epoch: d.epoch };
      else if (d.t === 'offline') alone();
      else if (d.t === 'past' && joined && past) heardPast(d);
    }

    // ----------------------------------------------------------------------------------------
    // What the other copies say
    // ----------------------------------------------------------------------------------------

    /** One body, read: { time, person, things }, or null if it is not exactly what this program declared. */
    function readBody(from, time, body) {
      const view = new View(body.buffer, body.byteOffset, body.length);
      const bytes = from === 0 || !personLayout ? 0 : personLayout.bytes;
      if (body.length < bytes) return null;
      const found = new Map();
      for (let at = bytes; at < body.length;) {
        const r = things[view.getUint8(at)];
        if (!r || found.has(r.index) || at + 1 + r.bytes.length > body.length) return null;
        found.set(r.index, { time, ...getPlace(view, at + 1), s: getState(r.layout, view, at + 1 + PLACE_BYTES), v: null, rest: false });
        at += 1 + r.bytes.length;
      }
      return { time, person: bytes > 0 ? getState(personLayout, view, 0) : null, things: found };
    }

    function near(list) {
      // What comes before the host has said whose the things are means nothing yet.
      if (!joined || !list) return;
      const at = deps.now();
      for (const { from, moment, got } of list) {
        if (from === me) continue;
        let sender = senders.get(from);
        if (!sender) senders.set(from, (sender = { moment, namedAt: at, kept: [] }));
        sender.moment = moment; sender.namedAt = at;
        for (const one of got) {
          const newest = last(sender.kept);
          if (newest && one.time <= newest.time) continue;
          const body = readBody(from, one.time, one.body);
          if (!body) continue;
          sender.kept.push(body);
          if (sender.kept.length > W.MAX_KEPT_BODIES) sender.kept.shift();
          for (const [index, place] of body.things) {
            const r = things[index];
            // Only its owner is believed, and nobody while the host has not answered what this copy claimed.
            if (r.mine || r.expect.length > 0 || r.owner !== from || one.time <= last(r.track).time) continue;
            r.track.push(place);
            if (r.track.length > MAX_TRACK) r.track.shift();
          }
        }
      }
      for (const [from, sender] of senders) if (at - sender.namedAt > FORGET_MS) senders.delete(from);
    }

    /** The state of somebody as their copy said it at the moment they are drawn at. */
    function drawPerson(id, state) {
      const sender = senders.get(id);
      if (!sender || sender.kept.length === 0) return;
      let one = sender.kept[0];
      for (const body of sender.kept) if (body.time <= sender.moment) one = body;
      if (one.person) writeState(personLayout, state, one.person);
    }

    /** Where a thing that somebody else moves is drawn now. */
    function draw(r, now) {
      const { track } = r;
      const sender = senders.get(r.owner);
      const t = sender ? sender.moment : Infinity;
      let prior = null, a = null, b = null;
      for (const one of track) { if (one.time <= t) { prior = a; a = one; } else { b = one; break; } }
      // Nothing so old is known: it stands where it was first said to be.
      if (a === null) { a = b; b = null; prior = null; if (a === null) return; }
      let { p, q } = a, v = [0, 0, 0];
      // What was at rest until then began to move one packet before it was first told to.
      const since = (one, next) => (one.rest ? max(one.time, next.time - ROUND_MS) : one.time);
      // The times are the sender's own, so two places may be as close in time as they like.
      const speed = (one, next) => { const ms = next.time - since(one, next); return one.p.map((value, n) => min(W.MAX_THING_SPEED, max(-W.MAX_THING_SPEED, ((next.p[n] - value) * 1000) / ms))); };
      if (b !== null) {
        const from = since(a, b);
        if (t > from && !isJump(a.p, b.p, b.time - from)) {
          const k = (t - from) / (b.time - from);
          v = speed(a, b);
          p = p.map((value, n) => value + (b.p[n] - value) * k);
          q = between(q, b.q, k);
        }
      } else if (!a.rest && a.time <= t) {
        v = prior !== null ? (isJump(prior.p, a.p, a.time - since(prior, a)) ? v : speed(prior, a)) : a.v || v;
        if (t !== Infinity) {
          const runs = runsOn(prior === null ? 0 : a.time - since(prior, a));
          const on = min(runs, t - a.time) / 1000;
          p = p.map((value, n) => into(value + v[n] * on, n));
          if (t - a.time > runs) v = [0, 0, 0];
        } else if (!isHost) v = [0, 0, 0];
      }
      if (r.glide) {
        const { glide } = r;
        glide.off ??= glide.p.map((value, n) => value - p[n]);
        const left = 1 - (now - glide.at) / GLIDE_MS, k = left * left;
        if (left <= 0 || apart(glide.off, [0, 0, 0]) > JUMP_METRES) r.glide = null;
        else { p = p.map((value, n) => into(value + glide.off[n] * k, n)); q = between(q, glide.q, k); }
      }
      lay(r, p, q, a.s, v);
      r.wrote = true;
    }

    /** Whether the program has written to a thing that is not its own since the last frame. */
    function touched(r) {
      const { position, quaternion, velocity, state } = r.it;
      return position.x !== r.p[0] || position.y !== r.p[1] || position.z !== r.p[2]
        || quaternion.x !== r.q[0] || quaternion.y !== r.q[1] || quaternion.z !== r.q[2] || quaternion.w !== r.q[3]
        || velocity.x !== r.v[0] || velocity.y !== r.v[1] || velocity.z !== r.v[2]
        || r.layout.keys.some((key, n) => state[key] !== r.s[n]);
    }

    function before() {
      const now = deps.now();
      for (const r of things) {
        if (r.expect.length > 0 && r.owe.length === 0 && now - r.asked > ANSWER_MS) unanswered(r, now);
        if (r.mine) continue;
        if (r.wrote && touched(r)) once(1, `${r.what} was changed by a copy that does not have it, and what it wrote is undone: move a thing only where \`mine\` is true, and take() it first`);
        draw(r, now);
      }
      for (const [id, state] of people) drawPerson(id, state);
    }

    /** A claim of mine was not answered in time: it is as the host last said. */
    function unanswered(r, now) {
      // The host may still take it for mine, and then nobody would move it: it is given once more.
      if (last(r.expect) === 0 && r.word.owner === me) { r.owe.push({ what: 1, spot: r.gave, n: made++ }); return; }
      r.expect = [];
      if (r.word.owner === me) { if (!r.mine) becomeMine(r, now); return; }
      const from = here(r, 0);
      follow(r);
      fade(r, from, now);
    }

    // ----------------------------------------------------------------------------------------
    // What this copy says
    // ----------------------------------------------------------------------------------------

    /** Sends a claim if the gate takes one more now. */
    function claim(r, what, spot, now) {
      claims = min(pace.saved, claims + (max(0, now - claimAt) * pace.aSecond) / 1000);
      claimAt = now;
      if (claims < 1) return false;
      claims -= 1;
      if (what === 1) r.gave = spot;
      if (what !== 2) r.asked = now;
      deps.send({ t: 'claim', what, index: r.index, turn: r.turn, spot });
      return true;
    }

    const fresh = new Bytes(PLACE_BYTES + W.MAX_THING_STATE_BYTES), freshView = new View(fresh.buffer);
    /** Whether a thing of mine has changed since it was last told, and takes its bytes. */
    function changed(r) {
      putPlace(r.p, r.q, freshView, 0);
      putState(r.layout, r.it.state, freshView, PLACE_BYTES);
      let same = r.sent;
      for (let n = 0; n < r.bytes.length; n++) if (r.bytes[n] !== fresh[n]) { same = false; r.bytes[n] = fresh[n]; }
      r.sent = true;
      return !same;
    }

    /** The things that go in the bodies until `turnAt`, while not all that move fit in one. */
    let turn = [], turnAt = -Infinity;

    /**
     * Which of the things that move go in the body: all if they fit in `room` bytes, and else those that were
     * told of least lately, for the time between two packets. So each goes in some of the packets, and none waits long.
     */
    function taking(moving, room, now) {
      let bytes = 0;
      for (const r of moving) bytes += 1 + r.bytes.length;
      if (bytes <= room) { for (const r of moving) r.toldAt = now; turnAt = -Infinity; return moving; }
      if (now >= turnAt) {
        turn = [];
        for (const r of [...moving].sort((a, b) => a.toldAt - b.toldAt)) if (1 + r.bytes.length <= room) { turn.push(r); room -= 1 + r.bytes.length; r.toldAt = now; }
        turnAt = now + ROUND_MS;
      }
      const still = new Set(moving);
      return turn.filter((r) => still.has(r));
    }

    function after() {
      const now = deps.now();
      for (const r of things) if (r.mine) hold(r);
      if (!joined) return null;
      const moving = [];
      let length = isHost || !personLayout ? 0 : personLayout.bytes;
      // In the order they were made: whoever has as many things as one may have has to give one before they take another.
      const owed = things.flatMap((r) => r.owe.map((one) => ({ r, one }))).sort((a, b) => a.one.n - b.one.n);
      for (const { r, one } of owed) { if (!claim(r, one.what, one.spot || spotOf(r), now)) break; r.owe.shift(); }
      for (const r of things) {
        if (!r.mine) continue;
        if (changed(r)) { r.movedAt = now; r.rested = false; }
        if (now - r.movedAt < AWAKE_MS) moving.push(r);
        else if (!r.rested && r.owe.length === 0) r.rested = claim(r, 2, spotOf(r), now);
      }
      const awake = taking(moving, (isHost ? W.MAX_HOST_BODY_BYTES : W.MAX_VISITOR_BODY_BYTES) - length, now);
      for (const r of awake) length += 1 + r.bytes.length;
      if (length === 0) return null;
      const body = new Bytes(length);
      let at = 0;
      if (!isHost && personLayout) { putState(personLayout, mine, new View(body.buffer), 0); at = personLayout.bytes; }
      for (const r of awake) { body[at] = r.index; body.set(r.bytes, at + 1); at += 1 + r.bytes.length; }
      return body;
    }

    // ----------------------------------------------------------------------------------------
    // The history
    // ----------------------------------------------------------------------------------------

    function history(does) {
      open('history()');
      if (past) throw new Error('history() is called once in a program');
      if (!plain(does) || typeof does.add !== 'function' || typeof does.clear !== 'function') throw new TypeError('history() takes { add, clear }, two functions');
      past = {
        does,
        /** How many entries there are and how many bytes they take, and how often the history was emptied, as the host counts it. */
        count: 0, bytes: 0, round: 0,
        /** The entries that the program has not been handed yet, from `next` on, and how many it has been. */
        queue: [], next: 0, drawn: 0, working: false, waits: false,
        /** A visitor's copy: the program wrote to it while it played alone. */
        touched: false,
        /** The host half: what has not gone up yet, and before when nothing goes. */
        clear: false, list: [], sendAt: -Infinity,
      };
      const only = (what) => { if (joined && !isHost) throw new Error(`history.${what}() is the host half's to call: send it an event with app.send`); past.touched = true; };
      return freeze({
        add(entry) {
          only('add');
          const json = stringify(entry);
          if (typeof json !== 'string') throw new TypeError('history.add(): this entry cannot be written as JSON');
          const bytes = bytesOf(json);
          if (bytes > W.MAX_ENTRY_BYTES) throw new RangeError(`history.add(): an entry is ${bytes} bytes as JSON, and at most ${W.MAX_ENTRY_BYTES}`);
          if (past.bytes + bytes + 1 > W.MAX_HISTORY_BYTES) return false;
          if (isHost) past.list.push({ json, bytes });
          append(json, bytes, false);
          work();
          return true;
        },
        clear() {
          only('clear');
          if (isHost) { past.clear = true; past.list = []; }
          empty();
        },
      });
    }

    function append(json, bytes, late) {
      past.count += 1;
      past.bytes += bytes + 1;
      past.queue.push({ json, late });
    }

    /** Calls one of the program's two functions. What it throws is reported and stops nothing. */
    function call(fn, a, b) {
      try {
        const result = fn(a, b);
        if (result && typeof result.then === 'function') result.then(undefined, deps.fail);
      } catch (error) { deps.fail(error); }
    }

    /** The history is empty again. The program hears it if it was handed anything. */
    function empty() {
      const { drawn } = past;
      past.count = 0; past.bytes = 0; past.queue = []; past.next = 0; past.drawn = 0; past.round = -1; past.touched = false;
      if (drawn > 0) call(past.does.clear);
    }

    /** Hands the program what it has not had, for SLICE_MS, and comes back for the rest once whatever else waits was let through. */
    function work() {
      if (past.working || past.waits) return;
      past.working = true;
      const until = deps.now() + SLICE_MS;
      while (past.next < past.queue.length) {
        const { json, late } = past.queue[past.next];
        past.next += 1; past.drawn += 1;
        let entry;
        let whole = true;
        // At a visitor the text is what the host sent: no honest one sends what is no JSON.
        try { entry = parse(json); } catch (_) { whole = false; once(1, 'an entry of the history is no JSON and was passed over'); }
        if (whole) call(past.does.add, entry, late);
        if (deps.now() >= until && past.next < past.queue.length) {
          past.waits = true;
          deps.later(() => { past.waits = false; work(); deps.changed(); }, 0);
          break;
        }
      }
      if (past.next >= past.queue.length) { past.queue = []; past.next = 0; }
      past.working = false;
    }

    /** A visitor's copy: entries from the host. */
    function heardPast(d) {
      if (d.round !== past.round) { if (past.round !== -1) empty(); past.round = d.round; }
      // Some are missing in between. The way they come by loses nothing, so no honest host does this.
      if (d.from > past.count) return once(2, 'entries of the history came out of order and were dropped');
      for (let n = past.count - d.from; n < d.list.length; n++) append(d.list[n], bytesOf(d.list[n]), d.late);
      work();
    }

    /** The host half: sends what was added, at most one message at a time and no faster than its pace. */
    function settle() {
      if (!isHost || !past || (!past.clear && past.list.length === 0)) return;
      const now = deps.now();
      if (now < past.sendAt) return;
      let bytes = 0, count = 0;
      while (count < past.list.length && bytes + past.list[count].bytes + 1 <= W.MAX_PAST_BYTES) { bytes += past.list[count].bytes + 1; count += 1; }
      deps.send({ t: 'past', clear: past.clear, list: past.list.splice(0, count).map(({ json }) => json) });
      past.clear = false;
      past.sendAt = now + W.PAST_GAP_MS;
    }

    // ----------------------------------------------------------------------------------------

    const runtime = {
      get self() { return mine; },
      close() {
        if (closed) return;
        closed = true;
        for (const r of things) { r.declaredAt = { p: r.p, q: r.q, s: r.layout.start }; }
        if (personLayout || things.length > 0 || past) shape = hash();
      },
      start() {
        if (shape === 0) return;
        // At the host half everything lies as declared, which every copy knows.
        if (isHost) for (const r of things) { hold(r); changed(r); r.rested = true; }
        deps.send({ t: 'declare', shape, person: personLayout ? personLayout.bytes : 0, things: things.map((r) => r.layout.bytes) });
      },
      down, near, before, after, settle,
      enter() {
        inside = true;
        // The host never saw that this visitor was gone, and still says that the thing is theirs: it is handed back.
        for (const r of things) if (joined && !r.mine && r.word.owner === me && r.expect.length === 0) { r.owe.push({ what: 1, spot: r.left, n: made++ }); r.expect.push(0); }
      },
      leave() {
        inside = false;
        if (!joined) return;
        // What they had is the host half's, who hears of it from the visitor's pose.
        for (const r of things) {
          if (!r.mine && r.owe.length > 0) once(1, `${r.what} was given back as its visitor left, which is too late: the host half has it as it was last seen, and must put right itself what is to be`);
          if (!r.mine) continue;
          r.left = spotOf(r);
          r.track = [here(r, -Infinity)];
          r.owe = []; r.expect = []; r.mine = false; r.owner = 0; r.glide = null; r.wrote = false;
          // Taken, and not yet said to be mine: it is whose the host last said, who may not have a new word for that.
          if (r.word.owner !== me) follow(r);
        }
      },
      stateOf(id) {
        if (!personLayout) return mine;
        let state = people.get(id);
        // Whoever is seen for the first time may have said something before.
        if (!state) { people.set(id, (state = valuesOf(personLayout))); drawPerson(id, state); }
        return state;
      },
      forget(id) { people.delete(id); },
    };
    return { mv: { thing, person, history }, runtime };
  };
})();
