// How a mount looks, as a file: its `parts`, how it moves by itself (`moves`) and where its rider holds on (`rider`). It
// is data and never code. How it goes is code (./MountRides), and stays with the rider.
//
// WHAT THE NETWORK ALLOWS decides what is in here, and what is not:
//
//   * A look is sent once, when somebody gets on, beside their avatar: `MOUNT_BYTES`, in a statement of 2048 bytes that
//     may be changed once a second. Where the avatar leaves no room for it, the mount everybody knows is named instead.
//   * From then on there is only the pose that walking sends too, some 30 bytes: where, how fast, which way they
//     face and where their head is. It goes out 8 times a second within 32 m, 4 times within 80 m and once beyond (shared/proto/src/pace.rs),
//     and is drawn 1.5 such intervals late. Beyond the people one is joined with there is a place and a speed alone,
//     twice a second, and no mount at all.
//   * So what others are to see is either in the look, or follows from the pose. That costs nothing, and is most of it:
//     lean, wheels, springs, steering, the rider's hands, feet and weight (./Mount), tyre marks, smoke, sparks and light
//     (./MountEffects) and the sound (./MountSound). Every page works these out for itself.
//   * How far the front is up (`me.pitch`) follows from none of that but the head, which goes back over the rear wheel
//     with it: from there everybody has the angle again (`rearOf` in ./Mount), and it costs nothing either.
//   * What does neither cannot be seen by others: anything shorter than an eighth of a second, a state that only the
//     ride's code knows, a horn. That would take a few bytes in every pose, and a new version of it.
//
// Shapes are bought by the byte, so a part says as much as it can: a `wheel` is 7 bytes and comes with its tyre, rim and
// spokes, is turned by the way it goes and sprung.
import * as THREE from 'three';
import { drawShape, packShape, shapes as plain3d, sizes as plainSizes } from './AvatarDesign';
import { JOINTS, type JointName } from './AvatarSkeleton';
import { GLOW, MATTE, MeshWriter } from './AvatarWriter';

/** 428 base64 characters. An avatar of up to about 740 of its 900 bytes leaves room for them beside the longest name. */
export const MOUNT_BYTES = 320;
export const MOUNT_TRIANGLES = 2000;
/** Joints besides the body, wheels, and colours that one may have. */
export const MOUNT_JOINTS = 7;
export const MOUNT_WHEELS = 4;
export const MOUNT_COLORS = 15;
/** Lengths are multiples of this many millimetres. */
const UNIT = 10;
/** Angles, and how far a `lift` goes, are kept in steps of this. */
const STEP = 2;
const RUBBER = 0x15171c;
const STEEL = 0x59616f;

// The places in these are on the wire: append only.
export const AXES = ['pitch', 'yaw', 'roll', 'lift'] as const;
export const DRIVERS = ['time', 'distance', 'speed', 'push', 'brake', 'turn', 'slide'] as const;
const SHAPES = [...plain3d, 'wheel', 'hull'];
const SIZES = [...plainSizes, 5, 10];

/** `joint` turns about `axis`, or rises by it, by `amount` degrees or millimetres of what `driver` says. */
export interface Move {
  joint: number;
  axis: typeof AXES[number];
  driver: typeof DRIVERS[number];
  amount: number;
}

/** A wheel on `joint`, with its hub `at` metres from it. Its own joint is number `bone`. */
export interface Wheel {
  joint: number;
  bone: number;
  at: THREE.Vector3;
  radius: number;
  width: number;
}

/** A part that shines, by its middle from its joint: a head lamp if it is in front, a tail lamp if it is behind. */
export interface Lamp {
  joint: number;
  at: THREE.Vector3;
  color: THREE.Color;
  size: number;
}

/** Where a rider's right hand or foot goes, in metres from a joint. The left one goes to the other side. */
export interface Hold {
  joint: number;
  at: THREE.Vector3;
}

export interface MountDesign {
  code: string;
  bytes: number;
  triangles: number;
  geometry: THREE.BufferGeometry;
  /** Where each joint rests, in metres. The first is the body, which carries the others and the rider. */
  joints: THREE.Vector3[];
  moves: Move[];
  wheels: Wheel[];
  lamps: Lamp[];
  seat: THREE.Vector3;
  hands?: Hold;
  feet?: Hold;
  /** The rider's joints that the file sets, in radians, over how one sits astride. */
  held: [JointName, number, number, number][];
}

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function known(value: Record<string, unknown>, keys: string[], where: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`Unknown field ${key} in ${where}. Use ${keys.join(', ')}.`);
}

function choice(value: unknown, of: readonly string[], what: string): number {
  const index = of.indexOf(value as string);
  if (index < 0) throw new Error(`Choose ${what} from ${of.join(', ')}.`);
  return index;
}

