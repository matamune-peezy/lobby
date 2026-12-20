// Characters for the crowd benchmark. Each drawing uses the same parts as avatar.json.
const palettes = [
  'f56031 ffe1a8 4c2546', '37bc93 f4ff77 123356', '8752de ffbb36 331f61', 'fb5476 97ffff 412046',
  '21b6f4 ffc953 153869', 'e83d34 fff5e3 631844', 'ffb325 9a32a9 3d2152', 'e5eaff 34ecdc 374a78',
  '415ea9 ffc56b 182448', 'ff85b7 fff2d7 893255', 'e23a55 ffe4a7 4c122a', '39be60 ffbe57 154537',
  'fcb840 54fff1 673041', 'f56d24 fce85a 4d295b', 'a681ff 64ffed 2e2559', '07afa8 ff727d 132c4b',
  '225e88 62fffa 121836', 'fcd444 ff6845 331e47', 'd9f0eb ff4c78 3d3964', '7350bc fbff78 35204f',
  'ec4384 ffd190 521e60', 'fac67a 893fd0 4d2145', '34539a ff4a70 151c42', '92cc35 ffe066 224840',
  'fd4056 80fcff 3b1753', 'c57843 ffe0a0 48223a', '0ab7b8 fff485 1b3861', 'fcc135 ef3957 48193e',
  'c5d6ed 6479fc 202b50', '528bef ff9a35 132653', 'ae3c9f ffe956 391348', 'ff6263 ffd8be 592342',
];

const milk = '#fff6dd', ink = '#11162d';
const sides = [-1, 1];

