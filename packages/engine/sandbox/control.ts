// The two layouts of control (rule 10 of ./wire) in one place: what the page writes into a tick of
// the visitor's holder, their keys and whether they stand, and what it reads out of a program's `ctl`; and the
// doors of a block whose walls are solid (rule 12). The page and the tests write and read them with this one
// text. It imports the wire and nothing else.

import { CONTROL, CTL, DOOR, KEY_BITS, KEY_CODES, MAX_DOORS, TICK } from './wire';

/** A door of a block whose walls are solid, in the block's frame, as it passed the gate (`DOOR` of ./wire). */
export interface Door {
  /** The wall it is in: 0 is the one at +x, 1 at -x, 2 at +z and 3 at -z. */
  face: 0 | 1 | 2 | 3;
  /** Where its middle is along its wall, from the wall's middle: along z in the walls at +x and -x, along x in the others. */
  at: number;
  /** Its opening, which stands on the ground. */
  width: number;
  height: number;
  /** Where the feet of whoever walks into it arrive, and which way they face then. */
  arrive: [number, number, number];
  yaw: number;
}

/** The doors of a `world` item that passed the gate; what is not a door's worth of numbers is no door. */
export function readDoors(flat: readonly number[] | undefined): Door[] {
  const doors: Door[] = [];
  if (!Array.isArray(flat)) return doors;
  for (let at = 0; at + DOOR.LENGTH <= flat.length && doors.length < MAX_DOORS; at += DOOR.LENGTH) {
    const n = (k: number): number => (Number.isFinite(flat[at + k]) ? flat[at + k] : 0);
    const face = n(DOOR.FACE);
    if (face !== 0 && face !== 1 && face !== 2 && face !== 3) continue;
    doors.push({ face, at: n(DOOR.AT), width: n(DOOR.WIDTH), height: n(DOOR.HEIGHT), arrive: [n(DOOR.X), n(DOOR.Y), n(DOOR.Z)], yaw: n(DOOR.YAW) });
  }
  return doors;
}

/** What the page gives a program of its visitor, and what the visitor steers and presses, for the ticks from now on. */
export interface Given {
  /** `CONTROL.HELD`: 0, the program does not hold the visitor; 1, it does; 2, repeated silences ended control for this visit. */
  held: 0 | 1 | 2;
  /** x to the visitor's right, y forwards, each -1 to 1. */
  move: readonly [number, number];
  /** The names of `KEY_CODES` that are down. A name that is none of them is not told. */
  keys: ReadonlySet<string>;
  /** Whether the visitor stands on something: not in a jump, a fall or in flight. */
  grounded: boolean;
}

/** Nothing is given and nothing is pressed, by somebody who stands there. */
export const NOTHING: Given = Object.freeze({ held: 0, move: Object.freeze([0, 0] as const), keys: new Set<string>(), grounded: true });

/** What a program asks of its visitor, as it passed the gate, in the interior's frame. It is written over at the next answer: read it, do not keep it. */
export interface Asked {
  /** Where the visitor's feet are to stand, at most `EXIT_MARGIN` past a wall, and their yaw, -PI to PI. */
  player: { position: [number, number, number]; yaw: number };
  /** Where the picture is drawn from, inside the box: the place, the turn (1 long) and the field of view in degrees (`CTL_FOV`). */
  view: { position: [number, number, number]; rotation: [number, number, number, number]; fov: number };
}

/** How long a program may leave its ticks unanswered before it counts as silent, and the most that one frame of the page counts towards it (a long frame of the page's own is not the program's silence), in milliseconds. */
export const CONTROL_SILENCE_MS = 250;
export const QUIET_FRAME_MS = 50;

/** The stick's steps: a move goes down in parts of 1/32. */
const MOVE_STEPS = 32;

/** Writes the floats of `TICK.CONTROL` and `TICK.GROUNDED`. A move that is no number is 0, and one longer than 1 is made 1 long. */
export function writeGiven(f: Float32Array, given: Given): void {
  const at = TICK.CONTROL;
  f[at + CONTROL.HELD] = given.held;
  f[TICK.GROUNDED] = Number(given.grounded);
  const x = Number.isFinite(given.move[0]) ? given.move[0] : 0;
  const y = Number.isFinite(given.move[1]) ? given.move[1] : 0;
  const longest = Math.max(1, Math.hypot(x, y));
  f[at + CONTROL.MOVE] = Math.trunc((x / longest) * MOVE_STEPS) / MOVE_STEPS;
  f[at + CONTROL.MOVE + 1] = Math.trunc((y / longest) * MOVE_STEPS) / MOVE_STEPS;
  f.fill(0, at + CONTROL.KEYS, at + CONTROL.LENGTH);
  KEY_CODES.forEach((code, bit) => {
    if (given.keys.has(code)) f[at + CONTROL.KEYS + Math.floor(bit / KEY_BITS)] += 2 ** (bit % KEY_BITS);
  });
}

/** Reads a `ctl` that passed the gate into `into`, and gives it. */
export function readAsked(ctl: Float32Array, into: Asked): Asked {
  const { player, view } = into;
  for (let k = 0; k < 3; k += 1) {
    player.position[k] = ctl[CTL.PLAYER + k];
    view.position[k] = ctl[CTL.CAMERA + k];
  }
  player.yaw = ctl[CTL.YAW];
  for (let k = 0; k < 4; k += 1) view.rotation[k] = ctl[CTL.ROTATION + k];
  view.fov = ctl[CTL.FOV];
  return into;
}
