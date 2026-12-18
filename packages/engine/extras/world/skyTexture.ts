import * as THREE from 'three';
import { equirectUV, vec2 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { bakeSky } from './sky';

/** Where in the sky's texture the light from `direction` is. It has the upper half alone. */
export function skyUV(direction: Node<'vec3'>) {
  const uv = equirectUV(direction);
  return vec2(uv.x, uv.y.mul(2).sub(1));
}

export function makeSky({ data, width, height } = bakeSky()): THREE.DataTexture {
  const map = new THREE.DataTexture(data, width, height);
  map.wrapS = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}
