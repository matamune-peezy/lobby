// A page's voice (../systems/ClientVoice.ts and ../extras/voice): what it sends to whom and when, what it plays, and
// what it does where the browser cannot, with the browser's sound, codecs and microphone made of nothing. What the
// sound thread does with the frames is ./voice-worklet.test.mjs, and whom a page talks with ./voice-peers.test.mjs.
//
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import './resolve-ts.mjs';

const { World } = await import('../World.ts');
const { System } = await import('../systems/System.ts');
const { ClientVoice } = await import('../systems/ClientVoice.ts');
const { ClientAudio } = await import('../systems/ClientAudio.ts');
const { readFrame, writeFrame, after, FRAME_US } = await import('../extras/voice/VoiceFrames.ts');
const { MAX_VOICE_BYTES } = await import('../extras/voice/VoiceNetwork.ts');

const peer = 'person';

class Track extends EventTarget {
  readyState = 'live';
  stop() { this.readyState = 'ended'; }
}

function install(t, object, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { value, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(object, key, descriptor);
    else delete object[key];
  });
}

/**
 * A page that is joined with `peer`, with everything it asks of the browser written down: `nodes` are the worklet's
 * nodes as they were made, `encoders` and `decoders` the codecs, `sent` what went to the network as frames.
 */
function setup(t, { decodes = true, encodes = true, loads = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => voice.destroy());
  const now = t.mock.method(performance, 'now', () => 0).mock;
  const page = new EventTarget();
  install(t, globalThis, 'document', page);
  install(t, globalThis, 'window', new EventTarget());
  const nodes = [], encoders = [], decoders = [];
  install(t, globalThis, 'AudioWorkletNode', class {
    constructor(_context, name) {
      this.name = name;
      this.posted = [];
      this.port = { onmessage: null, postMessage: message => {
        this.posted.push(message);
        if (message === 'stats') queueMicrotask(() => this.port.onmessage({ data: { frames: 0, late: 0, missed: 0, jumps: 0, steered: 0, wait: .06 } }));
      } };
      nodes.push(this);
    }
    connect(to) { return to; }
    disconnect() { this.disconnected = true; }
  });
  install(t, globalThis, 'AudioData', class {
    constructor(init) { Object.assign(this, init); }
    close() {}
  });
  install(t, globalThis, 'EncodedAudioChunk', class { constructor(init) { Object.assign(this, init); } });
  install(t, globalThis, 'AudioEncoder', class {
    static isConfigSupported = async () => ({ supported: encodes });
    state = 'unconfigured';
    encodeQueueSize = 0;
    constructor({ output, error }) {
      Object.assign(this, { output, error, encoded: [] });
      encoders.push(this);
    }
    configure(config) { this.config = config; this.state = 'configured'; }
    encode(data) {
      this.encoded.push(data.timestamp);
      this.output({ byteLength: 3, timestamp: data.timestamp, copyTo: to => to.set([7, 8, 9]) });
    }
    close() { this.state = 'closed'; }
  });
  install(t, globalThis, 'AudioDecoder', class {
    static isConfigSupported = async () => ({ supported: decodes });
    state = 'unconfigured';
    decodeQueueSize = 0;
    constructor({ output, error }) {
      Object.assign(this, { output, error, decoded: [] });
      decoders.push(this);
    }
    configure(config) { this.config = config; this.state = 'configured'; }
    decode(chunk) {
      this.decoded.push(chunk);
      this.output({ numberOfFrames: 2880, sampleRate: 48000, timestamp: chunk.timestamp, copyTo: to => to.fill(.5), close() {} });
    }
    close() { this.state = 'closed'; }
  });
  const track = new Track();
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  let capture = Promise.resolve(stream);
  install(t, navigator, 'mediaDevices', { getUserMedia: () => capture });
  const gain = { value: 0 };
  let loud = .25;
  const node = { connect: to => to, disconnect() {}, gain, getFloatTimeDomainData: values => values.fill(loud) };
  const modules = [];
  const context = {
    state: 'running', currentTime: 0,
    audioWorklet: { addModule: async url => { modules.push(String(url)); if (!loads) throw Error('no module'); } },
    createGain: () => node, createAnalyser: () => node, createMediaStreamSource: () => node,
  };
  let position = { x: 1, y: 0, z: 0 };
  const network = new EventTarget(), wanted = [];
  network.on = (name, heard) => network.addEventListener(name, event => heard(...event.detail));
  const people = new Map();
  const here = (id, identity) => people.set(id, { identity, drawn: () => ({ head: { position } }) });
  here(peer);
  const world = { network, audio: { context, want: value => wanted.push(value) },
    entities: { people, player: { drive: { head: { position: { x: 0, y: 0, z: 0 } } } } } };
  const voice = new ClientVoice(world);
  const sent = [];
  let status, events, disposed = 0, refuses = false;
  const peers = new Set([peer]);
  voice.on('status', value => { status = value; });
  voice.init({ voiceNetwork: {
    peers: () => peers,
    send(id, payload) {
      if (refuses) return false;
      sent.push([id, readFrame(payload)]);
      return true;
    },
    start(listeners) { events = listeners; },
    dispose() { disposed++; },
  } });
  voice.start();
  const f = {
    voice, context, peers, track, sent, gain, page, wanted, nodes, encoders, decoders, modules,
    get events() { return events; },
    get status() { return status; }, get disposed() { return disposed; },
    at(ms) { now.mockImplementation(() => ms); },
    joined(id, identity) { here(id, identity); network.dispatchEvent(new CustomEvent('peerJoined', { detail: [id, identity] })); },
    quiet() { loud = 0; },
    loud() { loud = .25; },
    refuse(value) { refuses = value; },
    permission(promise) { capture = promise; },
    move(x) { position = { x, y: 0, z: 0 }; voice.lateUpdate(); },
    /** The microphone's node in the sound thread, and a frame of time `time` cut by it, `late` seconds after it ended. */
    get capture() { return nodes.find(each => each.name === 'voice-capture' && !each.disconnected); },
    cut(time, late = 0) {
      context.currentTime = (time + 1) * FRAME_US / 1e6 + late;
      f.capture.port.onmessage({ data: { time, samples: new Float32Array(2880) } });
    },
    /** What was posted to the node that plays `id`, as times of frames. */
    played(id = peer) { return nodes.filter(each => each.name === 'voice-playback').flatMap(each => each.posted.filter(m => m.time !== undefined).map(m => m.time)); },
    /** They send us a frame. */
    hear(number, time, id = peer) { events.message(id, writeFrame({ number, time, opus: Uint8Array.of(1, 2, 3) })); },
    /** Begins voice, and with it the microphone and one look of the meter. */
    async talk() {
      await flush();
      await voice.startMic();
      t.mock.timers.tick(10);
    },
  };
  return f;
}

