import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, clamp, dot, equirectUV, float, floor, fract, fwidth, max, mix,
  normalWorld, positionWorld, reflect, screenCoordinate, select, sin, smoothstep, texture, vec2, vec3, vec4,
} from 'three/tsl';
import { HORIZON } from '../world/sky';
import { dissolve } from '../world/fog';

/** Both sides of an LOD transition must sample the same screen-space mask. */
export function coverageGrain() {
  return fract(dot(floor(screenCoordinate.xy), vec2(.06711056, .00583715))).mul(52.982).fract();
}

/** One opaque shader. Instance attributes carry the block's clipping box,
 * its finish, colour, and the coverage interval used during detail changes. */
export function facadeMaterial(sky: THREE.Texture) {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.fragmentNode = Fn(() => {
    const low = attribute('blockLow', 'vec4');
    const high = attribute('blockHigh', 'vec4');
    const p = positionWorld;
    p.lessThan(low.xyz).any().or(p.greaterThan(high.xyz).any()).discard();
    // Complementary masks keep depth writes and avoid transparent sorting.
    const grain = coverageGrain();
    grain.lessThan(low.w).or(grain.greaterThanEqual(high.w)).discard();

    const tint = attribute('finish', 'vec4');
    const n = normalWorld;
    const view = cameraPosition.sub(p);
    const eye = view.normalize();
    const grazing = float(1).sub(max(dot(n, eye), 0)).pow(3);
    const uv = equirectUV(reflect(eye.negate(), n));
    const reflected = texture(sky, vec2(uv.x, abs(uv.y.mul(2).sub(1)))).level(float(2.65)).rgb;
    const rim = vec3(.16, .29, .44).mul(grazing);
    const shade = max(dot(n, vec3(.48, .77, .42)), 0).mul(.64).add(.27);
    const lift = smoothstep(0, 48, p.y);
    const matte = tint.rgb.mul(shade).add(rim.mul(.23)).add(lift.mul(.035));
    const metal = matte.mul(.64).add(reflected.mul(.62)).add(rim.mul(.75));
    const glass = tint.rgb.mul(.23).add(reflected.mul(.73)).add(rim.mul(.54));
    const glow = clamp(tint.rgb, 0, .91);

    // Vertical bands wrap each face in world metres. Fade subpixel mullions
    // towards the mean light of a floor to prevent sparkling at a distance.
    // A 45-degree bevel needs one stable projection. Tiny differences
    // between interpolated normals would swap the window grid per pixel.
    const along = select(abs(n.x).greaterThan(abs(n.z).add(.001)), p.z, p.x);
    const grid = vec2(along.div(1.55), p.y.div(3.15));
    const cell = floor(grid);
    const delta = abs(fract(grid).sub(.5));
    const pixel = clamp(fwidth(grid).mul(.5), .004, .3);
    const opening = float(1).sub(smoothstep(vec2(.435,.30).sub(pixel), vec2(.435,.30).add(pixel), delta));
    const seed = fract(sin(dot(cell, vec2(12.83, 37.57))).mul(2381.9));
    const lit = smoothstep(.63,.74,seed).mul(seed.mul(.65).add(.13));
    const light = mix(lit.mul(opening.x).mul(opening.y), .15, smoothstep(.15,.68,pixel.x.mul(2)));
    const windows = mix(glass.mul(.63).add(glow.mul(light)), metal.mul(.35), smoothstep(.45,.86,abs(n.y)));
    const paint = select(tint.w.lessThan(.5), matte,
      select(tint.w.lessThan(1.5), metal, select(tint.w.lessThan(2.5), glass,
        select(tint.w.lessThan(3.5), glow, windows))));
    // The street's fog takes the building apart as it is let go of (./fog).
    return vec4(dissolve(clamp(paint, 0, .94), n, vec3(...HORIZON)), 1);
  })();
  return material;
}
