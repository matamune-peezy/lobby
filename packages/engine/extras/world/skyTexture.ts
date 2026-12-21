import * as THREE from 'three/webgpu';
import { Fn, If, cameraProjectionMatrix, cameraViewMatrix, dot, equirectUV, float, normalize, positionGeometry, select, sin, texture, time, varying, vec2, vec3, vec4 } from 'three/tsl';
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

/**
 * The sky as something in the scene, at the far end of the depth buffer and drawn after all else that is solid, so
 * that it costs nothing where a building stands before it. (The scene's own background is drawn first, over the
 * whole picture.) `reversed` says that depth runs from far to near, and `still` keeps the stars from flickering.
 *
 * Below the horizon it is the sky turned over and out of focus, which the ground lets through as its mirror (./ground).
 */
export function createSky(map: THREE.Texture, { still = false, reversed = false } = {}): THREE.Mesh {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.depthWrite = false;
  material.side = THREE.BackSide;
  // A box around the eye: only the direction to a corner counts, and not how far away it is.
  const corner = cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(positionGeometry, 0)).xyz, 1));
  material.vertexNode = vec4(corner.xy, reversed ? float(0) : corner.w, corner.w);
  const looking = varying(positionGeometry) as Node<'vec3'>;
  material.fragmentNode = Fn(() => {
    const straight = normalize(looking);
    const ray = vec3(straight.x, straight.y.abs(), straight.z);
    const light = texture(map, skyUV(ray)).bias(select(straight.y.lessThan(0), 3.2, 0)).toVar();
    const color = light.rgb.toVar();
    // Only the star contribution flickers, and only in the sky itself. Two slow waves keep nearby stars
    // out of sync while their positions stay fixed when the camera turns.
    if (!still) {
      If(straight.y.greaterThan(0), () => {
        const phase = dot(ray, vec3(91, 147, 61));
        const pulse = sin(phase.add(time.mul(3.6))).mul(0.17)
          .add(sin(dot(ray, vec3(-167, 83, 42)).sub(time.mul(5.2))).mul(0.11));
        color.addAssign(light.a.mul(pulse));
      });
    }
    return vec4(color, 1);
  })();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
  mesh.name = 'Sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}
