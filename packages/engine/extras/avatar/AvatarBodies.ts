// Low-poly examples for the body benchmark. These are regular avatar.json
// drawings, so an agent can change a silhouette without adding renderer code.
import { styles } from './AvatarLook';

const colors = [
  ['#ff7031', '#fff0b2', '#422037'],
  ['#26bdac', '#ffe76c', '#15294e'],
  ['#8953f2', '#6cfff5', '#292151'],
  ['#ed3754', '#ffffdb', '#541938'],
  ['#257ada', '#ffd260', '#152858'],
  ['#e0eafc', '#7ef7ff', '#354e7a'],
  ['#edb035', '#e4484b', '#401934'],
  ['#8cc53e', '#e5ff96', '#17463c'],
];
const ink = '#0f1028',
  light = '#fff9ed';

// Hair, skin, eyes, cloth, piping, lining, leather.
const portraits = [
  ['#ac4031', '#ffd2a2', '#399b91', '#126560', '#ffc061', '#ffedcb', '#332638'],
  ['#d1eafd', '#c88572', '#f0b943', '#51368d', '#55ecd6', '#bcb9ff', '#252040'],
  ['#293052', '#f2a777', '#61d4ff', '#ea6c37', '#ffdb66', '#fff1c7', '#1d1c38'],
  ['#eab662', '#87503d', '#a2d156', '#902e40', '#ffb35f', '#fff3d2', '#361b39'],
  ['#464059', '#ffe2bf', '#ce6054', '#374164', '#fd7868', '#e6e4de', '#211e35'],
  ['#dc879c', '#fbc495', '#684597', '#efdbc0', '#ba4053', '#ffecae', '#49294c'],
  ['#39202d', '#a56948', '#ea9e36', '#5b7761', '#f39b59', '#fde3a2', '#292635'],
  ['#297a83', '#ffe1aa', '#36328a', '#1d3c68', '#67e7ce', '#eeeeff', '#261c40'],
];

export function bodySample(index: number) {
  const style = Math.floor(index / 4) % colors.length;
  const slot = index % 4;
  const unique = '#' + ((index * 0x9e3779) & 0xffffff).toString(16).padStart(6, '0');
  if (slot !== 1) {
    const variant = slot === 0 ? 0 : slot - 1;
    const [hair, skin, iris, cloth, trim, lining, dark] = portraits[(style + variant) % portraits.length];
    const cut = styles.cut[(style + [0, 4, 3][variant]) % 6];
    const legs = styles.legs[[style % 2, 2, (style + 1) % 2][variant]];
    const eyes = styles.eyes[(style + [0, 2, 1][variant]) % 3];
    const coat = styles.coat[(style + [0, 2, 1][variant]) % 3];
    const look = { cut, legs, eyes, coat, hair, skin, iris, cloth: index < 32 ? cloth : unique, trim, lining, dark };
    const parts: (string | number)[][] = [];
    // Accessories use the same ordinary parts an agent can append to a look.
    if (legs === 'none') {
      for (const s of [-1, 1]) {
        parts.push(['head', trim, 'tube', s * 155, 220, -130, s * 315, 450, -55, 50, 0, 5],
          ['head', lining, 'tube', s * 195, 225, -100, s * 345, 325, -30, 45, 0, 4],
          ['head', trim, 'gem', s * 225, 75, -145, 45, 135, 45]);
      }
    } else if (style % 3 === 0 && slot === 0) {
      parts.push(['head', trim, 'gem', -190, 230, -145, 125, 125, 95],
        ['head', lining, 'tube', -185, 245, -140, -405, 470, -25, 55, 0, 5],
        ['head', trim, 'tube', -190, 235, -140, -370, 340, -55, 50, 0, 4]);
    } else if (style % 3 === 1) {
      for (const s of [-1, 1]) parts.push(['head', hair, 'tube', s * 140, 315, 10, s * 230, 540, 15, 95, 0, 5]);
    }
    if (legs === 'none') parts.push(['hips', trim, 'gem', 0, -620, 140, 95, 130, 110]);
    return { body: 'humanoid', scale: [105 + style % 3 * 4, 94 + style % 4 * 2, 100], look, parts };
  }
  const [base, trim, shadow] = colors[style];
  const coat = index < 32 ? base : unique;
  const parts: (string | number)[][] = [];
  const box = (joint: string, color: string, ...args: number[]) => parts.push([joint, color, 'box', ...args]);
  const gem = (joint: string, color: string, ...args: number[]) => parts.push([joint, color, 'gem', ...args]);
  const tube = (joint: string, color: string, ...args: number[]) => parts.push([joint, color, 'tube', ...args]);
  // A brush tail, pointed ears and contrasting socks.
  tube('spine', coat, 0, 0, 450, 0, 0, -465, 225, 255, 8);
  tube('chest', trim, 0, 0, -50, 0, 0, -215, 275, 165, 7);
  tube('hips', coat, 0, 40, 100, 0, 330, 525, 100, 170, 6);
  tube('hips', trim, 0, 315, 505, 0, 490, 635, 175, 0, 6);
  if (style % 2) {
    for (const z of [-205, 0, 205]) gem('spine', shadow, 0, 235, z, 160, 315, 260);
  } else {
    tube('chest', shadow, 0, 0, -10, 0, 0, -75, 270, 280, 7);
  }
  tube('head', coat, 0, -120, 0, 0, 190, 0, 180, 260, 8);
  tube('head', coat, 0, 190, 0, 0, 275, 0, 260, 100, 8);
  tube('head', trim, 0, 0, -125, 0, 15, -310, 135, 65, 6);
  gem('head', ink, 0, 40, -310, 140, 100, 80);
  for (const s of [-1, 1]) {
    const side = s < 0 ? 'left' : 'right';
    for (const front of [true, false]) {
      const limb = front ? 'Arm' : 'Leg';
      tube(side + 'Upper' + limb, coat, 0, 60, 0, 0, -350, 0, 125, 85, 5);
      tube(side + 'Lower' + limb, shadow, 0, 55, 0, 0, -290, 0, 90, 65, 5);
      tube(side + (front ? 'Hand' : 'Foot'), trim, 0, -80, -50, 0, 60, -15, 110, 65, 5);
    }
    gem('spine', shadow, s * 220, 30, 45, 65, 290, 135);
    box('head', ink, s * 105, 80, -190, 55, 85, 55);
    box('head', light, s * 105, 100, -220, 25, 25, 10);
    tube('head', coat, s * 145, 185, -25, s * (205 + style * 5), 485 - style * 20, 45, 130, 0, 5);
    gem('head', shadow, s * 165, 300 - style * 10, -45, 125, 225 - style * 10, 110);
    gem('head', trim, s * 215, -30, -100, 235, 150, 145);
  }
  return { body: 'quadruped', scale: [100 + style * 2, 105 - style * 4, 100], parts };
}
