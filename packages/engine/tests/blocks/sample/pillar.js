// The four columns share a template even though each has its own position.
export function pillar(mesh, x, z) {
  mesh.cylinder([x,.1,z], [x,2.35,z], .19, .11, 0x7999b8, 'metal');
  mesh.box(x, .2, z, .52, .2, .52, 0x364769);
  mesh.box(x, 2.4, z, .5, .2, .5, 0x83dcff, 'glass');
}
