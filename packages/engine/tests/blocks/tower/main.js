// The tower: an enclosed block (WALLS AND DOORS in the contract). Its walls and roof are solid. Each of its four
// walls has a door on the ground, which takes whoever walks into it up to the lounge at the top; a lift in the
// middle of the lounge takes them back down and out by the door they came in by. It is the example of a block
// you go into and out of by its doors: copy from it.
//
// The lounge is drawn where the outside has it, 9.2 m up, and what is drawn is solid: its floor holds
// whoever a door puts a few centimetres above it, and stairs of 25 cm along the west wall lead up to a gallery
// under the roof. The glass all round is passable, as the box's own walls stop people a body's width from it.
// The street below, which is only looked at, is passable too.
//
// The box is 10 x 14 x 10 m (block.json). Lengths are metres, +Y is up, and the origin is the middle of the box's
// floor.
import * as THREE from 'three';
import { scene, world } from 'mv';

/** The doors, one in the middle of each wall, as wide and high as the outside draws them. */
const DOOR = { width: 1.8, height: 2.6 };
const WALLS = ['+x', '-x', '+z', '-z'];
/** The lift in the middle of the lounge: how far from its middle one stands in it, and how long before it goes. */
const LIFT = { half: 0.8, seconds: 1.2 };
/** The top of the lounge's floor, of the gallery's, and the underside of the ceiling: on the outside's stone bands. */
const LOUNGE = 9.2;
const GALLERY = { top: 11.7, z: [-5, -3.4] };
const CEILING = 13.65;
/** The stairs up to the gallery: across x, and as many steps of RISE as take them from the lounge to the gallery. */
const STAIRS = { x: [-5, -3.8], tread: 0.36 };
const RISE = 0.25;

const GLASS = 0x7fa6c4;
const STONE = 0xc9c2b4;
const BRASS = 0xd9a441;

// ---- the outside: what everybody sees from the street ----

export function outside(mesh, block) {
  const [w, h, d] = block.size;
  const edge = 0.01;
  // A stone base with a door in each wall, glass floors above it, and a lit crown.
  mesh.box(0, 1.6, 0, w - 0.1, 3.2, d - 0.1, STONE);
  mesh.box(0, (h - 3.2) / 2 + 3.2 - 0.3, 0, w - 0.4, h - 3.2 - 0.6, d - 0.4, GLASS, 'windows');
  for (let y = 4.2; y < h - 1; y += 2.5) mesh.box(0, y, 0, w - 0.3, 0.2, d - 0.3, STONE);
  mesh.box(0, h - 0.45, 0, w - 2 * edge, 0.9 - 2 * edge, d - 2 * edge, BRASS, 'emissive');
  for (const wall of WALLS) {
    const [x, z, across] = wall === '+x' ? [w / 2, 0, false] : wall === '-x' ? [-w / 2, 0, false] : wall === '+z' ? [0, d / 2, true] : [0, -d / 2, true];
    const inward = (value, half) => value - Math.sign(value) * half;
    // The opening, dark, and a brass frame round it, standing a few centimetres out of the stone.
    const deep = 0.06;
    const [cx, cz] = [inward(x, deep / 2 + edge), inward(z, deep / 2 + edge)];
    if (across) {
      mesh.box(cx, DOOR.height / 2, cz, DOOR.width, DOOR.height, deep, 0x0b0d12, 'matte');
      for (const side of [-1, 1]) mesh.box(side * (DOOR.width / 2 + 0.06), DOOR.height / 2, cz, 0.12, DOOR.height, deep, BRASS, 'metal');
      mesh.box(0, DOOR.height + 0.06, cz, DOOR.width + 0.24, 0.12, deep, BRASS, 'metal');
    } else {
      mesh.box(cx, DOOR.height / 2, cz, deep, DOOR.height, DOOR.width, 0x0b0d12, 'matte');
      for (const side of [-1, 1]) mesh.box(cx, DOOR.height / 2, side * (DOOR.width / 2 + 0.06), deep, DOOR.height, 0.12, BRASS, 'metal');
      mesh.box(cx, DOOR.height + 0.06, 0, deep, 0.12, DOOR.width + 0.24, BRASS, 'metal');
    }
  }
}

// ---- the inside: the lounge at the top ----

let lift;
/** How long the visitor has stood in the lift. */
let waited = 0;