test('a frame is a kind, a number, a time and the sound, and nothing else is one', () => {
  const opus = Uint8Array.of(5, 6, 7);
  const bytes = writeFrame({ number: 0xfffe, time: 0x12345678, opus });
  assert.deepEqual([...bytes], [2, 0xff, 0xfe, 0x12, 0x34, 0x56, 0x78, 5, 6, 7]);
  const frame = readFrame(bytes);
  assert.deepEqual([frame.number, frame.time, [...frame.opus]], [0xfffe, 0x12345678, [5, 6, 7]]);
  for (const other of [bytes.subarray(0, 7), Uint8Array.of(1), Uint8Array.of(3, ...bytes.subarray(1)), new Uint8Array(MAX_VOICE_BYTES + 1).fill(2)]) {
    assert.equal(readFrame(other), undefined);
  }
  assert.ok(after(0, 0xffff) && after(5, 3) && !after(3, 5) && !after(3, 3));
});

test('nobody is joined before the module is loaded and Opus can be decoded, and never where it cannot', async t => {
  const f = setup(t);
  assert.equal(f.events, undefined, 'nobody was told yet');
  await flush();
  assert.ok(f.events);
  assert.deepEqual(f.modules.map(url => url.split('/').pop()), ['VoiceWorklet.js']);
  assert.deepEqual(f.status.people.map(p => p.state), ['ready']);

  for (const options of [{ decodes: false }, { loads: false }]) {
    await t.test(JSON.stringify(options), async t => {
      const g = setup(t, options);
      await flush();
      assert.equal(g.events, undefined);
      assert.equal(g.status.mic, 'unsupported');
      await g.voice.startMic();
      assert.equal(g.track.readyState, 'live', 'no microphone was asked for');
    });
  }
});

