// What people ride on the street. Everybody walks there, and rides when they ask to (F, or two taps on the jump
// button): on their own mount, which is two files, or on the motorbike that everybody begins with. One file is how it looks
// (../extras/avatar/MountDesign), and is data. The other is how it goes (../extras/avatar/MountRides), and is code,
// which this page alone runs, behind a wall (../extras/world/Riding). Whoever comes into a block is on their feet, and
// back on their mount as they come out.
//
// Others are told by the statement that also carries the avatar (./ClientAccount): it has the look in it while its
// person rides. Nothing else of it is sent: what all the mounts around leave behind and sound like is worked out here from
// how they move (../extras/avatar/MountEffects, ../extras/avatar/MountSound).
import { System } from './System';
import type { Avatar } from '../extras/avatar/Avatar';
import { Mount } from '../extras/avatar/Mount';
import { compileMount, unpackMount, type MountDesign } from '../extras/avatar/MountDesign';
import { MountEffects } from '../extras/avatar/MountEffects';
import { STOCK, motorbike, mountText } from '../extras/avatar/MountKit';
import { MountSound } from '../extras/avatar/MountSound';
import { startMountDemo } from '../extras/avatar/MountDemo';
import { Riding, type OpenRide } from '../extras/world/Riding';

const KEY = 'lobby.mount';
/** How long after the last change to its code a ride is started again, in milliseconds. */
const TYPED_MS = 500;

export class ClientMounts extends System<{ changed: [] }> {
  /** The look of the person's own mount, as they wrote it, and what it comes to: the last that was good. */
  look = mountText(motorbike.look);
  design: MountDesign = compileMount(motorbike.look);
  lookError = '';
  /** Its code, and why that does not run. */
  code = motorbike.ride;
  codeError = '';
  riding = false;
  /** What runs a ride. A test puts its own here. */
  open?: OpenRide;
  /** Whether mounts are heard. */
  sounds = true;
  readonly #ride = new Riding();
  #effects?: MountEffects;
  #sound?: MountSound;
  /** Those that somebody rides on the street. */
  readonly #ridden = new Set<Mount>();
  /** The code that runs, or is about to. */
  #running?: string;
  #typed?: ReturnType<typeof setTimeout>;
  /** Whether a block had them get off, which has them back on as they leave it. */
  #resume = false;
  /** Whether they get on because they came out of a block. */
  #out = false;
  #demo?: (delta: number) => void;

  init(): void {
    this.#ride.onready = () => this.emit('changed');
    this.#ride.onfail = (text) => {
      this.codeError = text;
      this.#running = undefined;
      this.ride(false);
      this.emit('changed');
    };
    // The renderer builds what a mount is drawn with before the first one comes by.
    this.world.stage.keep(new Mount(compileMount(motorbike.look)).object);
    this.#effects = new MountEffects();
    this.world.stage.add(this.#effects.object);
    this.world.stage.keep(...this.#effects.spares());
    try {
      const { look, code, sounds } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      // It runs when they first get on, so code that stops the page does not do so at every start.
      if (typeof code === 'string') this.code = code;
      if (sounds === false) this.sounds = false;
      if (typeof look === 'string') this.writeLook(look);
    } catch { /* This visit only. */ }
  }

  start(): void {
    const { network, entities } = this.world;
    network.on('peerAbout', (peer, statement) => {
      const avatar = entities.people.get(peer)?.avatar;
      if (!avatar) return;
      let code: unknown;
      try { code = JSON.parse(new TextDecoder().decode(statement))?.mount; } catch { /* Taken back. */ }
      if (code === STOCK) code = stock();
      if (code === avatar.mount?.design.code) return;
      this.put(avatar, unpackMount(code));
    });
    if (new URLSearchParams(location.search).has('mountdemo')) this.#demo = startMountDemo(this.world);
  }

  /** Whether the ride has loaded, and so runs or can be got on. */
  get ready(): boolean {
    return this.#ride.ready;
  }

  /** Keeps what they changed, and that alone: whoever has the motorbike as it is gets a newer one with a newer page. */
  #keep(): void {
    const changed = { look: this.look === mountText(motorbike.look) ? undefined : this.look, code: this.code === motorbike.ride ? undefined : this.code, sounds: this.sounds };
    try { localStorage.setItem(KEY, JSON.stringify(changed)); } catch { /* This visit only. */ }
  }

