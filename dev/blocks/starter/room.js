// The empty room: satin panels with a thin line of warm light between them, a soft lamp over the middle and a
// polished floor. Its light is worked out when it opens (./light.js) and every surface reflects the room as it is.
import * as THREE from 'three';
import {
  abs, cameraPosition, clamp, cos, dot, exp, exp2, float, floor, hash, length, max, min, mix, normalWorld, normalize,
  mirror, positionLocal, positionWorld, reflect, round, screenUV, select, sign, sin, smoothstep, step, texture, uniform, vec2, vec3, fwidth,
} from 'three/tsl';
import { bake } from './light.js';

/** How strong the light of the lines is, and the white of the lamp, in the light's own units. */
const STRONG = 8;
const WHITE = [7.2, 7.4, 7.8];
/** What the lamp throws on the middle of the floor: it is focused, so that the walls stay dark and the middle does not. */
const POOL = 6.5;
/** What part of the light the panels and the floor give back. */
const PANEL = [0.1, 0.103, 0.112];
const FLOOR = [0.05, 0.051, 0.055];
/** How the panels are painted for the floor's mirror, where only what stands in the room is wanted. */
const APART = [0, 0, 60];
/** How far a line stands out of the panels, which is how wide its glow on them is. */
const OUT = 0.03;

/** Soft clouds and fine scratches, for what no real surface is without. It repeats without a seam. */
function wear(side = 256) {
  const data = new Uint8Array(side * side * 4);
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const octaves = [4, 8, 16, 32, 64].map((n) => ({ n, dots: Array.from({ length: n * n * 2 }, random) }));
  const ease = (t) => t * t * (3 - 2 * t);
  for (let y = 0, k = 0; y < side; y++) for (let x = 0; x < side; x++, k += 4) {
    let a = 0, b = 0, weight = 0.5;
    for (const { n, dots } of octaves) {
      const u = (x / side) * n, v = (y / side) * n, i = Math.floor(u), j = Math.floor(v), s = ease(u - i), t = ease(v - j);
      const dot = (di, dj, c) => dots[(((j + dj) % n) * n + ((i + di) % n)) * 2 + c];
      const blend = (c) => (dot(0, 0, c) * (1 - s) + dot(1, 0, c) * s) * (1 - t) + (dot(0, 1, c) * (1 - s) + dot(1, 1, c) * s) * t;
      a += blend(0) * weight; b += blend(1) * weight; weight *= 0.55;
    }
    data[k] = a * 230; data[k + 1] = b * 230; data[k + 2] = random() * 255; data[k + 3] = 255;
  }
  const map = new THREE.DataTexture(data, side, side);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter; map.minFilter = THREE.LinearMipmapLinearFilter; map.generateMipmaps = true;
  map.anisotropy = 8; map.needsUpdate = true;
  return map;
}

/**
 * Builds the room in `scene` and lights it. `size` is its width, height and depth, `cells` how many panels it has
 * along each and `lamp` half the lamp's width and depth, all from `measure` of ./main.js; `colour` is that of the lines. Returns `pulse`, the strength of the
 * lines, and `lamp`, the light that has shadows fall from what stands in the room.
 */
