// Runs somebody's ride (./inside/ride.js) in a sandboxed frame of its own, the same as a block's program has
// (./sandboxes.ts says what holds it there), with a gate of its own (./rideGate.ts) between it and the page.
import type { OpenRide } from '../extras/world/Riding';
import source from './inside/ride.js?raw';
import { FRAME_PATH, START_MS } from './sandboxes';

export const openRide: OpenRide = (code, { ready, answer, fail }) => {
  const frame = document.createElement('iframe');
  // Never allow-same-origin: without it the frame has an origin of its own that nothing else has.
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', "microphone 'none'");
  frame.style.display = 'none';
  const gate = new Worker(new URL('./rideGate.ts', import.meta.url), { type: 'module' });
  let started = false;
  const close = () => {
    clearTimeout(clock);
    removeEventListener('message', heard);
    frame.remove();
    gate.terminate();
  };
  const end = (text: string) => {
    close();
    fail(text);
  };
  const clock = setTimeout(() => end('It did not start.'), START_MS);
  // The frame says 'ready', once, before any code of the ride runs.
  const heard = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    if (started || event.data !== 'ready') return end('It spoke to the page.');
    started = true;
    const channel = new MessageChannel();
    frame.contentWindow!.postMessage({ t: 'port' }, '*', [channel.port1]);
    gate.postMessage({ t: 'start', code }, [channel.port2]);
  };
  addEventListener('message', heard);
  gate.onmessage = ({ data }) => {
    if (data instanceof Float64Array) return answer(data);
    if (data.t === 'fail') return end(data.text);
    clearTimeout(clock);
    ready();
  };
  gate.onerror = () => end('It could not be run.');
  frame.addEventListener('load', () => frame.contentWindow?.postMessage(new Blob([source], { type: 'text/javascript' }), '*'), { once: true });
  frame.src = FRAME_PATH;
  document.body.append(frame);
  return { step: (state, keys) => gate.postMessage({ t: 'step', state, keys }), close };
};
