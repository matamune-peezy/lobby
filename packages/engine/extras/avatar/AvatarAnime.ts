// Local wardrobe for the benchmark. Both representations use the same look
// and the same T-pose. Only the small drawing goes into the instance atlas.
import * as THREE from 'three';
import { compileAvatar } from './AvatarDesign';
import { JOINT, SIDES, upperArm, lowerArm, upperLeg, lowerLeg, foot, hand } from './AvatarSkeleton';
import { GLOW, MeshWriter, type Binding, type Row } from './AvatarWriter';

const palettes = [
  [0x233350, 0xe83240, 0xffb935, 0x49edff],
  [0xf7eafa, 0x394bf2, 0x70fff1, 0x00bad5],
  [0xd52550, 0xf9f1d5, 0xe73f24, 0xffca45],
  [0x342055, 0x793be0, 0xcfff49, 0xb691ff],
  [0xffab28, 0x12677d, 0xffdf76, 0x66ffc7],
  [0x75ede6, 0xde2254, 0xffede7, 0x227fdc],
  [0x662a36, 0x1c98da, 0xffab57, 0x45faff],
  [0xff8199, 0x433586, 0xff91bb, 0xa348c5],
];
const skins = [0xffc59b, 0xe99a70, 0xffdcc2, 0xa65b45, 0xffb688, 0xc58062];
// A reserved dye marks the cloth that the shared shader tints per person.
const fabric = 0x000000;
const ink = 0x15162b,
  dark = 0x25263d,
  gold = 0xffc550,
  white = 0xfff8ea;
export const outfits = ['duelist', 'pilot', 'sentinel', 'runner'] as const;
export type Outfit = (typeof outfits)[number];

export function look(index: number, outfit?: Outfit) {
  const i = index % 32,
    set = Math.floor(i / 8);
  const [hair, color, trim, iris] = palettes[(i + set * 3) % 8];
  return {
    hair,
    trim,
    iris,
    skin: skins[(i + set) % skins.length],
    coat: index < 32 ? color : (index * 0x9e3779) & 0xffffff,
    cut: (i + set) % 8,
    build: (i * 3 + set) % 5,
    outfit: outfit ?? outfits[(i + 2 * set) % outfits.length],
    accessory: (i + 2 * set) % 3,
  };
}
type Look = ReturnType<typeof look>;

export function small(look: Look) {
  const { hair, coat, trim, skin, cut, outfit, accessory } = look;
  const parts: (string | number)[][] = [];
  function add(name: string, color: number, shape: string, ...args: number[]) {
    parts.push([name, '#' + color.toString(16).padStart(6, '0'), shape, ...args]);
  }
  const baggy = outfit === 'duelist';
  const armor = outfit === 'sentinel';
  const jacket = outfit === 'pilot';
  add('hips', dark, 'box', 0, -40, 0, 300, 160, 205);
  add('spine', coat, 'tube', 0, -70, 0, 0, 155, 0, 155, 145, 6);
  add('chest', coat, 'tube', 0, -30, 0, 0, 240, 0, 140, 180, 6);
  add('spine', trim, 'box', 0, -15, 0, 315, 75, 255);
  add('chest', dark, 'gem', 0, 155, -135, 285, 255, 105);
  add('chest', trim, 'gem', 0, 155, -185, 90, 100, 40);
  add('neck', trim, 'tube', 0, -30, 0, 0, 70, 0, 135, 95, 6);
  add('head', skin, 'tube', 0, -10, -20, 0, 220, 0, 85, 145, 8);
  add('head', hair, 'tube', 0, 140, 5, 0, 280, 15, 160, 90, 7);
  for (const s of SIDES) {
    add(upperArm(s), baggy ? skin : coat, 'tube', -s * 30, 0, 0, s * 295, 0, 0, armor ? 110 : 85, 45, 5);
    add(lowerArm(s), dark, 'tube', -s * 15, 0, 0, s * 250, 0, 0, 65, 45, 4);
    add(hand(s), ink, 'box', s * 45, 0, 0, 125, 95, 120);
    add(upperLeg(s), dark, 'tube', 0, 55, 0, 0, -440, 0, baggy ? 115 : 90, baggy ? 85 : 55, 5);
    add(lowerLeg(s), ink, 'tube', 0, 20, 0, 0, -425, 0, 75, 45, 4);
    add(lowerLeg(s), trim, 'box', 0, -155, 0, 135, 45, 145);
    add(foot(s), dark, 'box', 0, -25, -45, 130, 110, 240);
    add('head', ink, 'box', s * 55, 105, -115, 55, 30, 15);
    add('head', hair, 'gem', s * 125, cut % 2 ? 40 : 140, 10, 95, cut % 2 ? 420 : 230, 210);
    add('head', hair, 'tube', s * 55, 185, -80, s * 25, 110, -145, 60, 0, 4);
    if (jacket || armor) add(upperArm(s), trim, 'gem', s * 70, 0, -75, 140, 150, 55);
    if (cut % 2 === 0) add('head', hair, 'tube', s * 80, 215, 20, s * 230, 300 + cut * 10, 70, 85, 0, 4);
  }
  if (cut % 2 === 0) add('head', hair, 'tube', 0, 220, 0, 50, 400, 90, 100, 0, 5);
  if (!accessory) add('chest', dark, 'tube', -300, -345, 180, 310, 460, 180, 25, 25, 4);
  return compileAvatar(parts);
}

