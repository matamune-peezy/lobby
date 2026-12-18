// The clock of a world that has no frame to draw. A page ticks its world from its frame callback; a host
// has none, so this system ticks the world from a timer. It needs nothing but `setTimeout` and the clock
// the world itself reads, which a tab has as Node does. A tab nobody looks at has its timers held to one a
// second, though, so a host in a tab hands in a clock of its own (`ticks`, ../extras/tab/TabTicks).

import { System } from './System';
import type { WorldOptions } from '../World';

/** How long the ticker waits between two ticks if it is told nothing else, in milliseconds: ten ticks a second. */
export const TICK_MS = 100;

/** A clock: calls `tick` about every `everyMs` milliseconds, never from within this call, until what it returns is called. */
export type Ticks = (everyMs: number, tick: () => void) => () => void;

/**
 * Ticks the world again and again from the moment the world has started until it is destroyed. A tick is
 * given the time of `performance.now()`, as `World.tick` takes it, and the next one is waited for from the
 * moment a tick begins: `tickMs` of the world's options, or `TICK_MS`. A timer is not exact and a tick takes
 * time of its own, so the ticks come a little further apart than that, and the world's `delta` says by how
 * much.
 *
 * A throw from a tick is not caught: it comes out of the timer, where the platform makes of it what it
 * makes of any throw nobody caught. The next tick is waited for all the same.
 */
export class HostTicker extends System {
  #everyMs = TICK_MS;

  /** The wait that runs, if one does. */
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** The clock the world was given, and what stops it. */
  #ticks: Ticks | undefined;
  #stop: (() => void) | undefined;

  /** Takes `tickMs` and `ticks`, if the world was given them. */
  override init(options: WorldOptions): void {
    if (options.tickMs !== undefined) this.#everyMs = options.tickMs;
    this.#ticks = options.ticks;
  }

  /** Begins to wait for the first tick. No tick runs before every system has started. */
  override start(): void {
    if (this.#ticks) this.#stop = this.#ticks(this.#everyMs, () => this.world.tick(performance.now()));
    else this.#wait();
  }

  /** Stops ticking: the wait that runs is given up, and no tick follows. */
  override destroy(): void {
    this.#stop?.();
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #wait(): void {
    this.#timer = setTimeout(() => {
      // The next wait is set up first, so that a tick that throws does not end the ticking, and a tick that
      // destroys the world finds the wait to give up.
      this.#wait();
      this.world.tick(performance.now());
    }, this.#everyMs);
  }
}

declare module '../World' {
  interface Systems {
    ticker: HostTicker;
  }
  interface WorldOptions {
    /** How long the `HostTicker` waits between two ticks, in milliseconds. `TICK_MS` if left out. */
    tickMs?: number;
    /** The clock the `HostTicker` goes by in place of the platform's timers. */
    ticks?: Ticks;
  }
}