export function init(block) {
  const [w, , d] = block.size;
  // Each door leads to the lounge, in front of the lift on the door's side, facing it, and a little above its
  // floor, onto which they come down.
  world.set({
    walls: 'solid',
    doors: WALLS.map((wall) => {
      const [x, z] = wall === '+x' ? [2.4, 0] : wall === '-x' ? [-2.4, 0] : wall === '+z' ? [0, 2.4] : [0, -2.4];
      return { name: wall, wall, width: DOOR.width, height: DOOR.height, arrive: [x, LOUNGE + 0.02, z] };
    }),
    fly: false,
    toneMapping: 'aces',
    exposure: 1.1,
    post: { bloom: { strength: 0.35, radius: 0.5, threshold: 1 } },
  });
  if (world.isHost) return;

  const standard = (colour, more) => new THREE.MeshStandardMaterial({ color: colour, roughness: 0.8, ...more });
  const add = (geometry, material, x, y, z, parent = scene) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  /** A box by its least and greatest corner. */
  const slab = (material, [x0, y0, z0], [x1, y1, z1], parent) => add(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), material, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, parent);
  /** A round bar from one point to another. */
  const bar = (material, from, to, radius) => {
    const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)];
    const mesh = add(new THREE.CylinderGeometry(radius, radius, a.distanceTo(b), 12), material, ...a.clone().lerp(b, 0.5).toArray());
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
    return mesh;
  };
  scene.background = new THREE.Color(0x9cc3e6);
  scene.fog = new THREE.Fog(0x9cc3e6, 30, 160);
  scene.add(new THREE.HemisphereLight(0xdcecff, 0x5a5145, 1.6));
  const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
  sun.position.set(12, 20, 6);
  scene.add(sun);
  const rail = standard(BRASS, { metalness: 0.8, roughness: 0.3 });
  const oak = standard(0x6b4a33);
  const stone = standard(0xd8d1c4);

  // The floor and the ceiling, from wall to wall.
  slab(standard(0x3a3029), [-w / 2, LOUNGE - 0.2, -d / 2], [w / 2, LOUNGE, d / 2]);
  slab(standard(0xe9e4da), [-w / 2, CEILING, -d / 2], [w / 2, CEILING + 0.1, d / 2]);

  // Glass all round, with a rail at its foot. It stands in the box's own wall, which stops people first, so it
  // is passable: drawn solid, it would stop them a few centimetres short of the wall instead.
  const glazing = new THREE.Group();
  glazing.userData.passable = true;
  scene.add(glazing);
  const glass = standard(0xbcd7ee, { transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0.2 });
  for (const [x, z, sx, sz] of [[w / 2, 0, 0.05, d], [-w / 2, 0, 0.05, d], [0, d / 2, w, 0.05], [0, -d / 2, w, 0.05]]) {
    add(new THREE.BoxGeometry(sx, CEILING - LOUNGE, sz), glass, x, (LOUNGE + CEILING) / 2, z, glazing);
    add(new THREE.BoxGeometry(Math.max(sx, 0.08), 0.08, Math.max(sz, 0.08)), rail, x - Math.sign(x) * 0.04, LOUNGE + 1, z - Math.sign(z) * 0.04, glazing);
  }

  // The stairs: one stone block from the floor to each tread, up along the west wall to the gallery, with a
  // brass handrail on posts along their open side.
  const steps = Math.round((GALLERY.top - LOUNGE) / RISE);
  const foot = GALLERY.z[1] + STAIRS.tread * (steps - 1);
  for (let i = 1; i < steps; i++) {
    const z = foot - STAIRS.tread * i;
    slab(stone, [STAIRS.x[0], LOUNGE, z], [STAIRS.x[1], LOUNGE + RISE * i, z + STAIRS.tread]);
  }
  const top = (i) => [STAIRS.x[1] - 0.04, LOUNGE + RISE * i + 0.95, foot - STAIRS.tread * (i - 0.5)];
  for (let i = 1; i < steps; i += 2) bar(rail, [top(i)[0], top(i)[1] - 0.95, top(i)[2]], top(i), 0.025);
  bar(rail, top(0.5), top(steps - 1), 0.035);

  // The gallery along the north wall, under the roof: a telescope at the glass and two chairs. A rail runs
  // along its edge from the top of the stairs.
  slab(oak, [-w / 2, GALLERY.top - 0.2, GALLERY.z[0]], [w / 2, GALLERY.top, GALLERY.z[1]]);
  const edge = GALLERY.z[1] - 0.04;
  for (let x = STAIRS.x[1] + 0.04; x < w / 2; x += 1.15) bar(rail, [x, GALLERY.top, edge], [x, GALLERY.top + 1, edge], 0.025);
  bar(rail, [STAIRS.x[1], GALLERY.top + 1, edge], [w / 2, GALLERY.top + 1, edge], 0.035);
  for (const x of [0.6, 1.8]) chair(slab, standard(0x2f4c6e), x, GALLERY.top, -4.55, 0);
  const brass = standard(BRASS, { metalness: 0.7, roughness: 0.35 });
  for (const turn of [0, 2.1, 4.2]) bar(brass, [3.6, GALLERY.top + 1.1, -4.5], [3.6 + 0.35 * Math.cos(turn), GALLERY.top, -4.5 + 0.35 * Math.sin(turn)], 0.02);
  bar(brass, [3.6, GALLERY.top + 1.05, -4.25], [3.6, GALLERY.top + 1.3, -4.85], 0.07);

  // Under the gallery, a bar; along the south glass, two sofas that face the view, a plant in each corner beside
  // them; and along the east glass another sofa. Each door's place and the way from it to the lift stay clear.
  slab(oak, [-1.6, LOUNGE, -4.95], [1.6, LOUNGE + 1.05, -4.35]);
  slab(stone, [-1.7, LOUNGE + 1.05, -5], [1.7, LOUNGE + 1.1, -4.25]);
  const blue = standard(0x2f4c6e);
  for (const side of [-1, 1]) sofa(slab, blue, side * 2.8, 4.3, 2.3, Math.PI);
  sofa(slab, blue, 4.3, -1.9, 2.3, -Math.PI / 2);
  for (const side of [-1, 1]) plant(add, side * 4.4, 4.4);

  // The street below: a ground with a grid of avenues, and blocks standing on it.
  const city = new THREE.Group();
  city.userData.passable = true;
  scene.add(city);
  const ground = add(new THREE.PlaneGeometry(600, 600), standard(0x6e7a6a), 0, 0, 0, city);
  ground.rotation.x = -Math.PI / 2;
  const avenue = standard(0x3b3f44);
  for (let k = -4; k <= 4; k++) {
    add(new THREE.BoxGeometry(600, 0.02, 6), avenue, 0, 0.01, k * 64, city);
    add(new THREE.BoxGeometry(6, 0.02, 600), avenue, k * 64, 0.01, 0, city);
  }
  const random = mulberry(7);
  for (let k = 0; k < 120; k++) {
    const [x, z] = [(random() - 0.5) * 300, (random() - 0.5) * 300];
    if (Math.hypot(x, z) < 14) continue;
    const high = 3 + random() * 20;
    add(new THREE.BoxGeometry(4 + random() * 8, high, 4 + random() * 8), standard(new THREE.Color().setHSL(0.08 + random() * 0.5, 0.15, 0.45 + random() * 0.3)), x, high / 2, z, city);
  }

  // The lift: a cabin of brass posts round a lit square on the floor.
  lift = add(new THREE.BoxGeometry(LIFT.half * 2, 0.03, LIFT.half * 2), new THREE.MeshBasicMaterial({ color: 0xffd27a }), 0, LOUNGE + 0.015, 0);
  for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) add(new THREE.CylinderGeometry(0.05, 0.05, 3.3), rail, x * LIFT.half, LOUNGE + 1.65, z * LIFT.half);
  add(new THREE.BoxGeometry(LIFT.half * 2 + 0.1, 0.1, LIFT.half * 2 + 0.1), rail, 0, LOUNGE + 3.3, 0);
}

