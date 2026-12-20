// A compact starting point for agent drawings. The order of these fields and
// choices is part of appearance version 3. Each client builds the same facets.
import { JOINT, SIDES, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg } from './AvatarSkeleton';
import { MATTE, type MeshWriter } from './AvatarWriter';

export const palette = {
  skin: '#ffca9d', hair: '#803344', iris: '#16b6a6', cloth: '#20516a',
  trim: '#ffac49', lining: '#fff1ce', dark: '#28243c',
};
export const styles = {
  cut: ['sweep', 'bob', 'twins', 'crest', 'long', 'crop'],
  eyes: ['open', 'sharp', 'calm'],
  coat: ['jacket', 'tunic', 'mantle'],
  legs: ['boots', 'pants', 'none'],
} as const;
const dyes = Object.keys(palette) as (keyof typeof palette)[];
const keys = Object.keys(styles) as (keyof typeof styles)[];
export const lookBytes = dyes.length * 3 + keys.length;

export function readLook(bytes: Uint8Array) {
  const look: Record<string, string> = {};
  let i = 0;
  for (const key of dyes) {
    look[key] = '#' + Array.from(bytes.subarray(i, i + 3), v => v.toString(16).padStart(2, '0')).join('');
    i += 3;
  }
  for (const key of keys) look[key] = styles[key][bytes[i++]];
  return look;
}

type Point = [number, number, number];
type Section = [height: number, width: number, depth: number, z?: number, x?: number];