test('a browser that can decode and not encode listens', async t => {
  const f = setup(t, { encodes: false });
  await flush();
  assert.equal(f.status.mic, 'unsupported');
  await f.voice.startMic();
  assert.equal(f.encoders.length, 0);
  f.hear(0, 100);
  assert.deepEqual(f.played(), [100]);
});

test('a frame is encoded once for everybody who may hear it, and numbered for each of them', async t => {
  const f = setup(t);
  f.peers.add('other');
  await flush();
  f.events.changed();
  await f.talk();
  assert.equal(f.status.listeners, 2);
  for (let time = 50; time < 53; time++) f.cut(time);
  assert.deepEqual(f.encoders[0].encoded, [50, 51, 52].map(time => time * FRAME_US));
  const to = id => f.sent.filter(([who]) => who === id).map(([, frame]) => [frame.number, frame.time, [...frame.opus]]);
  assert.deepEqual(to(peer), [[0, 50, [7, 8, 9]], [1, 51, [7, 8, 9]], [2, 52, [7, 8, 9]]]);
  assert.deepEqual(to('other'), to(peer));
  // Whoever we muted does not hear us, and counts on from where they were when they are heard again.
  f.voice.setMuted('other', true);
  assert.equal(f.status.listeners, 1);
  f.cut(53);
  f.voice.setMuted('other', false);
  f.cut(54);
  assert.deepEqual(to('other').map(([number, time]) => [number, time]), [[0, 50], [1, 51], [2, 52], [3, 54]]);
  // A network that refuses a frame does not count it.
  f.refuse(true);
  f.cut(55);
  f.refuse(false);
  f.cut(56);
  assert.deepEqual(to(peer).slice(-2).map(([number, time]) => [number, time]), [[4, 54], [5, 56]]);
});

test('nothing is encoded or sent in silence, nor by a page that stalled', async t => {
  const f = setup(t);
  await f.talk();
  f.cut(10);
  assert.equal(f.sent.length, 1);
  // After the last word the microphone holds on for a while, then goes quiet.
  f.quiet();
  f.at(1000);
  t.mock.timers.tick(10);
  f.cut(11);
  f.at(1600);
  t.mock.timers.tick(10);
  f.cut(12);
  assert.deepEqual(f.sent.map(([, frame]) => frame.time), [10, 11]);
  assert.equal(f.encoders[0].encoded.length, 2, 'nothing is encoded for nobody');
  f.loud();
  f.at(2000);
  t.mock.timers.tick(10);
  f.cut(13);
  // The page stalls: the meter is not looked at, so what it cut meanwhile goes nowhere.
  f.at(2300);
  f.cut(14);
  // A frame that reaches the page long after it ended is not even encoded.
  f.at(2310);
  t.mock.timers.tick(10);
  f.cut(15, .3);
  f.cut(16, .1);
  assert.deepEqual(f.sent.map(([, frame]) => frame.time), [10, 11, 13, 16]);
  assert.deepEqual(f.encoders[0].encoded.map(us => us / FRAME_US), [10, 11, 13, 16]);
  // Nor does a busy encoder take more.
  f.encoders[0].encodeQueueSize = 3;
  f.cut(17);
  assert.equal(f.encoders[0].encoded.length, 4);
});

test('a frame of theirs is decoded and played at its time, unless they are muted', async t => {
  const f = setup(t);
  await flush();
  f.hear(0, 300);
  f.hear(1, 301);
  assert.deepEqual(f.played(), [300, 301]);
  const playback = f.nodes.find(each => each.name === 'voice-playback');
  assert.equal(playback.posted[0].samples.length, 2880);
  assert.equal(f.decoders.length, 1, 'one decoder for all their frames');
  assert.equal(f.decoders[0].decoded[1].timestamp, 301 * FRAME_US);
  // Something else on the channel, or too long a frame, is nothing.
  f.events.message(peer, Uint8Array.of(9, 9, 9, 9, 9, 9, 9, 9));
  f.events.message(peer, new Uint8Array(MAX_VOICE_BYTES + 1).fill(2));
  f.voice.setMuted(peer, true);
  f.hear(2, 302);
  f.voice.setMuted(peer, false);
  f.hear(5, 305);
  assert.deepEqual(f.played(), [300, 301, 305]);
  assert.equal(f.decoders[0].decoded.length, 3, 'whom we muted is not even decoded');
  // The numbers say what was sent and did not come: two, since one came while they were muted.
  const { people } = await f.voice.traffic();
  assert.deepEqual([people[peer].received, people[peer].lost, people[peer].wait], [4, 2, .06]);
  // Nor is anything decoded while the browser's sound does not run.
  f.context.state = 'suspended';
  f.hear(6, 306);
  assert.equal(f.decoders[0].decoded.length, 3);
});

