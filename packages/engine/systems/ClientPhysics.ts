// What is solid, and for whom: the page's PhysX world. The person's body (../extras/world/PlayerBody) is a capsule in
// it, and the camera asks it what is in its way (../entities/PlayerLocal).
//
// What is in it, and as what (../extras/physics/layers):
//
//   the ground       a plane at 0, everywhere
//   a block's box    five thin faces (its walls and its top) of every block nearby, for questions alone: they stop no
//                    body, and keep a camera on one side of them, from within as from without. The box is the
//                    higher one of a low block whose inside is ready (`ClientInteriors.box`)
//   a closed block   a solid box, for a block that `ClientPrograms.closed` says lets nobody in, and for one whose
//                    inside is ready but whose solid things are not all cooked yet. It does not stop
//                    whoever stands in it by the middle of their body: they go about in it and out, and not in again
//   enclosed walls   the walls and the top of a block whose inside has them solid (`ClientInteriors.enclosed`),
//                    thin and so solid from both sides, and in front of each of its doors a trigger
//                    that the point of somebody's feet sets off (`door`)
//   solid things     the drawn things of the insides that are held, ready or entered, that their programs have
//                    solid (`Interior.solids`), at the block's place: a static triangle mesh each, which becomes
//                    kinematic once it moves, and carries whoever stands on it by its motion and its belt (`carry`)
//
// THE STEP. The world steps on the world's fixed step. Before the steps of a tick, what stands is brought up to date
// (`preFixedUpdate`): blocks that came, went, closed, opened or became enclosed, and where the solid things of the
// insides are now, which is where they go in the next step. In each fixed step the bodies say where they want to go
// (`PlayerBody.step`, from a hot item of ../entities/PlayerLocal, which comes first), PhysX steps (`fixedUpdate`), and
// the bodies read where they got to (`settle`). Before the picture each body is put between its last two steps
// (`preUpdate`).
//
// REACH. A program may draw past its block's box, but the block is its box: the solid things of an inside stop
// somebody, and the camera's questions meet them, only while their body is at or in that box (REACH_M), and are
// nothing to whoever walks by on the street, who sees the outside there.
//
// COOKING. A solid thing's mesh is cooked from its drawn geometry once for all that draw it (../extras/physics/cooking),
// in the frames after its inside is ready, at most COOK_MS of a frame, the nearest inside first. ./ClientInteriors
// lets nobody into a block until all of its solid things are in (`cooked`), and its box stays solid until then.
//
// PhysX loads as this system is made, alongside whatever the systems before it do in their `init`, and `init` waits
// for it: nothing ticks without it.

import * as THREE from 'three';
import type PhysXModule from 'physx-js-webidl';
import { System } from './System';
import type { Interior, Solid } from './ClientInteriors';
import type { Door } from '../sandbox/control';
import { loadPhysX } from '../extras/physics/loadPhysX';
import type { PhysX, PhysXRealm } from '../extras/physics/loadPhysX';
import { MeshCache, decomposeAffine, trianglesOf } from '../extras/physics/cooking';
import type { AffineParts, MeshHold } from '../extras/physics/cooking';
import { Layers, MEETS } from '../extras/physics/layers';
import { outside } from '../extras/world/boxes';
import type { Box } from '../extras/world/boxes';
import { DOOR_FEET, DOOR_REACH } from '../extras/block/Doors';

export { Layers };

/** Something upright that is moved about, as wide along x as along z: how far its sides are from its middle, and how tall it is. Its place is the middle of its foot. */
export interface Geometry {
  radius: number;
  height: number;
}

/** The first thing a movement or a ray meets: how far it is until then, which way the side it meets faces, where, and what it is. */
export interface Hit {
  distance: number;
  normal: THREE.Vector3;
  point: THREE.Vector3;
  /** The PhysX actor it is, by its address: what `carry` is asked of. */
  actor: number;
}

/** A body that moves in this world (../extras/world/PlayerBody): it is told after every step, and before every picture. */
export interface Body {
  /** Where its feet are after the last step. */
  readonly at: THREE.Vector3;
  /** How wide and how tall it is. */
  readonly geometry: Geometry;
  /** The shape of the point of its feet, by its address: the doors' triggers are set off by it alone. */
  readonly feet: number;
  /** PhysX has stepped by `delta` seconds. */
  settle(delta: number): void;
  /** The picture is `alpha` of the way from the last step to the next. */
  interpolate(alpha: number): void;
}

/** How long a frame may cook meshes for, in milliseconds. One mesh is cooked in every frame that has one to cook, however long it takes. */
export const COOK_MS = 3;

/** How near a block has to be to somebody for it to be asked whether it is closed, in metres: no body nor camera comes farther in a step. */
const NEAR_M = 40;
/** How far past the side of a person's body the box of a block reaches them, in metres (REACH). */
const REACH_M = 0.1;

/** How thick a wall or a face is, in metres: thin enough to be the side of the box, thick enough for PhysX. */
const THIN = 0.002;

/** How far from a door's wall the point of somebody's feet still sets it off from within, as ../extras/block/Doors has it, in metres. */
const DOOR_INSIDE = 1e-3;

/** How big the point of somebody's feet is, in metres. */
export const FEET_RADIUS = 1e-3;

/** What a PhysX filter shader returns, and the flags of a pair that it hands back. */
const SUPPRESS = 1 << 1;

/** A turn that has a capsule, which PhysX lays along x, stand along y. */
const UPRIGHT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);

/** Where a solid thing of an inside is in the world, and what it is in PhysX. */
interface PlacedSolid {
  solid: Solid;
  /** The inside it is of. */
  home: PlacedInterior;
  actor: PhysXModule.PxRigidActor;
  kinematic: boolean;
  /** The holds on the meshes its shapes use, and the shapes. */
  holds: MeshHold[];
  shapes: PhysXModule.PxShape[];
  /** Its matrix in the interior's frame, as its shapes were last placed by it. */
  matrix: THREE.Matrix4;
  /** The stretch part of its matrix in the world, which its shapes were made for. */
  stretch: AffineParts;
  /** Where it stands in PhysX now, and where it goes in the next step, if anywhere. */
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  target: { position: THREE.Vector3; quaternion: THREE.Quaternion } | null;
}

