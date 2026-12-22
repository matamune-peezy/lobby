// What people ride on the street. Everybody walks there, and rides when they ask to (F, or two taps on the jump
// button): on the motorbike that everybody has, or on a mount of their own, which is two files in the folder of their
// avatar (./ClientAvatars). One is how it looks (../extras/avatar/MountDesign), and is data. The other is how it goes
// (../extras/avatar/MountRides), and is code, which this page alone runs, behind a wall (../extras/world/Riding). A save
// of either is ridden at once. Blocks are gone into on foot: every side of one stops whoever rides (./ClientPhysics), until
// they get off. Who is in one all the same, since it was put up around them, is on their feet there, and back on their
// mount as they come out.
//
// Others are told by the statement that also carries the avatar (./ClientAccount): it has the look in it while its
// person rides. Nothing else of it is sent: what all the mounts around leave behind and sound like is worked out here from
// how they move (../extras/avatar/MountEffects, ../extras/avatar/MountSound).
import * as THREE from 'three';
import { System } from './System';
import type { Avatar } from '../extras/avatar/Avatar';
import { Mount } from '../extras/avatar/Mount';
import { MOUNT_BYTES, MOUNT_TRIANGLES, compileMount, unpackMount, type MountDesign } from '../extras/avatar/MountDesign';
import { png, portrait } from '../extras/avatar/AvatarPortrait';
import { MountEffects } from '../extras/avatar/MountEffects';
import { MOUNT_FILE_LIMIT, mountGuide } from '../extras/avatar/MountGuide';
import { KIT, isKind, mountText, type Kind, type KindName } from '../extras/avatar/MountKit';
import { MountSound } from '../extras/avatar/MountSound';
import { startMountDemo } from '../extras/avatar/MountDemo';
import type { OpenedFolder } from '../extras/tab/TabFolder';
import { Riding, type OpenRide } from '../extras/world/Riding';

const KEY = 'lobby.mount';
const LOOK = 'mount.json';
const CODE = 'ride.js';
const GUIDE = 'MOUNT.md';
const STATUS = 'mount-status.txt';
/** How often the files in the folder are looked at, in milliseconds. */
const LOOK_MS = 1200;

/** The two files of a mount, as text. */
interface Files { look: string; code: string }
const begin = ({ look, ride }: Kind): Files => ({ look: mountText(look), code: ride });
const same = (a: Files, b?: Files) => a.look === b?.look && a.code === b.code;

/** A picture of a mount from the front, or turned by `yaw`, without anybody on it. */
export function mountPortrait({ geometry }: MountDesign, yaw: number, size: number): HTMLCanvasElement {
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const metres = 2.15 * Math.max(max.x, -min.x, max.z, -min.z, (max.y - min.y) / 2);
  return portrait({ geometry, scale: new THREE.Vector3(1, 1, 1), body: 'quadruped' }, yaw, size, metres, (max.y + min.y + metres) / 2);
}

export class ClientMounts extends System<{ changed: [] }> {
  /** Which of the mounts they ride: one that everybody has, or their own. */
  kind: KindName | 'own' = 'motorbike';
  /** Their own, if they made one: its look as it was last good, and its code as it is. */
  own?: Files;
  /** What the look of the one they ride comes to, and how it goes. */
  design: MountDesign = compileMount(KIT.motorbike.look);
  code = KIT.motorbike.ride;
  /** Why the look of their own is not taken, why a ride does not run, and why the folder is not followed. */
  lookError = '';
  codeError = '';
  warning = '';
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
  /** The folder that is followed, when it is looked at next, and what its two files were. */
  #folder?: OpenedFolder;
  #timer?: ReturnType<typeof setTimeout>;
  #last?: string;
  /** Reports are written one after the other. */
  #reported: Promise<void> = Promise.resolve();
  /** Whether a block had them get off, which has them back on as they leave it. */
  #resume = false;
  /** Whether they get on because they came out of a block. */
  #out = false;
  #demo?: (delta: number) => void;