test('a decoder that fails is made again, until it failed too often of late', async t => {
  const f = setup(t);
  await flush();
  for (let i = 0; i < 2; i++) {
    f.hear(i, i);
    f.decoders.at(-1).error(Error('broken'));
    assert.equal(f.status.people[0].state, 'ready', 'round ' + i);
  }
  f.hear(3, 3);
  f.decoders.at(-1).error(Error('broken'));
  assert.equal(f.status.people[0].state, 'failed');
  const made = f.decoders.length;
  f.hear(4, 4);
  assert.equal(f.decoders.length, made, 'no decoder while it is failed');
  f.at(11_000);
  f.hear(5, 5);
  assert.equal(f.decoders.length, made + 1);
  assert.equal(f.played().at(-1), 5);
});

test('a mute of our own wins, and mutes and gain follow the person', async t => {
  const f = setup(t);
  await f.talk();
  f.voice.muteSelf(true);
  f.cut(1);
  assert.deepEqual([f.sent.length, f.status.listeners, f.status.mic], [0, 0, 'muted']);
  f.voice.muteSelf(false);
  assert.equal(f.status.listeners, 1);
  t.mock.timers.tick(10);
  f.cut(2);
  assert.equal(f.sent.length, 1);
  f.move(12);
  assert.equal(f.gain.value, .25);
  f.voice.setMuted(peer, true);
  f.move(1);
  assert.equal(f.gain.value, 0);
  f.voice.setMuted(peer, false);
  assert.equal(f.gain.value, 1);
  const capture = f.capture;
  f.page.hidden = true;
  f.page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.track.readyState, 'ended');
  assert.ok(capture.disconnected && capture.posted.length, 'the sound thread is told to stop cutting');
  assert.equal(f.encoders[0].state, 'closed');
  assert.equal(f.status.mic, 'off');
});

test('parting stops what plays them, and departure stops capture and disposes once', async t => {
  const f = setup(t);
  await f.talk();
  f.hear(0, 0);
  const playback = f.nodes.find(each => each.name === 'voice-playback');
  f.peers.clear();
  f.events.changed();
  assert.ok(playback.posted.includes('stop'));
  assert.equal(f.decoders[0].state, 'closed');
  f.cut(1);
  assert.equal(f.sent.length, 0);
  assert.equal(f.status.listeners, 0);
  f.events.left();
  f.events.left();
  assert.equal(f.track.readyState, 'ended');
  assert.equal(f.disposed, 1);
  assert.equal(f.status.mic, 'left');
});

test('a late microphone grant after leaving is immediately stopped', async t => {
  const f = setup(t);
  await flush();
  const grant = Promise.withResolvers();
  f.permission(grant.promise);
  const starting = f.voice.startMic();
  await flush();
  f.events.left();
  grant.resolve({ getAudioTracks: () => [f.track], getTracks: () => [f.track] });
  await starting;
  assert.equal(f.track.readyState, 'ended');
  assert.equal(f.capture, undefined);
});

test('an encoder that fails ends the microphone, and says that it cannot be used', async t => {
  const f = setup(t);
  await f.talk();
  f.encoders[0].error(Error('broken'));
  assert.equal(f.status.mic, 'unsupported');
  assert.equal(f.track.readyState, 'ended');
  await f.voice.startMic();
  assert.equal(f.status.mic, 'unsupported');
  f.hear(0, 0);
  assert.deepEqual(f.played(), [0], 'it still listens');
});

