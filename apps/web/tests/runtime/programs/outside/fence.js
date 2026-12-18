export const COLOURS = { ground: 0x2c3540, wood: 0x8a6a45, iron: 0x313a44, lamp: 0xffcc66 };
export function fence(mesh,x,z) {
  for (const side of [-1,1]) {
    mesh.beam([-x,1,z*side],[x,1,z*side],.2,.4,COLOURS.wood);
    mesh.beam([x*side,1,-z],[x*side,1,z],.2,.4,COLOURS.wood);
  }
  mesh.extrusion([[-1,z],[0,z-.5],[1,z],[0,z+.5]],.2,2,COLOURS.iron,'metal');
}
