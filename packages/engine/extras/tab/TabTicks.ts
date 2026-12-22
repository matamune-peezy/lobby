// A clock that goes on in a tab nobody looks at, for a host that runs in one (./TabHost) and for the page's own world
// while the page is hidden (../../systems/ClientGraphics).
//
// Chromium holds the timers of a hidden page to one a second, where a block's host half is promised twenty
// ticks, and leaves the timers of workers alone. So a worker keeps the time (./TabTicksWorker.js) and the
// page ticks when it says so. A browser that does not run the worker has the page's own timers do.

import type { Ticks } from '../../systems/HostTicker';

/** A worker's clock. Each call starts a worker of its own, which ends when the clock is stopped. */
export const tabTicks: Ticks = (everyMs, tick) => {
  let timer: ReturnType<typeof setInterval> | undefined;
  let worker: Worker | undefined;
  let stopped = false;
  const fallBack = (): void => {
    worker?.terminate();
    worker = undefined;
    if (!stopped) timer ??= setInterval(tick, everyMs);
  };
  try {
    worker = new Worker(new URL('./TabTicksWorker.js', import.meta.url), { type: 'module' });
    worker.onerror = fallBack;
    worker.onmessage = () => {
      // Answered before the tick, so that one that throws does not stop the clock.
      worker?.postMessage('next');
      tick();
    };
    worker.postMessage(everyMs);
  } catch {
    fallBack();
  }
  return () => {
    stopped = true;
    clearInterval(timer);
    worker?.terminate();
  };
};
