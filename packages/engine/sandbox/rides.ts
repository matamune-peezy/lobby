// Runs somebody's ride (./inside/ride.js) in a sandboxed frame of its own, the same as a block's program has
// (./sandboxes.ts says what holds it there), with a gate of its own (./rideGate.ts) between it and the page.
import type { OpenRide } from '../extras/world/Riding';
import baker from './inside/emotes.js?raw';
import { JOINTS } from '../extras/avatar/AvatarSkeleton';
import source from './inside/ride.js?raw';
import { FRAME_PATH, START_MS } from './sandboxes';

export const openRide: OpenRide = (code, heard) => open(code, heard);

/** Compile a save in a disposable instance of the same sandbox, with the same start deadline. */
export function bake(code: string): Promise<string> {
  return new Promise((resolve, reject) => {
    open(code, { fail: text => reject(new Error(text)), baked: resolve });
  });
}

function open(code: string, handlers: Parameters<OpenRide>[1] | { baked(text: string): void; fail(text: string): void }): ReturnType<OpenRide> {
  const baking = 'baked' in handlers;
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
    handlers.fail(text);
  };
  const clock = setTimeout(() => end('It did not start.'), START_MS);
  // The frame says 'ready', once, before any code of the ride runs.
  const heard = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    if (started || event.data !== 'ready') return end('It spoke to the page.');
    started = true;
    const channel = new MessageChannel();
    frame.contentWindow!.postMessage({ t: 'port' }, '*', [channel.port1]);
    gate.postMessage(baking ? { t: 'bake', code, joints: JOINTS } : { t: 'start', code }, [channel.port2]);
  };
  addEventListener('message', heard);
  gate.onmessage = ({ data }) => {
    if (data.t === 'fail') return end(data.text);
    if (baking) {
      close();
      return handlers.baked(data);
    }
    if (data instanceof Float64Array) return handlers.answer(data);
    clearTimeout(clock);
    handlers.ready();
  };
  gate.onerror = () => end('It could not be run.');
  frame.addEventListener('load', () => frame.contentWindow?.postMessage(new Blob([baking ? baker : '', source], { type: 'text/javascript' }), '*'), { once: true });
  frame.src = FRAME_PATH;
  document.body.append(frame);
  return { step: (state, keys) => gate.postMessage({ t: 'step', state, keys }), close };
}
