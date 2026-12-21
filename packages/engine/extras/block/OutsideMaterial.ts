import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, attribute, cameraPosition, clamp, dot, equirectUV, float, floor, fract, fwidth, max, mix,
  normalWorld, positionLocal, positionWorld, reflect, screenCoordinate, select, sin, smoothstep, texture, vec2, vec3, vec4,
} from 'three/tsl';
import { HORIZON } from '../world/sky';
import { dissolving, fogged } from '../world/fog';
import { MIRRORED } from './ClientShapeGeometry';

/** Both sides of an LOD transition must sample the same screen-space mask. */
export function coverageGrain() {
  return fract(dot(floor(screenCoordinate.xy), vec2(.06711056, .00583715))).mul(52.982).fract();
}

/** One opaque shader. Instance attributes carry the block's clipping box,
 * its finish, colour, and the coverage interval used during detail changes.
 *
 * Half of the corners hang under the ground (`reflected` in ./ClientShapeGeometry): the ground lets some of what is
 * under it through (../world/ground), which makes it the mirror of the street. Such a pixel is worked out
 * for the place that is mirrored in it and for an eye as deep under the ground as the real one is above. */
export function facadeMaterial(sky: THREE.Texture) {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  const side = attribute('side', 'float');
  const over = vec3(1, side, 1);
  // What hangs under a block out of reach shrinks to a point, so that nothing of it is drawn.
  const from = attribute('blockLow', 'vec4').xz.sub(cameraPosition.xz), to = cameraPosition.xz.sub(attribute('blockHigh', 'vec4').xz);
  const out = side.lessThan(0).and(max(from, to, 0).length().greaterThan(MIRRORED));
  material.positionNode = select(out, vec3(0), positionLocal.mul(over));
  material.fragmentNode = Fn(() => {
    const low = attribute('blockLow', 'vec4');
    const high = attribute('blockHigh', 'vec4');
    const p = positionWorld.mul(over);
    p.lessThan(low.xyz).any().or(p.greaterThan(high.xyz).any()).discard();
    // Complementary masks keep depth writes and avoid transparent sorting.
    const grain = coverageGrain();
    grain.lessThan(low.w).or(grain.greaterThanEqual(high.w)).discard();

    const tint = attribute('finish', 'vec4');
    const n = normalWorld;
    const view = cameraPosition.mul(over).sub(p);
    const shade = max(dot(n, vec3(.48, .77, .42)), 0).mul(.64).add(.27);

    // Vertical bands wrap each face in world metres. Fade subpixel mullions
    // towards the mean light of a floor to prevent sparkling at a distance.
    // A 45-degree bevel needs one stable projection. Tiny differences
    // between interpolated normals would swap the window grid per pixel.
    const along = select(abs(n.x).greaterThan(abs(n.z).add(.001)), p.z, p.x);
    const grid = vec2(along.div(1.55), p.y.div(3.15));
    // Everything that asks the neighbouring pixels stands before the first branch.
    const pixel = clamp(fwidth(grid).mul(.5), .004, .3).toVar();
    const melt = dissolving(n, p);

    // Each finish is worked out only where it is seen: a wall fills the picture, and most of it is matte.
    const color = vec3(0).toVar();
    If(side.lessThan(0), () => {
      // In the ground: the finishes without what they mirror themselves, and the higher over the ground, the more is lost,
      // since it is not a perfect mirror.
      const dye = select(tint.w.lessThan(.5), shade, select(tint.w.lessThan(1.5), shade.mul(.64), select(tint.w.lessThan(2.5), .23, select(tint.w.lessThan(3.5), .91, .3))));
      const paint = tint.rgb.mul(dye).add(select(tint.w.greaterThan(.5).and(tint.w.lessThan(2.5)), vec3(.03, .04, .055), vec3(0)));
      const far = smoothstep(MIRRORED * .5, MIRRORED, view.xz.length());
      const lost = smoothstep(0, 26, p.y).mul(.8).max(fogged(), far);
      lost.greaterThanEqual(1).discard();
      color.assign(mix(paint, vec3(.03, .04, .06), lost));
    }).Else(() => {
      const eye = view.normalize();
      const grazing = float(1).sub(max(dot(n, eye), 0)).pow(3);
      const rim = vec3(.16, .29, .44).mul(grazing).toVar();
      const mirrored = () => {
        const uv = equirectUV(reflect(eye.negate(), n));
        return texture(sky, vec2(uv.x, abs(uv.y.mul(2).sub(1)))).level(float(2.65)).rgb.toVar();
      };
      const matte = () => tint.rgb.mul(shade).add(rim.mul(.23)).add(smoothstep(0, 48, p.y).mul(.035));
      const metal = (light: THREE.Node<'vec3'>) => matte().mul(.64).add(light.mul(.62)).add(rim.mul(.75));
      const glass = (light: THREE.Node<'vec3'>) => tint.rgb.mul(.23).add(light.mul(.73)).add(rim.mul(.54));
      const glow = () => clamp(tint.rgb, 0, .91);
      If(tint.w.lessThan(.5), () => {
        color.assign(matte());
      }).ElseIf(tint.w.lessThan(1.5), () => {
        color.assign(metal(mirrored()));
      }).ElseIf(tint.w.lessThan(2.5), () => {
        color.assign(glass(mirrored()));
      }).ElseIf(tint.w.lessThan(3.5), () => {
        color.assign(glow());
      }).Else(() => {
        const reflected = mirrored();
        const cell = floor(grid);
        const delta = abs(fract(grid).sub(.5));
        const opening = float(1).sub(smoothstep(vec2(.435,.30).sub(pixel), vec2(.435,.30).add(pixel), delta));
        const seed = fract(sin(dot(cell, vec2(12.83, 37.57))).mul(2381.9));
        const lit = smoothstep(.63,.74,seed).mul(seed.mul(.65).add(.13));
        const light = mix(lit.mul(opening.x).mul(opening.y), .15, smoothstep(.15,.68,pixel.x.mul(2)));
        color.assign(mix(glass(reflected).mul(.63).add(glow().mul(light)), metal(reflected).mul(.35), smoothstep(.45,.86,abs(n.y))));
      });
      color.assign(clamp(color, 0, .94));
      // The street's fog takes the building apart as it is let go of (./fog).
      melt(color, vec3(...HORIZON));
    });
    return vec4(color, 1);
  })();
  return material;
}
