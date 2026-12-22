// The mounts everybody has, which is a motorbike: how each looks (./MountDesign) and how it goes (./MountRides), as anybody
// would write their own, which begins with one of these. Every page has them, so one can be told of by its name in `KIT`
// where a statement has no room.
import { motorbike as ride } from './MountRides';

type Source = Record<string, unknown>;

const look: Source = {
  parts: [
    ['front', '#ff8a2b', 'wheel', 0, -580, -120, 320, 130],
    ['body', '#ff8a2b', 'wheel', 0, 330, 620, 330, 190],
    ['front', '#8c96a6', 'tube', 90, -580, -120, 90, 60, 60, 30, 30, 6, 'mirror'],
    ['front', '#d5273a', 'hull', 0, -210, -300, 120, 30, 0, -190, 20, 160, 60],
    ['front', '#d5273a', 'hull', 0, 30, -200, 180, 150, 0, 90, 60, 320, 230],
    ['front', '#e8f4ff', 'oval', 0, 30, -210, 160, 90, 60, 8, 4, 'glow'],
    ['front', '#24384f', 'hull', 0, 150, -130, 140, 30, 0, 260, 30, 240, 60],
    ['front', '#1c1f27', 'tube', 70, 100, 80, 350, 90, 170, 20, 20, 6, 'mirror'],
    ['body', '#d5273a', 'hull', 0, 810, -460, 300, 200, 0, 810, 50, 220, 170],
    ['body', '#d5273a', 'hull', 140, 690, -520, 60, 260, 130, 520, -40, 60, 220, 'mirror'],
    ['body', '#ff8a2b', 'tube', 180, 680, -500, 170, 520, -40, 10, 10, 4, 'mirror', 'glow'],
    ['body', '#f4efe4', 'hull', 0, 900, -470, 80, 40, 0, 890, 40, 60, 30],
    ['body', '#3b414e', 'hull', 0, 540, -420, 200, 300, 0, 530, 240, 260, 400],
    ['body', '#8c96a6', 'tube', -170, 520, 110, 170, 520, 110, 130, 130, 10],
    ['body', '#1c1f27', 'hull', 0, 370, -440, 140, 100, 0, 300, 260, 260, 140],
    ['body', '#8c96a6', 'tube', 140, 420, 160, 140, 330, 640, 50, 30, 6, 'mirror'],
    ['body', '#1c1f27', 'hull', 0, 820, 40, 240, 90, 0, 860, 440, 220, 70],
    ['body', '#d5273a', 'hull', 0, 800, 200, 220, 100, 0, 940, 840, 100, 60],
    ['body', '#ff2038', 'box', 0, 940, 850, 180, 40, 20, 'glow'],
    ['body', '#8c96a6', 'tube', 170, 400, 100, 200, 560, 760, 40, 60, 8, 'mirror'],
  ],
  joints: { front: [0, 900, -620] },
  moves: [
    ['body', 'roll', 'turn', 48],
    ['body', 'pitch', 'push', 10],
    ['body', 'pitch', 'brake', -6],
    ['front', 'yaw', 'slide', -30],
    ['front', 'yaw', 'turn', 8],
  ],
  rider: { seat: [0, 860, 240], hands: ['front', 300, 130, 230], feet: ['body', 190, 430, 300] },
};

export interface Kind { name: string; look: Source; ride: string; help: string }

export const motorbike: Kind = {
  name: 'Motorbike', look, ride,
  help: 'Shift is full throttle. Space does the tricks: hold it in a turn to drift, and let go for a kick; hold it straight on to pull the front wheel up; hold it on the brake to stand on the front wheel. Pulling back (S) with W down lifts the front too, also into a turn.',
};

/** Every one of them by the name that a statement says in place of a look. Those names are on the wire. */
export const KIT = { motorbike };
export type KindName = keyof typeof KIT;
export const isKind = (name: unknown): name is KindName => typeof name === 'string' && Object.hasOwn(KIT, name);

/** How a mount looks, as its owner reads it: a part, a move or a joint on each line. */
export function mountText(source: Source): string {
  const line = (value: unknown) => JSON.stringify(value).replace(/,/g, ', ').replace(/":/g, '": ');
  const field = (value: unknown): string => {
    if (Array.isArray(value)) return value.length ? `[\n${value.map(one => '    ' + line(one)).join(',\n')}\n  ]` : '[]';
    const entries = Object.entries(value as object);
    return entries.length ? `{\n${entries.map(([key, one]) => `    ${JSON.stringify(key)}: ${line(one)}`).join(',\n')}\n  }` : '{}';
  };
  return `{\n${Object.entries(source).map(([key, value]) => `  ${JSON.stringify(key)}: ${field(value)}`).join(',\n')}\n}\n`;
}