function ranged(value: unknown, from: number, to: number, what: string): number {
  if (typeof value !== 'number' || !(value >= from && value <= to)) throw new Error(`${what} is a number from ${from} to ${to}.`);
  return value;
}

/** Packs three numbers in steps of `unit`, and gives them as they are after that. */
function three(bytes: number[], value: unknown, unit: number, what: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${what} is three numbers.`);
  return value.map(n => {
    const step = Math.round(ranged(n, -127 * unit, 127 * unit, what) / unit);
    bytes.push(step & 255);
    return step * unit;
  }) as [number, number, number];
}

const metres = (of: readonly number[]) => new THREE.Vector3().fromArray(of).multiplyScalar(0.001);

/** A tyre with a rounded tread, a rim in the part's colour, five spokes and a hub, about its own middle. */
function drawWheel(writer: MeshWriter, bone: number, center: THREE.Vector3, dye: number, radius: number, width: number, surface: number): void {
  const SIDES = 20, half = width / 2;
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  // Across the tyre, from one side to the other: how far out, how far across, and which way that faces.
  const across = [[0.72, 0.7, 0.1, 1], [0.88, 1, 0.45, 0.9], [0.98, 0.55, 0.95, 0.4], [0.98, -0.55, 0.95, -0.4], [0.88, -1, 0.45, -0.9], [0.72, -0.7, 0.1, -1]];
  let first = -1;
  for (const [out, side, up, over] of across) {
    let start = -1;
    for (let i = 0; i <= SIDES; i++) {
      const angle = (i / SIDES) * Math.PI * 2, y = Math.cos(angle), z = Math.sin(angle);
      const at = writer.add(point.set(side * half, y * out * radius, z * out * radius).add(center), normal.set(over, y * up, z * up).normalize(), RUBBER, bone, 1, MATTE);
      if (start < 0) start = at;
      if (i && first >= 0) {
        const [a, b, c, d] = [first + i - 1, first + i, start + i - 1, start + i];
        writer.triangle(a, c, b);
        writer.triangle(b, c, d);
      }
    }
    first = start;
  }
  const on = (x: number, out: number, angle: number): [number, number, number] =>
    [center.x + x, center.y + Math.cos(angle) * out * radius, center.z + Math.sin(angle) * out * radius];
  for (const side of [1, -1]) {
    const x = side * half * 0.72;
    for (let i = 0; i < SIDES; i++) {
      const [a, b] = [i, i + side].map(n => (n / SIDES) * Math.PI * 2);
      writer.patch(dye, bone, [on(x, 0.62, a), on(x, 0.62, b), on(x, 0.74, b), on(x, 0.74, a)], 1, surface);
    }
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * Math.PI * 2, wide = 0.13 * side;
      writer.patch(STEEL, bone, [on(x * 0.8, 0.16, angle - wide * 2), on(x * 0.8, 0.16, angle + wide * 2), on(x * 0.8, 0.64, angle + wide), on(x * 0.8, 0.64, angle - wide)]);
    }
    for (let i = 0; i < 8; i++) {
      const [a, b] = [i, i + side].map(n => (n / 8) * Math.PI * 2);
      writer.patch(STEEL, bone, [[center.x + x, center.y, center.z], on(x, 0.2, a), on(x, 0.2, b)], 1.3);
    }
  }
}

/** A body with bevelled edges from one end to the other, each `x, y, z, width, height`: a tank, a tail, a fairing. */
function drawHull(writer: MeshWriter, joint: number, origin: THREE.Vector3, dye: number, args: number[], surface: number, fail: (why: string) => never): void {
  if (Math.min(args[3], args[4], args[8], args[9]) < 0 || args[2] === args[7]) fail('the ends of a hull are apart along z, and no size is below 0.');
  const ends = args[2] < args[7] ? [args.slice(0, 5), args.slice(5)] : [args.slice(5), args.slice(0, 5)];
  const [front, back] = ends.map(([x, y, z, w, h]) => {
    const cut = Math.min(w, h) * 0.28;
    return [[w / 2 - cut, h / 2], [w / 2, h / 2 - cut], [w / 2, cut - h / 2], [w / 2 - cut, -h / 2], [cut - w / 2, -h / 2], [-w / 2, cut - h / 2], [-w / 2, h / 2 - cut], [cut - w / 2, h / 2]]
      .map(([across, up]) => metres([x + across, y + up, z]).add(origin).toArray());
  });
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    // What faces down is a little darker.
    const shade = i > 1 && i < 5 ? 0.72 : 1;
    writer.patch(dye, joint, [front[j], front[i], back[i], back[j]], shade, surface);
    if (i > 1) {
      writer.patch(dye, joint, [front[0], front[i - 1], front[i]], 1, surface);
      writer.patch(dye, joint, [back[0], back[i], back[i - 1]], 1, surface);
    }
  }
}

/** Checks a mount and makes what it is drawn from. Whatever a peer sends goes through here too. */
export function compileMount(source: unknown): MountDesign {
  if (!plain(source)) throw new Error('Expected an object with parts.');
  known(source, ['parts', 'joints', 'moves', 'rider'], 'the mount');
  const { parts, joints = {}, moves = [], rider = {} } = source;
  if (!Array.isArray(parts) || !parts.length) throw new Error('Expected a nonempty array of parts.');
  if (!plain(joints) || !Array.isArray(moves) || !plain(rider)) throw new Error('joints and rider are objects, and moves is an array.');
  known(rider, ['seat', 'hands', 'feet', 'joints'], 'rider');
  const { seat = [0, 0, 0], joints: posed = {} } = rider;
  if (!plain(posed)) throw new Error('The joints of rider are an object.');
  const names = ['body', ...Object.keys(joints)];
  if (names.length > MOUNT_JOINTS + 1 || 'body' in joints) throw new Error(`Name at most ${MOUNT_JOINTS} joints besides body.`);

  const bytes = [1];
  const saddle = three(bytes, seat, UNIT, 'The seat');
  bytes.push((names.length - 1) | (rider.hands ? 8 : 0) | (rider.feet ? 16 : 0), moves.length, Object.keys(posed).length);
  const hold = (value: unknown, what: string): Hold | undefined => {
    if (!value) return;
    if (!Array.isArray(value) || value.length !== 4) throw new Error(`${what} of rider are at [joint, x, y, z].`);
    const joint = choice(value[0], names, `the joint of ${what}`);
    bytes.push(joint);
    return { joint, at: metres(three(bytes, value.slice(1), UNIT, what)) };
  };
  const hands = hold(rider.hands, 'hands'), feet = hold(rider.feet, 'feet');
  const rests = [new THREE.Vector3(), ...Object.entries(joints).map(([name, at]) => metres(three(bytes, at, UNIT, `The joint ${name}`)))];

  const compiled = moves.map((move, index): Move => {
    if (!Array.isArray(move) || move.length !== 4) throw new Error(`Move ${index + 1} is [joint, axis, driver, amount].`);
    const joint = choice(move[0], names, `the joint of move ${index + 1}`);
    const a = choice(move[1], AXES, `the axis of move ${index + 1}`), d = choice(move[2], DRIVERS, `the driver of move ${index + 1}`);
    const step = Math.round(ranged(move[3], -127 * STEP, 127 * STEP, `Move ${index + 1}'s amount`) / STEP);
    bytes.push(joint | (a << 3) | (d << 5), step & 255);
    return { joint, axis: AXES[a], driver: DRIVERS[d], amount: step * STEP };
  });

  const held = Object.entries(posed).map(([name, turn]): MountDesign['held'][number] => {
    bytes.push(choice(name, JOINTS, 'the joints of rider'));
    const [x, y, z] = three(bytes, turn, STEP, `The rider's ${name}`).map(THREE.MathUtils.degToRad);
    return [name as JointName, x, y, z];
  });

  const colors = [...new Set(parts.map((part, index) => {
    const color = Array.isArray(part) ? part[1] : undefined;
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`Part ${index + 1}: use a #rrggbb color.`);
    return color.toLowerCase();
  }))];
  if (colors.length > MOUNT_COLORS) throw new Error(`Use at most ${MOUNT_COLORS} colors.`);
  bytes.push(colors.length);
  for (const color of colors) for (let at = 1; at < 7; at += 2) bytes.push(parseInt(color.slice(at, at + 2), 16));

  const writer = new MeshWriter(), wheels: Wheel[] = [], lamps: Lamp[] = [];
  for (const [index, part] of (parts as unknown[][]).entries()) {
    const fail = (why: string): never => { throw new Error(`Part ${index + 1}: ${why}`); };
    const flags = part.filter((value, at) => at > 2 && typeof value === 'string');
    const [name, color, shape, ...args] = part.filter((value, at) => at < 3 || typeof value !== 'string') as [string, string, string, ...number[]];
    const joint = names.indexOf(name), kind = SHAPES.indexOf(shape);
    if (joint < 0) fail(`choose a joint from ${names.join(', ')}.`);
    if (kind < 0) fail(`choose a shape from ${SHAPES.join(', ')}.`);
    if (args.length !== SIZES[kind]) fail(`the ${shape} shape takes ${SIZES[kind]} numbers.`);
    if (flags.some(flag => flag !== 'mirror' && flag !== 'glow')) fail('a part ends in mirror, glow, both or neither.');
    const mirror = flags.includes('mirror'), glow = flags.includes('glow');
    const paint = colors.indexOf(color.toLowerCase()), dye = parseInt(color.slice(1), 16);
    bytes.push(joint | (kind << 3) | (Number(mirror) << 6) | (Number(glow) << 7), paint);
    packShape(bytes, shape, args, fail, UNIT);
    if (bytes.length > MOUNT_BYTES) fail(`over ${MOUNT_BYTES} packed bytes. Use fewer parts, moves or joints.`);
    const surface = glow ? GLOW : MATTE;
    for (const side of mirror ? [1, -1] : [1]) {
      // The other side of the same joint. A triangle's corners change order with it, so that it faces the same way out.
      const flips = (at: number) => at === 0 || (shape === 'tube' && at === 3) || (shape === 'hull' && at === 5) || (shape === 'triangle' && at % 3 === 0);
      let numbers = side > 0 ? args : args.map((value, at) => (flips(at) ? -value : value));
      if (side < 0 && shape === 'triangle') numbers = [...numbers.slice(0, 3), ...numbers.slice(6), ...numbers.slice(3, 6)];
      const middle = metres(numbers);
      if (shape === 'wheel') {
        const [radius, width] = args.slice(3).map(size => size * 0.001);
        if (radius <= 0 || width <= 0) fail('a wheel has a radius and a width.');
        if (wheels.length === MOUNT_WHEELS) fail(`use at most ${MOUNT_WHEELS} wheels.`);
        const bone = names.length + wheels.length;
        wheels.push({ joint, bone, at: middle, radius, width });
        drawWheel(writer, bone, middle.clone().add(rests[joint]), dye, radius, width, surface);
      } else if (shape === 'hull') drawHull(writer, joint, rests[joint], dye, numbers, surface, fail);
      else drawShape(writer, joint, rests[joint], dye, shape, numbers, fail, surface);
      if (glow && (shape === 'oval' || shape === 'box' || shape === 'gem')) {
        lamps.push({ joint, at: middle, color: new THREE.Color(dye), size: Math.max(args[3], args[4]) * 0.001 });
      }
    }
    if (writer.triangles > MOUNT_TRIANGLES) fail(`${writer.triangles} / ${MOUNT_TRIANGLES} triangles. Use fewer sides or bands.`);
  }

  return {
    code: btoa(String.fromCharCode(...bytes)), bytes: bytes.length, triangles: writer.triangles, geometry: writer.finish(),
    joints: rests, moves: compiled, wheels, lamps, seat: metres(saddle), hands, feet, held,
  };
}