/** The solid things of one inside that is held, as this world has them. */
interface PlacedInterior {
  interior: Interior;
  /** The middle of its block's floor, in the world: the origin of the interior's frame. */
  origin: THREE.Vector3;
  /** The `solidsVersion` its solid things were last read at. */
  version: number;
  placed: Map<number, PlacedSolid>;
  /** What is still to be cooked, by its id. */
  pending: Map<number, Solid>;
  /** Whether somebody is at or in its block's box, and its solid things are there for them (REACH). */
  reached: boolean;
}

/** What one block nearby is in this world. */
interface PlacedBlock {
  /** What it was made by: it is made again when that changes. */
  faces: string;
  solid: string;
  facesActor: PhysXModule.PxRigidStatic | null;
  solidActor: PhysXModule.PxRigidStatic | null;
  /** The doors of its enclosed walls, by the address of their trigger shapes. */
  doors: Map<number, number>;
}

/**
 * The physics as a system: the page's PhysX world, which steps on the world's fixed step and answers questions of
 * what is in the way at any time.
 */
export class ClientPhysics extends System {
  /** PhysX, which begins to load as this system is made, so that it loads while the systems before this one get ready. */
  readonly #loading = loadPhysX();
  #realm: PhysXRealm | undefined;
  /** The ground, as a `Hit` names what it met: a plane at 0, whose height is known exactly. */
  ground = 0;
  #scene!: PhysXModule.PxScene;
  #cache!: MeshCache;
  /** One material for everything: what slides on what is the bodies' to say, not the world's. */
  #material!: PhysXModule.PxMaterial;
  readonly #owned: { destroy(): void }[] = [];

  readonly #bodies = new Set<Body>();
  readonly #blocks = new Map<string, PlacedBlock>();
  readonly #interiors = new Map<string, PlacedInterior>();
  /** Solid things by the address of their actor. */
  readonly #byActor = new Map<number, PlacedSolid>();
  /** The doors whose triggers somebody's feet are in, by the address of the trigger: its block, and its number there. */
  readonly #touched = new Map<number, { host: string; door: number; feet: number }>();
  /** What PhysX said of triggers in the last step, carried out once it is done. */
  #triggered: [trigger: number, other: number, on: boolean][] = [];

  // Scratch of the questions.
  #pose!: PhysXModule.PxTransform;
  #vector!: PhysXModule.PxVec3;
  #direction!: PhysXModule.PxVec3;
  #query!: PhysXModule.PxQueryFilterData;
  #flags!: PhysXModule.PxHitFlags;
  #sweeps!: PhysXModule.PxSweepResult;
  #rays!: PhysXModule.PxRaycastResult;
  #overlaps!: PhysXModule.PxOverlapResult;
  readonly #geometries = new Map<string, PhysXModule.PxGeometry>();
  readonly #quaternion = new THREE.Quaternion();
  readonly #center = new THREE.Vector3();
  readonly #matrix = new THREE.Matrix4();
  readonly #inverse = new THREE.Matrix4();
  /** For `drawnMove`: where a thing is drawn now, and where PhysX last put it. */
  readonly #drawn = new THREE.Matrix4();
  readonly #placedAt = new THREE.Matrix4();
  readonly #parts: AffineParts = { position: new THREE.Vector3(), rotation: new THREE.Quaternion(), scale: new THREE.Vector3(), axes: new THREE.Quaternion() };

