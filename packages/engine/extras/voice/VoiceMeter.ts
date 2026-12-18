/** RMS on normalized samples. Tune this with real microphones. */
const SPEECH = 0.01;

/** Says how loud a source is, and whether somebody speaks there or did within the last `hold` milliseconds. */
export class Meter {
  readonly #source: AudioNode;
  readonly #analyser: AnalyserNode;
  readonly #buffer = new Float32Array(512);
  readonly #hold: number;
  #until = 0;
  level = 0;

  constructor(context: AudioContext, source: AudioNode, hold: number) {
    this.#source = source;
    this.#hold = hold;
    this.#analyser = context.createAnalyser();
    this.#analyser.fftSize = this.#buffer.length;
    source.connect(this.#analyser);
  }

  speaking(now: number): boolean {
    this.#analyser.getFloatTimeDomainData(this.#buffer);
    let sum = 0;
    for (const value of this.#buffer) sum += value * value;
    const rms = Math.sqrt(sum / this.#buffer.length);
    this.level = Math.min(1, Math.sqrt(rms * 4));
    if (rms >= SPEECH) this.#until = now + this.#hold;
    return now < this.#until;
  }

  destroy(): void {
    this.#source.disconnect();
    this.#analyser.disconnect();
  }
}
