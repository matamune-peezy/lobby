// The host half of a block's program in a tab: what `HostProgram` (../../sandbox/hostside) is to a host in Node.
//
// It runs where every program of this page runs, in a sandboxed frame with no origin and no network
// (../../sandbox/sandboxes), under the rules of the other role: the gate holds what it says to what a host half
// may say. It has sandboxes and a gate of its own beside those of the blocks that are visited, since a gate is
// told frames and a half has none: its ticks come from the host's world, whether or not the page is drawn.
//
// A child process that hangs is killed. Here the frame is removed instead, after the same times, and the world
// starts the half again as it does there. What cannot be had here is a cap on memory: an author's own program
// can take their own tab down, and the crash guard then leaves it out for ten minutes.

import { workerSource } from '../../sandbox/inside/index';
import { createSandboxes } from '../../sandbox/sandboxes';
import type { RuntimeHost } from '../../sandbox/sandboxes';
import { LIMITS, PLAYER, TICK } from '../../sandbox/wire';
import { HALF_TICK_MS } from '../host/HostProgramRules';
import type { Half, HalfEvents, HalfProgram } from '../../systems/HostPrograms';

/** How long a half may take from its start until its `init` has returned, and how long a tick may go unanswered, in milliseconds: as at a host in Node. */
const BUILT_MS = 60_000;
const ANSWER_MS = 2_000;

/** The name of the one sandbox, and whom the crash guard marks for it. */
const HALF = 'own-half';

/** The sandbox of the half that runs and its gate. They are made with the first half and serve all after it: a person hosts one block, and its halves come one after the other. */
let sandboxes: RuntimeHost | undefined;

/** Starts a host half in this page (`HostProgramsOptions.start`). It throws if the crash guard leaves the program out for now. */
export function tabHalf(program: HalfProgram, on: HalfEvents): Half {
  const boxes = (sandboxes ??= createSandboxes(LIMITS, 'webgpu', {
    gate: () => new Worker(new URL('../../sandbox/gate.ts', import.meta.url), { type: 'module' }),
    workerSource,
    role: 'host',
  }));
  let over = false;
  let built = false;
  /** Whether the half says something of its things: the gate hands that on with every answer, and once as null when it ends. */
  let speaks = false;
  /** The last tick that was sent, and for how many milliseconds of ticks none was answered. A computer that slept meanwhile ticked no ticks. */
  let sent = 0;
  let silent = 0;

  const end = (): void => {
    over = true;
    clearInterval(pump);
    clearTimeout(clock);
  };
  const giveUp = (message: string): void => {
    if (over) return;
    end();
    boxes.close(HALF);
    on.ended('time', message);
  };

  boxes.onbatch = (batch) => {
    if (over) return;
    for (const { level, text } of batch.logs) on.log(level, text);
    for (const { kind, message, file, line } of batch.fails) on.log(2, `${kind}: ${message}${file ? ` (${file}:${line ?? 0})` : ''}`);
    for (const { kind, message } of batch.reports) on.log(1, `${kind}: ${message}`);
    for (const said of batch.out) {
      if (said.t === 'send') on.sends([{ name: said.name, json: said.json, to: said.to }]);
      else if (said.t === 'claim') on.claims([said]);
      else if (said.t === 'share') on.share({ set: said.set, del: said.del });
      else if (said.t === 'store') on.store(said.list);
      else if (said.t === 'declare') on.declares(said);
      else if (said.t === 'fetch') on.asks(said.id, { url: said.url, method: said.method, headers: said.headers, body: said.body });
      else if (said.t === 'past') on.past({ clear: said.clear, list: said.list });
    }
    if (batch.tick > 0) {
      silent = 0;
      if (batch.own !== null || speaks) {
        speaks = batch.own !== null;
        on.own(batch.tick, batch.own);
      }
    }
    if (batch.built && !built) {
      built = true;
      clearInterval(pump);
      clearTimeout(clock);
      on.built();
    }
  };
  boxes.onended = (_host, why, message) => {
    if (over) return;
    end();
    on.ended(why, message);
  };

  const files = program.files.map(([path, bytes]): [string, Uint8Array] => [path, bytes.slice()]);
  // The gate hands a batch on at a frame alone, and nobody ticks the half before it is built.
  const pump = setInterval(() => boxes.frame(0, null, new Float32Array(TICK.LENGTH)), HALF_TICK_MS);
  const clock = setTimeout(() => giveUp(`its init had not returned after ${BUILT_MS / 1000} seconds`), BUILT_MS);
  if (!boxes.open(HALF, HALF, { main: program.main, files }, program.size, { outside: false, init: true, name: new Uint8Array(32), saved: program.saved })) {
    end();
    throw new Error('it is left out for ten minutes, since this tab or one before it ended while it ran');
  }
  boxes.enter(HALF);

  return {
    tick(n, time, delta, players, near) {
      if (over) return;
      if (sent > 0) silent += Math.min(delta * 1000, 2 * HALF_TICK_MS);
      if (silent > ANSWER_MS) return giveUp(`it had not answered a tick for ${ANSWER_MS / 1000} seconds`);
      sent = n;
      const floats = new Float32Array(TICK.OTHERS + 1 + players.length);
      floats[TICK.TIME] = time;
      floats[TICK.DELTA] = delta;
      floats[TICK.HEAD_ROTATION + 3] = 1;
      floats[TICK.OTHERS] = players.length / PLAYER.LENGTH;
      floats.set(players, TICK.OTHERS + 1);
      boxes.frame(n, HALF, floats, near.length ? near.map((one) => ({ ...one, moment: Infinity })) : undefined);
    },
    things(shape, list) {
      boxes.net(HALF, { t: 'things', shape, list });
    },
    event(name, from, json) {
      boxes.net(HALF, { t: 'event', name, from, json });
    },
    fetched(id, answer) {
      if (!over) boxes.net(HALF, { t: 'fetched', id, ...answer });
    },
    stop() {
      if (over) return;
      end();
      boxes.close(HALF);
    },
  };
}