  /** Waits for PhysX and makes the world: its scene, its ground, and what questions are asked with. */
  override async init(): Promise<void> {
    const realm = await this.#loading;
    const { P, sdk, scale } = realm;
    this.#realm = realm;
    this.#cache = new MeshCache(realm);
    const desc = new P.PxSceneDesc(scale);
    const gravity = new P.PxVec3(0, 0, 0);
    desc.gravity = gravity;
    const dispatcher = P.DefaultCpuDispatcherCreate(0);
    desc.cpuDispatcher = dispatcher;
    const shader = this.#filterShader(P);
    P.setupPassThroughFilterShader(desc, shader as unknown as PhysXModule.PassThroughFilterShader);
    const events = new P.PxSimulationEventCallbackImpl();
    events.onContact = () => {};
    events.onConstraintBreak = () => {};
    events.onWake = () => {};
    events.onSleep = () => {};
    events.onTrigger = (pairs: unknown, count: number) => this.#heard(P, pairs as number, count);
    desc.simulationEventCallback = events as unknown as PhysXModule.PxSimulationEventCallback;
    this.#scene = sdk.createScene(desc);
    P.destroy(desc);
    P.destroy(gravity);
    this.#material = sdk.createMaterial(0, 0, 0);
    this.#pose = new P.PxTransform(P.PxIDENTITYEnum.PxIdentity);
    // A plane faces along x where it stands: turned, it faces up.
    const ground = sdk.createRigidStatic(this.#pose);
    const plane = new P.PxPlaneGeometry();
    const shape = this.shape(plane, Layers.environment);
    shape.setLocalPose(this.#place(new THREE.Vector3(), UPRIGHT));
    ground.attachShape(shape);
    shape.release();
    P.destroy(plane);
    this.#scene.addActor(ground);
    this.ground = P.getPointer(ground);
    this.#vector = new P.PxVec3(0, 0, 0);
    this.#direction = new P.PxVec3(0, 0, 0);
    this.#query = new P.PxQueryFilterData();
    this.#flags = new P.PxHitFlags(P.PxHitFlagEnum.eDEFAULT | P.PxHitFlagEnum.eMESH_BOTH_SIDES);
    this.#sweeps = new P.PxSweepResult();
    this.#rays = new P.PxRaycastResult();
    this.#overlaps = new P.PxOverlapResult();
    this.#owned.push(
      ...[this.#pose, this.#vector, this.#direction, this.#query, this.#flags, this.#sweeps, this.#rays, this.#overlaps, events, shader, dispatcher].map((one) => ({ destroy: () => P.destroy(one) })),
    );
  }

  /** PhysX, and the realm's `PxPhysics`, for the bodies that make their actors here. Only after `init`. */
  get realm(): PhysXRealm {
    if (!this.#realm) throw new Error('the physics is not ready: it is used before its init is done');
    return this.#realm;
  }

  /** The PhysX scene, for the bodies. */
  get scene(): PhysXModule.PxScene {
    return this.#scene;
  }

  /** When PhysX began to load and when it was ready, in milliseconds on the clock of `performance.now()`. */
  get loaded(): { began: number; ready: number } | undefined {
    return this.#realm && { began: this.#realm.began, ready: this.#realm.ready };
  }

  /** The material of everything: no friction and no bounce. */
  get material(): PhysXModule.PxMaterial {
    return this.#material;
  }

  /** Has a body be told after each step and before each picture, until what this returns is called. */
  adopt(body: Body): () => void {
    this.#bodies.add(body);
    return () => void this.#bodies.delete(body);
  }

  /**
   * A shape of `geometry` of `layer`, which meets the layers that layer meets (../extras/physics/layers): one that
   * questions meet and that stops what it meets, a trigger, or one that questions alone meet. Whoever attaches it
   * to an actor releases it then: the actor keeps its own reference.
   */
  shape(geometry: PhysXModule.PxGeometry, layer: number, kind: 'solid' | 'trigger' | 'query' | 'simulation' = 'solid'): PhysXModule.PxShape {
    const { P, sdk } = this.realm;
    const bits =
      kind === 'trigger'
        ? P.PxShapeFlagEnum.eTRIGGER_SHAPE
        : kind === 'query'
          ? P.PxShapeFlagEnum.eSCENE_QUERY_SHAPE
          : kind === 'simulation'
            ? P.PxShapeFlagEnum.eSIMULATION_SHAPE
            : P.PxShapeFlagEnum.eSCENE_QUERY_SHAPE | P.PxShapeFlagEnum.eSIMULATION_SHAPE;
    const flags = new P.PxShapeFlags(bits);
    const shape = sdk.createShape(geometry, this.#material, true, flags);
    P.destroy(flags);
    this.#filter(shape, layer, kind === 'trigger');
    return shape;
  }

  /**
   * The first thing in the way of something upright of `geometry` that goes from `origin` along `direction`, of
   * length 1, within `distance` metres, or undefined if it gets there. `origin` is the middle of its foot. Whoever
   * starts in something is in its way at once, at a distance of 0.
   */
  sweep(geometry: Geometry, origin: THREE.Vector3, direction: THREE.Vector3, distance: number, mask: number = Layers.environment): Hit | undefined {
    this.#center.copy(origin).y += geometry.height / 2;
    return this.sweepShape(this.#upright(geometry), this.#center, UPRIGHT, direction, distance, mask);
  }

  /** The first thing in the way of the PhysX `geometry`, standing at `position` turned by `quaternion`, as it goes along `direction` within `distance`. */
  sweepShape(geometry: PhysXModule.PxGeometry, position: THREE.Vector3, quaternion: THREE.Quaternion, direction: THREE.Vector3, distance: number, mask: number = Layers.environment): Hit | undefined {
    if (!(distance > 0)) distance = 1e-6;
    this.#place(position, quaternion);
    this.#write(this.#direction, direction);
    this.#query.data.word0 = mask;
    const results = this.#sweeps;
    if (!this.#scene.sweep(geometry, this.#pose, this.#direction, distance, results, this.#flags, this.#query)) return undefined;
    let first: PhysXModule.PxSweepHit | undefined;
    for (let k = 0; k < results.getNbAnyHits(); k += 1) {
      const hit = results.getAnyHit(k);
      if (!first || hit.distance < first.distance) first = hit;
    }
    if (!first) return undefined;
    const normal = new THREE.Vector3(first.normal.x, first.normal.y, first.normal.z);
    // Where it starts in something PhysX names no side: it faces back along the way.
    if (first.distance === 0 && normal.lengthSq() === 0) normal.copy(direction).negate();
    return { distance: first.distance, normal, point: new THREE.Vector3(first.position.x, first.position.y, first.position.z), actor: this.realm.P.getPointer(first.actor) };
  }

  /** How far a ray goes from `origin` along `direction`, of length 1, until it meets something, or undefined if that is not within `distance` metres. */
  raycast(origin: THREE.Vector3, direction: THREE.Vector3, distance: number, mask: number = Layers.environment | Layers.block): number | undefined {
    if (!(distance > 0)) return undefined;
    this.#write(this.#vector, origin);
    this.#write(this.#direction, direction);
    this.#query.data.word0 = mask;
    const results = this.#rays;
    if (!this.#scene.raycast(this.#vector, this.#direction, distance, results, this.#flags, this.#query)) return undefined;
    let nearest = Infinity;
    for (let k = 0; k < results.getNbAnyHits(); k += 1) nearest = Math.min(nearest, results.getAnyHit(k).distance);
    return nearest <= distance ? nearest : undefined;
  }

  /** Whether something upright of `geometry` that stands at `position` is in anything solid with any part of it. */
  overlap(geometry: Geometry, position: THREE.Vector3, mask: number = Layers.environment): boolean {
    this.#center.copy(position).y += geometry.height / 2;
    this.#place(this.#center, UPRIGHT);
    this.#query.data.word0 = mask;
    return this.#scene.overlap(this.#upright(geometry), this.#pose, this.#overlaps, this.#query) && this.#overlaps.getNbAnyHits() > 0;
  }

  /**
   * How far the thing `actor` is carries a point of it that is at `point`, in the next step, which takes `delta`
   * seconds: by its own motion, and by its belt. Written to `by`, in metres. Returns how far it turns about the
   * vertical meanwhile, in radians. Nothing but a solid thing of an inside carries. `moved`, if given, is how far
   * the thing's motion alone carries the point, without its belt.
   */
  carry(actor: number, point: THREE.Vector3, delta: number, by: THREE.Vector3, moved?: THREE.Vector3): number {
    moved?.set(0, 0, 0);
    by.set(0, 0, 0);
    const one = this.#byActor.get(actor);
    if (!one) return 0;
    let turn = 0;
    if (one.target) {
      // The point as it is in the thing, where the thing will be.
      const { position, quaternion } = one;
      const turned = this.#quaternion.copy(quaternion).invert().premultiply(one.target.quaternion);
      by.copy(point).sub(position).applyQuaternion(turned).add(one.target.position).sub(point);
      // How far it turns about the vertical: the part of the turn about y.
      turn = 2 * Math.atan2(turned.y, turned.w);
    }
    moved?.copy(by);
    const belt = one.solid.belt;
    if (belt) by.x += belt[0] * delta;
    if (belt) by.y += belt[1] * delta;
    if (belt) by.z += belt[2] * delta;
    return turn;
  }

  /**
   * How far the thing `actor` is has moved a point of it that is at `point` as it is drawn now, since PhysX last put
   * it where it was drawn: a program moves what it draws in its own frames, which are not the world's steps, and
   * the picture of whoever it carries goes on with it between them. Written to `by`, in metres.
   */
  drawnMove(actor: number, point: THREE.Vector3, by: THREE.Vector3): THREE.Vector3 {
    by.set(0, 0, 0);
    const one = this.#byActor.get(actor);
    if (!one?.kinematic) return by;
    const { interior, origin } = one.home;
    const now = this.#worldMatrix(interior, one.solid, origin, this.#drawn);
    const last = this.#placedAt.copy(one.matrix);
    last.elements[12] += origin.x;
    last.elements[13] += origin.y;
    last.elements[14] += origin.z;
    return by.copy(point).applyMatrix4(last.invert()).applyMatrix4(now).sub(point);
  }

  /** The door of the block `host` hosts whose trigger somebody's feet are in, by its number, or -1. */
  door(host: string): number {
    let found = -1;
    for (const one of this.#touched.values()) if (one.host === host && (found < 0 || one.door < found)) found = one.door;
    return found;
  }

  /**
   * The body was moved clear of the doorway. If it becomes kinematic before the next step,
   * PhysX may never report that its feet left the trigger.
   */
  clearDoors(body: Body): void {
    for (const [trigger, touch] of this.#touched) if (touch.feet === body.feet) this.#touched.delete(trigger);
  }

  /** Whether every solid thing of the inside of this host's block is in the world, which nobody enters before. True for a block whose inside is not held. */
  cooked(host: string): boolean {
    const interior = this.world.interiors.of(host);
    if (!interior) return true;
    const placed = this.#interiors.get(host);
    return placed !== undefined && placed.interior === interior && placed.pending.size === 0 && placed.version === versionOf(interior);
  }

  /** Brings the blocks and the insides up to date, and has the solid things of the insides go where they are now in the steps of this tick. */
  override preFixedUpdate(willFixedStep: boolean): void {
    if (!willFixedStep || !this.#realm) return;
    this.#syncBlocks();
    this.#syncInteriors();
    this.#moveSolids();
  }

  /** One step of the world: PhysX steps, and the bodies and the doors hear what became of it. */
  override fixedUpdate(delta: number): void {
    if (!this.#realm) return;
    this.#scene.simulate(delta);
    this.#scene.fetchResults(true);
    // Where a solid thing was going it is now.
    for (const one of this.#byActor.values()) {
      if (!one.target) continue;
      one.position.copy(one.target.position);
      one.quaternion.copy(one.target.quaternion);
      one.target = null;
    }
    for (const body of this.#bodies) body.settle(delta);
    const triggered = this.#triggered;
    this.#triggered = [];
    for (const [trigger, other, on] of triggered) this.#trigger(trigger, other, on);
  }

  /** Puts the bodies where the picture has them: between their last two steps. */
  override preUpdate(alpha: number): void {
    for (const body of this.#bodies) body.interpolate(alpha);
  }

  /**
   * Brings the blocks up to date for the questions of this tick also when it has no fixed step, reads what the
   * insides hold now, and cooks what is new, for at most COOK_MS.
   */
  override update(): void {
    if (!this.#realm) return;
    this.#syncBlocks();
    this.#syncInteriors();
    this.#cook(COOK_MS);
  }

  override destroy(): void {
    const realm = this.#realm;
    if (!realm) return;
    for (const host of [...this.#interiors.keys()]) this.#dropInterior(host);
    for (const host of [...this.#blocks.keys()]) this.#dropBlock(host);
    this.#scene.release();
    this.#material.release();
    for (const one of this.#owned) one.destroy();
    for (const geometry of this.#geometries.values()) realm.P.destroy(geometry);
    this.#realm = undefined;
  }

  /**
   * Cooks what is still to be cooked, the inside nearest to a body first, for at most `ms` milliseconds, and at least
   * one mesh if there is one. For a test or the console as well: `cook(Infinity)` cooks everything now.
   */
  cook(ms: number): void {
    this.#syncInteriors();
    this.#cook(ms);
  }

  #cook(ms: number): void {
    const began = performance.now();
    const waiting = [...this.#interiors.entries()].filter(([, one]) => one.pending.size > 0);
    if (waiting.length === 0) return;
    const body = this.#bodies.values().next().value;
    if (body) waiting.sort(([, a], [, b]) => a.origin.distanceToSquared(body.at) - b.origin.distanceToSquared(body.at));
    let first = true;
    for (const [host, one] of waiting) {
      for (const [id, solid] of one.pending) {
        if (!first && performance.now() - began >= ms) return;
        first = false;
        one.pending.delete(id);
        try {
          this.#placeSolid(one, id, solid);
        } catch (error) {
          // A thing that PhysX cannot take is drawn and stops nobody; its inside is no less ready.
          console.warn(`a solid thing of ${host.slice(0, 8)}'s block stops nobody: ${String(error).split('\n')[0]}`);
        }
      }
    }
  }

  /** What PhysX said of a trigger and a shape that began or stopped touching. */
  #heard(P: PhysX, pairs: number, count: number): void {
    const first = P.wrapPointer(pairs, P.PxTriggerPair);
    for (let k = 0; k < count; k += 1) {
      const pair = P.NativeArrayHelpers.prototype.getTriggerPairAt(first, k);
      const removed = pair.flags.isSet(P.PxTriggerPairFlagEnum.eREMOVED_SHAPE_TRIGGER) || pair.flags.isSet(P.PxTriggerPairFlagEnum.eREMOVED_SHAPE_OTHER);
      if (removed) continue;
      const on = pair.status === P.PxPairFlagEnum.eNOTIFY_TOUCH_FOUND;
      if (!on && pair.status !== P.PxPairFlagEnum.eNOTIFY_TOUCH_LOST) continue;
      // Carried out once PhysX is done: nothing is changed in the world from within its step.
      this.#triggered.push([P.getPointer(pair.triggerShape), P.getPointer(pair.otherShape), on]);
    }
  }

  /** A trigger and a shape began (`on`) or stopped touching. Doors are set off by the point of a body's feet alone. */
  #trigger(trigger: number, other: number, on: boolean): void {
    if (![...this.#bodies].some(({ feet }) => feet === other)) return;
    if (!on) return void this.#touched.delete(trigger);
    for (const [host, block] of this.#blocks) {
      const door = block.doors.get(trigger);
      if (door !== undefined) this.#touched.set(trigger, { host, door, feet: other });
    }
  }

  /**
   * The filter shader of the scene: two shapes touch if each is of a layer the other meets (the words of their
   * filter data: what it is, what it meets, and whether it is a trigger). PhysX asks it when two shapes first come
   * near each other, not in every step.
   */
  #filterShader(P: PhysX): PhysXModule.PassThroughFilterShaderImpl {
    const shader = new P.PassThroughFilterShaderImpl();
    const contact = P.PxPairFlagEnum.eSOLVE_CONTACT | P.PxPairFlagEnum.eDETECT_DISCRETE_CONTACT;
    const trigger = P.PxPairFlagEnum.eNOTIFY_TOUCH_FOUND | P.PxPairFlagEnum.eNOTIFY_TOUCH_LOST | P.PxPairFlagEnum.eDETECT_DISCRETE_CONTACT;
    let out: PhysXModule.PassThroughFilterShader | undefined;
    shader.filterShader = (_a0: number, is0: number, meets0: number, trigger0: number, _w03: number, _a1: number, is1: number, meets1: number, trigger1: number) => {
      if ((is0 & meets1) === 0 || (is1 & meets0) === 0) return SUPPRESS;
      out ??= P.wrapPointer(P.getPointer(shader), P.PassThroughFilterShader);
      out.outputPairFlags = trigger0 || trigger1 ? trigger : contact;
      return 0;
    };
    return shader;
  }

  /** Gives `shape` the filter data of `layer`, for questions and for the step. */
  #filter(shape: PhysXModule.PxShape, layer: number, trigger = false): void {
    const { P } = this.realm;
    const data = new P.PxFilterData(layer, MEETS[layer] ?? 0, trigger ? 1 : 0, 0);
    shape.setQueryFilterData(data);
    shape.setSimulationFilterData(data);
    P.destroy(data);
  }

  /** The upright capsule, or the ball, of `geometry`, made once. */
  #upright({ radius, height }: Geometry): PhysXModule.PxGeometry {
    const key = `${radius}:${height}`;
    let geometry = this.#geometries.get(key);
    if (!geometry) {
      const { P } = this.realm;
      const half = height / 2 - radius;
      geometry = half > 0 ? new P.PxCapsuleGeometry(radius, half) : new P.PxSphereGeometry(Math.max(radius, height / 2));
      this.#geometries.set(key, geometry);
    }
    return geometry;
  }

  #place(position: THREE.Vector3, quaternion: THREE.Quaternion, pose = this.#pose): PhysXModule.PxTransform {
    pose.p.x = position.x;
    pose.p.y = position.y;
    pose.p.z = position.z;
    pose.q.x = quaternion.x;
    pose.q.y = quaternion.y;
    pose.q.z = quaternion.z;
    pose.q.w = quaternion.w;
    return pose;
  }

  #write(vector: PhysXModule.PxVec3, from: THREE.Vector3): PhysXModule.PxVec3 {
    vector.x = from.x;
    vector.y = from.y;
    vector.z = from.z;
    return vector;
  }

  /** A static actor at `center` with a box of `half` sides of `layer` for each of `boxes`, put in the scene. */
  #boxes(boxes: { center: THREE.Vector3; half: THREE.Vector3; layer: number; kind: 'solid' | 'trigger' | 'query' }[]): { actor: PhysXModule.PxRigidStatic; shapes: number[] } {
    const { P, sdk } = this.realm;
    const actor = sdk.createRigidStatic(this.#place(new THREE.Vector3(), new THREE.Quaternion()));
    const shapes: number[] = [];
    for (const { center, half, layer, kind } of boxes) {
      const geometry = new P.PxBoxGeometry(half.x, half.y, half.z);
      const shape = this.shape(geometry, layer, kind);
      P.destroy(geometry);
      const local = new P.PxTransform(P.PxIDENTITYEnum.PxIdentity);
      shape.setLocalPose(this.#place(center, new THREE.Quaternion(), local));
      P.destroy(local);
      actor.attachShape(shape);
      shapes.push(P.getPointer(shape));
      shape.release();
    }
    this.#scene.addActor(actor);
    return { actor, shapes };
  }

  /** The five thin sides of a box, its walls and its top, of `layer`. */
  #sides({ min, size }: Box, layer: number, kind: 'solid' | 'query'): { center: THREE.Vector3; half: THREE.Vector3; layer: number; kind: 'solid' | 'query' }[] {
    const [x, y, z] = [min.x + size.x / 2, (min.y ?? 0) + size.y / 2, min.z + size.z / 2];
    const [hx, hy, hz] = [size.x / 2, size.y / 2, size.z / 2];
    const thin = THIN / 2;
    return [
      { center: new THREE.Vector3(x + hx, y, z), half: new THREE.Vector3(thin, hy, hz + thin) },
      { center: new THREE.Vector3(x - hx, y, z), half: new THREE.Vector3(thin, hy, hz + thin) },
      { center: new THREE.Vector3(x, y, z + hz), half: new THREE.Vector3(hx + thin, hy, thin) },
      { center: new THREE.Vector3(x, y, z - hz), half: new THREE.Vector3(hx + thin, hy, thin) },
      { center: new THREE.Vector3(x, y + hy, z), half: new THREE.Vector3(hx + thin, thin, hz + thin) },
    ].map((one) => ({ ...one, layer, kind }));
  }

  /**
   * The trigger in front of each door, in the world: the place the point of somebody's feet is in exactly when
   * ../extras/block/Doors says they walk into it, from just within the wall to a body and DOOR_REACH out,
   * across the door's width, and from under the ground to DOOR_FEET.
   */
  #doorTriggers({ min, size }: Box, doors: readonly Door[], radius: number): { center: THREE.Vector3; half: THREE.Vector3; layer: number; kind: 'trigger' }[] {
    const middle = { x: min.x + size.x / 2, z: min.z + size.z / 2 };
    const deep = radius + DOOR_REACH + DOOR_INSIDE;
    const [low, high] = [-1, DOOR_FEET];
    return doors.map(({ face, at, width }) => {
      const axis = face < 2 ? 'x' : 'z';
      const out = face % 2 === 0 ? 1 : -1;
      const along = out * (size[axis] / 2 - DOOR_INSIDE + deep / 2);
      const center = axis === 'x' ? new THREE.Vector3(middle.x + along, (low + high) / 2, middle.z + at) : new THREE.Vector3(middle.x + at, (low + high) / 2, middle.z + along);
      const half = axis === 'x' ? new THREE.Vector3(deep / 2, (high - low) / 2, width / 2) : new THREE.Vector3(width / 2, (high - low) / 2, deep / 2);
      return { center, half, layer: Layers.door, kind: 'trigger' as const };
    });
  }

  /** Makes again what of the blocks nearby has changed, and takes away what of those that went is left. */
  #syncBlocks(): void {
    const { entities, interiors, programs } = this.world;
    const seen = new Set<string>();
    const bodies = [...this.#bodies];
    const radius = bodies[0]?.geometry.radius ?? 0.3;
    for (const block of entities.blocks.values()) {
      seen.add(block.host);
      const box = interiors.box(block);
      const enclosed = interiors.enclosed(block);
      const near = bodies.some(({ at }) => outside(at, 0, block) <= NEAR_M);
      const closed = !enclosed && near && (programs.closed(block) !== null || (interiors.state(block.host) === 'ready' && !this.cooked(block.host)));
      // Whoever is in it by the middle of their body when it closes is not stopped by it: they walk out, and not in again.
      const stops = closed && !bodies.some(({ at, geometry }) => outside(at, geometry.height, block) < 0);
      const doors = enclosed ? this.#doorsOf(block.host) : [];
      const faces = `${box.min.x},${box.min.z},${box.size.x},${box.size.y},${box.size.z}`;
      const solid = enclosed ? `walls ${block.size.y} ${JSON.stringify(doors.map(({ face, at, width }) => [face, at, width]))}` : stops ? `box ${block.size.y}` : '';
      let placed = this.#blocks.get(block.host);
      if (placed && placed.faces !== faces) {
        this.#dropBlock(block.host);
        placed = undefined;
      }
      if (!placed) {
        placed = { faces, solid: '', facesActor: this.#boxes(this.#sides(box, Layers.block, 'query')).actor, solidActor: null, doors: new Map() };
        this.#blocks.set(block.host, placed);
      }
      if (placed.solid === solid) continue;
      this.#dropSolid(placed);
      placed.solid = solid;
      if (enclosed) {
        const walls = this.#sides(block, Layers.environment, 'solid');
        const triggers = this.#doorTriggers(block, doors, radius);
        const { actor, shapes } = this.#boxes([...walls, ...triggers]);
        placed.solidActor = actor;
        triggers.forEach((_, k) => placed.doors.set(shapes[walls.length + k], k));
      } else if (stops) {
        const { min, size } = block;
        const center = new THREE.Vector3(min.x + size.x / 2, size.y / 2, min.z + size.z / 2);
        placed.solidActor = this.#boxes([{ center, half: new THREE.Vector3(size.x / 2, size.y / 2, size.z / 2), layer: Layers.environment, kind: 'solid' }]).actor;
      }
    }
    for (const host of [...this.#blocks.keys()]) if (!seen.has(host)) this.#dropBlock(host);
  }

  /** The doors of the inside of this host's block, as its program names them: none from one that is broken. */
  #doorsOf(host: string): readonly Door[] {
    try {
      return this.world.interiors.of(host)?.doors ?? [];
    } catch {
      return [];
    }
  }

  #dropSolid(placed: PlacedBlock): void {
    if (placed.solidActor) {
      this.#scene.removeActor(placed.solidActor);
      placed.solidActor.release();
    }
    for (const trigger of placed.doors.keys()) this.#touched.delete(trigger);
    placed.doors.clear();
    placed.solidActor = null;
    placed.solid = '';
  }

  #dropBlock(host: string): void {
    const placed = this.#blocks.get(host);
    if (!placed) return;
    this.#dropSolid(placed);
    if (placed.facesActor) {
      this.#scene.removeActor(placed.facesActor);
      placed.facesActor.release();
    }
    this.#blocks.delete(host);
  }

  /** Reads which insides are held, and which of their solid things came, went or changed since they were last read. */
  #syncInteriors(): void {
    const { entities, interiors } = this.world;
    const seen = new Set<string>();
    for (const host of entities.programs.keys()) {
      const interior = interiors.of(host);
      const block = entities.blocks.get(host);
      if (!interior || !block) continue;
      const origin = new THREE.Vector3(block.min.x + block.size.x / 2, 0, block.min.z + block.size.z / 2);
      let placed = this.#interiors.get(host);
      if (placed && (placed.interior !== interior || !placed.origin.equals(origin))) {
        this.#dropInterior(host);
        placed = undefined;
      }
      if (!placed) {
        placed = { interior, origin, version: NaN, placed: new Map(), pending: new Map(), reached: false };
        this.#interiors.set(host, placed);
      }
      seen.add(host);
      const version = versionOf(interior);
      if (placed.version === version) continue;
      placed.version = version;
      const solids = solidsOf(interior);
      for (const [id, one] of placed.placed) if (solids.get(id) !== one.solid) this.#dropPlaced(placed, id);
      for (const id of placed.pending.keys()) if (!solids.has(id)) placed.pending.delete(id);
      for (const [id, solid] of solids) if (placed.placed.get(id)?.solid !== solid) placed.pending.set(id, solid);
    }
    for (const host of [...this.#interiors.keys()]) if (!seen.has(host)) this.#dropInterior(host);
    this.#reach();
  }

  #dropInterior(host: string): void {
    const placed = this.#interiors.get(host);
    if (!placed) return;
    for (const id of [...placed.placed.keys()]) this.#dropPlaced(placed, id);
    this.#interiors.delete(host);
  }

  #dropPlaced(interior: PlacedInterior, id: number): void {
    const one = interior.placed.get(id);
    if (!one) return;
    interior.placed.delete(id);
    const { P } = this.realm;
    this.#byActor.delete(P.getPointer(one.actor));
    this.#scene.removeActor(one.actor);
    one.actor.release();
    for (const hold of one.holds) hold.release();
  }

  /** The matrix of `solid` in the world, which stands in the inside whose origin is at `origin`. */
  #worldMatrix(interior: Interior, solid: Solid, origin: THREE.Vector3, target = this.#matrix): THREE.Matrix4 {
    target.copy(solid.object.matrixWorld);
    const scene = interior.scene.matrixWorld;
    if (!isIdentity(scene)) target.premultiply(this.#inverse.copy(scene).invert());
    target.elements[12] += origin.x;
    target.elements[13] += origin.y;
    target.elements[14] += origin.z;
    return target;
  }

  /** Puts a solid thing in the world, as a static actor, cooking its mesh if it has not been. */
  #placeSolid(interior: PlacedInterior, id: number, solid: Solid): void {
    const { P, sdk } = this.realm;
    const geometry = solid.object.geometry;
    const world = this.#worldMatrix(interior.interior, solid, interior.origin);
    const parts = decomposeAffine(world, { position: new THREE.Vector3(), rotation: new THREE.Quaternion(), scale: new THREE.Vector3(), axes: new THREE.Quaternion() });
    // The matrix it is placed by is the one in the interior's frame, so that it is no move of the thing when the world's origin of the inside is the same.
    const matrix = world.clone();
    matrix.elements[12] -= interior.origin.x;
    matrix.elements[13] -= interior.origin.y;
    matrix.elements[14] -= interior.origin.z;
    const actor = sdk.createRigidStatic(this.#place(parts.position, parts.rotation));
    const holds: MeshHold[] = [];
    let shapes: PhysXModule.PxShape[] = [];
    if (trianglesOf(geometry) > 0) {
      const hold = this.#cache.take(geometry);
      holds.push(hold);
      if (hold.mesh) shapes = this.#attachMeshes(actor, hold.mesh, parts, solid, interior.reached);
    }
    this.#scene.addActor(actor);
    const placed: PlacedSolid = { solid, home: interior, actor, kinematic: false, holds, shapes, matrix, stretch: parts, position: parts.position.clone(), quaternion: parts.rotation.clone(), target: null };
    interior.placed.set(id, placed);
    this.#byActor.set(P.getPointer(actor), placed);
  }

  /** Attaches to `actor`, which stands as `parts` has it, a shape of `mesh` for the thing, or one for each of its instances. */
  #attachMeshes(actor: PhysXModule.PxRigidActor, mesh: PhysXModule.PxTriangleMesh, parts: AffineParts, solid: Solid, reached: boolean): PhysXModule.PxShape[] {
    const shapes: PhysXModule.PxShape[] = [];
    const { P } = this.realm;
    const object = solid.object as THREE.Mesh & Partial<THREE.InstancedMesh>;
    const instanced = (object as Partial<THREE.InstancedMesh>).isInstancedMesh === true;
    const count = instanced ? (object.count ?? 0) : 1;
    const whole = new THREE.Matrix4().compose(parts.position, parts.rotation, ONE).multiply(stretchMatrix(parts));
    const actorInverse = new THREE.Matrix4().compose(parts.position, parts.rotation, ONE).invert();
    const each = new THREE.Matrix4();
    const one: AffineParts = { position: new THREE.Vector3(), rotation: new THREE.Quaternion(), scale: new THREE.Vector3(), axes: new THREE.Quaternion() };
    for (let k = 0; k < count; k += 1) {
      // The instance's matrix in the world, taken apart, and its pose as the actor's part.
      each.copy(whole);
      if (instanced) each.multiply(this.#inverse.fromArray(object.instanceMatrix!.array, k * 16));
      decomposeAffine(each.premultiply(actorInverse), one);
      const scale = new P.PxVec3(one.scale.x, one.scale.y, one.scale.z);
      const axes = new P.PxQuat(-one.axes.x, -one.axes.y, -one.axes.z, one.axes.w);
      const meshScale = new P.PxMeshScale(scale, axes);
      const geometry = new P.PxTriangleMeshGeometry(mesh, meshScale);
      try {
        if (!geometry.isValid()) continue;
        const shape = this.shape(geometry, Layers.environment);
        if (!reached) this.#filter(shape, 0);
        const local = this.#place(one.position, one.rotation, new P.PxTransform(P.PxIDENTITYEnum.PxIdentity));
        shape.setLocalPose(local);
        P.destroy(local);
        actor.attachShape(shape);
        // The actor holds it from here; it is kept to be told whom it stops.
        shape.release();
        shapes.push(shape);
      } finally {
        P.destroy(geometry);
        P.destroy(meshScale);
        P.destroy(axes);
        P.destroy(scale);
      }
    }
    return shapes;
  }

  /**
   * Has the solid things of each inside stop people, and be met by questions, while somebody is at or in its block's
   * box, and not otherwise (REACH).
   */
  #reach(): void {
    const { entities, interiors } = this.world;
    const bodies = [...this.#bodies];
    for (const [host, placed] of this.#interiors) {
      const block = entities.blocks.get(host);
      const box = block && interiors.box(block);
      const reached = box !== undefined && bodies.some(({ at, geometry }) => outside(at, geometry.height, box) <= geometry.radius + REACH_M);
      if (reached === placed.reached) continue;
      placed.reached = reached;
      for (const one of placed.placed.values()) {
        for (const shape of one.shapes) this.#filter(shape, reached ? Layers.environment : 0);
        this.#scene.resetFiltering(one.actor);
      }
    }
  }

  /**
   * Has every solid thing whose matrix changed go there in the next step: a static one becomes kinematic first, and
   * one whose stretch changed is made again.
   */
  #moveSolids(): void {
    for (const interior of this.#interiors.values()) {
      for (const [id, one] of interior.placed) {
        const now = this.#worldMatrix(interior.interior, one.solid, interior.origin);
        now.elements[12] -= interior.origin.x;
        now.elements[13] -= interior.origin.y;
        now.elements[14] -= interior.origin.z;
        if (now.equals(one.matrix)) continue;
        now.elements[12] += interior.origin.x;
        now.elements[13] += interior.origin.y;
        now.elements[14] += interior.origin.z;
        const parts = decomposeAffine(now, this.#parts);
        if (!sameStretch(parts, one.stretch)) {
          // Stretched otherwise: made again, where it is now, as a static thing that is kinematic from its next move.
          const solid = one.solid;
          this.#dropPlaced(interior, id);
          this.#placeSolid(interior, id, solid);
          continue;
        }
        one.matrix.copy(now);
        one.matrix.elements[12] -= interior.origin.x;
        one.matrix.elements[13] -= interior.origin.y;
        one.matrix.elements[14] -= interior.origin.z;
        if (!one.kinematic) this.#makeKinematic(one);
        one.target = { position: parts.position.clone(), quaternion: parts.rotation.clone() };
        (one.actor as PhysXModule.PxRigidDynamic).setKinematicTarget(this.#place(parts.position, parts.rotation));
      }
    }
  }

  /** Has a static solid thing be a kinematic one, with the same shapes, where it stands. */
  #makeKinematic(one: PlacedSolid): void {
    const { P, sdk } = this.realm;
    const actor = sdk.createRigidDynamic(this.#place(one.position, one.quaternion));
    actor.setRigidBodyFlag(P.PxRigidBodyFlagEnum.eKINEMATIC, true);
    const mesh = one.holds[0]?.mesh;
    one.shapes = mesh ? this.#attachMeshes(actor, mesh, one.stretch, one.solid, one.home.reached) : [];
    this.#byActor.delete(P.getPointer(one.actor));
    this.#scene.removeActor(one.actor);
    one.actor.release();
    this.#scene.addActor(actor);
    one.actor = actor;
    one.kinematic = true;
    this.#byActor.set(P.getPointer(actor), one);
  }
}

const ONE = new THREE.Vector3(1, 1, 1);

/** The stretch of `parts` as a matrix: V diag(σ) Vᵀ. */
function stretchMatrix({ scale, axes }: AffineParts): THREE.Matrix4 {
  const turn = new THREE.Matrix4().makeRotationFromQuaternion(axes);
  return turn.clone().multiply(new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z)).multiply(turn.transpose());
}

/** Whether two stretches are the same, to a millionth. */
function sameStretch(a: AffineParts, b: AffineParts): boolean {
  const [one, two] = [stretchMatrix(a).elements, stretchMatrix(b).elements];
  return one.every((value, k) => Math.abs(value - two[k]) < 1e-6);
}

const isIdentity = (matrix: THREE.Matrix4): boolean => matrix.elements.every((value, k) => value === (k % 5 === 0 ? 1 : 0));

/** The solid things of an inside, and none of one that is broken or has none. */
function solidsOf(interior: Interior): ReadonlyMap<number, Solid> {
  try {
    return interior.solids ?? new Map();
  } catch {
    return new Map();
  }
}

/** The version of an inside's solid things, which a broken one has none of. */
function versionOf(interior: Interior): number {
  try {
    return interior.solidsVersion ?? 0;
  } catch {
    return 0;
  }
}

declare module '../World' {
  interface Systems {
    physics: ClientPhysics;
  }
}
