// A page's PhysX world without a page (../systems/ClientPhysics.ts): blocks nearby, and the solid things of an inside
// held at one of them, for the tests of the physics, of the person's body and of their walls. Import it after
// ./resolve-ts.mjs.

import * as THREE from 'three';

const { ClientPhysics } = await import('../systems/ClientPhysics.ts');
const { PlayerBody } = await import('../extras/world/PlayerBody.ts');

/** The host of the block whose inside holds the solid things a test makes. Its box is 200 m wide around the origin and stands open. */
export const STAGE = 'stage';

/**
 * A world with `blocks` nearby (each with a `host`; `closed` and `enclosed` say what it is, `inside` the inside held
 * at it and `state` how far that is), and, unless `stage` is false, an inside at the stage whose solid things a
 * test adds with `solid`. It is ready once this resolves; `tick` goes on for so many seconds of fixed steps,
 * stepping the body with `input` if one is given.
 */
export async function physicsWorld({ blocks = [], fixedDelta = 1 / 50, stage: staged = true } = {}) {
  const solids = new Map();
  const scene = new THREE.Scene();
  const inside = { scene, doors: [], walls: false, solidsVersion: 0, get solids() { return solids; }, pushed: () => null };
  const stage = { host: STAGE, owner: 'cd'.repeat(32), min: { x: -100, z: -100 }, size: { x: 200, y: 100, z: 200 }, visit: 'visiting' };
  const all = new Map([...(staged ? [[STAGE, stage]] : []), ...blocks.map((one) => [one.host, one])]);
  const held = new Map([...(staged ? [[STAGE, stage]] : []), ...blocks.filter((one) => one.inside).map((one) => [one.host, one])]);
  const insides = new Map([...held].map(([host, one]) => [host, one === stage ? inside : one.inside]));
  const world = {
    entities: { blocks: all, programs: new Map([...held.keys()].map((host) => [host, {}])) },
    programs: { closed: (block) => (block.closed ? 'It is closed' : null) },
    interiors: {
      box: (block) => block,
      enclosed: (block) => block.enclosed === true,
      state: (host) => (held.has(host) ? (held.get(host).state ?? 'entered') : undefined),
      of: (host) => insides.get(host),
    },
  };
  const physics = new ClientPhysics(world);
  await physics.init({});
  /** Adds a solid thing to the stage's inside, and cooks it at once. Returns it. */
  const solid = (object, belt = null) => {
    const id = solids.size + 1;
    scene.add(object);
    scene.updateMatrixWorld(true);
    solids.set(id, { object, belt });
    inside.solidsVersion += 1;
    physics.cook(Infinity);
    return { id, object, remove() { solids.delete(id); inside.solidsVersion += 1; physics.cook(Infinity); } };
  };
  /** A solid box with its middle at `center` and these sides. */
  const box = ([x, y, z], [width, height, depth]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth));
    mesh.position.set(x, y, z);
    return solid(mesh);
  };
  const body = new PlayerBody(physics);
  /** One fixed step of the world, with the body stepped as `drive` has it, if it is given. */
  const step = (drive) => {
    scene.updateMatrixWorld(true);
    physics.preFixedUpdate(true);
    drive?.(fixedDelta);
    physics.fixedUpdate(fixedDelta);
  };
  /** Goes on for `seconds`, the body asking for `input` at `speeds`, calling `each` after every step. */
  const tick = (seconds, input = IDLE, { speeds = INSIDE, each } = {}) => {
    for (let k = 0; k < Math.round(seconds / fixedDelta); k += 1) {
      step((delta) => body.step(delta, input, speeds));
      each?.();
    }
  };
  return { world, physics, body, scene, inside, solid, box, step, tick, fixedDelta };
}

export const IDLE = { x: 0, z: 0, lift: 0, boost: 0, crouch: false };
export const INSIDE = { usual: 3, fast: 6 };
export const STREET = { usual: 8.7, fast: 21.6 };
export const at = (x, y, z) => new THREE.Vector3(x, y, z);
