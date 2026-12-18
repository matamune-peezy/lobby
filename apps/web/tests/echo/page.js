import { World } from 'mv-engine/World';
import { ClientAudio } from 'mv-engine/systems/ClientAudio';
import { ClientVoice } from 'mv-engine/systems/ClientVoice';
import { speech } from './signal.mjs';

const sleep = ms => new Promise(done => setTimeout(done, ms));
const world = new World();
const audio = world.register('audio', ClientAudio);
const voice = world.register('voice', ClientVoice);
// The voice channel of a direct link, as the transport has it: a data channel of its own.
const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
const channel = pc.createDataChannel('voice', { negotiated: true, id: 3 });
channel.binaryType = 'arraybuffer';
const members = new Set();
let events, status, track, input, tap, active = false, samples = [], first, timer, settings;
const other = 'other';
voice.on('status', s => { status = s; });
const person = { drawn: () => ({ head: { position: { x: 1.5, y: 0, z: -1 } } }) };
world.entities = { people: { get: () => person }, player: { drive: { head: { position: { x: 0, y: 0, z: 0 } } } } };

async function init({ a, cancel }) {
  first = a;
  await world.init({
    voiceNetwork: {
      peers: () => members,
      send(id, bytes) {
        if (channel.readyState !== 'open') return false;
        channel.send(bytes);
        return true;
      },
      start(handlers) { events = handlers; },
      dispose() {},
    },
  });
  const ctx = audio.context;
  await ctx.resume();
  if (ctx.sampleRate !== 48000) throw Error('Expected 48 kHz');
  await ctx.audioWorklet.addModule('./tap.js');
  tap = new AudioWorkletNode(ctx, 'tap', { numberOfInputs: 2, channelCount: 1, channelCountMode: 'explicit' });
  tap.port.onmessage = ({ data }) => { if (active) samples.push(data); };
  audio.master.connect(tap, 0, 0);
  tap.connect(ctx.destination); // the tap outputs zeros
  channel.onmessage = e => events?.message(other, new Uint8Array(e.data));
  timer = setInterval(() => world.tick(performance.now()), 20);
  const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async options => {
    let stream;
    if (a) {
      input = ctx.createMediaStreamDestination();
      stream = input.stream;
    } else {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mic = devices.find(d => d.kind === 'audioinput' && d.label === 'mic');
      if (!mic) throw Error('No isolated mic: ' + devices.map(d => d.label));
      stream = await capture({ audio: { ...options.audio, deviceId: { exact: mic.deviceId }, echoCancellation: cancel } });
    }
    track = stream.getAudioTracks()[0];
    settings = track.getSettings();
    ctx.createMediaStreamSource(stream).connect(tap, 0, 1);
    return stream;
  };
}

window.room = {
  init,
  async describe(offer) {
    if (offer) await pc.setRemoteDescription(offer);
    await pc.setLocalDescription();
    for (let i = 0; i < 100; i++) {
      const { type, sdp } = pc.localDescription;
      const local = line => line.includes(' udp ') && line.includes(' 127.0.0.1 ');
      const lines = sdp.split('\r\n');
      if (lines.some(line => line.startsWith('a=candidate:') && local(line))) {
        return { type, sdp: lines.filter(line => !line.startsWith('a=candidate:') || local(line)).join('\r\n') };
      }
      await sleep(30);
    }
    throw Error('No loopback ICE candidate within 3 s');
  },
  answer: answer => pc.setRemoteDescription(answer),
  async join() {
    for (let i = 0; i < 100 && channel.readyState !== 'open'; i++) await sleep(30);
    if (channel.readyState !== 'open') throw Error('No voice channel');
    for (let i = 0; i < 100 && !events; i++) await sleep(30);
    members.add(other);
    events.changed();
    await voice.startMic();
    for (let i = 0; i < 200 && !status.listeners && status.mic === 'open'; i++) await sleep(30);
    if (status.listeners !== 1) throw Error('No voice: ' + JSON.stringify(status));
    return { label: track.label, ...settings };
  },
  start({ seed, double }) {
    samples = [];
    active = true;
    if (!first) return;
    const ctx = audio.context;
    const src = ctx.createBufferSource();
    const signal = speech(seed, 6.5);
    src.buffer = ctx.createBuffer(1, signal.length, 48000);
    src.buffer.copyToChannel(signal, 0);
    src.connect(input);
    src.start(ctx.currentTime + (double ? 3 : .4));
  },
  async finish() {
    active = false;
    const data = new Float32Array(samples.length * 32);
    samples.forEach((s, i) => data.set(s, i * 32));
    let raw = '';
    const bytes = new Uint8Array(data.buffer);
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const { people } = await voice.traffic();
    if (pc.connectionState !== 'connected' || status.listeners !== 1 || track.readyState !== 'live') throw Error('Link or mic lost');
    clearInterval(timer);
    world.destroy();
    pc.close();
    const { received = 0, late, missed, jumps, steered, wait } = people[other] ?? {};
    return { data: btoa(raw), received, late, missed, jumps, steered, wait };
  },
};
