import { COLOURS } from '../fence.js';

export function tower(mesh,x,z,h) {
  mesh.cylinder([x,.25,z],[x,h,z],.6,.3,COLOURS.wood);
  mesh.beam([x,h*.6,z],[x+.9,h*.8,z],.1,.1,COLOURS.iron);
  mesh.ellipsoid([x,h,z],[.3,.6,.3],COLOURS.lamp,'emissive');
}
