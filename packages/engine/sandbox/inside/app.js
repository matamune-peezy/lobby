// The part of the 'mv' module through which a program speaks with the other end of its block, knows
// who is inside its box, and offers the visitor something to do. ./mv.js merges it into `mv`.
//
// A block's program runs as several copies of one text: one at the block's HOST, and one at every
// VISITOR, on the visitor's own machine. They share nothing but what goes through here. This file is
// the same at both ends: the worker of a visitor's sandbox evaluates it (./boot.js), and so does the
// process the host's half runs in. Which end a copy is comes with its start (`role`).
//
// WHAT A PROGRAM IS GIVEN (import { world, app, action } from 'mv')
//
//   world.isHost     true in the host's copy, false in a visitor's. It never changes.
//   world.me         the number this visitor goes by. 0 in the host's copy, and in a visitor's until
//                    its host has welcomed it and again when the host is gone.
//   world.players()  everyone inside the box that this copy knows of, as a new list of
//                      { id, position: [x, y, z], head: { position, rotation: [x, y, z, w] },
//                        hands: [left, right], each { position, rotation } or null, state }
//                    in the block's frame. `state` is what their copy says of them with `person`
//                    (./things.js). In a visitor's copy the local visitor is the first, with
//                    `world.me` as id, and the others are the very objects of `frame.others`. The
//                    objects are written over at every frame: copy what you keep. A visitor's copy
//                    knows of nobody while its own visitor is outside the box.
//
//   app.state        The block's shared state: plain JSON data (null, true and false, finite numbers,
//                    strings, arrays, plain objects), at most 12 KiB as JSON, under top-level keys of
//                    at most 64 characters.
//                    In the host's copy it is a plain object. Write to it, or assign a new object to
//                    `app.state`. After `init`, after each `frame` and after each batch of events
//                    the runtime compares every top-level key, as JSON text, with what it last sent,
//                    and sends the keys that changed and the keys that are gone. It sends at most 8
//                    such patches a second and 6 KiB a second; what changes faster is sent as it
//                    stands when its turn comes, so a visitor may never see a value in between. A
//                    state that is too large, has a key that is too long, or cannot be written as
//                    JSON is not sent at all: the visitors keep what they have and the log says why.
//                    In a visitor's copy it is a frozen copy of what the host last sent, `{}` until
//                    the host has welcomed this copy. Writing to it throws. Every change gives
//                    `app.state` a NEW frozen object, so read it again when the `state` event comes.
//                    A change that would make it larger than a state may be is dropped whole, and the
//                    copy keeps what it has: no honest host sends one.
//                    The state belongs to one run of the host's program: a host that starts again
//                    starts from `{}`, and welcomes every visitor with that.
//
//   app.send(name, data)
//                    In a visitor's copy: to the host's copy. In the host's copy: to the copy of
//                    every visitor it has welcomed. `data` is anything JSON can write, at most 4096
//                    bytes as JSON, or nothing. Gives true if the message was sent or is held to be
//                    sent, false if it was not: more than 20 sends or 8 KiB in about a second. A
//                    name that is none, a name of a lifecycle event, data that JSON cannot write and
//                    data that is too large throw.
//                    A visitor's copy that its host has not welcomed yet holds up to 32 messages and
//                    16 KiB, and sends them in order once it is welcomed; one more gives false. What
//                    is held when the host goes away, or turns out to be another run, is dropped.
//                    Nothing says whether a message arrived. Whoever needs an answer asks again.
//   app.sendTo(id, name, data)
//                    The host's copy only: to the copy of the one visitor who goes by `id`. In a
//                    visitor's copy it throws.
//   app.on(name, fn), app.off(name, fn)
//                    Calls `fn(data, from)` for every event of that name. `from` is the number of
//                    the visitor whose copy sent it, in the host's copy, and 0 in a visitor's (it
//                    came from the host). `from` is the one thing about a message that is true
//                    whatever its sender wrote: `data` is whatever the other copy, or someone who
//                    changed it, chose to send.
//                    Three names are raised by the runtime itself and can never be sent:
//                      'enter'  fn(id): someone is inside the box who was not at the frame before
//                      'leave'  fn(id): someone who was is not any more
//                      'state'  fn(keys): in a visitor's copy, the top-level keys of app.state that
//                               changed; also once for every welcome, with whatever differs (perhaps
//                               nothing). State only ever arrives this way: `init` never waits for it.
//                    'enter' and 'leave' are about the others. The local visitor's own coming and
//                    going are the program's exported `enter` and `leave`. When the local visitor
//                    steps out, everyone else leaves as far as this copy can tell.
//                    A name is a letter and then up to 31 letters, digits and _ . : -
//
//   store            What the block's host keeps of the program for good, on the host's own machine:
//                    across runs of the host half, restarts of the host and new versions of the
//                    program. The host's copy only: in a visitor's copy every part of it throws.
//                    Keys are text of 1 to 128 characters, values plain JSON data of at most 64 KiB
//                    as JSON, and the whole store at most 16 MiB, each key counting its bytes, its
//                    value's and 64 more.
//     store.get(key)       a new copy of the value, or undefined for a key that holds none
//     store.has(key)       whether the key holds a value
//     store.set(key, value) keeps the value; the value a key holds already writes nothing. A key
//                          that is none, a value that JSON cannot write
//                          (undefined among them: take a key away with delete), one that is too
//                          large and one that would make the store too large throw, and nothing
//                          is kept of it.
//     store.delete(key)    takes the key away; gives whether it held a value
//     store.keys(prefix)   the keys that start with `prefix` (every key without one), in the order
//                          of their characters, as a new list
//     store.bytes          what the store counts now, of the 16 MiB
//                    Reads and writes are at once and in this copy: the changes go to the host's
//                    disk after it, at most 4 times and 64 KiB a second, the latest value of a key
//                    winning over the ones before it. What had not gone yet when the host half
//                    stops is lost. Nothing of the store reaches a visitor; the block's owner can
//                    read all of it, so it is no place for anyone's secrets.
//
//   fetch(url, { method, headers, body })
//                    A request to the web, which the block's host makes for its copy: to any site, over
//                    HTTPS, and only to an address on the public internet. The host's copy only: in a
//                    visitor's copy it gives a promise that fails. Gives a promise of
//                      { ok, status, url, headers: { get(name), has(name), entries() }, text(), json(),
//                        arrayBuffer() },
//                    or one that fails with an Error that says why there is no answer: the request was
//                    refused, the site could not be reached, the answer was more than 1 MiB or took
//                    more than 60 seconds. `method` is GET (if none is given), HEAD, POST, PUT, PATCH or
//                    DELETE; `headers` an object or a list of [name, value]; `body` text (sent as
//                    UTF-8), an ArrayBuffer or a typed array, at most 64 KiB. At most 8 requests wait at
//                    once and 120 are asked in a minute; more fail at once. `{{NAME}}` in a header, the
//                    URL or the body is a secret the host keeps for one site, which the host puts in
//                    for that site alone, and takes out of the answer again.
//
//   action({ label, at, distance, onTrigger })
//                    Offers the visitor something to do at a place: while they are inside the box
//                    and within `distance` metres of `at` (0.5 to 8, 2 if none is given), the page
//                    may show `label` as a prompt, and calls `onTrigger()` in this copy when the
//                    visitor uses it. It runs at that visitor alone: the host and the others learn
//                    of it only if the program sends. `at` is an Object3D, whose place in the world
//                    is read again at every sync and sent again once it has moved more than a
//                    centimetre, or [x, y, z] in the block's frame. A label is up to 40 characters of
//                    one line. At most 32 actions are shown at a time; one declared beyond that
//                    waits until another is removed. Gives { set({ label, at, distance }), remove() }.
//                    The runtime calls `onTrigger` only when the page says that the visitor used the
//                    action: nothing a program does makes the page believe so. In the host's copy
//                    `action` does nothing.
//
// WHAT THIS FILE HOLDS, AND WHAT IT DOES NOT
//
// Nothing here is a check anyone relies on: a program shares this realm and can replace whatever it
// reaches. The gate (../checks.ts) checks every message again and ends a sandbox that leaves the wire.
// What this file takes care of is that an honest program never does: names, sizes, rates and numbers
// are brought to what ../wire.ts says before anything is sent, and a mistake is a thrown error or a
// line in the log and never a message of the wrong shape. The built-ins it needs most are put aside
// when the script is evaluated, before any program runs.
//
// THE TWO SIDES
//
//   __mv_app({ role, wire, size, limits, things, saved, send, log, fail, now, later }) -> { mv, runtime }
//
// `wire` is APP_TABLES of ../wire.ts. `things` is the `runtime` that ./things.js gave. `saved` is what
// the host keeps of the store, as the `start` brought it: each key with its value's JSON (none for a
// visitor's copy). `send(message)`
// posts one message of the wire's `Up`, `log(level, text)` writes the log, `fail(error)` reports what a
// handler threw, `now()` is a clock in milliseconds and `later(fn, ms)` a timer. `mv` is what ./mv.js
// merges: { world: { isHost, me, players }, app, action, store, fetch, wallet, evm, hyperliquid, payments }. `runtime` is for whoever runs the program:
//
//   runtime.down(d)      a message of the wire's `Down`: welcome, patch, event, offline, act, fetched, walletResult
//   runtime.people(f, from, count, local)
//                        reads `count` records of the wire's PLAYER from the floats `f`, starting at
//                        `from`; raises 'leave' and 'enter' for the difference to the last call;
//                        gives the list that is `frame.others`, always the same array. `local` is
//                        the frame's `me` in a visitor's copy, null in the host's.
//   runtime.gone()       the local visitor stepped out: nobody is known any more
//   runtime.settle()     after init, after each frame, after each batch of events: the host's copy
//                        sends what changed of the state and of the store, if the pace allows
//   runtime.items()      the `act` items and drops to put into the next make
(() => {
  'use strict';
  // Put aside before any program runs.
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const freeze = Object.freeze;
  const keysOf = Object.keys;
  const define = Object.defineProperty;
  const isArray = Array.isArray;
  const isInteger = Number.isInteger;
  const isFinite = Number.isFinite;
  const PromiseOf = Promise;
  // Not the language's own: every realm a program runs in has them, and a context of a test may not.
  const URLOf = typeof URL === 'function' ? URL : null;
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
  const encode = (text) => encoder.encode(text);
  const decode = (bytes) => decoder.decode(bytes);

  /** The start of anything as text. A stranger's value may throw when it is read. */
  const text = (value) => { try { return `${value}`.slice(0, 200); } catch (_) { return 'a value that cannot be read'; } };

  /** The bytes of a text as UTF-8. Half of a surrogate pair counts as the three bytes of the mark that would stand for it. */
  function bytesOf(string) {
    let bytes = 0;
    for (let at = 0; at < string.length; at++) {
      const unit = string.charCodeAt(at);
      if (unit < 0x80) bytes += 1;
      else if (unit < 0x800) bytes += 2;
      else if (unit >= 0xd800 && unit < 0xdc00 && at + 1 < string.length && string.charCodeAt(at + 1) >= 0xdc00 && string.charCodeAt(at + 1) <= 0xdfff) { bytes += 4; at++; }
      else bytes += 3;
    }
    return bytes;
  }

  /** Whether a text holds no half of a surrogate pair. */
  function whole(string) {
    for (let at = 0; at < string.length; at++) {
      const unit = string.charCodeAt(at);
      if (unit < 0xd800 || unit > 0xdfff) continue;
      if (unit >= 0xdc00 || at + 1 >= string.length) return false;
      const next = string.charCodeAt(at + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      at++;
    }
    return true;
  }

  const plain = (value) => value !== null && typeof value === 'object' && !isArray(value);

  /** Freezes what JSON.parse made, all the way down. */
  function deepFreeze(value) {
    if (value === null || typeof value !== 'object') return value;
    if (isArray(value)) for (let at = 0; at < value.length; at++) deepFreeze(value[at]);
    else for (const key of keysOf(value)) deepFreeze(value[key]);
    return freeze(value);
  }

  /** Sets a key as a property of the object itself, whatever the key is called. */
  const put = (object, key, value) => define(object, key, { value, enumerable: true, writable: true, configurable: true });

  globalThis.__mv_app = function (deps) {
    const W = deps.wire;
    const isHost = deps.role === 'host';
    const NAME = new RegExp(W.EVENT_NAME);
    const STEERS = new RegExp(W.LABEL_STEERS, 'gu');
    const isName = (name) => typeof name === 'string' && name.length <= 32 && NAME.test(name);
    const isLifecycle = (name) => W.LIFECYCLE_NAMES.indexOf(name) >= 0;
    const NAME_RULE = 'a letter, then up to 31 letters, digits and _ . : -';

    /** Lines of the log that are said once however often their cause comes. */
    const said = new Set();
    const once = (line) => { if (said.has(line) || said.size > 200) return; said.add(line); deps.log(1, line); };

    // ----------------------------------------------------------------------------------------
    // Events
    // ----------------------------------------------------------------------------------------

    /** The functions that listen, by name, in the order they were added. */
    const handlers = new Map();

    function on(name, fn) {
      if (!isName(name)) throw new TypeError(`app.on: '${text(name)}' is no name of an event (${NAME_RULE})`);
      if (typeof fn !== 'function') throw new TypeError('app.on takes a name and a function');
      let list = handlers.get(name);
      if (!list) handlers.set(name, (list = []));
      if (list.indexOf(fn) < 0) list.push(fn);
    }

    function off(name, fn) {
      const list = handlers.get(name);
      const at = list ? list.indexOf(fn) : -1;
      if (at >= 0) list.splice(at, 1);
    }

    /** Calls one function of the program's. What it throws, now or as a promise, is reported and stops nothing. */
    function call(fn, a, b) {
      try {
        const result = fn(a, b);
        if (result && typeof result.then === 'function') result.then(undefined, deps.fail);
      } catch (error) { deps.fail(error); }
    }

    /** Raises an event. A handler may add and remove handlers, its own among them: one removed is not called any more, one added is called from the next event on. */
    function emit(name, a, b) {
      const list = handlers.get(name);
      if (!list || list.length === 0) return;
      for (const fn of list.slice()) if (list.indexOf(fn) >= 0) call(fn, a, b);
    }

    // ----------------------------------------------------------------------------------------
    // Sending
    // ----------------------------------------------------------------------------------------

    /** A visitor's copy: its host has welcomed it. The host's copy is always joined. */
    let joined = isHost;
    let me = 0;
    let epoch = 0;
    /** When the last sends went up and the bytes of each, as a ring: the oldest is at `sentNext`. */
    const sentAt = [];
    const sentBytes = [];
    for (let n = 0; n < W.MAX_SENDS_A_SECOND; n++) { sentAt[n] = -Infinity; sentBytes[n] = 0; }
    let sentNext = 0;
    /** The sends that wait: those of a copy that is not welcomed, and after the welcome those that the rates have not let through yet. */
    let held = [];
    let heldBytes = 0;
    let draining = false;

    /** Whether one more send of this many bytes fits into the rates now. */
    function room(bytes, at) {
      if (at - sentAt[sentNext] < W.SEND_WINDOW_MS) return false;
      let sum = bytes;
      for (let n = 0; n < sentAt.length; n++) if (at - sentAt[n] < W.SEND_WINDOW_MS) sum += sentBytes[n];
      return sum <= W.MAX_SEND_BYTES_A_SECOND;
    }

    function post(message, bytes, at) {
      sentAt[sentNext] = at;
      sentBytes[sentNext] = bytes;
      sentNext = (sentNext + 1) % sentAt.length;
      // Which run of the host half this is for. What waited is for the run it is let out in: what waited for another was forgotten.
      message.epoch = isHost ? 0 : epoch;
      deps.send(message);
    }

    /** Sends what is held, in order, as far as the rates allow, and comes back for the rest. */
    function drain() {
      draining = false;
      if (!joined) return;
      const at = deps.now();
      while (held.length > 0 && room(held[0].bytes, at)) {
        const next = held.shift();
        heldBytes -= next.bytes;
        post(next.message, next.bytes, at);
      }
      if (held.length > 0) { draining = true; deps.later(drain, 100); }
    }

    function forgetHeld() {
      held = [];
      heldBytes = 0;
    }

    function out(to, name, data, what) {
      if (!isName(name)) throw new TypeError(`${what}: '${text(name)}' is no name of an event (${NAME_RULE})`);
      if (isLifecycle(name)) throw new TypeError(`${what}: '${name}' is raised by the runtime and cannot be sent`);
      // JSON.stringify throws for what JSON cannot write (a circle, a BigInt), and the caller hears it.
      const made = data === undefined ? '' : stringify(data);
      // A function or a symbol has no JSON at all: the event goes without data.
      const json = typeof made === 'string' ? made : '';
      const bytes = bytesOf(json);
      if (bytes > W.MAX_SEND_BYTES) throw new RangeError(`${what}: the data is ${bytes} bytes as JSON, and one message carries ${W.MAX_SEND_BYTES}`);
      const message = { t: 'send', name, json, to, epoch: 0 };
      if (!joined || held.length > 0) {
        // Not welcomed yet, or behind messages that still wait: it is held, so that the order stays.
        if (held.length >= W.MAX_HELD_SENDS || heldBytes + bytes > W.MAX_HELD_SEND_BYTES) {
          once(`limit: ${what} gave false: ${W.MAX_HELD_SENDS} messages or ${W.MAX_HELD_SEND_BYTES} bytes wait already${joined ? '' : ' for the host to welcome this copy'}`);
          return false;
        }
        held.push({ message, bytes });
        heldBytes += bytes;
        return true;
      }
      const at = deps.now();
      if (!room(bytes, at)) return false;
      post(message, bytes, at);
      return true;
    }

    const send = (name, data) => out(0, name, data, 'app.send');

    function sendTo(id, name, data) {
      if (!isHost) throw new Error('app.sendTo is the host\'s: a visitor\'s copy speaks to its host, with app.send');
      if (!isInteger(id) || id < 1 || id > W.MAX_NUMBER) throw new RangeError(`app.sendTo: '${text(id)}' is no number a visitor goes by`);
      return out(id, name, data, 'app.sendTo');
    }

    // ----------------------------------------------------------------------------------------
    // The shared state
    // ----------------------------------------------------------------------------------------

    /** The host's copy: the program's own object. */
    let state = {};
    /** The host's copy: the JSON text of every key as it was last sent. A visitor's: of every key of `view`. */
    let texts = new Map();
    /** A visitor's copy: the frozen object `app.state` gives. */
    let view = freeze({});
    /** The host's copy: no patch goes before this moment, and whether a timer waits for it. */
    let shareAt = -Infinity;
    let shareWaits = false;
    /** Why the state is not sent, while it is not. */
    let trouble = '';

    /** The JSON text of every top-level key of the host's state, or the sentence that says why the state cannot be sent. */
    function written() {
      const found = new Map();
      let total = 2;
      for (const key of keysOf(state)) {
        const value = stringify(state[key]);
        // What JSON leaves out of an object is no part of the state.
        if (typeof value !== 'string') continue;
        if (key.length > W.MAX_KEY_CHARS || !whole(key)) return `app.state has a key that is longer than ${W.MAX_KEY_CHARS} characters or is no whole text`;
        total += bytesOf(stringify(key)) + 1 + bytesOf(value) + (found.size > 0 ? 1 : 0);
        found.set(key, value);
      }
      if (total > W.MAX_STATE_BYTES) return `app.state is ${total} bytes as JSON, over the ${W.MAX_STATE_BYTES} it may have`;
      return found;
    }

    function shareLater(ms) {
      if (shareWaits) return;
      shareWaits = true;
      deps.later(() => { shareWaits = false; settle(); }, Math.max(1, Math.ceil(ms)));
    }

    /** The host's copy: sends the keys that changed and the keys that are gone, and the store's changes, if the pace allows it now. */
    function settle() {
      if (!isHost) return;
      keep();
      const at = deps.now();
      // Not yet: whatever the state is when its turn comes is what goes, so the latest wins.
      if (at < shareAt) return shareLater(shareAt - at);
      let found;
      try { found = written(); } catch (error) { found = `app.state cannot be written as JSON: ${text(error)}`; }
      if (typeof found === 'string') {
        if (found !== trouble) { trouble = found; deps.log(1, `${found}. Nothing of it is sent, and the visitors keep the last state.`); }
        return;
      }
      trouble = '';
      const parts = [];
      const changed = [];
      const del = [];
      let more = false;
      for (const [key, value] of found) {
        if (texts.get(key) === value) continue;
        parts.push(`${stringify(key)}:${value}`);
        changed.push(key);
      }
      for (const key of texts.keys()) {
        if (found.has(key)) continue;
        if (del.length < W.MAX_SHARE_NAMES) del.push(key); else more = true;
      }
      if (parts.length === 0 && del.length === 0) return;
      const set = `{${parts.join(',')}}`;
      let bytes = bytesOf(set);
      for (const key of del) bytes += bytesOf(key);
      deps.send({ t: 'share', set, del });
      for (const key of changed) texts.set(key, found.get(key));
      for (const key of del) texts.delete(key);
      shareAt = at + Math.max(W.SHARE_GAP_MS, (bytes / W.SHARE_BYTES_A_SECOND) * 1000);
      if (more) shareLater(shareAt - at);
    }

    // ----------------------------------------------------------------------------------------
    // The store
    // ----------------------------------------------------------------------------------------

    /** The host's copy: the JSON of every key as the program last wrote it, and what all of it counts. */
    const kept = new Map();
    let keptBytes = 0;
    /** What every key counts as the gate last heard of it, from the start's `saved` and the stores sent since. */
    const sentSizes = new Map();
    /** The changes not sent yet, the latest of each key: its JSON, or null for a key taken away. */
    const pending = new Map();
    /** The keys in order, made again when one comes or goes. */
    let sorted = null;
    /** No store goes before this moment, and whether a timer waits for it. */
    let storeAt = -Infinity;
    let storeWaits = false;
    const entryBytes = (key, json) => bytesOf(key) + (json === null ? 0 : bytesOf(json)) + W.STORE_ENTRY_BYTES;
    if (isHost && isArray(deps.saved)) {
      for (const [key, json] of deps.saved) {
        const bytes = entryBytes(key, json);
        keptBytes += bytes - (sentSizes.get(key) || 0);
        kept.set(key, json);
        sentSizes.set(key, bytes);
      }
    }

    function hostOnly(what) {
      if (!isHost) throw new Error(`store.${what} is the host's: a visitor's copy keeps nothing`);
    }
    function keyOf(key, what) {
      hostOnly(what);
      if (typeof key !== 'string' || key.length === 0 || key.length > W.MAX_STORE_KEY_CHARS || !whole(key)) {
        throw new TypeError(`store.${what}: '${text(key)}' is no key: text of 1 to ${W.MAX_STORE_KEY_CHARS} characters`);
      }
      return key;
    }
    function changed(key, json) {
      const was = kept.get(key);
      if ((was === undefined) !== (json === null)) sorted = null;
      keptBytes += (json === null ? 0 : entryBytes(key, json)) - (was === undefined ? 0 : entryBytes(key, was));
      if (json === null) kept.delete(key); else kept.set(key, json);
      // The latest of a key goes last; a key the gate never heard of needs no word that it is gone.
      pending.delete(key);
      if (json !== null || sentSizes.has(key)) pending.set(key, json);
    }

    const store = freeze({
      get(key) {
        const json = kept.get(keyOf(key, 'get'));
        return json === undefined ? undefined : parse(json);
      },
      has(key) { return kept.has(keyOf(key, 'has')); },
      set(key, value) {
        keyOf(key, 'set');
        let json;
        try { json = stringify(value); } catch (error) { throw new TypeError(`store.set: the value of '${key}' cannot be written as JSON: ${text(error)}`); }
        if (typeof json !== 'string') throw new TypeError(`store.set: the value of '${key}' cannot be written as JSON (take a key away with store.delete)`);
        const bytes = bytesOf(json);
        if (bytes > W.MAX_STORE_VALUE_BYTES) throw new RangeError(`store.set: the value of '${key}' is ${bytes} bytes as JSON, over the ${W.MAX_STORE_VALUE_BYTES} a value may have`);
        const was = kept.get(key);
        // The same value again changes nothing, and nothing goes to the disk.
        if (was === json) return;
        const total = keptBytes + entryBytes(key, json) - (was === undefined ? 0 : entryBytes(key, was));
        if (total > W.MAX_STORE_BYTES && total > keptBytes) throw new RangeError(`store.set: the store would count ${total} bytes, over the ${W.MAX_STORE_BYTES} it may have`);
        changed(key, json);
      },
      delete(key) {
        if (!kept.has(keyOf(key, 'delete'))) return false;
        changed(key, null);
        return true;
      },
      keys(prefix) {
        hostOnly('keys');
        if (prefix !== undefined && typeof prefix !== 'string') throw new TypeError('store.keys: a prefix is text');
        if (sorted === null) sorted = [...kept.keys()].sort();
        if (!prefix) return sorted.slice();
        const found = [];
        for (const key of sorted) if (key.startsWith(prefix)) found.push(key);
        return found;
      },
      get bytes() { hostOnly('bytes'); return keptBytes; },
    });

    function storeLater(ms) {
      if (storeWaits) return;
      storeWaits = true;
      deps.later(() => { storeWaits = false; keep(); }, Math.max(1, Math.ceil(ms)));
    }

    /**
     * The host's copy: sends the changes of the store that wait, as many as one message may count, if
     * the pace allows it now. The ones that make the store smaller go first, so that the gate, which
     * holds every message to the most a store may count, never finds one over it that this copy took.
     */
    function keep() {
      if (pending.size === 0) return;
      const at = deps.now();
      if (at < storeAt) return storeLater(storeAt - at);
      const changes = [];
      for (const [key, json] of pending) changes.push([key, json, (json === null ? 0 : entryBytes(key, json)) - (sentSizes.get(key) || 0)]);
      changes.sort((a, b) => a[2] - b[2]);
      const list = [];
      let bytes = 0;
      for (const [key, json] of changes) {
        const size = entryBytes(key, json);
        if (list.length > 0 && bytes + size > W.MAX_STORE_MESSAGE_BYTES) break;
        bytes += size;
        list.push([key, json]);
      }
      deps.send({ t: 'store', list });
      for (const [key, json] of list) {
        pending.delete(key);
        if (json === null) sentSizes.delete(key); else sentSizes.set(key, entryBytes(key, json));
      }
      storeAt = at + Math.max(W.STORE_GAP_MS, (bytes / W.STORE_BYTES_A_SECOND) * 1000);
      if (pending.size > 0) storeLater(storeAt - at);
    }

    // ----------------------------------------------------------------------------------------
    // Requests to the web
    // ----------------------------------------------------------------------------------------

    const FORBIDDEN = new Set(W.FORBIDDEN_HEADERS);
    const HEADER = new RegExp(W.HEADER_NAME);
    /** The requests that wait for an answer, by id, and when the last ones were asked. */
    const asked = new Map();
    const askedAt = [];
    let lastAsk = 0;

    /** The headers of a request as the wire takes them: [name in lower case, value] for each. */
    function headersOf(given) {
      const pairs = [];
      if (given === undefined || given === null) return pairs;
      const list = isArray(given) ? given : typeof given === 'object' ? keysOf(given).map((name) => [name, given[name]]) : null;
      if (list === null) throw new TypeError('fetch: headers are an object of names, or a list of [name, value]');
      let total = 0;
      for (const pair of list) {
        if (!isArray(pair) || pair.length !== 2) throw new TypeError('fetch: a header is [name, value]');
        const name = `${pair[0]}`.toLowerCase();
        const value = `${pair[1]}`;
        if (!HEADER.test(name)) throw new TypeError(`fetch: '${text(pair[0])}' is no name of a header`);
        if (FORBIDDEN.has(name) || W.FORBIDDEN_HEADER_STARTS.some((start) => name.startsWith(start))) throw new TypeError(`fetch: the header '${name}' is the host's to set`);
        if (!whole(value) || /[\r\n\0]/.test(value)) throw new TypeError(`fetch: the value of the header '${name}' holds a line break, NUL or half of a surrogate pair`);
        total += name.length + bytesOf(value);
        if (total > W.MAX_FETCH_HEADER_BYTES) throw new RangeError(`fetch: the headers are more than ${W.MAX_FETCH_HEADER_BYTES} bytes together`);
        pairs.push([name, value]);
      }
      if (pairs.length > W.MAX_FETCH_HEADERS) throw new RangeError(`fetch: more than ${W.MAX_FETCH_HEADERS} headers`);
      return pairs;
    }

    /** The bytes of a body, copied: text as UTF-8, or the bytes of a buffer or a view of one. */
    function bodyOf(body) {
      if (body === undefined || body === null) return null;
      if (typeof body === 'string') return encode(body);
      if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
      if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
      throw new TypeError('fetch: a body is text, an ArrayBuffer or a typed array (write an object with JSON.stringify)');
    }

    /** Asks the host for one request. Every mistake is a promise that fails, as with the browser's fetch. */
    function ask(url, options) {
      try {
        if (!isHost) throw new Error('fetch is the host\'s: a visitor\'s copy asks its host half with an event');
        const given = options === undefined || options === null ? {} : options;
        if (typeof given !== 'object') throw new TypeError('fetch: the options are an object');
        const href = `${url}`;
        if (href.length > W.MAX_URL_CHARS) throw new RangeError(`fetch: the URL is longer than ${W.MAX_URL_CHARS} characters`);
        let parsed;
        try { parsed = new URLOf(href); } catch (_) { throw new TypeError(`fetch: '${text(href)}' is no URL`); }
        if (parsed.protocol !== 'https:') throw new TypeError('fetch: a URL is https:');
        if (parsed.username !== '' || parsed.password !== '') throw new TypeError('fetch: a URL names no user and no password');
        const method = given.method === undefined ? 'GET' : `${given.method}`.toUpperCase();
        if (W.FETCH_METHODS.indexOf(method) < 0) throw new TypeError(`fetch: the method is one of ${W.FETCH_METHODS.join(', ')}`);
        const headers = headersOf(given.headers);
        const body = bodyOf(given.body);
        if (body !== null && (method === 'GET' || method === 'HEAD')) throw new TypeError(`fetch: a ${method} has no body`);
        if (body !== null && body.length > W.MAX_FETCH_BODY_BYTES) throw new RangeError(`fetch: the body is more than ${W.MAX_FETCH_BODY_BYTES} bytes`);
        if (typeof given.body === 'string' && !headers.some(([name]) => name === 'content-type')) headers.push(['content-type', 'text/plain;charset=UTF-8']);
        if (asked.size >= W.MAX_FETCHES_WAITING) throw new RangeError(`fetch: ${W.MAX_FETCHES_WAITING} requests wait for their answers already`);
        const at = deps.now();
        while (askedAt.length > 0 && at - askedAt[0] >= 60_000) askedAt.shift();
        // The gate's minute runs on another clock: one more than its count fails here a little early, never there.
        if (askedAt.length >= W.MAX_FETCHES_A_MINUTE) throw new RangeError(`fetch: more than ${W.MAX_FETCHES_A_MINUTE} requests in a minute`);
        askedAt.push(at);
        do lastAsk = lastAsk >= 0xffffffff ? 1 : lastAsk + 1; while (asked.has(lastAsk));
        const id = lastAsk;
        return new PromiseOf((ok, no) => {
          asked.set(id, { ok, no });
          deps.send({ t: 'fetch', id, url: href, method, headers, body });
        });
      } catch (error) {
        return PromiseOf.reject(error);
      }
    }

    /** What the program is handed of an answer: a small part of the browser's Response. */
    function response(d) {
      const headers = new Map();
      for (const [name, value] of d.headers) headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value);
      const bytes = d.body;
      return freeze({
        ok: d.status >= 200 && d.status <= 299,
        status: d.status,
        url: d.url,
        headers: freeze({
          get: (name) => { const value = headers.get(`${name}`.toLowerCase()); return value === undefined ? null : value; },
          has: (name) => headers.has(`${name}`.toLowerCase()),
          entries: () => [...headers],
        }),
        text: () => PromiseOf.resolve(decode(bytes)),
        json: () => { try { return PromiseOf.resolve(parse(decode(bytes))); } catch (error) { return PromiseOf.reject(error); } },
        arrayBuffer: () => PromiseOf.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)),
      });
    }

    function fetched(d) {
      const waiting = asked.get(d.id);
      if (!waiting) return;
      asked.delete(d.id);
      if (typeof d.error === 'string') waiting.no(new Error(`fetch: ${d.error}`));
      else waiting.ok(response(d));
    }

    /** A visitor's copy: takes a whole state. Gives the keys that differ from the one before. */
    function replace(json) {
      const parsed = json === null ? {} : parse(json);
      if (!plain(parsed)) throw new TypeError('the state is no object');
      const next = {};
      const found = new Map();
      const changed = [];
      for (const key of keysOf(parsed)) {
        const value = deepFreeze(parsed[key]);
        const written = stringify(value);
        put(next, key, value);
        found.set(key, written);
        if (texts.get(key) !== written) changed.push(key);
      }
      for (const key of texts.keys()) if (!found.has(key)) changed.push(key);
      view = freeze(next);
      texts = found;
      return changed;
    }

    /**
     * A visitor's copy: lays a patch over the state. Gives the keys that changed, or null if the patch
     * would take the state over MAX_STATE_BYTES: the copy then keeps the state it has, whole, and nothing
     * of the patch. That is the rule the host's side folds by too (../../extras/host/HostProgramRules.ts), so an
     * honest host never sends such a patch, and one that does could otherwise fill this copy's memory key
     * by key. Half a patch would be a state that the host never had. The patches after it are laid over the
     * state that was kept, and the next welcome replaces that state whole.
     */
    function patch(json) {
      const parsed = parse(json);
      if (!plain(parsed)) throw new TypeError('the patch is no object');
      const set = parsed.set === undefined ? {} : parsed.set;
      const del = parsed.del === undefined ? [] : parsed.del;
      if (!plain(set) || !isArray(del)) throw new TypeError('the patch has no set of keys and list of keys');
      const next = {};
      const found = new Map(texts);
      const changed = [];
      for (const key of keysOf(view)) put(next, key, view[key]);
      for (const key of keysOf(set)) {
        const value = deepFreeze(set[key]);
        const written = stringify(value);
        put(next, key, value);
        if (found.get(key) !== written) changed.push(key);
        found.set(key, written);
      }
      for (let at = 0; at < del.length; at++) {
        const key = del[at];
        if (typeof key !== 'string' || !found.has(key)) continue;
        delete next[key];
        found.delete(key);
        changed.push(key);
      }
      let total = 2 + Math.max(0, found.size - 1);
      for (const [key, value] of found) total += bytesOf(stringify(key)) + 1 + bytesOf(value);
      if (total > W.MAX_STATE_BYTES) return null;
      view = freeze(next);
      texts = found;
      return changed;
    }

    // ----------------------------------------------------------------------------------------
    // What comes down
    // ----------------------------------------------------------------------------------------

    // The visitor's wallet. The page owns the connection. Only these primitives
    // cross the gate, never the injected provider or an arbitrary RPC method.
    let serial = 0, address = '', chainId = 0;
    const walletJobs = new Map();
    const walletListeners = new Set();
    function account(next, chain) {
      if (next === address && chain === chainId) return;
      address = next;
      chainId = chain;
      for (const fn of [...walletListeners]) {
        try { fn(); } catch (error) { deps.fail(error); }
      }
    }
    async function request(op, { chainId = 0, to = '', data = '0x', value = 0n } = {}) {
      if (isHost) throw new Error('Only a visitor can use a wallet.');
      if (walletJobs.size >= 4) throw new Error('Too many wallet requests.');
      if (!Number.isSafeInteger(chainId) || chainId < 0 || typeof to !== 'string' || to.length > 42 ||
          typeof data !== 'string' || data.length > 32770 || typeof value !== 'bigint' || value < 0n || value >= 1n << 256n)
        throw new Error('Invalid wallet request.');
      const id = ++serial;
      return new PromiseOf((resolve, reject) => {
        walletJobs.set(id, { resolve, reject });
        deps.send({ t: 'wallet', id, op, chainId, to, data, value: '0x' + value.toString(16) });
      });
    }
    const wallet = {
      get connected() { return !!address; },
      get address() { return address || null; },
      get chainId() { return chainId || null; },
      connect: () => request('connect'),
      disconnect: () => request('disconnect'),
      switchChain: (chainId) => request('switch', { chainId }),
      async signTypedData(typed) {
        const data = stringify(typed, (_, value) => typeof value === 'bigint' ? value.toString() : value);
        return request('signTypedData', { chainId: typed?.domain?.chainId, data });
      },
      on(name, fn) {
        if (name !== 'change' || typeof fn !== 'function') throw new Error('Expected a change listener.');
        walletListeners.add(fn);
        return () => walletListeners.delete(fn);
      },
    };
    async function hl(op, method, params) {
      const data = JSON.stringify({ method, params });
      return JSON.parse(await request(op, { data }));
    }
    const hyperliquid = {
      connect: options => hl('hlConnect', 'connect', options),
      markets: () => hl('hlRead', 'markets'),
      account: coin => hl('hlRead', 'account', coin === undefined ? undefined : { coin }),
      positions: () => hl('hlRead', 'positions'),
      approveBuilderFee: builder => hl('hlTrade', 'approveBuilderFee', builder),
      order: order => hl('hlTrade', 'order', order),
      cancel: order => hl('hlTrade', 'cancel', order),
      leverage: settings => hl('hlTrade', 'leverage', settings),
      margin: change => hl('hlTrade', 'margin', change),
    };
    const evm = {
      read: (call) => request('read', call),
      sendTransaction: (call) => request('send', call),
      receipt: (hash, chainId) => request('receipt', { chainId, data: hash }),
    };
    const payments = {
      async balance(chainId) { return BigInt(await request('balance', { chainId })); },
      async pay({ chainId, to, amount, token }) {
        if (typeof to !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(to) || typeof amount !== 'bigint' || amount <= 0n || amount >= 1n << 256n)
          throw new Error('Invalid payment.');
        if (token === undefined) return request('send', { chainId, to, value: amount });
        return request('send', { chainId, to: token, data: '0xa9059cbb' + to.slice(2).padStart(64, '0') + amount.toString(16).padStart(64, '0') });
      },
    };

    function down(d) {
      if (d === null || typeof d !== 'object') return;
      if (d.t === 'walletResult') {
        const job = walletJobs.get(d.id);
        if (d.id && !job) return;
        walletJobs.delete(d.id);
        if (!d.error || d.address) account(d.address, d.chainId);
        if (d.error) job?.reject(new Error(d.error));
        else job?.resolve(d.result);
        return;
      }
      if (d.t === 'act') return triggered(d.id);
      if (d.t === 'fetched') return isHost ? fetched(d) : undefined;
      if (d.t === 'event') {
        if (!joined || !isName(d.name) || isLifecycle(d.name) || typeof d.json !== 'string') return;
        const from = isHost ? d.from : 0;
        if (isHost && !(isInteger(from) && from >= 1 && from <= W.MAX_NUMBER)) return;
        let data;
        if (d.json !== '') {
          // The other copy's data is text until here, and may be no JSON at all.
          try { data = parse(d.json); } catch (_) { return once(`an event '${d.name}' came with data that is no JSON and was dropped`); }
        }
        return emit(d.name, data, from);
      }
      // The rest is a visitor's.
      if (isHost) return;
      if (d.t === 'offline') {
        joined = false;
        me = 0;
        forgetHeld();
        return;
      }
      if (d.t === 'welcome') {
        let changed;
        try { changed = replace(typeof d.state === 'string' ? d.state : null); }
        catch (error) { once(`the state the host sent could not be read and is taken as empty: ${text(error)}`); changed = replace(null); }
        // Another run of the host's program: what waited was meant for the one before.
        if (joined && d.epoch !== epoch) forgetHeld();
        joined = true;
        epoch = d.epoch;
        me = isInteger(d.me) && d.me >= 1 && d.me <= W.MAX_NUMBER ? d.me : 0;
        emit('state', changed, 0);
        return drain();
      }
      if (d.t === 'patch') {
        if (!joined || typeof d.state !== 'string') return;
        let changed;
        try { changed = patch(d.state); } catch (error) { return once(`a change of the state could not be read and was dropped: ${text(error)}`); }
        if (changed === null) return once(`limit: a change of the state was dropped: with it app.state would be over the ${W.MAX_STATE_BYTES} bytes as JSON it may have. This copy keeps the state it has.`);
        if (changed.length > 0) emit('state', changed, 0);
      }
    }

    // ----------------------------------------------------------------------------------------
    // The people inside
    // ----------------------------------------------------------------------------------------

    /** Everyone a tick told of, by their number, and the same people as the list that is `frame.others`. */
    const known = new Map();
    const others = [];
    /** A visitor's copy: the local visitor as one of the players, while inside. */
    let self = null;

    function hand(hands, which, f, at) {
      const H = W.HAND;
      if (!(f[at + H.TRACKED] > 0.5)) { hands[which] = null; return; }
      const held = hands[which] || (hands[which] = { position: [0, 0, 0], rotation: [0, 0, 0, 1] });
      for (let k = 0; k < 3; k++) held.position[k] = f[at + H.POSITION + k];
      for (let k = 0; k < 4; k++) held.rotation[k] = f[at + H.ROTATION + k];
    }

    function people(f, from, count, local) {
      const P = W.PLAYER;
      const fits = Math.floor((f.length - from) / P.LENGTH);
      const most = Math.min(W.MAX_PLAYERS, fits, count > 0 ? Math.floor(count) : 0);
      const seen = new Set();
      const entered = [];
      others.length = 0;
      for (let n = 0; n < most; n++) {
        const at = from + n * P.LENGTH;
        const id = f[at + P.ID];
        if (!isInteger(id) || id < 1 || id > W.MAX_NUMBER || seen.has(id)) continue;
        seen.add(id);
        let one = known.get(id);
        if (!one) {
          one = { id, position: [0, 0, 0], head: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, hands: [null, null], state: deps.things.stateOf(id) };
          known.set(id, one);
          entered.push(id);
        }
        for (let k = 0; k < 3; k++) { one.position[k] = f[at + P.POSITION + k]; one.head.position[k] = f[at + P.HEAD + k]; }
        for (let k = 0; k < 4; k++) one.head.rotation[k] = f[at + P.HEAD_ROTATION + k];
        hand(one.hands, 0, f, at + P.LEFT);
        hand(one.hands, 1, f, at + P.RIGHT);
        others.push(one);
      }
      const left = [];
      for (const id of known.keys()) if (!seen.has(id)) left.push(id);
      for (const id of left) { known.delete(id); deps.things.forget(id); }
      if (local && !isHost) {
        if (!self || self.position !== local.position) self = { id: me, position: local.position, head: local.head, hands: local.hands, state: deps.things.self };
      }
      // The list is as this tick says before any handler runs.
      for (const id of left) emit('leave', id, 0);
      for (const id of entered) emit('enter', id, 0);
      return others;
    }

    function gone() {
      for (const job of walletJobs.values()) job.reject(new Error('Left the block.'));
      walletJobs.clear();
      account('', 0);
      const left = [...known.keys()];
      for (const id of left) deps.things.forget(id);
      known.clear();
      others.length = 0;
      self = null;
      for (const id of left) emit('leave', id, 0);
    }

    function players() {
      const list = [];
      if (self) { self.id = me; list.push(self); }
      for (let n = 0; n < others.length; n++) list.push(others[n]);
      return list;
    }

    // ----------------------------------------------------------------------------------------
    // Actions
    // ----------------------------------------------------------------------------------------

    /** Every action that was not removed, in the order declared, and those that are shown by their id. */
    const declared = new Set();
    const shown = new Map();
    /** Drops that wait for the next make. */
    let drops = [];
    let lastId = 0;
    const size = deps.size;
    const most = deps.limits && deps.limits.actions > 0 ? deps.limits.actions : 0;

    function cleanLabel(value) {
      const given = typeof value === 'string' ? value : text(value);
      let label = '';
      let points = 0;
      for (const point of given.slice(0, W.MAX_TEXT_CHARS).replace(STEERS, '')) { if (++points > W.MAX_ACT_LABEL_CHARS) break; label += point; }
      if (label !== given) once(`an action's label was cut to ${W.MAX_ACT_LABEL_CHARS} characters, or characters that steer text were taken out of it: '${label}'`);
      return label;
    }

    /** Where an action is now, inside the box. */
    function placeOf(at) {
      let x = NaN, y = NaN, z = NaN;
      try {
        if (at.isObject3D) { at.updateWorldMatrix(true, false); const e = at.matrixWorld.elements; x = +e[12]; y = +e[13]; z = +e[14]; }
        else { x = +at[0]; y = +at[1]; z = +at[2]; }
      } catch (_) { /* a place that cannot be read is the middle of the floor */ }
      const into = (value, low, high) => (isFinite(value) ? Math.min(high, Math.max(low, value)) : 0);
      return [into(x, -size[0] / 2, size[0] / 2), into(y, 0, size[1]), into(z, -size[2] / 2, size[2] / 2)];
    }

    /** Takes the fields of `given` that are there. */
    function take(record, given) {
      if (given.at !== undefined) {
        const at = given.at;
        if (at === null || typeof at !== 'object' || !(at.isObject3D || at.length >= 3)) throw new TypeError('an action\'s at is an Object3D or [x, y, z]');
        record.at = at;
      }
      if (given.label !== undefined) record.label = cleanLabel(given.label);
      if (given.distance !== undefined) {
        const [low, high, standard] = W.ACT_DISTANCE;
        record.distance = typeof given.distance === 'number' && isFinite(given.distance) ? Math.min(high, Math.max(low, given.distance)) : standard;
      }
      record.changed = true;
    }

    function action(options) {
      if (options === null || typeof options !== 'object') throw new TypeError('action takes { label, at, distance, onTrigger }');
      if (typeof options.onTrigger !== 'function') throw new TypeError('action: onTrigger is a function');
      if (options.at === undefined) throw new TypeError('action: at is an Object3D or [x, y, z]');
      // Nobody stands in front of the host's copy.
      if (isHost) return { set() {}, remove() {} };
      const record = { id: 0, label: '', at: null, distance: W.ACT_DISTANCE[2], onTrigger: options.onTrigger, changed: true, sent: [NaN, NaN, NaN] };
      take(record, options);
      declared.add(record);
      return {
        set(next) {
          if (!declared.has(record) || next === null || typeof next !== 'object') return;
          take(record, next);
        },
        remove() {
          if (!declared.delete(record)) return;
          if (record.id === 0) return;
          shown.delete(record.id);
          drops.push(record.id);
          record.id = 0;
        },
      };
    }

    /** The `act` items and drops for the next make: what was removed, what is new or changed, and what moved. */
    function items() {
      const list = [];
      if (drops.length > 0) { list.push({ k: 'drop', what: 'act', ids: drops }); drops = []; }
      for (const record of declared) {
        if (record.id === 0) {
          if (shown.size >= most) { once(`limit: more than ${most} actions at a time: one more is not shown until another is removed`); continue; }
          // An id is not given out again while a trigger for its last holder may still be on its way: the whole space goes round first.
          do { lastId = (lastId % W.MAX_ID) + 1; } while (shown.has(lastId));
          record.id = lastId;
          shown.set(record.id, record);
          record.changed = true;
        }
        const at = placeOf(record.at);
        const dx = at[0] - record.sent[0], dy = at[1] - record.sent[1], dz = at[2] - record.sent[2];
        // NaN the first time, which is no "not moved".
        if (!record.changed && dx * dx + dy * dy + dz * dz <= W.ACT_MOVED * W.ACT_MOVED) continue;
        record.changed = false;
        record.sent = at;
        list.push({ k: 'act', id: record.id, label: record.label, at: [at[0], at[1], at[2]], distance: record.distance });
      }
      return list;
    }

    function triggered(id) {
      const record = shown.get(id);
      // Removed while the trigger was on its way: nothing happens.
      if (record) call(record.onTrigger);
    }

    // ----------------------------------------------------------------------------------------

    const app = freeze({
      get state() { return isHost ? state : view; },
      set state(value) {
        if (!isHost) throw new TypeError('app.state is the host\'s to write: in a visitor\'s copy it is a frozen copy');
        if (!plain(value)) throw new TypeError('app.state is an object of keys');
        state = value;
      },
      send, sendTo, on, off,
    });
    const world = { isHost, get me() { return me; }, players };

    return { mv: { world, app, action, store, fetch: ask, wallet, payments, evm, hyperliquid }, runtime: { down, people, gone, settle, items } };
  };
})();
