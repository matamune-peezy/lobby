// Local benchmark only. Split the same flat faces at each setting so articulation,
// screen coverage, colour, overdraw and the number of people stay comparable.
import * as THREE from 'three';
import { compileAvatar, type Design } from './AvatarDesign';
import { samples } from './AvatarSamples';

export const budgets = [500, 2500, 5000, 10000, 20000, 30000, 40000, 80000];

export function stressDesign(person: number, triangles: number): Design {
  if (!budgets.includes(triangles)) throw new Error('Unsupported triangle count.');
  const design = compileAvatar(samples[person]);
  const source = design.geometry;
  const geometry = new THREE.BufferGeometry();
  // Each bisection introduces exactly one vertex and one extra triangle.
  let next = source.attributes.position.count;
  const vertices = next + triangles - design.triangles;
  const indices = vertices < 65536 ? new Uint16Array(triangles * 3) : new Uint32Array(triangles * 3);
  const flat: THREE.BufferAttribute[] = [];
  for (const [name, attr] of Object.entries(source.attributes)) {
    const data = name === 'skinIndex' ? new Uint16Array(vertices * attr.itemSize) : new Float32Array(vertices * attr.itemSize);
    data.set(attr.array);
    const attribute = new THREE.BufferAttribute(data, attr.itemSize);
    geometry.setAttribute(name, attribute);
    if (name !== 'position') flat.push(attribute);
  }
  const position = geometry.attributes.position;
  const lengthSq = (a: number, b: number) =>
    (position.getX(a) - position.getX(b)) ** 2 + (position.getY(a) - position.getY(b)) ** 2 +
    (position.getZ(a) - position.getZ(b)) ** 2;
  let at = 0;
  function split(a: number, b: number, c: number, count: number): void {
    if (count === 1) {
      indices[at++] = a;
      indices[at++] = b;
      indices[at++] = c;
      return;
    }
    // Bisect the longest edge. Each sample face has one joint, normal and paint.
    const ab = lengthSq(a, b), bc = lengthSq(b, c), ca = lengthSq(c, a);
    if (bc > ab && bc >= ca) [a, b, c] = [b, c, a];
    else if (ca > ab) [a, b, c] = [c, a, b];
    const m = next++;
    for (const attr of flat) attr.copyAt(m, attr, a);
    position.setXYZ(m, (position.getX(a) + position.getX(b)) / 2,
      (position.getY(a) + position.getY(b)) / 2, (position.getZ(a) + position.getZ(b)) / 2);
    const left = Math.floor(count / 2);
    split(a, m, c, left);
    split(m, b, c, count - left);
  }
  const src = source.index!.array;
  for (let i = 0; i < design.triangles; i++) {
    const count = Math.floor((i + 1) * triangles / design.triangles) - Math.floor(i * triangles / design.triangles);
    split(src[3 * i], src[3 * i + 1], src[3 * i + 2], count);
  }
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  source.dispose();
  return { ...design, code: `stress:${person}:${triangles}`, bytes: 0, geometry, triangles };
}
