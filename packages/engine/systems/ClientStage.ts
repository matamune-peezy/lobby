// The outside world's picture: the scene everything outside a block's inside is drawn in, with its sky, its
// fog and the ground of dark glass. Whatever is to be seen out there is put in with `add`, and
// ./ClientGraphics draws it.
//
// People hang in this scene, but for those the visitor is in a block with: a block's inside is a
// scene of its own (./ClientInteriors), and they are put into that for as long as the visitor is in it (`gather`).
// The visitor's own avatar goes with them.
//
// THE MOMENT for a change to all that is drawn is this system's `postLateUpdate`, which places exteriors and fills visible batches. By then
// ./ClientControls has settled the camera (`graphics.view`) and ./ClientEntities has moved everybody and the
// blocks, both in `lateUpdate`, and no picture has been begun: the inside of a block is drawn in the
// `postLateUpdate` of ./ClientInteriors, which is registered last, and this scene in the `commit` of
// ./ClientGraphics. Only the visitor's own avatar is moved later, in the `postLateUpdate` of the entities.

import { Fn, dot, positionWorldDirection, sin, texture, time, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { StageGeometry, type StageHit } from '../extras/block/ClientStageGeometry';
import { facadeMaterial } from '../extras/block/OutsideMaterial';
import { System } from './System';
import type { BlockInfo } from '../entities/Block';
import type { Node } from '../nodes/Node';
import { createGround } from '../extras/world/ground';
import type { Ground } from '../extras/world/ground';
import { HORIZON, type SkyPixels } from '../extras/world/sky';
import { VIEW_DISTANCE } from '../extras/world/viewDistance';
import { FOG_BEGINS, FOG_WHOLE, fogFar, fogNear } from '../extras/world/fog';
import { makeSky, skyUV } from '../extras/world/skyTexture';
import type { WorldOptions } from '../World';

/** What `ClientStage` emits. */
export interface StageEvents {
  /** The sky or the ground could not be made, and `error` is why. `init` then fails with the same error, so the world is not started. */
  failed: [error: unknown];
  /**
   * `gather` has hung everybody where this tick's picture has them, and the picture is of the inside of a block
   * if `inside`, or else of the street. Nothing is drawn yet, and nothing moves before it is.
   */
  gathered: [inside: boolean];
}


/**
 * The outside world's picture as a system. It is registered right after `graphics`, whose rig stands in the
 * scene, and before whatever puts something in it.
 */
export class ClientStage extends System<StageEvents> {
  /** The scene of the outside world. Everything but the people whom `gather` hangs comes into it by `add`. */
  readonly scene = new THREE.Scene();

  /** Individual bounds, shared templates and visible batches, owned by this scene. */
  geometry!: StageGeometry;

  /** The spares of `keep`. It is in no scene, so nothing of it is ever drawn. */
  readonly spares = new THREE.Group();

  /** The nodes (../nodes/Node) that changed since the last picture. They put themselves here, and `gather` brings them up to date. */
  readonly dirtyNodes = new Set<Node>();

  /** The ground, which `postUpdate` keeps under the rig. */
  #ground!: Ground;

  /** What the people inside the visitor's block hang under, while the visitor is in one. */
  #inside: THREE.Object3D | null = null;

  /** Gives the scene its sky and its fog, and puts the rig and the ground in it. If that fails it emits `failed` and fails with the same error. */
  init(options: WorldOptions = {}): void {
    try {
      this.#make(options.sky);
    } catch (error) {
      this.emit('failed', error);
      throw error;
    }
  }

  /** The work of `init`. */
  #make(pixels?: SkyPixels): void {
    const { scene } = this;
    // Only a material that asks for the scene's fog gets it (the avatars' does). The ground, the sky
    // and the blocks fade by themselves.
    scene.fog = new THREE.Fog(new THREE.Color(...HORIZON), fogNear.value, fogFar.value);
    const sky = makeSky(pixels);
    this.geometry = new StageGeometry(this, facadeMaterial(sky));
    this.keep(this.geometry.spare());
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scene.backgroundNode = Fn(() => {
      const ray = positionWorldDirection;
      const light = texture(sky, skyUV(ray));
      if (still) return vec4(light.rgb, 1);
      // Only the star contribution flickers. Two slow waves keep nearby stars
      // out of sync while their positions stay fixed when the camera turns.
      const phase = dot(ray, vec3(91, 147, 61));
      const pulse = sin(phase.add(time.mul(3.6))).mul(0.17)
        .add(sin(dot(ray, vec3(-167, 83, 42)).sub(time.mul(5.2))).mul(0.11));
      return vec4(light.rgb.add(light.a.mul(pulse)), 1);
    })();
    this.#ground = createGround(sky);
    this.add(this.world.graphics.rig);
    this.add(this.#ground.mesh);
  }

  postLateUpdate(delta: number): void {
    if (!this.geometry) return;
    this.prepare(this.world.graphics.view, window.innerHeight, delta);
  }

  /** The study freezes the camera here to compare identical views. */
  prepare(view: THREE.PerspectiveCamera, height: number, delta: number, auto = true): boolean {
    this.#ground.mesh.scale.setScalar(Math.max(1, view.position.y / 240));
    const distance = this.world.graphics.viewDistance ?? VIEW_DISTANCE.normal;
    fogNear.value = distance * FOG_BEGINS;
    fogFar.value = distance * FOG_WHOLE;
    const fog = this.scene.fog as THREE.Fog;
    fog.near = fogNear.value;
    fog.far = fogFar.value;
    view.updateMatrixWorld();
    const changed = this.world.outsides.prepare(view, height, delta, auto);
    this.geometry.update(view, changed);
    return changed;
  }

  /** The closest visible exterior surface along a world ray, in metres. */
  raycast(ray: THREE.Ray, near = 0, far = Infinity): StageHit | undefined {
    return this.geometry.raycast(ray, near, far);
  }

  /** Puts something in the outside world. */
  add(object: THREE.Object3D): void {
    this.scene.add(object);
  }

  /** Whether `object` hangs in the world's scene, and it and all it hangs under are shown: whether the street's picture would draw it. */
  onStreet(object: THREE.Object3D): boolean {
    for (let at: THREE.Object3D | null = object; at; at = at.parent) {
      if (!at.visible) return false;
      if (at === this.scene) return true;
    }
    return false;
  }

  /** Takes out what `add` put there, wherever `gather` has hung it since. Whoever made it gives up what the renderer made for it. */
  remove(object: THREE.Object3D): void {
    object.removeFromParent();
  }

  /**
   * Has the renderer build what it draws things like `spares` with, and keep it for as long as the page
   * lives. Call it in `init`, with one spare for each kind of thing that comes and goes: everything that
   * was handed over by the end of every `init` is built in one go before the first frame, in the order
   * it was handed over.
   *
   * The renderer builds the shaders and the pipeline for a material and a kind of object within the frame
   * that first draws such a thing, and gives them up when the last such thing is disposed of. Avatars,
   * blocks and their content come and go, so each arrival into a world that had emptied would cost a long
   * frame: 20 to 60 ms were measured where a frame is 17, and 160 ms without a GPU. A spare is one more
   * thing of its kind, made as the others are, that is never put in the scene and never disposed of. What
   * is built for it, off the frame, is what the next thing of its kind is drawn with, and it stays.
   *
   * Every part of a spare is made visible and exempt from culling: the renderer builds nothing for a thing
   * it would not draw.
   */
  keep(...spares: THREE.Object3D[]): void {
    for (const spare of spares) {
      spare.traverse((part) => {
        part.visible = true;
        part.frustumCulled = false;
      });
      this.spares.add(spare);
    }
  }

  /**
   * Has the ground follow the rig, which has moved by now, and brings every matrix of the scene up to
   * date, so that whoever reads where the eye is in the world, in `lateUpdate`, reads this tick's place.
   */
  postUpdate(): void {
    const { rig } = this.world.graphics;
    // The ground follows the person so it never runs out. Its lines are drawn from world
    // coordinates, so it does not appear to move.
    this.#ground.mesh.position.set(rig.position.x, 0, rig.position.z);
    // Its curbs keep to the margins of the districts around, which an area may have changed.
    this.#ground.follow(rig.position.x, rig.position.z, this.world.network?.areas() ?? []);
    this.scene.updateMatrixWorld();
  }

  /** Has what the people inside hang under stand at the world's origin before any avatar is driven, which is done by places in the world. `gather` takes them to the block's frame again. */
  lateUpdate(): void {
    this.#inside?.position.setScalar(0);
  }

  /**
   * Says what this tick's picture is of: the inside of a block, or null, the world. Whoever is drawn at a
   * place in the block's box is put under `people` of its scene, and everybody else in the world's scene,
   * so nobody is ever in two of them or in none. Those of them the block's program knows (`ClientPrograms.knows`)
   * are put under `known`, a part of `people` that the program can hide. The visitor's own avatar is not:
   * the program cannot tell whether they see themselves, so it could not draw them in its place. The
   * block's own host stays in the world's: it is the machine that serves the block, stands in the box for
   * as long as the block does, and is nobody inside to the program either. It is called in every tick after
   * `lateUpdate` and before the picture.
   *
   * It is the same for what stands under an entity's root node, which is in the picture its entity is in: a block's is
   * always the street's. Everything of the tick has moved by now, so this is also where the nodes that changed are
   * brought up to date and the panels among them are written (./ClientPanels).
   */
  gather(inside: { block: BlockInfo; people: THREE.Object3D; known: THREE.Object3D } | null): void {
    const { entities, programs } = this.world;
    this.#inside = inside?.people ?? null;
    if (inside) inside.people.position.set(-(inside.block.min.x + inside.block.size.x / 2), 0, -(inside.block.min.z + inside.block.size.z / 2));
    entities.player.avatar?.hang(inside ? inside.people : this.scene, inside ? 'inside' : 'street');
    if (entities.player.root) entities.player.root.picture = inside ? 'inside' : 'street';
    for (const [peer, person] of entities.people) {
      const drawn = inside && peer !== inside.block.host && person.drawn();
      if (drawn && entities.blockAt(drawn.position)?.host === inside.block.host) {
        const known = programs.knows(inside.block.host, peer);
        person.avatar.hang(known ? inside.known : inside.people, 'inside');
        // What is over somebody's head goes with their avatar, also where the program draws them itself.
        person.root.picture = known && !inside.known.visible ? 'none' : 'inside';
      } else {
        person.avatar.hang(this.scene, 'street');
        person.root.picture = 'street';
      }
    }
    for (const node of this.dirtyNodes) node.clean();
    this.dirtyNodes.clear();
    this.world.panels?.draw(inside?.people ?? null);
    this.emit('gathered', inside !== null);
  }
}

declare module '../World' {
  interface WorldOptions {
    /** The page may have already baked the sky for its loading screen. */
    sky?: SkyPixels;
  }

  interface Systems {
    stage: ClientStage;
  }
}