  /** Has mounts be heard, or not. */
  hear(on: boolean): void {
    this.sounds = on;
    this.#keep();
  }

  /** Takes a new look for the person's mount. A bad one says why in `lookError`, and they keep the one they have. */
  writeLook(text: string): void {
    this.look = text;
    this.lookError = '';
    try {
      this.design = compileMount(JSON.parse(text));
      this.#keep();
      if (this.riding) this.world.account.setMount(this.design.code);
    } catch (error) {
      this.lookError = error instanceof Error ? error.message : String(error);
    }
    this.emit('changed');
  }

  /** Takes new code for how it goes, which runs `after` so many milliseconds, or says why not in `codeError`. */
  writeCode(text: string, after = TYPED_MS): void {
    this.code = text;
    this.#keep();
    clearTimeout(this.#typed);
    this.#typed = setTimeout(() => void this.#run(), after);
  }

  /** Has the code run that the person has written, if it does not. */
  async #run(): Promise<void> {
    if (this.#running === this.code) return;
    this.#running = this.code;
    this.codeError = '';
    this.world.entities.player.body.riding = undefined;
    this.#ride.close();
    this.emit('changed');
    this.open ??= (await import('../sandbox/rides')).openRide;
    // What was written meanwhile runs by the later call.
    if (this.#running === this.code) this.#ride.use(this.code, this.open);
    else {
      this.#running = undefined;
      await this.#run();
    }
  }

  /** Has `avatar` ride a mount of this design on the street, or stand on their feet. */
  put(avatar: Avatar, design?: MountDesign): void {
    const { stage } = this.world;
    if (avatar.mount) stage.remove(avatar.mount.object);
    const mount = design && new Mount(design);
    avatar.ride(mount);
    if (mount) stage.add(mount.object);
  }

  toggle(): void {
    this.ride(!this.riding);
  }

  ride(on: boolean): void {
    this.#resume = false;
    if (this.riding === on) return;
    this.riding = on;
    if (on) void this.#run();
    this.world.account.setMount(on ? this.design.code : undefined);
    if (!on) {
      const { body } = this.world.entities.player;
      body.riding = undefined;
      body.toggleFlying(false);
    }
    this.emit('changed');
  }

  /** `entities` has turned the person and taken what they pressed by now. */
  update(delta: number): void {
    const { entities, interiors } = this.world;
    const { player } = entities;
    const { body, avatar } = player;
    const away = interiors.steering || !!entities.blockAt(body.position);
    if (this.riding && away) {
      this.ride(false);
      this.#resume = true;
    } else if (this.#resume && !away && !interiors.entering) {
      this.ride(true);
      this.#out = true;
    }
    const { design, riding } = this;
    if (riding && this.#ride.ready && !body.riding && !interiors.entering) {
      this.#ride.mount(body.yaw, this.#out);
      this.#out = false;
      body.riding = this.#ride;
    }
    if (avatar && avatar.mount?.design !== (riding ? design : undefined)) {
      this.put(avatar, riding ? design : undefined);
    }
    this.#demo?.(delta);
  }

  /** Everybody has been moved by now, and nothing drawn yet. */
  postLateUpdate(delta: number): void {
    if (!this.#effects) return;
    const { entities, graphics, interiors, audio } = this.world;
    this.#ridden.clear();
    const street = !interiors.drawn;
    if (street) for (const { avatar } of [entities.player, ...entities.people.values()]) {
      if (avatar?.mount?.object.visible) this.#ridden.add(avatar.mount);
    }
    const { view } = graphics;
    this.#effects.update(this.#ridden, view.position, delta);
    if (!audio?.context || !audio.master) return;
    if (this.sounds && this.#ridden.size) this.#sound ??= new MountSound(audio.context, audio.master);
    const heard = !!this.#sound?.update(this.sounds ? this.#ridden : [], view.matrixWorld, delta);
    audio.want(heard, 'mounts');
  }

  destroy(): void {
    clearTimeout(this.#typed);
    this.#ride.close();
  }
}

let packed: string | undefined;
/** The packed look of the mount that every page has. */
const stock = (): string => (packed ??= compileMount(motorbike.look).code);

declare module '../World' {
  interface Systems {
    mounts: ClientMounts;
  }
}