/** The mount in what a peer said of themselves, or none if it is not one. */
export function unpackMount(code: unknown): MountDesign | undefined {
  if (typeof code !== 'string' || !code.length || code.length > Math.ceil(MOUNT_BYTES / 3) * 4) return;
  try {
    const bytes = Uint8Array.from(atob(code), c => c.charCodeAt(0));
    let at = 0;
    const next = () => {
      if (at >= bytes.length) throw new Error('cut short');
      return bytes[at++];
    };
    const signed = (unit: number) => ((next() << 24) >> 24) * unit;
    const triple = (unit: number) => [signed(unit), signed(unit), signed(unit)];
    if (next() !== 1) return;
    const seat = triple(UNIT), has = next(), counts = [next(), next()];
    const names = ['body', ...Array.from({ length: has & 7 }, (_, i) => `j${i}`)];
    const hold = () => [names[next()], ...triple(UNIT)];
    const hands = has & 8 ? hold() : undefined, feet = has & 16 ? hold() : undefined;
    const joints = Object.fromEntries(names.slice(1).map(name => [name, triple(UNIT)]));
    const moves = Array.from({ length: counts[0] }, () => {
      const which = next();
      return [names[which & 7], AXES[(which >> 3) & 3], DRIVERS[which >> 5], signed(STEP)];
    });
    const posed = Object.fromEntries(Array.from({ length: counts[1] }, () => [JOINTS[next()], triple(STEP)]));
    const colors = Array.from({ length: next() }, () => '#' + [next(), next(), next()].map(b => b.toString(16).padStart(2, '0')).join(''));
    const parts = [];
    while (at < bytes.length) {
      const which = next(), kind = (which >> 3) & 7, shape = SHAPES[kind], color = colors[next()];
      if (!shape) return;
      // The last numbers of these two say how many sides and bands, and are as they are.
      const counted = shape === 'tube' ? 1 : shape === 'oval' ? 2 : 0;
      const args = Array.from({ length: SIZES[kind] }, (_, i) => (i >= SIZES[kind] - counted ? next() : signed(UNIT)));
      parts.push([names[which & 7], color, shape, ...args, ...(which & 64 ? ['mirror'] : []), ...(which & 128 ? ['glow'] : [])]);
    }
    return compileMount({ parts, joints, moves, rider: { seat, ...(hands && { hands }), ...(feet && { feet }), joints: posed } });
  } catch {
    return;
  }
}