// Express the pattern in millimetres from the floor, with the front at -Z.
export function drawLook(writer: MeshWriter, bytes: number[], input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Use an object for look.');
  const look = input as Record<string, string>;
  for (const key of Object.keys(look)) {
    if (!Object.hasOwn(palette, key) && !Object.hasOwn(styles, key)) throw new Error('Unknown look field ' + key + '.');
  }
  const colors = {} as Record<keyof typeof palette, number>;
  for (const key of dyes) {
    const hex = Object.hasOwn(look, key) ? look[key] : palette[key];
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('Use #rrggbb for ' + key + '.');
    const value = colors[key] = parseInt(hex.slice(1), 16);
    bytes.push(value >> 16, (value >> 8) & 255, value & 255);
  }
  const choices = {} as Record<keyof typeof styles, string>;
  for (const key of keys) {
    const options: readonly string[] = styles[key];
    const index = Object.hasOwn(look, key) ? options.indexOf(look[key]) : 0;
    if (index === -1) throw new Error('Choose ' + key + ' from ' + options.join(', ') + '.');
    choices[key] = options[index];
    bytes.push(index);
  }
  const { skin, hair, iris, cloth, trim, lining, dark } = colors;
  const { cut, eyes, coat, legs } = choices;
  const ink = 0x24182e;
  const { head, chest, hips } = JOINT;
  function metres([x, y, z]: Point, joint: number): Point {
    if (joint !== head) return [x / 1000, y / 1000, z / 1000];
    return [x * 0.0011, 1.5 + (y - 1500) * 0.00114, z * 0.0011];
  }
  function patch(joint: number, dye: number, ...points: Point[]) {
    writer.patch(dye, joint, points.map(p => metres(p, joint)));
  }
  // Bridge successive cross-sections. A different binding on each row
  // keeps the elbows and knees closed when the wearer bends them.
  function seam(joints: number[], fabric: number[], rings: Point[][]) {
    for (let i = 1; i < rings.length; i++) {
      const a = rings[i - 1], b = rings[i];
      for (let j = 0; j < a.length; j++) {
        const k = (j + 1) % a.length;
        const from = joints[i - 1], to = joints[i];
        writer.patch(fabric[i - 1], from, [
          metres(a[j], from), metres(a[k], from), metres(b[k], to), metres(b[j], to),
        ], 1, MATTE, to);
      }
    }
  }
  const hex = ([y, w, d, z = 0, x = 0]: Section): Point[] => [
    [x - w, y, z], [x - w * 0.64, y, z - d], [x + w * 0.64, y, z - d],
    [x + w, y, z], [x + w * 0.64, y, z + d], [x - w * 0.64, y, z + d],
  ];
  function cap(joint: number, color: number, points: Point[]) {
    for (let i = 2; i < points.length; i++) patch(joint, color, points[0], points[i - 1], points[i]);
  }

  // A flat eye plane with cut-away temples, a short jaw and a receding chin.
  const face = [[1495, 29, 80, -47], [1560, 151, 160, -8],
    [1725, 188, 181, 13]] satisfies Section[];
  const skull = face.map(hex);
  seam(face.map(() => head), [skin, skin], skull);
  cap(head, hair, skull[2]);
  cap(head, skin, skull[0]);
  // Thin coloured facets work as paint in the shared material. The layers
  // are just far enough apart to survive the crowd atlas's half floats.
  const sharp = eyes === 'sharp', calm = eyes === 'calm';
  for (const s of SIDES) {
    const paint = (dye: number, depth: number, ...points: [number, number][]) =>
      patch(head, dye, ...points.map(([x, y]): Point => [s * x, y, -depth]));
    const top = calm ? 1626 : sharp ? 1631 : 1651, outer = sharp ? 1651 : top - 8;
    paint(0xfff9ef, 170, [17, top - 9], [95, outer], [88, 1589], [28, 1580]);
    paint(ink, 172, [29, top - 5], [79, top], [73, 1590], [37, 1583]);
    paint(iris, 174, [35, top - 12], [73, top - 8], [67, 1594], [42, 1589]);
    paint(ink, 176, [44, top - 5], [65, top - 5], [60, 1604], [48, 1602]);
    paint(ink, 178, [15, top - 7], [63, outer + 13], [107, outer + 2], [89, outer - 9]);
    paint(ink, 178, [15, top - 7], [90, outer - 6], [25, top - 14]);
    const glint = s === 1 ? 63 : 45;
    paint(0xffffff, 180, [glint - 9, top - 10], [glint + 8, top - 8], [glint + 7, top - 26], [glint - 8, top - 27]);
    paint(hair, 171, [19, top + (sharp ? 14 : 29)], [84, outer + 21], [48, top + 35]);
    paint(0xdc796c, 171, [71, 1580], [98, 1587], [96, 1578]);
  }
  patch(head, 0x853f48, [-19, 1548, -164], [19, 1545, -162], [4, 1538, -158]);

  // The fringe breaks the outline of a continuous shell. Each lock folds
  // over a ridge so that the light catches a different plane on either side.
  const crown = [[1714, 216, 211, 10], [1828, 170, 163, 15], [1876, 64, 65, 21]] satisfies Section[];
  const shell = crown.map(hex);
  seam([head, head, head], [hair, hair], shell);
  cap(head, hair, shell[2]);
  function lock(a: Point, b: Point, ridge: Point, end: Point, color = hair) {
    patch(head, color, a, b, ridge);
    patch(head, color, a, ridge, end);
    patch(head, color, b, end, ridge);
  }
  const long = cut === 'long', bob = cut === 'bob', crest = cut === 'crest', crop = cut === 'crop';
  const nape = long ? 1190 : bob ? 1450 : 1515;
  const rim = hex([nape, long ? 215 : bob ? 221 : 149, 112, 103]);
  for (const i of [3, 4, 5]) {
    const j = (i + 1) % 6;
    patch(head, hair, shell[0][i], shell[0][j], rim[j], rim[i]);
    lock(rim[i], rim[j], [(rim[i][0] + rim[j][0]) / 2, nape + 25, 206],
      [rim[j][0], nape - (long ? 120 : 50), rim[j][2] + 17]);
  }
  for (const s of SIDES) {
    const edge = shell[0][s > 0 ? 3 : 0], temple = shell[0][s > 0 ? 2 : 1];
    const tip: Point = [s * (bob ? 213 : 165), crop ? 1645 : bob ? 1435 : 1510, -132];
    lock(edge, temple, [s * 200, 1640, -125], tip);
    patch(head, hair, edge, tip, rim[s > 0 ? 3 : 0]);
    if (cut === 'twins') {
      const root: Point = [s * 120, 1760, 65], tip: Point = [s * 348, 1130, 159];
      const tie = hex([1510, 92, 95, 160, s * 292]);
      for (let i = 0; i < 6; i++) {
        patch(head, hair, root, tie[i], tie[(i + 1) % 6]);
        patch(head, hair, tip, tie[i], tie[(i + 1) % 6]);
      }
    }
    if (crest || crop) {
      for (let i = 0; i < 3; i++) {
        const y = 1640 + i * 66;
        lock([s * 87, y, 128], [s * 143, y + 68, -98], [s * 206, y + 10, -30],
          [s * (crest ? 310 : 245) - s * 25 * i, y + (crest ? 120 : -55), 55]);
      }
    }
  }
  const fringe = bob ? [-138, -60, 5, 89, 138] : [-138, -84, -22, 56, 138];
  for (let i = 0; i < 4; i++) {
    const x = fringe[i], u = fringe[i + 1], mid = (x + u) / 2;
    const fall = bob ? 1673 : crop ? 1693 : [1614, 1659, 1622, 1578][i];
    const sweep = bob ? 0 : [-33, -60, -17, 33][i];
    const ridge: Point = [mid + sweep * 0.25, 1723 + i * 5, -230];
    lock([x, 1714, -201], [u, 1714, -201], ridge, [mid + sweep, fall, -194]);
    const root: Point = [mid * 0.5 + (bob ? 0 : 38), 1853, -123];
    patch(head, hair, [x, 1714, -201], root, ridge);
    patch(head, hair, [u, 1714, -201], root, ridge);
  }
  if (cut === 'sweep' || crest) {
    lock([-118, 1820, -122], [26, 1880, 2], [-56, 1909, -78], [crest ? -100 : 81, crest ? 2045 : 1960, -25]);
    lock([-56, 1880, -13], [133, 1822, 50], [80, 1889, -88], [207, 1941, 65]);
  }

  // The shoulder slopes into a fitted collar. A contrasting facing and a
  // diagonal fastening keep the chest legible even with the arms down.
  const mantle = coat === 'mantle', jacket = coat === 'jacket';
  const hem = legs === 'none' ? 795 : jacket ? 923 : 856;
  const torso = [[hem, jacket ? 190 : 242, 158], [1010, 148, 104], [1055, 147, 105],
    [1310, 190, 132, -7], [1408, 192, 103], [1466, 74, 72], [1530, 56, 56]] satisfies Section[];
  const body = torso.map(hex);
  seam([hips, hips, JOINT.spine, chest, chest, chest, JOINT.neck], [cloth, dark, cloth, cloth, cloth, skin], body);
  cap(hips, dark, body[0]);
  for (const s of SIDES) {
    patch(chest, lining, [s * 114, 1412, -107], [s * 53, 1454, -95],
      [0, 1322, -149], [0, 1245, -142]);
    if (mantle) {
      patch(chest, trim, [0, 1374, -153], [s * 81, 1475, -103], [s * 292, 1306, -94], [s * 112, 1324, -159]);
      patch(chest, cloth, [s * 81, 1475, -103], [s * 292, 1306, -94], [s * 275, 1160, 152], [0, 1434, 135]);
      patch(chest, cloth, [0, 1434, 135], [s * 275, 1160, 152], [s * 308, 774, 311], [0, 850, 314]);
    }
  }
  if (mantle) {
    patch(chest, trim, [-45, 1346, -164], [0, 1397, -164], [43, 1346, -164], [0, 1272, -164]);
    patch(chest, iris, [-22, 1347, -167], [0, 1377, -167], [21, 1347, -167], [0, 1308, -167]);
    patch(chest, trim, [0, 1265, -150], [-14, 1220, -143], [0, 1175, -135], [14, 1220, -143]);
  } else if (jacket) {
    patch(chest, dark, [-131, 1362, -134], [-81, 1415, -121], [6, 1315, -159], [-34, 1294, -158]);
    patch(chest, dark, [-34, 1294, -158], [6, 1315, -159], [91, 1138, -132], [68, 1096, -126]);
    patch(chest, trim, [-62, 1340, -160], [-22, 1361, -161], [6, 1315, -164], [-34, 1294, -163]);
    patch(hips, lining, [86, 1032, -148], [160, 1032, -105], [251, 703, 37], [164, 798, -140]);
    patch(hips, trim, [164, 798, -140], [251, 703, 37], [255, 638, 46]);
  } else {
    patch(chest, dark, [-68, 1463, -94], [68, 1463, -94], [0, 1254, -172]);
    patch(chest, trim, [-126, 1390, -119], [0, 1297, -168], [125, 1382, -121], [0, 1252, -164]);
    patch(hips, dark, [-104, 1016, -111], [28, 1016, -111], [-47, hem - 40, -173], [-157, hem - 20, -164]);
  }
  patch(hips, trim, [-47, 1056, -112], [47, 1056, -112], [35, 1009, -110], [-35, 1009, -110]);

  for (const s of SIDES) {
    const upper = JOINT[upperArm(s)], lower = JOINT[lowerArm(s)], palm = JOINT[hand(s)];
    const sleeve = mantle ? 112 : jacket ? 88 : 62;
    const arm = [[132, 59], [225, jacket ? 99 : 80], [448, 61], [625, sleeve], [673, sleeve - 8],
      [708, 47], [809, 30]].map(([x, r]): Point[] =>
      [[s * x, 1400 - r, 0], [s * x, 1400, -r], [s * x, 1400 + r, 0], [s * x, 1400, r]]);
    seam([upper, upper, lower, lower, palm, palm, palm],
      [cloth, cloth, jacket ? dark : cloth, trim, dark, skin], arm);
    cap(palm, skin, arm.at(-1)!);
    // A small thumb breaks the flat mitten silhouette.
    patch(palm, skin, [s * 715, 1400, -30], [s * 750, 1400, -78], [s * 766, 1431, -11]);
    patch(palm, skin, [s * 715, 1400, -30], [s * 750, 1400, -78], [s * 766, 1369, -11]);
    if (legs === 'none') continue;
    const thigh = JOINT[upperLeg(s)], shin = JOINT[lowerLeg(s)], ankle = JOINT[foot(s)];
    const wide = legs === 'pants';
    const leg = [[974, 75, 83], [772, 85, 86], [490, wide ? 94 : 62, 76], [405, wide ? 105 : 77, 88],
      [120, 55, 62]].map(([y, w, d]): Point[] =>
      [[83 * s + w, y, 0], [83 * s, y, d], [83 * s - w, y, 0], [83 * s, y, -d]]);
    seam([thigh, thigh, shin, shin, ankle], [dark, dark, wide ? dark : trim, wide ? dark : lining], leg);
    const sole = hex([0, 81, 130, -52, s * 83]), toe = hex([137, 67, 104, -36, s * 83]);
    for (const i of [1, 2]) toe[i][1] = 72;
    seam([ankle, ankle], [wide ? trim : dark], [sole, toe]);
    cap(ankle, dark, sole);
    cap(ankle, dark, toe);
  }
  if (legs === 'none') {
    const drape = [[386, 37, 48, 135], [625, 129, 125, 66], [685, 150, 135, 56], [890, 190, 118]] satisfies Section[];
    const folds = drape.map(hex);
    seam([hips, hips, hips, hips], [dark, trim, lining], folds);
    cap(hips, trim, folds[0]);
    for (const s of SIDES) {
      patch(hips, cloth, [s * 60, hem + 20, -146], [s * 205, hem + 20, -30],
        [s * 259, 506, 144], [s * 154, 601, -66]);
      patch(hips, trim, [s * 154, 601, -66], [s * 259, 506, 144], [s * 212, 429, 128]);
    }
  }
  return legs === 'none';
}