type Point = [number, number, number];
const head = JOINT.head;
const blend = (a: number, b: number, t: number): Binding => [a, b, THREE.MathUtils.smoothstep(t, 0, 1)];

// A curved, tapered lock with a streak of light along its ridge.
function lock(m: MeshWriter, dye: number, a: Point, b: Point, c: Point, width: number) {
  const path = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...a), new THREE.Vector3(...b), new THREE.Vector3(...c));
  const front = new THREE.Vector3(0, 0, -1);
  const across = new THREE.Vector3(),
    normal = new THREE.Vector3();
  const steps = 6,
    sides = 8;
  const previous: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = path.getPoint(t),
      axis = path.getTangent(t);
    across.crossVectors(axis, front).normalize();
    const depth = new THREE.Vector3().crossVectors(axis, across);
    const radius = width * [0.65, 0.94, 1, 0.82, 0.58, 0.31, 0.008][i];
    let first = 0;
    for (let j = 0; j < sides; j++) {
      const angle = (j * Math.PI * 2) / sides;
      normal.copy(across).multiplyScalar(Math.cos(angle)).addScaledVector(depth, Math.sin(angle));
      const v = m.add(
        p.clone().addScaledVector(normal, radius),
        normal,
        dye,
        head,
        (i === 2 || i === 3 ? 1.28 : i === 0 ? 0.55 : 0.97) * (j === 5 ? 0.52 : 1),
      );
      if (!j) first = v;
    }
    for (let j = 0; j < sides; j++) {
      const k = (j + 1) % sides;
      if (i) {
        m.triangle(previous[j], previous[k], first + k);
        m.triangle(previous[j], first + k, first + j);
      }
    }
    for (let j = 0; j < sides; j++) previous[j] = first + j;
  }
}

