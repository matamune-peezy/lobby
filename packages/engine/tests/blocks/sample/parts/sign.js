import { palette } from './palette.js';

export function sign(mesh) {
  mesh.box(0, 1.45, -2, 2.6, 1.1, .16, 0x18202b);
  for (const side of [-1, 1]) {
    mesh.beam([side * .68,1.72,-1.9], [0,1.18,-1.9], .12, .12, palette.ice, 'emissive');
  }
}
