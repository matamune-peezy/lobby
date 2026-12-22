// The ground of the outside world: dark glass, a slab of it every four metres, and avenues between the districts with a lit
// curb on both sides, a broken line along the middle and pools of light under the lamps (./lamps).
//
// THE MIRROR. The glass is drawn last of what is solid, and lets what is under it through: the lower half of the sky,
// which is the upper half turned over (../../systems/ClientStage), and the buildings and lamps hanging under the
// ground. So the street is mirrored without being drawn a second time. The flatter one looks, the more
// comes through, as with real glass, up to the horizon, where the ground passes into the sky.
//
// Where the buildings are not mirrored (`ClientGraphics.mirrors`), nothing but the sky would come through. There the
// glass is solid and looks the sky up by itself, which gives the same picture for less.
//
// Where the world hands districts to areas with a margin of their own (./WorldList), the curb on each side of an
// avenue keeps to the margin of the district on that side. The ground knows the margins of the districts around
// the camera from a small texture, which `follow` writes anew when the camera comes into another district or the
// areas change.

import {
  Fn, If, abs, cameraPosition, exp, float, floor, fract, fwidth, max, min, mix, oneMinus,
  positionWorld, smoothstep, step, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { BLOCK_MARGIN_M, rulesOf } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { DISTRICT_SIZE, GROUND_SIZE } from './grid';
import { HORIZON } from './sky';
import { fogFar, fogged } from './fog';
import { skyUV } from './skyTexture';

/** How wide the pavement in front of a block is, in metres: the curb is that much short of the district's margin. */
export const PAVEMENT = 3;

/**
 * How far the curb of an avenue is from its middle on open ground, in metres: a block stays `BLOCK_MARGIN_M` (12) from
 * the edge of its district, and the pavement in front of it is 3 m wide.
 */
const CURB = BLOCK_MARGIN_M - PAVEMENT;

/**
 * How many districts the ground knows the curbs of along each side, with the camera's in the middle: eight to each
 * side, more than 2 km, which is farther than anybody sees. Beyond them the curb is that of open ground.
 */
const KNOWN = 17;
const HALF = (KNOWN - 1) / 2;

/**
 * In how many tiles along each side the sheet is drawn. In one piece it is cut off right before the eye, from corners
 * kilometres away, and how deep it lies then comes out wrong by a hand's breadth or more from some places: enough to
 * hide feet, wheels and what lies on the ground.
 *
 * The sheet goes along with the eye. A corner of a tile that is exactly beside or below the eye of somebody who looks
 * level leaves the graphics card nothing to go by, and the tiles around it come out blank. So the eye is over the middle
 * of one, which an odd number has, and the sheet is turned a little from the ways that people face.
 */
const GROUND_TILES = 49;
const GROUND_TURN = 0.4;

/** The ground, and what keeps its curbs to the margins of the districts around the camera. */
export interface Ground {
  mesh: THREE.Mesh;
  /** Whether it lets through what hangs under it, or is solid and mirrors the sky alone. */
  mirrors: boolean;
  /** Has the curbs go by `areas` around the place `x`, `z`. Cheap while neither the district there nor the areas change. */
  follow(x: number, z: number, areas: readonly AreaGround[]): void;
}

/** Metres to the nearest of the marks that stand `spacing` apart, less than 0 on the near side of it. */
function repeat(value: THREE.Node<'float'>, spacing: number) {
  return fract(value.div(spacing).add(0.5)).sub(0.5).mul(spacing);
}

/**
 * How much of the pixel a line covers whose middle is `distance` away. One thinner than a pixel is drawn a
 * pixel wide and as much fainter, and lines `pitch` apart are gone before they run into each other.
 */
function stroke(distance: THREE.Node<'float'>, pixel: THREE.Node<'float'>, radius: number, pitch: number) {
  const half = max(pixel.mul(0.5), float(0.0001));
  const width = max(half, radius);
  const coverage = oneMinus(smoothstep(width.sub(half), width.add(half), abs(distance)));
  return coverage.mul(float(radius).div(width)).mul(oneMinus(smoothstep(pitch * 0.24, pitch * 0.6, pixel)));
}

function glow(distance: THREE.Node<'float'>, width: number) {
  return exp(abs(distance).mul(-1 / width));
}

/** Slabs of dark glass, four metres wide, that mirror the street, and the avenues between the districts of 256 m. */
export function createGround(sky: THREE.Texture): Ground {
  // How far the curb is from the middle of the avenue in each district known, in whole metres, the row of the
  // districts with the lowest z first; and the numbers of the district in the first column of the first row.
  const curbs = new Uint8Array(KNOWN * KNOWN).fill(CURB);
  const known = new THREE.DataTexture(curbs, KNOWN, KNOWN, THREE.RedFormat, THREE.UnsignedByteType);
  known.minFilter = known.magFilter = THREE.NearestFilter;
  known.generateMipmaps = false;
  known.needsUpdate = true;
  const first = uniform(new THREE.Vector2(-HALF, -HALF));
  // 1 where the texture says anything but the curb of open ground. It is not read otherwise.
  const varied = uniform(0);
  let at: string | undefined;
  let by: readonly AreaGround[] | undefined;

  const make = (clear: boolean) => {
    const material = new THREE.NodeMaterial();
    material.fog = false;
    if (clear) {
      // Its own colour, and what is under it by what the alpha leaves over.
      material.transparent = true;
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneMinusSrcAlphaFactor;
    }
    material.fragmentNode = Fn(() => {
      const p = positionWorld.xz;
      const ray = positionWorld.sub(cameraPosition);
      const distance = ray.length().toVar();
      const pixel = fwidth(p).toVar();
      const near = oneMinus(smoothstep(14, 68, distance));
      // 1 straight down and 0 along the ground.
      const steep = cameraPosition.y.div(max(distance, 0.01)).clamp(0, 1);
      const flat = oneMinus(steep);
      const flat2 = flat.mul(flat);
      const mirror = flat2.mul(flat2).mul(flat).mul(0.66).add(0.2);

      // A slab's joints stand two metres off the middle of the streets. The lit rim is on one side of each.
      const grid = (radius: number, shift: number) => max(
        stroke(repeat(p.x.add(shift), 4), pixel.x, radius, 4),
        stroke(repeat(p.y.add(shift), 4), pixel.y, radius, 4),
      );
      const joint = grid(0.017, 2);
      const rim = grid(0.007, 2.033);
      const whole = oneMinus(joint.mul(0.85));
      const color = vec3(0.007, 0.012, 0.022).mul(whole).add(vec3(0.15, 0.28, 0.38).mul(rim.mul(0.72))).toVar();

      // How far this district's curb is from the middle of its avenues: as the texture has it, or that of open
      // ground beyond the districts it knows, and everywhere in a world without areas.
      const curbOf = (cell: THREE.Node<'vec2'>) => {
        const inside = step(0, cell.x).mul(step(cell.x, KNOWN - 1)).mul(step(0, cell.y)).mul(step(cell.y, KNOWN - 1));
        const kept = texture(known, cell.add(vec2(0.5, 0.5)).div(KNOWN)).level(float(0)).r.mul(255);
        return mix(float(CURB), kept, inside);
      };
      const cell = floor(p.div(DISTRICT_SIZE)).sub(first);
      const off = float(CURB).toVar();
      If(varied.greaterThan(0), () => {
        off.assign(curbOf(cell));
      });

      // The curb, in metres from the avenue to the district. Its corners are cut back equally along both avenues,
      // so that it turns there and does not run across the crossing.
      const x = abs(repeat(p.x, DISTRICT_SIZE)), z = abs(repeat(p.y, DISTRICT_SIZE));
      const street = min(x, z).toVar(), along = max(x, z).toVar();
      const curb = min(street.sub(off), x.add(z).sub(off.mul(2.3)).mul(Math.SQRT1_2)).toVar();
      // Everything that asks the neighbouring pixels stands before the first branch that differs from pixel to pixel.
      const curbPixel = max(fwidth(curb), 0.0001).toVar();
      const alongZ = step(x, z);
      const breadth = mix(pixel.y, pixel.x, alongZ).toVar();
      const length = mix(pixel.x, pixel.y, alongZ).toVar();

      // Between the slabs near the eye: a pin where four of them meet.
      If(near.greaterThan(0), () => {
        const corner = max(abs(repeat(p.x.add(2), 4)), abs(repeat(p.y.add(2), 4)));
        const pins = grid(0.012, 2).mul(oneMinus(smoothstep(0.085, 0.2, corner))).mul(near);
        color.addAssign(vec3(0.82, 0.97, 1).mul(pins.mul(0.66)));
      });

      // The avenue, as far as its paint, its curb and the light of its lamps reach. The rest of a district has none of it.
      If(street.lessThan(off.add(7)).or(curb.lessThan(curbPixel.add(4))), () => {
        const spill = glow(curb, 0.14).mul(0.41).add(glow(curb, 0.58).mul(0.13));
        const strip = stroke(curb, curbPixel, 0.019, 12);
        const second = stroke(curb.sub(0.12), curbPixel, 0.006, 12);
        const inlay = stroke(curb.add(0.16), curbPixel, 0.036, 12)
          .mul(oneMinus(smoothstep(0.23, 0.25, abs(repeat(along, 4))))).mul(near);
        // A broken line along the middle of an avenue, 6 m of it in every 12, which ends before a crossing.
        // Looking down the road, one pixel spans far more metres along a dash than across it. Filter the two
        // directions separately, averaging paint and gap when a whole repeat fits in a pixel.
        const half = max(length.mul(0.5), 0.0001);
        const dash = oneMinus(smoothstep(float(3).sub(half), half.add(3), abs(repeat(along, 12))));
        const start = off.add(3);
        const middle = stroke(street, breadth, 0.09, 12)
          .mul(mix(dash, float(0.5), smoothstep(6, 12, length)))
          .mul(smoothstep(start.sub(half), start.add(half), along));
        color.addAssign(vec3(0.17, 0.69, 0.95).mul(spill.add(second.mul(0.68)))
          .add(vec3(0.82, 0.97, 1).mul(strip))
          .add(vec3(1, 0.74, 0.4).mul(inlay.add(middle.mul(0.8)))));
        // The light of the lamps on both sides, every 32 m (./lamps): pools of it close by, and from afar a road that is lit.
        // They go by the curb of the district across the avenue too, half and half in its middle, so that
        // two districts of different margins have no edge of light between them.
        const lit = off.toVar();
        If(varied.greaterThan(0), () => {
          const local = p.sub(floor(p.div(DISTRICT_SIZE)).mul(DISTRICT_SIZE));
          const across = step(DISTRICT_SIZE / 2, local).mul(2).sub(1);
          const neighbour = cell.add(mix(vec2(0, across.y), vec2(across.x, 0), alongZ));
          lit.assign(mix(off.add(curbOf(neighbour)).mul(0.5), off, smoothstep(0, off, street)));
        });
        const beside = repeat(along, 32), aside = street.sub(lit);
        const pool = exp(beside.mul(beside).add(aside.mul(aside)).mul(-1 / 46));
        color.addAssign(vec3(1, 0.62, 0.3).mul(mix(pool.mul(0.32), float(0.13), smoothstep(120, 700, distance)))
          .mul(oneMinus(smoothstep(lit, lit.add(7), street))));
      });
      // From high up the far ground pales towards the horizon, long before the fog itself.
      const air = smoothstep(0.25, 1, distance.div(fogFar)).mul(smoothstep(0.03, 0.12, steep)).mul(0.8);
      const fog = max(fogged(), air);
      if (clear) return vec4(mix(color, vec3(...HORIZON), fog), oneMinus(mirror.mul(whole).mul(oneMinus(fog))));
      const light = texture(sky, skyUV(ray.normalize().mul(vec3(1, -1, 1)))).level(float(2.6)).rgb;
      return vec4(mix(color.add(light.mul(mirror).mul(whole)), vec3(...HORIZON), fog), 1);
    })();
    return material;
  };
  let mirrors = true;
  const glass: { clear?: THREE.NodeMaterial; solid?: THREE.NodeMaterial } = { clear: make(true) };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, GROUND_TILES, GROUND_TILES), glass.clear);
  mesh.rotation.set(-Math.PI / 2, 0, GROUND_TURN);
  mesh.frustumCulled = false;
  // Before everything else that is seen through, the lowest of the panels (../panels/PanelMesh) among it. When it is
  // solid it comes after the buildings and before the sky (./skyTexture), which then is not drawn under it.
  const CLEAR = -10, SOLID = 0.5;
  mesh.renderOrder = CLEAR;
  return {
    mesh,
    get mirrors() { return mirrors; },
    set mirrors(on) {
      if (on === mirrors) return;
      mirrors = on;
      mesh.material = on ? (glass.clear ??= make(true)) : (glass.solid ??= make(false));
      mesh.renderOrder = on ? CLEAR : SOLID;
    },
    follow(x, z, areas) {
      const [middleX, middleZ] = [Math.floor(x / DISTRICT_SIZE), Math.floor(z / DISTRICT_SIZE)];
      const here = `${middleX},${middleZ}`;
      if (!Number.isFinite(middleX) || !Number.isFinite(middleZ) || (here === at && areas === by)) return;
      // A world without areas has the curbs of open ground everywhere, which the texture has from the start.
      if (areas.length === 0 && (by === undefined || by.length === 0)) return void ((at = here), (by = areas));
      at = here;
      by = areas;
      first.value.set(middleX - HALF, middleZ - HALF);
      varied.value = Number(areas.length > 0);
      for (let row = 0; row < KNOWN; row++) {
        for (let column = 0; column < KNOWN; column++) {
          curbs[row * KNOWN + column] = Math.max(0, rulesOf(middleX - HALF + column, middleZ - HALF + row, areas).margin - PAVEMENT);
        }
      }
      known.needsUpdate = true;
    },
  };
}