/** A sofa of 0.9 m deep and `long` wide, whose seat faces `yaw` (0 is -z), standing on the lounge's floor. */
function sofa(slab, material, x, z, long, yaw) {
  const group = new THREE.Group();
  group.position.set(x, LOUNGE, z);
  group.rotation.y = yaw;
  scene.add(group);
  slab(material, [-long / 2, 0, -0.45], [long / 2, 0.42, 0.45], group);
  slab(material, [-long / 2, 0.42, 0.25], [long / 2, 0.85, 0.45], group);
  for (const side of [-1, 1]) slab(material, [side * long / 2 - 0.1, 0.42, -0.45], [side * long / 2 + 0.1, 0.62, 0.45], group);
}

/** A chair, a sofa for one, on the floor at `y`. */
function chair(slab, material, x, y, z, yaw) {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  group.rotation.y = yaw;
  scene.add(group);
  slab(material, [-0.4, 0, -0.35], [0.4, 0.42, 0.35], group);
  slab(material, [-0.4, 0.42, 0.17], [0.4, 0.9, 0.35], group);
}

/** A pot, which is solid, and the leaves above it, which people brush through. */
function plant(add, x, z) {
  add(new THREE.CylinderGeometry(0.3, 0.22, 0.6, 20), new THREE.MeshStandardMaterial({ color: 0xb6a58e, roughness: 0.9 }), x, LOUNGE + 0.3, z);
  const leaves = new THREE.Group();
  leaves.userData.passable = true;
  scene.add(leaves);
  const green = new THREE.MeshStandardMaterial({ color: 0x3f6e3a, roughness: 0.7, side: THREE.DoubleSide });
  for (let k = 0; k < 9; k++) {
    const turn = k * 2.4, lean = 0.35 + (k % 3) * 0.12;
    const leaf = add(new THREE.ConeGeometry(0.12, 1.1, 5), green, x + Math.cos(turn) * lean * 0.6, LOUNGE + 1.1, z + Math.sin(turn) * lean * 0.6, leaves);
    leaf.rotation.set(Math.sin(turn) * lean, 0, -Math.cos(turn) * lean);
  }
}

export function enter() {
  waited = 0;
}

// Standing in the lift for a moment takes the visitor down and out, by the door they came in by.
export function frame(f) {
  if (world.isHost) return;
  const [x, y, z] = f.me.position;
  const inLift = Math.abs(x) < LIFT.half && Math.abs(z) < LIFT.half && Math.abs(y - LOUNGE) < 0.5;
  waited = inLift ? waited + f.delta : 0;
  lift.material.color.setHSL(0.11, 1, 0.6 + 0.3 * Math.min(1, waited / LIFT.seconds));
  if (waited >= LIFT.seconds) {
    waited = 0;
    world.leave();
  }
}

/** A small random generator with a seed, so that the street below is the same for everybody. */
function mulberry(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