function draw(palette: string, index: number) {
  const [coat, trim, lining] = palette.split(' ').map(hex => '#' + hex);
  const family = index % 8, style = Math.floor(index / 8);
  const suit = (family + style) % 4;
  const parts: (string | number)[][] = [];
  const box = (joint: string, color: string, ...size: number[]) => parts.push([joint, color, 'box', ...size]);
  const tube = (joint: string, color: string, ...size: number[]) => parts.push([joint, color, 'tube', ...size]);
  const gem = (joint: string, color: string, ...size: number[]) => parts.push([joint, color, 'gem', ...size]);

  // Flight suit, flared coat, heavy armour or striped jersey.
  const wide = suit === 2;
  box('hips', lining, 0, -10, 0, 290, 150, 210);
  tube('spine', suit === 1 ? coat : lining, 0, -115, 0, 0, 130, 0, suit === 1 ? 240 : 140, 135, 6);
  tube('chest', coat, 0, -90, 0, 0, 220, 0, 145, wide ? 225 : 185, 8);
  box('neck', trim, 0, 0, 0, 280, 105, 265);
  if (suit === 0) {
    box('chest', lining, 0, 90, -155, 165, 165, 60);
    gem('chest', trim, 0, 90, -190, 125, 125, 65);
  } else if (suit === 1) {
    box('chest', trim, 0, 60, -165, 50, 315, 35);
    box('spine', lining, 0, 30, 0, 390, 75, 365);
  } else if (wide) {
    gem('chest', lining, 0, 90, -170, 400, 280, 120);
    gem('chest', trim, 0, 90, -230, 155, 185, 80);
  } else {
    for (const y of [15, 115]) box('chest', trim, 0, y, -150, 255, 55, 55);
  }
  for (const s of sides) {
    const side = s > 0 ? 'right' : 'left';
    tube(side + 'UpperArm', coat, -s * 35, 0, 0, s * 285, 0, 0, wide ? 135 : 100, 65, 5);
    tube(side + 'LowerArm', lining, -s * 25, 0, 0, s * 245, 0, 0, 65, wide ? 110 : 75, 5);
    box(side + 'Hand', trim, s * 35, 0, 0, 155, 150, 150);
    tube(side + 'UpperLeg', suit === 0 ? coat : lining, 0, 35, 0, 0, -445, 0, 90, 65, 5);
    tube(side + 'LowerLeg', coat, 0, 20, 0, 0, -420, 0, wide ? 105 : 80, 75, 5);
    box(side + 'Foot', lining, 0, -5, -55, 165, 140, 265);
    box(side + 'LowerLeg', trim, 0, -300, 0, 155, 60, 155);
    gem(side + 'UpperArm', trim, s * 60, 0, -75, 115, 120, 80);
  }

  const head = 'head';
  const cap = (color: string, y: number, top: number, r: number, end: number, n = 8) =>
    tube(head, color, 0, y, 0, 0, top, 0, r, end, n);
  const eyes = (z: number, color = ink) => {
    for (const s of sides) box(head, color, s * 80, 120, z, 45, 75, 25);
  };
  switch (family) {
    case 0: // Fox, rabbit, lunar cat, bear
      box(head, coat, 0, 115, 0, 405, 305, 335);
      box(head, milk, 0, 40, -170, 205, 125, 100);
      gem(head, lining, 0, 70, -220, 95, 70, 40);
      eyes(-175);
      for (const s of sides) {
        const tip = [440, 610, 380, 320][style];
        const x = [210, 155, 255, 190][style] * s;
        tube(head, coat, 140 * s, 205, 0, x, tip, 0, 110, style % 2 ? 65 : 0, 7);
        gem(head, trim, s * 170, tip - 70, -65, 110, tip - 210, 85);
        gem(head, trim, s * 155, 50, -170, 70, 45, 20);
      }
      break;
    case 1: // Antenna bot, headphones, satellite, radar
      box(head, coat, 0, 125, 0, 445, 340, 330);
      box(head, ink, 0, 125, -155, 395, 225, 80);
      eyes(-205, trim);
      box(head, milk, 0, 60, -205, 65, 15, 10);
      for (const s of sides) {
        tube(head, lining, 210 * s, 115, 0, 270 * s, 115, 0, 120, 95, 7);
        tube(head, trim, 270 * s, 115, 0, 285 * s, 115, 0, 70, 70, 6);
        if (style === 2) tube(head, trim, 160 * s, 250, 0, 320 * s, 480, 0, 50, 0, 5);
      }
      if (style === 1) cap(lining, 290, 330, 150, 110);
      else if (style === 3) cap(trim, 290, 455, 30, 205);
      else {
        box(head, lining, 0, 355, 0, 25, 160, 25);
        gem(head, trim, 0, 445, 0, 145, 155, 145);
      }
      break;
    case 2: // Wizard, spotted mushroom, top hat, sun hat
      cap(lining, -40, 265, 160, 195);
      eyes(-175, milk);
      cap(trim, 225, 265, 325, 330, 10);
      cap(coat, 260, [605, 450, 510, 390][style], [235, 360, 205, 240][style], [0, 180, 235, 135][style], 10);
      if (style === 1) {
        for (const x of [-210, 0, 210]) gem(head, milk, x, 350, x ? -140 : -275, 125, 120, 100);
      } else {
        gem(head, trim, 0, 325, -205, 145, 165, 95);
        tube(head, trim, 145, 265, 0, 330, 505, 60, 70, 0, 6);
      }
      break;
    case 3: // Four kinds of dragon
      box(head, coat, 0, 145, 0, 420, 300, 365);
      box(head, trim, 0, 35, -205, 330, 155, 230);
      eyes(-190);
      for (const s of sides) {
        box(head, lining, 95 * s, 65, -320, 40, 30, 20);
        tube(head, milk, 135 * s, 245, 30, (185 + style * 60) * s, 550 - style * 70, 100, 85, 0, 7);
        for (const y of [55, 175]) tube(head, trim, 170 * s, y, 10, 355 * s, y + style * 40, 155, 80, 0, 5);
      }
      for (const z of [-85, 60, 205]) gem(head, lining, 0, 275, z, 95, 205, 140);
      break;
    case 4: // Diver, scout, medic, knight
      cap(coat, -25, 275, 220, 240, 10);
      cap(coat, 275, 370, 240, 100, 10);
      box(head, lining, 0, 130, -175, 405, 205, 155);
      box(head, trim, 0, 135, -255, 345, 95, 30);
      box(head, milk, 90, 150, -275, 110, 25, 10);
      if (style === 0) tube(head, trim, 0, 350, 0, 0, 420, 0, 90, 90, 6);
      if (style === 1) box(head, trim, 0, 265, -220, 415, 45, 330);
      if (style === 2) for (const w of [45, 145]) box(head, trim, 0, 300, -220, w, 190 - w, 40);
      if (style === 3) gem(head, trim, 0, 395, 50, 95, 330, 590);
      break;
    case 5: // Birds with different crests
      cap(coat, -40, 250, 160, 220);
      cap(coat, 250, 335, 220, 110);
      tube(head, trim, 0, 65, -165, 0, 25, -350 - style * 50, 85, 0, 5);
      for (const s of sides) {
        gem(head, milk, 95 * s, 150, -165, 180, 185, 125);
        box(head, ink, 85 * s, 145, -220, 50, 80, 25);
        gem(head, lining, 185 * s, 50, 30, 120, 265, 235);
      }
      for (let i = 0; i <= style; i++) tube(head, trim, 0, 270, 0, (2 * i - style) * 80, 530 - i * 30, 135, 70, 0, 6);
      break;
    case 6: // Royals with a fan of jewels
      box(head, lining, 0, 110, 0, 360, 310, 315);
      eyes(-165, milk);
      cap(trim, 220, 310, 245, 265);
      for (let i = -2; i <= 2; i++) {
        const tip = 505 + (style % 2 ? 1 : -1) * Math.abs(i) * 45;
        const x = i * (110 + style * 15);
        tube(head, trim, i * 95, 280, -125, x, tip, -125, 70, 0, 5);
        gem(head, coat, x, tip, -125, 85, 125, 85);
      }
      break;
    case 7: // Sprout, flower, seed pod, palm
      cap(coat, -35, 255, 180, 225);
      cap(coat, 255, 340, 225, 110);
      eyes(-190);
      box(head, lining, 0, 60, -200, 70, 20, 25);
      tube(head, lining, 0, 330, 0, 0, 465, 0, 30, 25, 5);
      for (const s of sides) {
        gem(head, trim, 145 * s, 440, 0, 320, 145, 140);
        if (style % 2) tube(head, trim, 0, 415, 0, 220 * s, 610, 0, 90, 0, 6);
      }
      if (style === 1 || style === 2) gem(head, milk, 0, 505, 0, 155, 230, 145);
  }
  return parts;
}

export const samples = palettes.map(draw);

// Stress distinct uploads while keeping the same distribution of triangle counts.
// Vary body proportions and the coat colour independently for each wearer.
export function variant(index: number) {
  const base = samples[index % samples.length];
  const coat = base[2][1];
  const tint = '#' + ((index * 0x9e3779) & 0xffffff).toString(16).padStart(6, '0');
  const parts = base.map(part => part[1] === coat ? [part[0], tint, ...part.slice(2)] : part);
  const serial = Math.floor(index / samples.length);
  parts[0] = [...base[0].slice(0, 6), 260 + 5 * (serial % 13), 120 + 5 * Math.floor(serial / 13), 210];
  return parts;
}