function face(m: MeshWriter, { skin, hair, cut, iris, accessory, trim }: Look) {
  m.loft(
    skin,
    head,
    32,
    [
      [1499, 13, 18, -73],
      [1515, 55, 57, -51],
      [1545, 88, 93, -20],
      [1580, 114, 116, -5],
      [1620, 120, 119],
      [1680, 121, 115],
      [1740, 92, 89],
      [1763, 55, 62],
    ],
    { round: 2.8 },
  );
  for (const s of SIDES) {
    m.oval(skin, head, s * 114, 1598, 0, 21, 36, 19);
    if (accessory === 1) {
      m.oval(gold, head, s * 123, 1568, -11, 9, 10, 9);
      m.oval(trim, head, s * 123, 1544, -11, 8, 19, 8);
    }
    // Draw the lash, sclera, irises and catchlights along the cheek.
    const eye = (x: number, y: number, z = 0): Point => [x * s, 1610 + y, -124 + (x - 38) * 0.21 - z];
    m.patch(white, head, [eye(18, -5), eye(87, 13), eye(74, -17), eye(33, -18)]);
    m.patch(ink, head, [eye(16, -6, 1), eye(86, 21, 1), eye(94, 12, 1), eye(25, -7, 1)]);
    m.patch(ink, head, [eye(73, 11, 2), eye(101, 20, 2), eye(76, -8, 2)]);
    m.patch(ink, head, [eye(12, 6), eye(84, 42), eye(92, 36), eye(24, 5)]);
    m.oval(ink, head, s * 50, 1605, -123, 17, 17, 5, 12, 5);
    m.oval(iris, head, s * 50, 1603, -127, 13, 13, 4, 12, 5);
    m.oval(ink, head, s * 50, 1607, -130, 7, 10, 3, 10, 4);
    m.oval(white, head, s * 50 - 5, 1612, -134, 4, 4, 2, 8, 4, { kind: GLOW });
  }
  m.patch(0xb46152, head, [
    [0, 1589, -122],
    [-6, 1572, -125],
    [4, 1570, -121],
  ]);
  m.ribbon(
    0x682f35,
    head,
    [
      [-23, 1548, -115],
      [0, 1546, -116],
      [22, 1551, -115],
    ],
    [0, 1.7, 0],
  );
  m.loft(hair, head, 24, [
    [1651, 142, 139, 5],
    [1710, 145, 146, 9],
    [1766, 116, 112, 7],
    [1795, 45, 54],
  ]);
  m.oval(hair, head, 0, 1645, 74, 143, 149, 96, 24, 10);
  for (const s of SIDES) {
    if (cut % 2 === 0) {
      for (let i = 0; i < 6; i++) {
        const h = 1570 + i * 58;
        lock(m, hair, [s * 56, 1630 + i * 13, 60], [s * 150, h, 32], [s * (240 - i * 23 + cut * 3), h + 18 * i, 10 + cut * 10], 54);
      }
    } else {
      const length = [0, 345, 0, 195, 0, 505, 0, 265][cut];
      for (let i = 0; i < 5; i++) {
        lock(
          m,
          hair,
          [s * 60, 1710, 58],
          [s * (145 - i * 23), 1620, 115 + i * 17],
          [s * (155 - i * 31), 1650 - length + i * 15, 125 + length * 0.27],
          56,
        );
      }
      if (cut === 3 || cut === 7) m.oval(hair, head, s * 135, 1722, 45, 74, 75, 74, 16, 8);
    }
    lock(m, hair, [s * 82, 1720, -42], [s * 153, 1680, -76], [s * 115, cut % 2 ? 1512 : 1579, -76], 37);
    lock(m, hair, [s * 45, 1740, -72], [s * 106, 1700, -102], [s * 117, 1618, -66], 39);
    lock(m, hair, [s * 22, 1740, -95], [s * 60, 1690, -139], [s * 65, 1630, -111], 34);
  }
  const sweep = cut < 4 ? 1 : -1;
  lock(m, hair, [0, 1750, -75], [-sweep * 46, 1686, -176], [sweep * 17, 1597, -142], 42);
  if (cut % 2 === 0) lock(m, hair, [0, 1720, 0], [sweep * 78, 1810, 0], [sweep * (cut * 20 - 60), 1960, 20], 68);
  if (accessory === 2) {
    m.loft(trim, head, 24, [
      [1641, 145, 146],
      [1672, 150, 148],
    ]);
    m.oval(gold, head, 0, 1656, -147, 25, 22, 6);
  }
}

