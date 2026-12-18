// The first picture is usable once the stage has drawn the initial neighbourhood.
// Later edits, movement and reconnections stream into the running world.
import type { WorldOptions } from '../World';
import { System } from './System';

// A disconnected authority must not hold up a world that another can show.
// A connected one is always allowed to finish its actual delivery.
const JOIN_GRACE_SECONDS = 2.5;

export class ClientArrival extends System<{ progress: [percent: number]; ready: [] }> {
  readonly #parts = new Map<string, number>();
  #firstConnection?: number;
  #safe = false;
  progress = 0;
  ready = false;

  init(options: WorldOptions): void {
    this.#safe = !!options.safemode;
    if (this.#safe) return;
    const { network } = this.world;
    network.on('skylineProgress', (node, percent) => {
      if (!this.ready) this.#parts.set(node, percent);
    });
    // It never connects then, and the reason stands in the panel: the world opens without previews.
    network.on('failed', () => { this.#safe = true; });
    network.on('nodeLost', (_reason, node) => this.#parts.delete(node));
  }

  // Network events can arrive between frames. Wait through the stage's
  // postLateUpdate and the renderer's commit before announcing readiness.
  postTick(): void {
    if (this.ready) return;
    let percent = 100;
    if (!this.#safe) {
      const nodes = this.world.network.nodes();
      if (!nodes.some(node => node.ready)) return;
      this.#firstConnection ??= this.world.time;
      const wait = this.world.time - this.#firstConnection < JOIN_GRACE_SECONDS;
      let total = 0, received = 0;
      for (const node of nodes) {
        if (node.ready) received += this.#parts.get(node.id) ?? 0;
        // In a world with areas a node that arbitrates no ground near the person is not connected to, nor waited for.
        if (node.ready || (wait && !node.retired && node.wanted !== false)) total++;
      }
      percent = Math.floor(received / total);
    }
    // The set of reporting nodes may change without moving the animation backwards.
    if (percent > this.progress) {
      this.progress = percent;
      this.emit('progress', percent);
    }
    if (percent === 100) {
      this.ready = true;
      this.#parts.clear();
      this.emit('ready');
    }
  }
}

declare module '../World' {
  interface Systems {
    arrival: ClientArrival;
  }
}
