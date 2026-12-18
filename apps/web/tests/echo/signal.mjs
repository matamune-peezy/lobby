// Independent repeatable noise excitations with a voice-like spectral tilt,
// moving resonances and irregular syllables. No looping waveform for the matcher.
export const rate = 48000;

export function speech(seed, seconds) {
  const data = new Float32Array(rate * seconds);
  let low = 0, high = 0, until = 0, start = 0, color;
  const random = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
  for (let i = 0; i < data.length; i++) {
    if (i >= until) {
      start = i;
      until = i + Math.floor(rate * (.14 + random() * .16));
      color = .09 + random() * .22;
    }
    low += color * (random() * 2 - 1 - low);
    high += .032 * (low - high);
    const level = Math.max(0, Math.sin(Math.PI * 1.1 * (i - start) / (until - start)));
    data[i] = (low - high) * Math.sqrt(level) * .91;
  }
  return data;
}

export function nearSignal(spec, seed) {
  // Prove the return path is live even when the packet gate sends no echo.
  const end = spec.double ? 10.6 : 8;
  const data = new Float32Array(rate * (end + 1.5));
  data.set(speech(seed + 20000, 1), rate * end);
  if (spec.double) {
    const words = speech(seed + 10000, 2);
    data.set(words, .4 * rate);
    data.set(words, 5 * rate);
  }
  if (spec.noise) {
    for (let i = 0; i < rate * end; i++) {
      seed = Math.imul(1103515245, seed) + 12345 >>> 0;
      data[i] += (seed / 2147483648 - 1) * .045;
    }
  }
  return data;
}
