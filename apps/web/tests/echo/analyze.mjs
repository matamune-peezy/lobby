import { parentPort, workerData } from 'node:worker_threads';
import { nearSignal } from './signal.mjs';

const rate = 6000;
const size = rate / 4;
const db = gain => 20 * Math.log10(gain);
const detected = matches => matches.filter(m => m.gain > 0);
const power = matches => matches.reduce((sum, m) => sum + m.gain ** 2 * m.energy, 0);
const level = matches => db(Math.sqrt(power(matches) / matches.reduce((sum, m) => sum + m.energy, 0)));

function unpack(page) {
  const raw = Buffer.from(page.data, 'base64');
  const data = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  if (!data.every(Number.isFinite)) throw Error('Non-finite samples');
  return [data.filter((_, i) => !(i % 2)), data.filter((_, i) => i % 2)];
}

// Search separately per quarter second. The two jitter buffers can stretch
// time and the room delay can jump. Only count the component projected onto
// the original waveform when normalized correlation beats the null control.
export function match(ref, output, start, count) {
  const energy = new Float64Array(output.length + 1);
  for (let i = 0; i < output.length; i++) energy[i + 1] = energy[i] + output[i] ** 2;
  return Array.from({ length: count }, (_, k) => {
    const offset = Math.round(rate * start) + size * k;
    let xx = 0, rho = 0, gain = 0, lag = 0;
    for (let i = 0; i < size; i++) xx += ref[offset + i] ** 2;
    if (!(xx > .001)) throw Error('Missing reference audio');
    const last = Math.min(offset + rate, output.length - size);
    for (let j = offset; j <= last; j++) {
      const yy = energy[j + size] - energy[j];
      if (yy < 1e-10) continue;
      let xy = 0;
      for (let i = 0; i < size; i++) xy += ref[offset + i] * output[j + i];
      const r = Math.abs(xy) / Math.sqrt(xx * yy);
      if (r > rho) {
        rho = r;
        gain = Math.abs(xy) / xx;
        lag = (j - offset) / rate;
      }
    }
    return { rho, gain: rho >= .20 ? gain : 0, lag, energy: xx };
  });
}

export function downsample(words) {
  const ref = new Float32Array(words.length / 8);
  for (let i = 0; i < words.length; i++) ref[i >> 3] += words[i] / 8;
  return ref;
}

function medianLag(matches) {
  const lags = detected(matches).map(m => m.lag).sort((a, b) => a - b);
  return lags[Math.floor(lags.length / 2)];
}

export function score(echo, spec, cancel) {
  // The change at 3.3 s can replay sound emitted up to 400 ms earlier.
  const parts = spec.change ? [echo.slice(0, 10), echo.slice(10)] : [echo];
  const result = { level: level(echo), peak: db(Math.max(...echo.map(m => m.gain))) };
  if (!cancel) {
    if (parts.some(part => detected(part).length < part.length / 2)) throw Error('Missing off-control echo');
    if (spec.change) {
      const shift = medianLag(parts[1]) - medianLag(parts[0]);
      if (Math.abs(shift - .27) > .08) throw Error('Missing 270 ms lag shift');
    }
  } else {
    // Require a full second below the limit before calling it settled.
    result.settle = Math.max(...parts.map(part => {
      const n = part.findLastIndex(m => db(m.gain) > -30) + 1;
      return n + 4 <= part.length ? n / 4 : Infinity;
    }));
  }
  return result;
}

export function analyze({ a, b, spec, seed, cancel }) {
  const [heard, sent] = unpack(a);
  const [played, mic] = unpack(b);
  const start = spec.double ? 3 : .4;
  const end = spec.double ? 10.6 : 8;
  const ref = downsample(nearSignal(spec, seed));
  if (heard.length < (end + 1.2) * rate || played.length < (end + 1.2) * rate) throw Error('Short capture');
  if (detected(match(sent, played, start, 26)).length < 20) throw Error('Missing A at B');
  if (detected(match(ref, heard, end, 4)).length < 2) throw Error('Missing final B phrase at A');
  const result = score(match(sent, heard, start, 26), spec, cancel);
  if (spec.double) {
    const solo = match(ref, heard, .4, 8);
    const both = match(ref, heard, 5, 8);
    if (detected(solo).length < 6) throw Error('Missing solo reference at A');
    result.loss = level(solo) - level(both);
    result.kept = detected(both).length;
    result.micKept = detected(match(ref, mic, 5, 8)).length;
  }
  return result;
}
if (parentPort) parentPort.postMessage(analyze(workerData));