test('audio retries gestures through a rejected resume and a later suspension', async t => {
  const doc = new EventTarget();
  install(t, globalThis, 'document', doc);
  let attempts = 0;
  install(t, globalThis, 'AudioContext', class {
    state = 'suspended';
    createGain() { return { connect: to => to }; }
    async resume() { if (++attempts === 2) throw Error('try again'); this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
  });
  const audio = new ClientAudio({});
  audio.init({});
  const gesture = () => doc.dispatchEvent(new Event('click'));
  gesture();
  assert.equal(attempts, 0, 'nobody wants sound yet');
  audio.want(true);
  audio.context.state = 'suspended';
  gesture(); gesture(); gesture();
  assert.equal(attempts, 3);
  audio.context.state = 'suspended';
  gesture();
  assert.equal(attempts, 4);
  audio.want(false);
  assert.equal(audio.context.state, 'suspended');
  gesture();
  assert.equal(attempts, 4);
  audio.want(true);
  audio.destroy();
  gesture();
  assert.equal(attempts, 5);
});

test('sound in a browser whose listener has no position, as in Firefox, does not end the tick', async t => {
  install(t, globalThis, 'document', new EventTarget());
  install(t, globalThis, 'AudioContext', class {
    state = 'running';
    listener = {};
    createGain() { return { connect: to => to }; }
    async resume() {}
    async suspend() {}
    async close() {}
  });
  const world = new World();
  world.graphics = { view: { updateWorldMatrix() {}, matrixWorld: { elements: Array(16).fill(0) } } };
  const audio = world.register('audio', ClientAudio);
  world.register('voice', ClientVoice);
  let drawn = 0;
  world.register('later', class extends System { commit() { drawn++; } });
  await world.init({});
  audio.want(true);
  world.tick(performance.now());
  world.tick(performance.now() + 20);
  assert.equal(drawn, 2);
  world.destroy();
});

test('sound is wanted while somebody is near or the microphone is asked for', async t => {
  const f = setup(t);
  await flush();
  assert.equal(f.wanted.at(-1), true);
  f.peers.clear();
  f.events.changed();
  assert.equal(f.wanted.at(-1), false);
  const asking = f.voice.startMic();
  assert.equal(f.wanted.at(-1), true);
  await asking;
  f.voice.stopMic();
  assert.equal(f.wanted.at(-1), false);
});

test('a mute holds for the person when their page is loaded again, and the list says who is talking', async t => {
  const f = setup(t);
  f.joined(peer, 'ab'.repeat(32));
  await flush();
  f.voice.setMuted(peer, true);
  f.voice.lateUpdate();
  assert.deepEqual(f.status.people.map(p => [p.identity, p.muted, p.talking]), [['ab'.repeat(32), true, true]]);
  f.quiet();
  f.at(1000);
  f.voice.lateUpdate();
  assert.equal(f.status.people[0].talking, false);
  f.joined('reloaded', 'ab'.repeat(32));
  f.joined('other', 'cd'.repeat(32));
  f.peers.clear();
  f.peers.add('reloaded').add('other');
  f.events.changed();
  assert.deepEqual(f.status.people.map(p => p.muted), [true, false]);
});

test('a mute holds when we learn who somebody is only after voice with them began', async t => {
  const f = setup(t);
  const who = 'ab'.repeat(32);
  await flush();
  f.voice.setMuted(peer, true);
  f.joined(peer, who);
  f.voice.lateUpdate();
  assert.equal(f.gain.value, 0);
  assert.equal(f.status.people[0].muted, true);
  f.peers.clear();
  f.events.changed();
  f.joined(peer, 'cd'.repeat(32));
  f.peers.add(peer);
  f.events.changed();
  f.voice.lateUpdate();
  assert.ok(f.gain.value > 0);
  f.joined(peer, who);
  f.voice.lateUpdate();
  assert.equal(f.gain.value, 0);
  assert.equal(f.status.people[0].muted, true);
});

test('nobody is said to hear us while the sound of the browser does not run', async t => {
  const f = setup(t);
  f.context.state = 'suspended';
  await f.talk();
  assert.deepEqual([f.status.mic, f.status.listeners, f.status.people[0].state], ['open', 0, 'ready']);
  f.cut(1);
  assert.equal(f.sent.length, 0, 'nothing is sent that we could not hear speak');
  f.context.state = 'running';
  t.mock.timers.tick(10);
  assert.equal(f.status.listeners, 1);
});
