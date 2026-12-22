// The real worker text of a ride (sandbox/inside/ride.js) with no browser around it: it answers at once, in the call that asks.
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../sandbox/inside/ride.js', import.meta.url), 'utf8');

/** An `OpenRide` as ../sandbox/rides.ts has it, without the wall. `late` keeps back so many answers. */
export const openRide = (code, { ready, answer, fail }, late = 0) => {
  let listener, open = true;
  const waiting = [];
  const scope = Object.create({ close() {} });
  Object.assign(scope, { postMessage() {}, addEventListener: (_, heard) => (listener = heard) });
  new Function('self', source)(scope);
  const port = {
    onmessage: null,
    postMessage(data) {
      if (!open) return;
      if (data instanceof Float64Array) {
        waiting.push(data);
        if (waiting.length > late) answer(waiting.shift());
      } else if (data.t === 'ready') ready();
      else {
        open = false;
        fail(data.text);
      }
    },
  };
  listener({ ports: [port] });
  queueMicrotask(() => port.onmessage({ data: { t: 'start', code } }));
  return { step: (state, keys) => open && port.onmessage({ data: { t: 'step', state, keys } }), close: () => (open = false) };
};