export function buildRoom(scene, world, { size, cells, lamp: wide, colour }) {
  const [W, H, D] = size, cell = size.map((side, i) => side / cells[i]), line = 0.011 + 0.005 * Math.max(...cell);
  const pulse = uniform(1), WARM = new THREE.Color(colour).toArray().map((c) => c * STRONG);

  // ---- the light, worked out ----

  const level = (y) => 1 - (0.72 * y) / H;                        // the lines are dimmer the higher they are
  const inLamp = (x, z) => Math.abs(x - W / 2) < wide[0] && Math.abs(z - D / 2) < wide[1];
  const part = (axis) => line / cell[(axis + 1) % 3] + line / cell[(axis + 2) % 3];  // of a face that is line
  const cone = Math.atan((Math.min(...wide) + 0.62 * Math.min(H, W / 2, D / 2)) / H);
  /** The lamp's light on the floor, as the SpotLight below gives it. */
  const pool = (x, z) => {
    const cos = H / Math.hypot(x - W / 2, H, z - D / 2), t = Math.max(0, (cos - Math.cos(cone)) / (1 - Math.cos(cone)));
    return POOL * cos ** 3 * t * t * (3 - 2 * t);
  };
  const glow = ({ axis, far }, x, y, z) => {
    if (axis === 1 && far && inLamp(x, z)) return WHITE.map((c) => c * 0.12);
    const thrown = axis === 1 && !far ? pool(x, z) : 0;
    return WARM.map((c, i) => c * part(axis) * level(y) + thrown * FLOOR[i] * WHITE[i] / WHITE[1]);
  };
  const back = ({ axis, far }) => (axis === 1 && !far ? FLOOR : PANEL);
  const light = bake(size, glow, back, { N: 16 });

  const baked = new THREE.DataTexture(light.texels, 3 * light.N, 2 * light.N, THREE.RGBAFormat, THREE.FloatType);
  baked.magFilter = baked.minFilter = THREE.LinearFilter; baked.needsUpdate = true;

  // ---- what the surfaces are made of ----

  const worn = wear(), L = vec3(...size), C = vec3(...cell), half = vec3(W / 2, 0, D / 2);
  const p = positionLocal.add(half), inward = normalWorld;         // metres from the room's low corner
  const away = positionWorld.sub(cameraPosition), eye = normalize(away);
  const bright = (y) => y.mul(-0.72 / H).add(1).mul(pulse);
  const near = (x, gap) => x.sub(round(x.div(gap)).mul(gap));     // how far the nearest line is

  /** The glow a line gives the face it lies in, this far from it. */
  const fall = (q) => float((line * 2 * OUT) / Math.PI).div(q.mul(q).add(OUT * OUT));

  /** The worked out light at a place of a face: `on` is 1 for the axis the face lies across, `far` 1 for the face at its end. */
  const received = (at, on, far) => {
    const f = at.div(L), u = dot(f, on.zxy), v = dot(f, on.yzx), n = light.N, inset = (x) => clamp(x, 0.5 / n, 1 - 0.5 / n);
    return texture(baked, vec2(dot(on, vec3(0, 1, 2)).add(inset(u)).div(3), far.add(inset(v)).div(2))).rgb;
  };

  /** The room as a surface at `from` sees it along `way`, as blurred as `soft` (metres for each metre of the way) has it. */
  const seen = (from, way, soft) => {
    const r = way.add(1e-5), to = step(0, r).mul(L).sub(from).div(r), t = min(to.x, min(to.y, to.z)), at = from.add(r.mul(t));
    const on = step(to, vec3(t.add(1e-4))), steep = max(dot(abs(r), on), 0.05), far = dot(step(0, r), on);
    const blur = abs(r).div(steep).add(1).mul(t.mul(soft)).add(line), d = near(at, C);
    const peak = (x) => exp(x.mul(x).mul(-Math.PI)), next = C.sub(abs(d));
    const lines = peak(d.div(blur)).add(peak(next.div(blur))).mul(line).div(min(blur, C)), sum = dot(min(lines, 1), on.oneMinus());
    // The lamp, where the way meets the ceiling's height: its edges are as soft as the surface is rough, and it pales as it spreads.
    const rise = max(r.y, 0.02), up = float(H).sub(from.y); const run = up.div(rise), over = from.xz.add(r.xz.mul(run)).sub(vec2(W / 2, D / 2)), wash = abs(r.xz).div(rise).add(1).mul(run.mul(soft).mul(1.4)).add(0.02);
    const pale = (x) => smoothstep(wash.negate(), wash, x), shown = pale(over.add(vec2(wide[0], wide[1]))).sub(pale(over.sub(vec2(wide[0], wide[1])))), above = shown.x.mul(shown.y).mul(smoothstep(0, 0.06, r.y));
    const beside = fall(vec3(d).mul(d).add(blur.mul(blur).mul(0.25)).sqrt()), glow = dot(beside, on.oneMinus()).mul(bright(at.y));
    const given = received(at, on, far).add(vec3(...WARM).mul(glow)).mul(mix(vec3(...PANEL), vec3(...FLOOR), on.y.mul(far.oneMinus())));
    return mix(given.add(vec3(...WARM).mul(sum).mul(bright(at.y))), vec3(...WHITE), above);
  };

  /** What part of the light from the mirrored direction a surface gives back, for its roughness and the angle it is seen at. */
  const gloss = (rough, facing) => {
    const x = rough.oneMinus(), a = min(x.mul(x), exp2(facing.mul(-9.28))).mul(x).add(rough.mul(-0.0275)).add(0.0425);
    return a.mul(-1.04).add(rough.mul(-0.572)).add(1.04).mul(0.04).add(max(a.mul(1.04).add(rough.mul(0.022)).sub(0.04), 0));
  };

  /** The lamp's beam in the air between the eye and a place, in a few steps. */
  const haze = () => {
    const start = cameraPosition.add(half), STEPS = 8, shift = hash(screenUV.x.mul(1913.7).add(screenUV.y.mul(791931)));
    let sum = float(0);
    for (let n = 0; n < STEPS; n++) {
      const q = start.add(away.mul(shift.add(n).div(STEPS))), drop = clamp(q.y.div(H).oneMinus(), 0, 1), spread = drop.mul(H * 0.3).add(0.12);
      const inside = smoothstep(spread.negate(), spread, vec2(wide[0], wide[1]).mul(0.9).sub(abs(q.xz.sub(vec2(W / 2, D / 2)))));
      sum = sum.add(inside.x.mul(inside.y).mul(drop.mul(-0.7).add(1)));
    }
    return vec3(...WHITE).mul(sum.mul(length(away)).mul(0.0016 / STEPS)).add(vec3(...WARM).mul(length(away).mul(0.00006)));
  };

  /**
   * What stands in the room, over the room itself in the floor's reflection. The page draws the block's one mirror
   * once more from below the floor, and there the panels are painted a blue that nothing else has (`APART`), so that they can be told apart.
   */
  const standing = (room) => {
    const TAPS = 8, spin = hash(screenUV.x.mul(1291.3).add(screenUV.y.mul(917533))).mul(6.283), tight = clamp(float(4).div(length(away)), 0.25, 1);
    let sum = vec3(0), there = float(0);
    for (let n = 0; n < TAPS; n++) {
      const turn = spin.add(n * 2.4), reach = Math.sqrt((n + 0.5) / TAPS), tap = mirror({ y: 0, resolution: 0.5, distort: vec2(cos(turn).mul(reach * 0.004), sin(turn).mul(reach * 0.012)).mul(tight) }).rgb;
      const thing = step(tap.b, tap.r.mul(3).add(0.5));
      sum = sum.add(min(tap, 6).mul(thing)); there = there.add(thing);
    }
    return room.mul(there.div(TAPS).oneMinus()).add(sum.div(TAPS));
  };

  /** One face's surface. `base` is its colour and `sheen` how rough it is; `open` says whether the lamp is in it. */
  const surface = (base, sheen, open) => {
    const on = abs(inward), u = on.zxy, v = on.yzx, far = step(dot(inward, vec3(1)), 0);
    const x = vec2(dot(p, u), dot(p, v)), gap = vec2(dot(C, u), dot(C, v)), d = near(x, gap), reach = abs(d), pixel = max(fwidth(x), 0.0005);
    const patch = texture(worn, x.mul(0.137)), fine = texture(worn, x.mul(1.31)), tile = floor(x.div(gap)), tone = hash(dot(tile, vec2(17, 131)).add(dot(inward, vec3(3, 5, 7)).mul(41)).add(900));
    // A line, the gap it lies in, and the panel's edge, which falls away towards it.
    const cover = clamp(reach.sub(line / 2).negate().div(pixel).add(0.5), 0, 1).mul(min(float(line).div(pixel), 1));
    const lit = max(cover.x, cover.y), bevel = smoothstep(0.008, 0.03, reach).oneMinus(), slot = smoothstep(line * 0.5 + 0.003, line * 0.5 + 0.007, min(reach.x, reach.y)).oneMinus();
    const lean = sign(d).mul(bevel).mul(-0.55).add(patch.rg.sub(0.5).mul(0.008)), n = normalize(inward.add(u.mul(lean.x)).add(v.mul(lean.y)));
    const shine = fall(reach).add(fall(gap.sub(reach))).mul(bevel.mul(1.4).add(1));
    const warm = vec3(...WARM).mul(bright(p.y)), glowing = warm.mul(shine.x.add(shine.y));
    const albedo = base.mul(tone.mul(0.16).add(0.92)).mul(patch.r.mul(0.24).add(0.88)).mul(slot.mul(-0.85).add(1));
    const rough = clamp(sheen.add(patch.g.sub(0.5).mul(0.16)).add(fine.r.sub(0.5).mul(0.08)).add(tone.sub(0.5).mul(0.05)), 0.08, 0.9), facing = clamp(dot(n, eye.negate()), 0.001, 1);
    let room = seen(p.add(inward.mul(0.004)), reflect(eye, n), rough.mul(rough).mul(1.6));
    if (!open) room = standing(room);
    const mirrored = room.mul(gloss(rough, facing)).mul(slot.mul(-0.8).add(1));
    let given = received(p, on, far);
    if (!open) return { albedo, rough, n, lit: mix(albedo.mul(given.add(glowing)).add(mirrored), warm, lit) };
    // The lamp: one soft white pane to each panel, brightest in its middle, with a dark frame between.
    const from = vec2(wide[0], wide[1]).sub(abs(p.xz.sub(vec2(W / 2, D / 2)))), within = step(0, min(from.x, from.y)).mul(on.y);
    const rim = smoothstep(0.02, 0.05, reach), pane = rim.x.mul(rim.y), mid = length(d.div(gap)).mul(0.5).add(0.62);
    const face = mix(albedo.mul(given.add(glowing)).add(mirrored), warm, lit);
    return { lit: mix(face, vec3(...WHITE).mul(pane.mul(mid).mul(0.55)).add(0.01), within) };
  };

  // ---- the room itself ----

  // A box seen from within: turned inside out, and without its floor, which has shadows fall on it and is its own.
  const shell = new THREE.BoxGeometry(W, H, D).scale(-1, -1, -1).translate(0, H / 2, 0);
  const index = [...shell.index.array]; shell.setIndex([...index.slice(0, 12), ...index.slice(18)]); shell.clearGroups();
  const panels = new THREE.MeshBasicMaterial();
  panels.colorNode = select(cameraPosition.y.lessThan(-0.01), vec3(...APART), surface(vec3(...PANEL), float(0.32), true).lit.add(haze()));
  // The walls and the ceiling are passable: the box is open, and people walk in through them. The floor is solid.
  const walls = new THREE.Mesh(shell, panels);
  walls.userData.passable = true;
  scene.add(walls);

  const polished = new THREE.MeshStandardMaterial({ roughness: 1, envMapIntensity: 0 }), ground = surface(vec3(...FLOOR), float(0.2), false);
  polished.colorNode = ground.albedo; polished.emissiveNode = ground.lit.add(haze());
  const deck = new THREE.Mesh(new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2), polished);
  deck.receiveShadow = true; scene.add(deck);

  // The lamp as a light, for the floor and whatever stands in the room.
  const key = new THREE.SpotLight(0xffffff, Math.PI * POOL * H * H, 0, cone, 1);
  key.color.setRGB(...WHITE.map((c) => c / WHITE[1])); key.position.set(0, H - 0.02, 0); key.target.position.set(0, 0, 0);
  // A soft edge reads the map this far around: a curved thing is held off its own shadow by as much, or it is speckled.
  const MAP = 1024, SOFT = 5, square = (2 * H * Math.tan(cone)) / MAP;
  key.castShadow = true; key.shadow.mapSize.set(MAP, MAP); key.shadow.radius = SOFT; key.shadow.bias = -0.0004; key.shadow.normalBias = 1.25 * SOFT * square;
  key.shadow.camera.near = H * 0.15; key.shadow.camera.far = H * 1.5; scene.add(key, key.target);

  // The room again, for things in it to be lit by and to reflect: the same panels, over a floor with the lamp's light on it.
  const around = new THREE.Scene(), under = new THREE.MeshBasicMaterial(), from = positionLocal.xz.length().div(Math.tan(cone) * H);
  under.colorNode = vec3(...light.at(1, 0)).mul(0.4).add(vec3(...FLOOR).mul(POOL * 0.45).mul(smoothstep(0, 1, from).oneMinus()));
  for (const thing of [new THREE.Mesh(shell, panels), new THREE.Mesh(deck.geometry, under)]) {
    thing.position.y = -Math.min(1.2, H / 3);                      // the photograph is taken from the origin, which is to be above the floor
    around.add(thing);
  }

  // The last steps of a photograph.
  world.set({ environment: around, environmentBlur: 0, toneMapping: 'aces', exposure: 0.37, shadows: true, post: { bloom: { strength: 0.18, radius: 0.7, threshold: 1.4 }, ao: { intensity: 1, radius: 0.6 }, antialias: true, vignette: 0.4, grain: 0.02 } });
  return { pulse, lamp: key };
}
