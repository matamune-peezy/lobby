// The gate between somebody's ride and the page: a worker of the page's own, as ./gate.ts is for the blocks. The
// ride's port ends here, so the page's thread hears nothing of it but numbers that were asked for, and one short text.
interface Scope { onmessage: ((event: MessageEvent) => void) | null; postMessage(message: unknown): void }
const page = self as unknown as Scope;

/** How many numbers an answer has (./inside/ride.js). */
const ANSWER = 9;
const MAX_TEXT = 300;

let port: MessagePort | undefined;
let owed = 0;
let ready = false;
let baking = false;

function end(text: string): void {
  port?.close();
  port = undefined;
  page.postMessage({ t: 'fail', text });
}

function heard({ data }: MessageEvent): void {
  if (!port) return;
  // At most eight 4096-byte clips in decimal JSON and their titles.
  if (baking && typeof data === 'string' && data.length <= 140000) {
    port.close();
    port = undefined;
    page.postMessage(data);
  } else if (!baking && data instanceof Float64Array) {
    if (owed < 1 || data.length !== ANSWER || !data.every(Number.isFinite)) return end('It answered what it was not asked.');
    owed -= 1;
    page.postMessage(data.slice());
  } else if (!baking && data?.t === 'ready' && !ready) {
    ready = true;
    page.postMessage({ t: 'ready' });
  } else end(data?.t === 'fail' && typeof data.text === 'string' ? data.text.slice(0, MAX_TEXT) : 'It answered what it was not asked.');
}

page.onmessage = ({ data, ports }) => {
  if (ports[0]) {
    baking = data.t === 'bake';
    port = ports[0];
    port.onmessage = heard;
  } else if (data.t === 'step') owed += 1;
  port?.postMessage(data);
};
