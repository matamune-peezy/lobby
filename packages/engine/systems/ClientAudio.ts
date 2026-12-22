import { System } from './System';

const gestures = ['pointerdown', 'pointerup', 'keydown', 'touchend', 'click'];

/** The page's sound graph. A block's scene has its own separate context. It is suspended while nobody
 * wants it, since a running context costs about 1% of a core even in silence.
 */
export class ClientAudio extends System {
  context?: AudioContext;
  master?: GainNode;
  voice?: GainNode;
  readonly #wants = new Set<string>();

  override init(): void {
    if (typeof AudioContext === 'undefined') return;
    try {
      const ctx = new AudioContext();
      this.context = ctx;
      // A page that may play sound starts it running.
      void ctx.suspend().catch(() => {});
      this.master = ctx.createGain();
      this.voice = ctx.createGain();
      this.voice.connect(this.master).connect(ctx.destination);
      // An early gesture can fail, and a running context can be suspended again.
      for (const event of gestures) document.addEventListener(event, this.unlock, true);
    } catch {
      this.destroy();
    }
  }

  /** Has it run for as long as anybody (`who`) wants it to. */
  want(wanted: boolean, who = 'voice'): void {
    const was = this.#wants.size > 0;
    if (wanted) this.#wants.add(who);
    else this.#wants.delete(who);
    if (was === this.#wants.size > 0) return;
    wanted = !was;
    // Whatever its state says: the change before this one may still be under way.
    void (wanted ? this.context?.resume() : this.context?.suspend())?.catch(() => {});
  }

  readonly unlock = (): void => {
    const ctx = this.context;
    if (ctx && this.#wants.size && ctx.state !== 'running' && ctx.state !== 'closed') void ctx.resume().catch(() => {});
  };

  override destroy(): void {
    if (!this.context) return;
    for (const event of gestures) document.removeEventListener(event, this.unlock, true);
    void this.context.close().catch(() => {});
    this.context = undefined;
  }
}

declare module '../World' {
  interface Systems { audio: ClientAudio }
}
