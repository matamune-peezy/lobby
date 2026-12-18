export function floor(mesh) {
  mesh.box(0, .05, 0, 5, .1, 5, 0x243649);
  for (const side of [-1, 1]) {
    mesh.box(0, .08, side * 2.5, 5, .04, .04, 0x76efff, 'emissive');
    mesh.box(side * 2.5, .08, 0, .04, .04, 5, 0x76efff, 'emissive');
  }
}