function clothes(m: MeshWriter, { skin, coat, trim, iris, outfit, build, accessory }: Look) {
  const { hips, chest, spine, neck } = JOINT;
  const wide = 6 * build;
  const armor = outfit === 'sentinel',
    baggy = outfit === 'duelist',
    jacket = outfit === 'pilot';
  // MeshWriter transforms the pattern to bind space in metres before weighting.
  const torso = (p: THREE.Vector3) => (p.y < 1.11 ? blend(hips, spine, (p.y - 0.97) / 0.125) : blend(spine, chest, (p.y - 1.11) / 0.15));
  m.loft(skin, neck, 16, [
    [1410, 67],
    [1480, 53],
    [1560, 59],
  ]);
  m.loft(dark, hips, 20, [
    [813, 145, 86],
    [886, 174, 112],
    [953, 161, 111],
    [1010, 144, 98],
  ]);
  const waist = 124 + wide;
  const shoulder = 166 + wide;
  const depth = 111 + wide * 0.5;
  m.loft(
    coat,
    torso,
    24,
    [
      [962, waist + 8, 100],
      [1020, waist, 90],
      [1068, waist + 9, 108],
      [1087, waist, 101],
      [1110, waist + 7, 109],
      [1120, waist + 6, 104],
      [1190, waist + 20, depth],
      [1272, shoulder, depth + 14, -8],
      [1320, shoulder + 8, depth + 22, -6],
      [1365, shoulder + 10, depth + 10],
      [1410, shoulder, 98],
      [1444, 125, 78],
      [1468, 58, 59],
    ],
    { round: armor ? 3.5 : 2.3 },
  );
  m.loft(ink, torso, 24, [
    [975, waist + 21, 115],
    [982, waist + 25, 117],
    [1053, waist + 18, 116],
    [1061, waist + 12, 109],
  ]);
  m.loft(trim, torso, 24, [
    [989, waist + 26, 119],
    [1002, waist + 26, 119],
    [1037, waist + 23, 121],
    [1046, waist + 18, 116],
  ]);
  m.oval(gold, hips, 0, 1014, -121, 40, 38, 12, 8, 4);
  m.oval(ink, hips, 0, 1014, -131, 29, 27, 10, 8, 4);
  m.oval(iris, hips, 0, 1014, -139, 15, 16, 6, 8, 4, { kind: GLOW });
  if (armor) {
    m.loft(
      dark,
      chest,
      24,
      [
        [1200, 140, depth + 10],
        [1270, shoulder + 10, depth + 32],
        [1355, shoulder + 20, depth + 42],
        [1400, shoulder + 5, depth + 22],
        [1425, 124, 100],
      ],
      { round: 3.5 },
    );
    m.loft(
      trim,
      chest,
      24,
      [
        [1200, 141, depth + 14],
        [1214, 155, depth + 20],
      ],
      { round: 3.5 },
    );
  }
  if (baggy || jacket) {
    // Split coat tails and a tied sash.
    for (const s of SIDES) {
      m.ribbon(
        coat,
        hips,
        [
          [s * 95, 998, 74],
          [s * 153, 860, 137],
          [s * 198, 702, 174],
          [s * 248, 600, 261],
        ],
        [64, 0, 0],
      );
      m.ribbon(
        trim,
        hips,
        [
          [s * 151, 998, 74],
          [s * 209, 860, 137],
          [s * 254, 702, 174],
          [s * 304, 600, 261],
        ],
        [7, 0, 0],
      );
    }
    m.ribbon(
      trim,
      hips,
      [
        [16, 1013, -150],
        [92, 936, -143],
        [160, 828, -142],
        [237, 777, -112],
      ],
      [17, 0, 0],
    );
  }
  for (const s of SIDES) {
    const front = depth + (armor ? 46 : 36);
    const lapel: Point[] = [
      [s * 115, 1430, -95],
      [s * 88, 1370, -front],
      [s * 42, 1305, -front - 3],
      [0, 1240, -front],
    ];
    m.ribbon(armor ? coat : ink, chest, lapel, [33, 0, 0]);
    m.ribbon(
      trim,
      chest,
      lapel.map(([x, y, z]) => [x + s * 23, y, z - 2]),
      [6, 0, 0],
    );
    if (jacket || armor) {
      for (let i = 0; i < 3; i++) {
        const y = 1105 + i * 35;
        m.ribbon(
          dark,
          torso,
          [
            [0, y, -125 - i * 5],
            [s * 97, y, -93 - i * 5],
          ],
          [0, 11, 0],
        );
        m.oval(gold, torso, s * 75, y, -111 - i * 5, 7, 7, 6, 8, 4);
      }
    }
    m.ribbon(
      ink,
      torso,
      [
        [s * 156, 1320, -105],
        [s * 125, 1220, -97],
        [s * 93, 1080, -90],
        [s * 96, 1035, -64],
      ],
      [13, 0, 6 * s],
    );
    m.ribbon(
      trim,
      torso,
      [
        [s * 156, 1320, -108],
        [s * 125, 1220, -100],
        [s * 93, 1080, -93],
        [s * 96, 1035, -67],
      ],
      [3, 0, 2 * s],
    );
    const upper = JOINT[upperArm(s)],
      lower = JOINT[lowerArm(s)],
      fist = JOINT[hand(s)];
    const arm = (p: THREE.Vector3) => blend(upper, lower, (Math.abs(p.x) - 0.393) / 0.11);
    m.within(new THREE.Matrix4().makeRotationZ((-s * Math.PI) / 2).setPosition(0, 1400, 0), () => {
      m.loft(baggy ? skin : coat, arm, 16, [
        [118, 42],
        [161, 76 + wide / 2],
        [210, 84 + wide / 2],
        [262, 70],
        [282, 62],
        [324, 66],
        [370, 59],
        [416, 50],
        [451, 45],
        [479, 51],
        [517, 54],
        [678, 33],
        [708, 35],
      ]);
      if (armor || jacket) {
        m.loft(armor ? dark : coat, upper, 16, [
          [140, 64],
          [165, 103],
          [223, 117],
          [276, 100],
          [288, 89],
        ]);
        m.loft(trim, upper, 16, [
          [254, 111],
          [271, 106],
          [278, 99],
        ]);
        m.oval(gold, upper, 0, 222, -113, 35, 35, 9, 10, 4);
      }
      m.loft(ink, lower, 16, [
        [469, 56],
        [495, 68],
        [525, 72],
        [633, 48],
        [660, 49],
        [682, 41],
      ]);
      for (const t of [500, 535, 646]) {
        const r = t === 646 ? 52 : 74;
        m.loft(t === 535 ? coat : trim, lower, 16, [
          [t, r],
          [t + 13, r - 1],
        ]);
      }
      m.oval(ink, fist, 0, 735, 0, 33, 64, 52, 12, 6);
      for (let i = 0; i < 4; i++) m.oval(dark, fist, -6 * s, 777, i * 23 - 34, 31, 29, 13, 8, 4);
      m.oval(ink, fist, -25 * s, 737, -45, 20, 38, 20, 10, 5);
    });
    const thigh = JOINT[upperLeg(s)],
      shin = JOINT[lowerLeg(s)],
      boot = JOINT[foot(s)];
    const leg = (p: THREE.Vector3) => (p.y > 0.78 ? blend(thigh, hips, (p.y - 0.8) / 0.14) : blend(shin, thigh, (p.y - 0.423) / 0.141));
    const b = baggy ? 27 : 0;
    m.within(new THREE.Matrix4().makeTranslation(83 * s, 0, 0), () => {
      m.loft(dark, leg, 16, [
        [261, 51],
        [351, 66],
        [389, 71 + b],
        [402, 67 + b],
        [428, 79 + b],
        [461, 69 + b],
        [490, 61 + b],
        [570, 69 + b],
        [601, 68 + b],
        [615, 73 + b],
        [749, 86 + b],
        [831, 91 + b / 2],
        [884, 87],
        [926, 70],
        [943, 58],
      ]);
      if (s > 0 || armor) {
        m.loft(ink, thigh, 16, [
          [655, 80 + b],
          [706, 83 + b],
        ]);
        m.loft(coat, thigh, 16, [
          [678, 82 + b],
          [689, 84 + b],
        ]);
        m.oval(gold, thigh, 0, 682, -84 - b, 18, 19, 6, 8, 4);
      }
      m.loft(ink, shin, 16, [
        [65, 49],
        [122, 48],
        [156, 57],
        [190, 54],
        [279, 68],
        [349, 77],
        [370, 67],
      ]);
      for (const t of [120, 305, 334]) {
        const r = t === 120 ? 56 : 78;
        m.loft(t === 305 ? coat : trim, shin, 16, [
          [t, r],
          [t + 17, r + 1],
        ]);
      }
      m.ribbon(
        coat,
        shin,
        [
          [0, 323, -77],
          [0, 205, -64],
          [0, 139, -61],
        ],
        [23, 0, 0],
      );
      m.ribbon(
        trim,
        shin,
        [
          [0, 323, -79],
          [0, 205, -66],
          [0, 139, -63],
        ],
        [5, 0, 0],
      );
      if (armor) m.oval(coat, shin, 0, 425, -54, 77, 87, 38, 12, 6);
      const shoe: Row[] = [
        [0, 57, 115, -46],
        [17, 64, 123, -46],
        [37, 64, 123, -46],
        [64, 62, 114, -40],
        [84, 59, 87, -22],
        [117, 51, 63, -3],
        [136, 45, 51],
      ];
      m.loft(ink, boot, 16, shoe, { round: 3 });
      m.loft(
        coat,
        boot,
        16,
        [
          [16, 65, 125, -46],
          [32, 65, 125, -46],
        ],
        { round: 3 },
      );
    });
  }
  m.loft(jacket ? white : trim, chest, 24, [
    [1417, 114, 104],
    [1446, 141, 113],
    [1452, 129, 109],
    [1474, 137, 108],
    [1505, 121, 97],
    [1510, 91, 74],
  ]);
  const emblem = depth + (armor ? 46 : 36);
  m.oval(gold, chest, 0, 1300, -emblem - 6, 38, 46, 10, 4, 4);
  m.oval(ink, chest, 0, 1300, -emblem - 14, 30, 36, 9, 4, 4);
  m.oval(iris, chest, 0, 1300, -emblem - 22, 20, 25, 6, 4, 4, { kind: GLOW });
  if (!accessory) {
    m.within(new THREE.Matrix4().makeRotationZ(-0.65).setPosition(0, 1250, 178), () => {
      m.loft(ink, chest, 12, [
        [-528, 11],
        [-498, 28],
        [320, 32],
        [329, 26],
        [556, 23],
      ]);
      m.loft(gold, chest, 12, [
        [313, 79],
        [329, 81],
      ]);
      for (let i = 0; i < 6; i++)
        m.loft(trim, chest, 10, [
          [351 + i * 36, 28],
          [362 + i * 36, 28],
        ]);
    });
  }
}

export function detailed(look: Look) {
  const mesh = new MeshWriter();
  mesh.within(new THREE.Matrix4().makeScale(0.001, 0.001, 0.001), () => {
    clothes(mesh, { ...look, coat: fabric });
    face(mesh, look);
  });
  const geometry = mesh.finish();
  const { skinIndex, skinWeight, dye, surface } = geometry.attributes;
  for (let i = 0; i < dye.count; i++) {
    if (dye.getX(i) === 0 && dye.getY(i) === 0 && dye.getZ(i) === 0) surface.setX(i, -1);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(skinIndex.array, 4));
  geometry.setAttribute(
    'skinWeight',
    new THREE.Uint8BufferAttribute(
      Uint8Array.from(skinWeight.array, (w) => Math.round(w * 255)),
      4,
      true,
    ),
  );
  return geometry;
}
