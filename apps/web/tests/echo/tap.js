// Side tap only. Copy mono, 8 samples at a time, on the same render
// clock for the microphone and the signal going to the speakers.
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const data = new Float32Array(32);
    for (let channel = 0; channel < 2; channel++) {
      const samples = inputs[channel][0];
      if (samples) for (let i = 0; i < 128; i++) data[2 * (i >> 3) + channel] += samples[i] / 8;
    }
    this.port.postMessage(data, [data.buffer]);
    return true;
  }
}
registerProcessor('tap', Tap);