  init(): void {
    this.#ride.onready = () => {
      this.#report();
      this.emit('changed');
    };
    this.#ride.onfail = (text) => {
      this.codeError = text;
      this.#running = undefined;
      this.ride(false);
      this.#report();
      this.emit('changed');
    };
    // The renderer builds what a mount is drawn with before the first one comes by.
    this.world.stage.keep(new Mount(compileMount(KIT.motorbike.look)).object);
    this.#effects = new MountEffects();
    this.world.stage.add(this.#effects.object);
    this.world.stage.keep(...this.#effects.spares());
    try {
      const { sounds, kind, own } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (sounds === false) this.sounds = false;
      if (typeof own?.look === 'string' && typeof own.code === 'string') this.own = { look: own.look, code: own.code };
      // It runs when they first get on, so code that stops the page does not do so at every start.
      if (isKind(kind) || (kind === 'own' && this.own)) this.#take(kind);
    } catch { /* This visit only. */ }
  }

  start(): void {
    const { network, entities, avatars } = this.world;
    avatars.on('changed', () => this.#follow(avatars.opened));
    network.on('peerAbout', (peer, statement) => {
      const avatar = entities.people.get(peer)?.avatar;
      if (!avatar) return;
      let code: unknown;
      try { code = JSON.parse(new TextDecoder().decode(statement))?.mount; } catch { /* Taken back. */ }
      if (isKind(code)) code = stock(code);
      if (code === avatar.mount?.design.code) return;
      this.put(avatar, unpackMount(code));
    });
    if (new URLSearchParams(location.search).has('mountdemo')) this.#demo = startMountDemo(this.world);
  }

  /** Whether the ride has loaded, and so runs or can be got on. */
  get ready(): boolean {
    return this.#ride.ready;
  }

  #keep(): void {
    try { localStorage.setItem(KEY, JSON.stringify({ sounds: this.sounds, kind: this.kind, own: this.own })); } catch { /* This visit only. */ }
  }

  /** Has this one be the one in use. */
  #take(kind: KindName | 'own'): void {
    const { look, code } = kind === 'own' ? this.own! : begin(KIT[kind]);
    this.lookError = this.codeError = '';
    try {
      this.design = compileMount(JSON.parse(look));
      this.kind = kind;
      this.code = code;
    } catch (error) {
      // A look that an older page took and this one does not.
      this.lookError = said(error);
    }
  }

  /** Has them ride this one from now on, at once if they are on another. */
  choose(kind: KindName | 'own'): void {
    if (kind === this.kind || (kind === 'own' && !this.own)) return;
    this.#take(kind);
    this.#keep();
    this.#change();
  }

  /** What they ride is another, or goes another way. */
  #change(): void {
    if (this.riding) {
      this.world.account.setMount(this.design.code);
      void this.#run();
    }
    this.emit('changed');
  }

  /** Has mounts be heard, or not. */
  hear(on: boolean): void {
    this.sounds = on;
    this.#keep();
  }

  /**
   * Takes the two files of their own mount, and has them ride it. Of a look that is no good it says why in `lookError`, and
   * the last good one stays. The code is started, to say in `codeError` if it does not run.
   */
  write({ look, code }: Files): void {
    let error = '';
    try {
      compileMount(JSON.parse(look)).geometry.dispose();
    } catch (wrong) {
      error = said(wrong);
      look = this.own?.look ?? mountText(KIT.motorbike.look);
    }
    this.own = { look, code };
    this.#take('own');
    this.lookError = error;
    this.#keep();
    this.#change();
    void this.#run().then(() => this.ready && this.#report());
  }

  /** The same from files that they picked, one or both, where a page cannot follow a folder. */
  async take(files: Iterable<File>): Promise<void> {
    const taken = this.own ?? begin(KIT[this.kind === 'own' ? 'motorbike' : this.kind]);
    const found = { ...taken };
    for (const file of files) {
      const which = file.name.endsWith('.json') ? 'look' : file.name.endsWith('.js') ? 'code' : undefined;
      if (!which) throw new Error(`Choose ${LOOK}, ${CODE} or both.`);
      if (file.size > MOUNT_FILE_LIMIT) throw new Error(`${file.name} must be at most ${MOUNT_FILE_LIMIT / 1024} KiB.`);
      found[which] = await file.text();
    }
    compileMount(JSON.parse(found.look)).geometry.dispose();
    this.write(found);
  }

  /** Follows the files of a mount in the folder of their avatar from now on, or none. */
  #follow(folder?: OpenedFolder): void {
    if (folder === this.#folder) return;
    clearTimeout(this.#timer);
    this.#folder = folder;
    this.#last = undefined;
    this.warning = '';
    if (!folder) this.lookError = '';
    else void this.#furnish(folder);
    this.emit('changed');
  }

  /** Writes what the folder lacks, and nothing over what is there: it begins with the mount that they ride. */
  async #furnish(folder: OpenedFolder): Promise<void> {
    const { look, code } = this.own ?? begin(KIT[this.kind === 'own' ? 'motorbike' : this.kind]);
    try {
      for (const [path, text] of [[LOOK, look], [CODE, code], [GUIDE, mountGuide]]) {
        if (!(await folder.look(path))) await folder.write(path, text);
      }
    } catch (error) {
      if (folder === this.#folder) this.#lose(error);
      return;
    }
    if (folder === this.#folder) await this.#check(folder);
  }

  #lose(error: unknown): void {
    this.warning = 'Reopen the folder to have its mount followed. ' + said(error);
    this.emit('changed');
  }

  async #check(folder: OpenedFolder): Promise<void> {
    const [look, code] = await Promise.all([LOOK, CODE].map(async (path) => {
      const read = await folder.read(path, MOUNT_FILE_LIMIT);
      return 'bytes' in read ? new TextDecoder().decode(read.bytes) : undefined;
    }));
    if (folder !== this.#folder) return;
    const now = JSON.stringify([look, code]), first = this.#last === undefined;
    if (now !== this.#last) {
      this.#last = now;
      if (look === undefined || code === undefined) this.#lose(new Error(`Cannot read ${look === undefined ? LOOK : CODE}, which may be ${MOUNT_FILE_LIMIT / 1024} KiB long.`));
      else {
        this.warning = '';
        const files = { look, code };
        // Nobody is put on another mount for opening a folder in which nothing has been made.
        if (!first || ![this.own, ...Object.values(KIT).map(begin)].some((one) => same(files, one))) this.write(files);
        else this.emit('changed');
      }
    }
    this.#timer = setTimeout(() => void this.#check(folder), LOOK_MS);
  }

  /** Writes into the folder what came of its files, for whoever makes them. */
  #report(): void {
    const folder = this.#folder;
    if (!folder || this.kind !== 'own') return;
    const { design, lookError, codeError } = this;
    this.#reported = this.#reported.then(async () => {
      if (folder !== this.#folder) return;
      if (!lookError) for (const [i, view] of ['front', 'side', 'back'].entries()) {
        await folder.write(`mount-${view}.png`, await png(mountPortrait(design, (i * Math.PI) / 2, 384)));
      }
      await folder.write(STATUS, [
        lookError || codeError ? 'REJECTED' : 'OK',
        `${LOOK}: ${lookError || `${design.bytes} / ${MOUNT_BYTES} packed bytes, ${design.triangles} / ${MOUNT_TRIANGLES} triangles`}`,
        `${CODE}: ${codeError || 'runs'}`,
        new Date().toISOString(), '',
      ].join('\n'));
    }).catch((error) => {
      if (folder === this.#folder) this.#lose(error);
    });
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
    // PhysX leaves the feet of somebody in flight a few thousandths of a millimetre under the ground, and a box begins at it.
    const { x, y, z } = body.position;
    const away = interiors.steering || !!entities.blockAt({ x, y: Math.max(0, y), z });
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
    clearTimeout(this.#timer);
    this.#folder = undefined;
    this.#ride.close();
  }
}

const packed: Partial<Record<KindName, string>> = {};
/** The packed look of a mount that every page has. */
const stock = (kind: KindName): string => (packed[kind] ??= compileMount(KIT[kind].look).code);
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

declare module '../World' {
  interface Systems {
    mounts: ClientMounts;
  }
}
