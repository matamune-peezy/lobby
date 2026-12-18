// This place has only a street view. Stepping in leaves it visible.
import { floor } from './floor.js';
import { pillar } from './pillar.js';
import { lamp } from './parts/lamp.js';
import { sign } from './parts/sign.js';

export function outside(mesh, block) {
  floor(mesh);
  for (const x of [-2, 2]) for (const z of [-2, 2]) pillar(mesh, x, z);
  lamp(mesh);
  sign(mesh);
}
