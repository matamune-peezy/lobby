// The ghosts on the street, drawn together (../extras/AvatarCrowd), and how often each one's body is worked out.
//
// Every avatar draws itself with meshes of its own. On the street, while ghosts are what people are drawn as, those
// meshes stay hidden and this draws everybody who stands in the street's scene instead: a handful of draws for
// a crowd of any size, with fewer particles for somebody far off. Inside a block an avatar draws itself, as before.
//
// A body farther off is also worked out less often (`Avatar.rate`): every frame up close, then 30, 15 and 5 times a
// second. Its particles move on by their clock in between, so it is only the hands and the wake that are slower.
//
// It also has one node tell of the people on the street out to the view distance who are no peers here
// (../entities/PlayerFar), from when the network is ready and again whenever the view distance comes to rest.
//
// Its work is done when ./ClientStage has gathered everybody where the picture has them, which is the last thing
// before a picture: the camera and everybody have moved by then. Those it draws are hidden from the renderer for
// that picture alone, and shown again in `postTick`.

import { System } from './System';
import { Avatar, crowdDraws } from '../extras/avatar/Avatar';
import { AvatarCrowd } from '../extras/avatar/AvatarCrowd';
import { fogFar } from '../extras/world/fog';
import * as THREE from 'three/webgpu';

/** Beyond each distance in metres, the next rate: as seconds between two times a body is worked out. */
const TIERS = [12, 30, 70];
const RATES = [0, 1 / 30, 1 / 15, 1 / 5];
/** A body goes back to a quicker rate only this much inside its edge. */
const RETURN = 0.85;
/** How long the view distance has to stay put before the node is asked for another radius, in milliseconds. */
const WATCH_AFTER_MS = 400;

/** The rate `distance` metres off takes, for somebody whose tier was `was`. */
function tier(distance: number, was: number): number {
  let next = TIERS.findIndex((edge) => distance <= edge);
  if (next < 0) next = TIERS.length;
  if (was > next && distance > TIERS[next] * RETURN) next = was;
  return next;
}

export class ClientCrowd extends System {
  /** What draws the ghosts on the street, if they are drawn together (`crowdDraws`). */
  crowd: AvatarCrowd | null = null;

  readonly #tiers = new Map<Avatar, number>();
  readonly #street: Avatar[] = [];
  /** The avatars hidden from the renderer for this picture alone, to be shown again in `postTick`. */
  readonly #hidden: Avatar[] = [];

  init(): void {
    if (!crowdDraws) return;
    Avatar.crowded = true;
    this.crowd = new AvatarCrowd();
    this.world.stage.add(this.crowd.object);
    this.world.stage.keep(...this.crowd.spares());
  }

  start(): void {
    const { stage, network, graphics } = this.world;
    stage.on('gathered', (inside) => this.#gathered(inside));
    network.on('ready', () => {
      let asked = -1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = () => {
        timer = undefined;
        const metres = Math.round(graphics.viewDistance);
        if (metres === asked) return;
        asked = metres;
        network.watchCrowd(metres);
      };
      watch();
      // A slider being dragged changes the distance on every step: the node hears of where it comes to rest.
      graphics.on('horizon', () => {
        clearTimeout(timer);
        timer = setTimeout(watch, WATCH_AFTER_MS);
      });
    });
  }

  #gathered(inside: boolean): void {
    const { stage, graphics, entities } = this.world;
    const camera: THREE.Camera = graphics.view;
    const eye = camera.getWorldPosition(scratch);
    const own = entities.player.avatar;
    if (own && !own.drawsItself) own.drawsItself = true;
    this.#street.length = 0;
    for (const avatar of Avatar.all) {
      if (!avatar.ghost) continue;
      // The person's own avatar is always worked out in every frame: it is right in front of them.
      if (avatar !== own) {
        const distance = avatar.object.position.distanceTo(eye);
        const was = this.#tiers.get(avatar) ?? 0;
        const now = tier(distance, was);
        this.#tiers.set(avatar, now);
        avatar.rate = RATES[now];
      }
      // The person's own avatar draws itself, as it does inside: one avatar costs little, and it is the one whose
      // being shown, hidden or held the page goes by.
      const drawnHere = this.crowd !== null && avatar !== own && avatar.where === 'street' && stage.onStreet(avatar.object);
      // A rig of twenty-odd bones whose meshes are hidden is still walked by the scene's matrices and by the
      // renderer, once each a frame, which for a thousand people is most of a frame: the scene leaves it alone
      // (`aside`), and the renderer does not see it (below).
      avatar.aside = drawnHere;
      if (drawnHere) this.#street.push(avatar);
    }
    for (const avatar of this.#tiers.keys()) if (!Avatar.all.has(avatar)) this.#tiers.delete(avatar);
    // Inside a block the street is not drawn at all.
    if (this.crowd && !inside) {
      this.crowd.draw(this.#street, camera, fogFar.value);
      for (const avatar of this.#street) {
        avatar.object.visible = false;
        this.#hidden.push(avatar);
      }
    }
  }

  /** Shows the avatars hidden for the picture again, which has been drawn. */
  postTick(): void {
    for (const avatar of this.#hidden) avatar.object.visible = true;
    this.#hidden.length = 0;
  }

  destroy(): void {
    if (this.crowd) Avatar.crowded = false;
    this.crowd?.dispose();
  }
}

const scratch = new THREE.Vector3();

declare module '../World' {
  interface Systems {
    crowd: ClientCrowd;
  }
}
