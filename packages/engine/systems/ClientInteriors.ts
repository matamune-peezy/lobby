// The inside of a block that has a program: once the visitor has stepped through the wall, the block
// is the world.
//
// A program makes a whole scene of its own and says how it is drawn: its sky, its lights and shadows,
// its fog, its tone mapping and bloom. Inside the block the page draws that in place of the world (no
// grid, no sky, no other blocks), and outside none of it. The picture is drawn from where the visitor's camera
// is (../entities/PlayerLocal), placed in the block's frame every frame, so walking and looking never wait on a program.
// What the program is told of them is their own head, wherever the camera is.
//
// THE PICTURE changes where the person goes through a side of the block's box, by the one point of them that
// the camera turns about (`PlayerLocal.pivot`). So the side of a wall they are on, the side the camera is kept on
// and what is drawn are always the same.
//
// A visitor inside is the street player, who walks, jumps, flies and looks as outside, unless the program has
// it that nobody flies (`Interior.flies`), or the program's player. A program asks to hold its visitor and
// says where they stand, which way they face and what the picture is drawn from (`Interior.asked`), and the
// page follows those directions as long as the visitor is inside and the program keeps answering.
// The visitor can always leave through the tablet without switching controllers inside the block. What is
// asked is held to the block's box here once more, whatever the gate did with it: only half a metre past a
// wall is allowed, which lets a program walk its visitor out. Holding is a claim on the visitor's keys and on
// the view (`ClientControls.bind`) that is above their own: the picture goes from where it was to what the program
// asks for, and back, and is never cut.
//
// A block's program never runs as page code and never holds the renderer. It runs behind the wall, and
// what the page draws is its own mirror of the program's scene: three objects the page made itself
// (../sandbox/program).
//
// `Interior` is the seam. This file knows how the page keeps an interior, when it steps in and out,
// and how a frame of it is drawn. It does not know how a program is run or how its scene is mirrored,
// nor which block has a program worth running: ./ClientPrograms decides that, for the programs the blocks'
// hosts serve, and hands each one here (`hold`) as something that makes an `Interior`. What stands
// behind `Interior` is always that mirror.
//
// THE WALL of a block is open, and one walks through it, once the block's inside is ready or if it has none,
// and its top with it. Until then it stops the visitor, and the page says why beside it: `ClientPrograms.closed`
// decides whether a block is closed and has the words, ./ClientPhysics has it in the way of the visitor's body, and
// here is only the saying. It holds the rig, which the visitor steers. It does not hold a head that leans
// over from there, nor a rig that a program places. Whoever stands in a box by the middle of their body when it
// closes goes about in it and out; whoever is only partly in it is put out of it, a little at a time. The other
// people's avatars are where their own pages have them.
//
// WALLS THAT STAY SOLID. A program may have the walls and roof of its box stop the visitor from within as from without
// (`Interior.walls`): ./ClientPhysics has them in the way once the inside is ready. Then nobody walks in
// through a wall. They walk into one of the doors the program names (`Interior.doors`), whose trigger in
// ./ClientPhysics their feet set off (`ClientPhysics.door`), and are put at the place inside it leads to; they leave
// when the program asks (`Interior.leaving`), standing in front of a door, and whenever they like by the tablet's
// Leave block (`leave`). That a program fails puts them out too. Each is a cut, which a blink
// of the screen covers.
//
// THE PEOPLE who are in the block's box are drawn inside with their ordinary avatars, the visitor themselves
// among them while they see themselves from behind. They are the page's (`ClientStage.gather`) and stand in the
// scene beside the mirror of the program's scene, not in it: no program reaches them, and they cost it
// nothing. A program that draws people itself turns that off, and then the others it knows are not shown;
// whom its host has not named to it, it cannot draw, so the page goes on doing that. The visitor is always
// the page's to draw, but for while the program holds them.
//
// SOLID THINGS. What a program draws may be solid to people (`Interior.solids`): ./ClientPhysics has a copy of each in
// its world at the block's place, for every inside that is held, and cooks them in the frames after the inside is
// ready. Nobody steps into a block, nor through one of its doors, before they are all in, and its box
// stops them until then. While the page walks the visitor inside, what the program pushes them by (`Interior.pushed`)
// is added to their body's speed.

import * as THREE from 'three/webgpu';
import type { BlockInfo } from '../entities/Block';
import type { Program } from '../entities/Program';
import { spareAvatar } from '../extras/avatar/Avatar';
import type { Avatar } from '../extras/avatar/Avatar';
import type { PanelMesh } from '../extras/panels/PanelMesh';
import { System } from './System';
import { suit } from './ClientGraphics';
import { outside } from '../extras/world/boxes';
import type { Box } from '../extras/world/boxes';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import { JUMP_HEIGHT, PLAYER, STREET } from '../extras/world/PlayerBody';
import type { Asked, Door, Given } from '../sandbox/control';
import { nearestDoor, outsideDoor, outsideNearest } from '../extras/block/Doors';
import type { Spot } from '../extras/block/Doors';
import { CTL_FOV, EXIT_MARGIN, PLAYER_HEADROOM } from '../sandbox/wire';
import type { ControlBinding } from './ClientControls';
import type { PanelBook } from '../extras/program/PanelBook';
import { ProgramPanels } from '../extras/program/ProgramPanels';
import type { PanelEventType, PanelTick } from '../sandbox/wire';

/**
 * What the page gives an interior to draw with. None of it reaches the block's program: the program is
 * behind the wall, and what holds these is the page's own code that mirrors its scene.
 */
export interface InteriorHost {
  /**
   * The page's renderer, ready to draw. The world draws with it, in a linear output colour space,
   * without tone mapping and without shadow maps (see ./ClientGraphics), also while `create` runs. What an
   * interior must change on it, it changes in `enter` and puts back in `leave`.
   */
  renderer: THREE.WebGPURenderer;
  /**
   * What the picture is drawn from, in the interior's frame: the visitor's camera, or the program's own view
   * while the program holds its visitor. The page moves it every frame and its projection follows the
   * window. It has no parent. The interior draws with it and never moves it.
   */
  camera: THREE.PerspectiveCamera;
  /**
   * The visitor's own head in the interior's frame, wherever the picture is drawn from. Its rotation is
   * the visitor's look, which the mouse turns also while the program holds them. The page moves it every
   * frame. It has no parent.
   */
  eye: THREE.Object3D;
  /** Where the visitor stands, in the interior's frame. The page moves it every frame. */
  feet: THREE.Vector3;
  /**
   * A person who is nobody, drawn as people are inside: `create` has the renderer build what they are
   * drawn with, so that the first to come inside costs no long frame. Left out where nobody can come.
   */
  spare?: THREE.Object3D;
  /** One short line for the panel about how far `create` has come. */
  report(text: string): void;
}

/** A drawn thing of the inside that is solid to people (the sandbox's OBJ.SOLID), as the page mirrors it. */
export interface Solid {
  /**
   * The page's own copy of it: a Mesh or an InstancedMesh under `scene`, in the interior's frame. Its geometry
   * (positions, index, draw range) and, for an InstancedMesh, its instances' matrices say what it is; its
   * `matrixWorld` relative to `scene`, after `update`, says where it stands. Never written to.
   */
  readonly object: THREE.Mesh | THREE.InstancedMesh;
  /** The speed it carries whoever stands on it with, in metres a second in the interior's frame, or null. */
  readonly belt: readonly [number, number, number] | null;
}

/**
 * A block's interior: the page's own mirror of the scene the block's program makes behind the wall, and
 * what draws it. Its frame is the block's box: metres, +Y up, the origin in the middle of the box's
 * floor, the axes the world's.
 */
export interface Interior {
  /** Everything that is drawn inside: three objects the page made itself from what the program sent. */
  scene: THREE.Scene;
  /** Where the page hangs the people inside, in the interior's frame. */
  people: THREE.Object3D;
  /** The part of `people` for the others the program knows. Whether these are shown is the program's to say, since it may draw them itself. */
  known: THREE.Object3D;
  /** Whether the visitor may fly inside, which is the program's to say. */
  readonly flies: boolean;
  /** Whether the walls and roof of the box stop the visitor from within as from without, which is the program's to say. */
  readonly walls: boolean;
  /** The doors of a box whose walls are solid, in the interior's frame, as the program named them. */
  readonly doors: readonly Door[];
  /** The solid drawn things of the inside, by the thing's id. An entry that is replaced is a new object. */
  readonly solids: ReadonlyMap<number, Solid>;
  /** Rises whenever an entry of `solids` comes, goes, or changes its geometry, its instances or its belt; not when one only moves. */
  readonly solidsVersion: number;
  /**
   * The speed the program asked to add to its visitor (`world.push`) since this was last called, summed, in the
   * interior's frame, or null. Asking takes it. Only while the visitor is inside.
   */
  pushed(): [number, number, number] | null;
  /**
   * The door the program asked its visitor to leave by since this was last called: its number in `doors`, or -1 for
   * the one they came in by. Null if it asked nothing, or the visitor is outside. Asking takes it.
   */
  leaving(): number | null;
  /** Once a frame while the visitor is inside, before `render`. Both in seconds. */
  update(time: number, delta: number): void;
  /** Draws one picture to the canvas with the host's camera. */
  render(): void | Promise<void>;
  /** A picture to lay over the finished one, as `InteriorScene.overlay` (../sandbox/scene) takes it: the panels on the screen. */
  overlay?(map: THREE.Texture | null): void;
  /** The canvas changed: its size in CSS pixels and how many device pixels one of them is. */
  resize(width: number, height: number, pixelRatio: number): void;
  /** The visitor stepped in: take what must change on the renderer, start sound. */
  enter(): void;
  /** The visitor stepped out: put the renderer back exactly, stop sound. */
  leave(): void;
  /**
   * What the program is told of its visitor's keys, of whether they stand on something and whether it holds
   * them, from the next `update` on. The values are copied. Until it is called, and again after every `enter` and `leave`, the program
   * is told of nothing.
   */
  give(given: Given): void;
  /**
   * Where the program asks to have its visitor and what the picture is drawn from, as it passed the gate,
   * or null: it asks for nothing, the visitor is outside, or its sandbox is no more. It is written over at
   * the program's next answer: read it, do not keep it.
   */
  asked(): Asked | null;
  /** Whether the program has left ticks unanswered for too long (`CONTROL_SILENCE_MS` of the page's frames). False again when it answers. */
  silent(): boolean;
  /** What the program shows on its panels (the wire's rule 13), as it passed the gate: ../extras/program/ProgramPanels draws it. */
  readonly panels: PanelBook;
  /** Where the panel `id` stands in the interior's frame, moved and hidden by the program as any object; undefined if it is not there. */
  panelAt(id: number): THREE.Object3D | undefined;
  /** The pointer did `type` on the node `h` of the panel `id`. The gate passes it on only as the wire's rule 13 says. */
  pointer(id: number, h: number, type: PanelEventType): void;
  /** What the next tick says of panels: the screen's size and what the pointer is over. Null: nothing. */
  ui(tick: PanelTick | null): void;
  /** Ends the block's program and frees everything. */
  dispose(): void;
}

/**
 * A block's program as `ClientInteriors.hold` takes it: something that can be started and makes the block's
 * interior, by whoever runs programs (./ClientPrograms), and never code the page runs.
 */
export interface InteriorSource {
  /**
   * Starts the program behind the wall, with `host` to draw with, and answers with its interior once the
   * program has done its modelling, the page has mirrored it, and the renderer has built everything the
   * mirror is drawn with, so the first picture after `enter` does not stall. That may take seconds. It
   * answers with null if the program has no inside, which is no mistake: the block is then held no longer,
   * and nothing is said of it. It fails when the program does.
   */
  create(host: InteriorHost): Promise<Interior | null>;
  /** Gives up a `create` that has not answered yet, and ends what it started. */
  stop(): void;
}

/** Where an interior stands: `create` runs, it waits to be stepped into, it is what is drawn, or it failed. */
export type InteriorState = 'starting' | 'ready' | 'entered' | 'failed';

/** How the interior of one block stands, for `ClientInteriors.list`. */
export interface InteriorInfo {
  /** The peer that hosts the block, and the identity it belongs to, in hex. */
  host: string;
  owner: string;
  state: InteriorState;
  /** The program's last line of progress, or why it failed. */
  report: string;
}

/**
 * How far past a wall a program has to take the visitor it holds for them to be outside, in metres: one that
 * has them walk along its wall must not lose them there by a hair. It is less than `EXIT_MARGIN`
 * (../sandbox/wire), so that a program can walk its visitor out.
 */
const STEP = 0.3;

/** How high the inside of a low block reaches all the same, in metres: whoever jumps in it does not leave it. */
const LOWEST = PLAYER.height + JUMP_HEIGHT;

/**
 * How far from a closed block's wall, or above its roof, the page still says why it is closed, in metres: a
 * little farther than where the wall stops the visitor, so that the line does not come and go as they press
 * and let go.
 */
const SAID_M = PLAYER.radius + 1.2;

/**
 * How long an interior is kept after the visit to its block ended, in seconds. A visit ends when the
 * visitor walks some metres away or the node is lost for a moment, and a program takes seconds to get
 * ready again, so its interior outlives a walk around the corner.
 */
const LINGER_SECONDS = 30;

/**
 * The most device pixels to one CSS pixel while an interior is drawn. The world draws at up to 2 (see
 * ./ClientGraphics), which its few flat things afford. An interior draws a whole scene several times over (a
 * reflection, its shadows, its bloom), and the street was made, and looked at, with at most 1.5. The
 * page lowers the renderer's ratio as the visitor steps in and puts it back as they step out.
 */
const INSIDE_PIXEL_RATIO = 1.5;

/** What an interior may change on the renderer between `enter` and `leave`, as it was before `enter`. */
interface RendererState {
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  outputColorSpace: string;
  shadows: boolean;
  shadowType: THREE.ShadowMapType;
  target: THREE.RenderTarget | null;
  clearColor: THREE.Color;
  clearAlpha: number;
}

function readState(renderer: THREE.WebGPURenderer): RendererState {
  return {
    toneMapping: renderer.toneMapping,
    toneMappingExposure: renderer.toneMappingExposure,
    outputColorSpace: renderer.outputColorSpace,
    shadows: renderer.shadowMap.enabled,
    shadowType: renderer.shadowMap.type,
    target: renderer.getRenderTarget(),
    clearColor: renderer.getClearColor(new THREE.Color()),
    clearAlpha: renderer.getClearAlpha(),
  };
}

/** Puts the renderer back as `state` has it, and names what had to be put back. */
function writeState(renderer: THREE.WebGPURenderer, state: RendererState): string[] {
  const now = readState(renderer);
  const changed: string[] = [];
  if (now.toneMapping !== state.toneMapping) changed.push('toneMapping');
  if (now.toneMappingExposure !== state.toneMappingExposure) changed.push('toneMappingExposure');
  if (now.outputColorSpace !== state.outputColorSpace) changed.push('outputColorSpace');
  if (now.shadows !== state.shadows) changed.push('shadowMap.enabled');
  if (now.shadowType !== state.shadowType) changed.push('shadowMap.type');
  if (now.target !== state.target) changed.push('the render target');
  if (!now.clearColor.equals(state.clearColor) || now.clearAlpha !== state.clearAlpha) changed.push('the clear colour');
  if (changed.length === 0) return changed;
  renderer.toneMapping = state.toneMapping;
  renderer.toneMappingExposure = state.toneMappingExposure;
  renderer.outputColorSpace = state.outputColorSpace;
  renderer.shadowMap.enabled = state.shadows;
  renderer.shadowMap.type = state.shadowType;
  renderer.setRenderTarget(state.target);
  renderer.setClearColor(state.clearColor, state.clearAlpha);
  return changed;
}

/**
 * The most interiors that are kept although their blocks are not visited any more. The ones that
 * were left longest ago go first. A program behind the wall holds a frame, a worker and whatever
 * memory it took, and a walk along a street would otherwise leave one behind at every door for
 * `LINGER_SECONDS`.
 */
const MAX_LINGERING = 2;

/** The interior of a program and how the page stands with it. It is this system's alone to make and to change. */
export interface HeldInterior {
  program: Program;
  /** Whose block it was made for. It goes with the block when that changes hands. */
  owner: string;
  /** How many interiors had been begun in this page before it: the one begun first is looked at first. */
  begun: number;
  /** What makes the interior, and what gives it up while it is still being made. */
  source: InteriorSource;
  state: InteriorState;
  report: string;
  /** Set once `create` has answered. */
  interior: Interior | undefined;
  /** What `InteriorHost` has under these names. */
  camera: THREE.PerspectiveCamera;
  eye: THREE.Object3D;
  feet: THREE.Vector3;
  spare: Avatar;
  /** Under the spare person: what is written over people is built for as they are. */
  sparePanel: PanelMesh | undefined;
  /** Seconds since the block was last visited. */
  unvisited: number;
  /** The program's panels, drawn while the visitor is inside (../extras/program/ProgramPanels). */
  panels?: ProgramPanels;
  /** False once the page has given the interior up while `create` still runs: it is disposed of when it arrives. */
  wanted: boolean;
  /** The renderer as it was before `enter`, while entered. */
  before: RendererState | undefined;
  /** A picture the interior is still drawing: no other is begun until it is done. */
  drawing: boolean;
}

/** How many times in one visit a program may fall silent while it holds its visitor. The last of them is a refusal. */
const MAX_SILENCES = 3;

/**
 * How the page stands with the visitor's body in the visit to a box of ground. It lasts until they have
 * left that ground, whatever becomes of the program meanwhile, so that a program that is started again
 * does not get back a visitor it was refused.
 */
interface Visit {
  /** The box, as it was when the visitor was last drawn inside it. */
  box: Pick<BlockInfo, 'min' | 'size'>;
  /** How many times a program fell silent while it held them. */
  silences: number;
}

/** The box of a block's inside. */
const raised = (box: Box): Box => (box.size.y < LOWEST ? { min: box.min, size: { ...box.size, y: LOWEST } } : box);

/** How the panel names the block of this owner, whose identity is in hex. */
const whose = (owner: string) => `${owner.slice(0, 8)}'s`;

/** What `ClientInteriors` emits. */
export interface InteriorsEvents {
  /**
   * The panel's line about interiors, whenever there is something new to say and not in every tick:
   * the interior the visitor is in or the one being got ready, before any other.
   */
  said: [text: string];
  /**
   * Why the closed block whose wall the visitor is at, or in whose box they stand, lets nobody in, in the
   * page's own words, and empty once there is no such block: whenever that changes.
   */
  closed: [why: string];
  /**
   * The interior of the block `host` hosts is held no longer, for whatever cause: it was asked to be
   * dropped, its block went or changed hands, it was not visited for too long, or its program has no
   * inside. Its program has been ended. It comes once for each `hold`.
   */
  dropped: [host: string];
  /** A program began to hold the visitor (true), or they have themselves back (false), for whatever cause. */
  steered: [on: boolean];
}

const { clamp } = THREE.MathUtils;

/**
 * The interiors as a system: it keeps the interior of every block it was handed a program for
 * (`hold`), for as long as the block is visited and a while longer, and in every tick's
 * `postLateUpdate`, when everything else of the tick is done, draws the one the visitor is inside in
 * place of the world. In every tick's `update`, after `controls` has moved the rig, it stands the rig
 * where the program asks, if that holds the visitor: before anything reads the rig for the pose.
 */
export class ClientInteriors extends System<InteriorsEvents> {
  /** How many interiors have been begun. */
  #begun = 0;

  /**
   * What the panel says of a visited block whose program the renderer cannot draw, when no interior is
   * held. It is empty until there is such a block.
   */
  #undrawn = '';

  /** The visit to the ground the visitor is on, once they were drawn inside an interior there. */
  #visit: Visit | null = null;

  /** What `closed` last said. */
  #closed = '';

  /** The claim of whichever program holds the visitor: while it writes a view, all they press is the program's. */
  #control!: ControlBinding;

  /** The door of the entered interior the visitor came in by, or -1 if they walked in or there is none. */
  #cameBy = -1;

  /** Scratch of `#stand`: where the visitor stood before. */
  readonly #was = new THREE.Vector3();

  /** Scratch of `#place`: what takes the world's frame to an interior's, and the scale `decompose` hands back, which nothing reads. */
  readonly #toInterior = new THREE.Matrix4();
  readonly #scale = new THREE.Vector3();

  /** Bind the program camera and keep the interiors at the window size. */
  start(): void {
    const steering = () => this.steering;
    this.#control = this.world.controls.bind({ priority: ControlPriorities.PROGRAM, onKeyDown: steering, onZoom: steering });
    // The renderer has its new size when this is heard (see `GraphicsEvents` in ./ClientGraphics).
    this.world.graphics.on('resize', (width, height) => this.#resized(width, height));
  }

  /** Whether the program of the entered interior holds the visitor in this tick. */
  get steering(): boolean {
    return this.#control.camera.write;
  }

  /** The host of the block whose inside is the picture, if one is. */
  get drawn(): string | undefined {
    return this.#entered()?.program.host;
  }

  /** Whether the visitor may fly where they are: everywhere but inside a block that has it otherwise. */
  get flies(): boolean {
    return this.#entered()?.interior?.flies ?? true;
  }

  /** Whether the visitor is inside a block whose walls are solid, which only the doors and the tablet let them out of. */
  get walled(): boolean {
    return this.#entered()?.interior?.walls === true;
  }

  /** Whether the walls and roof of this block stop whoever is in it as well as whoever is not: its inside is ready and has them so. */
  enclosed(block: BlockInfo): boolean {
    const one = this.world.entities.programs.get(block.host)?.heldInterior;
    return (one?.state === 'ready' || one?.state === 'entered') && one.interior?.walls === true;
  }

  /**
   * Puts the visitor out of the block whose inside they are in, on the street in front of the door they came in by,
   * of the nearest door, or of the nearest wall if it has none, whether or not its program holds them. It is the
   * page's own way out, which no program has a say in. False if they are in no inside.
   */
  leave(): boolean {
    const one = this.#entered();
    if (!one || !this.#visit) return false;
    this.#putOut(one, this.#visit.box, -1);
    // At once, and not at the next drawing: a program that holds them would stand them back first.
    this.#stepOut(one);
    return true;
  }

  /** What is known of each interior. For a test or the console. */
  list(): InteriorInfo[] {
    return this.#all().map(({ program: { host }, owner, state, report }) => ({ host, owner, state, report }));
  }

  /** The interior of this host's block once it is ready. For a test or the console. */
  of(host: string): Interior | undefined {
    return this.world.entities.programs.get(host)?.heldInterior?.interior;
  }

  /** The box whose sides the camera stays on one side of, and at which the picture changes if the block has an inside that is ready: its own, or a higher one for the inside of a low block. */
  box(block: BlockInfo): Box {
    const state = this.state(block.host);
    return state === 'ready' || state === 'entered' ? raised(block) : block;
  }

  /** Where the interior of this host's block stands, if one is held. */
  state(host: string): InteriorState | undefined {
    return this.world.entities.programs.get(host)?.heldInterior?.state;
  }

  /**
   * Begins to hold the interior of `program`, one of `world.entities.programs`, which `source` makes: it is
   * `starting` until `create` has answered. `owner` is whose block it is now. An interior that the program has
   * already is dropped first. Whoever calls this has decided that the program is to run now, and for a
   * renderer that can draw an interior.
   */
  hold(program: Program, owner: string, source: InteriorSource): void {
    if (program.heldInterior) this.#drop(program.heldInterior);
    this.#begin(program, owner, source);
  }

  /** Gives up the interior of the block `host` hosts, if one is held, and ends its program. Emits `dropped`. */
  drop(host: string): void {
    const held = this.world.entities.programs.get(host)?.heldInterior;
    if (held) this.#drop(held);
  }

  /**
   * The block of this owner has a program with an inside, and the renderer cannot draw it: the WebGL 2
   * it falls back to draws the world, and no interior yet. The panel says so while no
   * interior is held, and the world stays.
   */
  undrawn(owner: string): void {
    const text = `${whose(owner)} is not drawn with WebGL 2`;
    if (this.#undrawn === text) return;
    this.#undrawn = text;
    this.#tell();
  }

  /**
   * Has the program of the entered interior hold the visitor, or gives them themselves back, by what it
   * asks and whether it answers. And says why the block at the visitor is closed, if one is.
   */
  update(delta: number): void {
    this.#tellClosed();
    const visit = this.#visit;
    const one = this.#entered();
    if (!one || !visit) return;
    const interior = one.interior!;
    const silent = interior.silent();
    if (silent && this.steering) visit.silences += 1;
    const asked = silent || visit.silences >= MAX_SILENCES ? null : interior.asked();
    this.#steer(asked !== null && this.#stand(asked, visit.box, delta, interior.walls ? 0 : EXIT_MARGIN));
    // Taken also while the program holds them, which a push does nothing to.
    const pushed = this.#pushed(one);
    if (pushed && !this.steering) this.world.entities.player.body.push(pushed);
    // One that walks its visitor out has let them go in this same tick, before anybody is told where they are.
    if (this.steering && !this.#isInside(visit.box)) this.#steer(false);
  }

  /**
   * Steps in and out with the rig, gives up what has not been visited for a while, and draws the
   * interior the visitor is inside, if there is one and it is ready. Whether it drew is what the page
   * is told: the body has the class `inside` exactly
   * then, and `graphics.covered` is set to it, so that the world is not drawn over the interior.
   * Everything else of the tick goes on inside as it does outside.
   */
  postLateUpdate(delta: number): void {
    const inside = this.#draw(this.world.time, delta);
    // Also when the interior failed in this very tick: the world is drawn then, with everybody in it.
    if (!inside) this.world.stage.gather(null);
    document.body.classList.toggle('inside', inside);
    document.body.classList.toggle('walled', inside && this.walled);
    this.world.graphics.covered = inside;
  }

  /** Whether the walls of this interior are solid. A broken one has none, so that nobody is ever kept by it. */
  #wallsOf(one: HeldInterior): boolean {
    try {
      return one.interior?.walls === true;
    } catch {
      return false;
    }
  }

  /** What the program of this entered interior pushed its visitor by, as `Interior.pushed` has it. */
  #pushed(one: HeldInterior): [number, number, number] | null {
    try {
      return one.interior?.pushed() ?? null;
    } catch (error) {
      this.#fail(one, error);
      return null;
    }
  }

  /** The door the program of this entered interior asks its visitor to leave by, as `Interior.leaving` has it. */
  #leaving(one: HeldInterior): number | null {
    try {
      return one.interior?.leaving() ?? null;
    } catch (error) {
      this.#fail(one, error);
      return null;
    }
  }

  /** Puts the visitor, who has walked into door `door` of this ready interior's block, at the place inside that it leads to. */
  #arrive(one: HeldInterior, block: BlockInfo, door: number): void {
    const { arrive, yaw } = one.interior!.doors[door];
    // Wholly inside, and so inside by the page's reckoning, whatever the gate let through.
    const [halfX, halfZ] = [block.size.x / 2 - PLAYER.radius, block.size.z / 2 - PLAYER.radius];
    const x = clamp(arrive[0], -Math.max(0, halfX), Math.max(0, halfX));
    const z = clamp(arrive[2], -Math.max(0, halfZ), Math.max(0, halfZ));
    this.#move(block, { x, z, yaw }, clamp(arrive[1], 0, Math.max(0, block.size.y - PLAYER_HEADROOM)));
    this.#cameBy = door;
  }

  /**
   * Puts the visitor out of the box `box` of this entered interior, on the ground in front of door `door`, or of the
   * one they came in by if it is -1, or of the nearest. In a box whose walls are not solid, or that has no door, they
   * stand in front of the nearest wall. They are outside from this tick on: whoever calls this steps them out.
   */
  #putOut(one: HeldInterior, box: Visit['box'], door: number): void {
    const { min, size } = box;
    const feet = this.#was.copy(this.world.graphics.rig.position).sub({ x: min.x + size.x / 2, y: 0, z: min.z + size.z / 2 });
    const doors = this.#wallsOf(one) ? one.interior!.doors : [];
    const which = door >= 0 && door < doors.length ? door : this.#cameBy >= 0 && this.#cameBy < doors.length ? this.#cameBy : nearestDoor(doors, feet, size);
    this.#move(box, which >= 0 ? outsideDoor(doors[which], size) : outsideNearest(feet, size), 0);
    this.#cameBy = -1;
  }

  /** Stands the visitor at `spot` of the box, `y` above its floor, not flying and standing still, with a blink of the screen over the cut. */
  #move({ min, size }: Visit['box'], spot: Spot, y: number): void {
    const { entities: { player }, graphics: { rig } } = this.world;
    rig.position.set(min.x + size.x / 2 + spot.x, y, min.z + size.z / 2 + spot.z);
    player.body.toggleFlying(false);
    player.body.reset(rig.position);
    this.world.physics.clearDoors(player.body);
    player.face(spot.yaw, 0);
    rig.rotation.y = spot.yaw;
    const blink = document.getElementById('blink');
    if (!blink) return;
    blink.classList.remove('on');
    // Read once, so that the animation starts again from its first frame.
    void blink.offsetWidth;
    blink.classList.add('on');
  }

  /** Every interior that is held, the one begun first before the others. */
  #all(): HeldInterior[] {
    return [...this.world.entities.programs.values()].flatMap(({ heldInterior }) => heldInterior ?? []).sort((a, b) => a.begun - b.begun);
  }

  #entered(): HeldInterior | undefined {
    return this.#all().find(({ state }) => state === 'entered');
  }

  /**
   * Stands the rig where a program asks and takes over its view, each number held to its range in `box`, the feet
   * to `margin` past its walls.
   * The visitor moves as fast as that takes them there. If one of the numbers is none nothing is touched,
   * and the answer is false: such a place must never reach the pose.
   */
  #stand({ player, view }: Asked, { min, size }: Visit['box'], delta: number, margin: number): boolean {
    const length = Math.hypot(...view.rotation);
    const numbers = [...player.position, player.yaw, ...view.position, length, view.fov];
    if (!numbers.every(Number.isFinite) || length < 1e-6) return false;
    const { rig } = this.world.graphics;
    const { velocity } = this.world.entities.player.body;
    const { camera } = this.#control;
    const [halfX, halfZ] = [size.x / 2, size.z / 2];
    this.#was.copy(rig.position);
    rig.position.set(
      min.x + halfX + clamp(player.position[0], -halfX - margin, halfX + margin),
      clamp(player.position[1], 0, Math.max(0, size.y - PLAYER_HEADROOM)),
      min.z + halfZ + clamp(player.position[2], -halfZ - margin, halfZ + margin),
    );
    rig.rotation.y = clamp(player.yaw, -Math.PI, Math.PI);
    if (delta > 0) velocity.subVectors(rig.position, this.#was).divideScalar(delta).clampLength(0, STREET.fast);
    camera.position.set(min.x + halfX + clamp(view.position[0], -halfX, halfX), clamp(view.position[1], 0, size.y), min.z + halfZ + clamp(view.position[2], -halfZ, halfZ));
    camera.quaternion.set(...view.rotation).normalize();
    camera.fov = clamp(view.fov, CTL_FOV[0], CTL_FOV[1]);
    return true;
  }

  /**
   * Has the rig be the program's, which has just placed it, or the visitor's own again, and says so if that is
   * new. Either way they begin by standing still, and nobody who is taken or given back flies.
   */
  #steer(on: boolean): void {
    if (this.steering === on) return;
    this.#control.camera.write = on;
    const { rig } = this.world.graphics;
    const { body } = this.world.entities.player;
    body.toggleFlying(false);
    body.reset(rig.position);
    // Their own way round at once, and not from the next tick on: others are told of this one.
    if (!on) rig.rotation.y = body.yaw;
    this.emit('steered', on);
  }

  /**
   * Emits `closed`, if what is to be said has changed: of the closed blocks near enough, the nearest is
   * spoken of. Nothing is said to a visitor inside an interior, whose block is the world.
   */
  #tellClosed(): void {
    const { position } = this.world.graphics.rig;
    const far = (block: BlockInfo): number => outside(position, PLAYER.height, block);
    const near = this.#entered() ? [] : [...this.world.entities.blocks.values()].filter((block) => far(block) <= SAID_M);
    near.sort((a, b) => far(a) - far(b));
    let why = '';
    for (const block of near) if ((why = this.world.programs.closed(block) ?? this.#uncooked(block))) break;
    if (why === this.#closed) return;
    this.#closed = why;
    this.emit('closed', why);
  }

  /** What is said of a block whose inside is ready and whose solid things are not all in the page's physics yet, which lets nobody in. */
  #uncooked(block: BlockInfo): string {
    return this.state(block.host) === 'ready' && !this.world.physics.cooked(block.host) ? 'This block is loading: building its inside' : '';
  }

  /** Emits the panel's line: the interior the visitor is in or the one being got ready, before any other. */
  #tell(): void {
    const all = this.#all();
    const order: InteriorState[] = ['entered', 'starting', 'failed', 'ready'];
    const first = order.flatMap((state) => all.filter((one) => one.state === state))[0];
    if (!first) return this.emit('said', this.#undrawn || 'none');
    const name = whose(first.owner);
    if (first.state === 'entered') this.emit('said', `inside ${name}`);
    else if (first.state === 'starting') this.emit('said', `${name} getting ready${first.report ? `: ${first.report}` : ''}`);
    else if (first.state === 'failed') this.emit('said', `${name} failed: ${first.report}`);
    else this.emit('said', `${name} ready`);
  }

  #fail(one: HeldInterior, error: unknown): void {
    // The whole error goes to the console; the panel has room for a line.
    console.error(`the interior of ${whose(one.owner)} block failed`, error);
    if (one.state === 'entered') {
      // Whoever was behind solid walls is not left among them as the world comes back.
      if (this.#visit && this.#wallsOf(one)) this.#putOut(one, this.#visit.box, -1);
      this.#stepOut(one);
    }
    one.state = 'failed';
    one.report = String(error).split('\n')[0].slice(0, 120);
    this.#tell();
  }

  /** Begins to hold the interior of `program`, which has none: see `hold`. */
  #begin(program: Program, owner: string, source: InteriorSource): void {
    const { renderer } = this.world.graphics;
    const one: HeldInterior = {
      program,
      owner,
      begun: this.#begun++,
      source,
      state: 'starting',
      report: '',
      interior: undefined,
      camera: new THREE.PerspectiveCamera(),
      eye: new THREE.Object3D(),
      feet: new THREE.Vector3(),
      spare: spareAvatar('inside'),
      sparePanel: this.world.panels?.spare(),
      unvisited: 0,
      wanted: true,
      before: undefined,
      drawing: false,
    };
    program.heldInterior = one;
    if (one.sparePanel) one.spare.object.add(one.sparePanel.object);
    this.#project(one);
    const host: InteriorHost = {
      renderer,
      camera: one.camera,
      eye: one.eye,
      feet: one.feet,
      spare: one.spare.object,
      report: (text) => {
        if (one.state !== 'starting' || !one.wanted) return;
        one.report = text;
        this.#tell();
      },
    };
    // A source that throws in place of answering has failed like one whose answer fails.
    new Promise<Interior | null>((made) => made(source.create(host)))
      .then(
        (interior) => {
          if (!one.wanted) return interior?.dispose();
          // No inside: the block is its outside alone, and there is nothing to hold or to say.
          if (!interior) return this.#drop(one);
          one.interior = interior;
          interior.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
          one.state = 'ready';
          one.report = '';
          this.#tell();
        },
      )
      .catch((error: unknown) => {
        if (one.wanted) this.#fail(one, error);
      });
    this.#tell();
  }

  /** Gives an interior up, for good, and ends its program: one that is still being made is given up by its source. Emits `dropped`. */
  #drop(one: HeldInterior): void {
    const { program } = one;
    if (program.heldInterior !== one) return;
    program.heldInterior = undefined;
    if (one.state === 'entered') this.#stepOut(one);
    const starting = one.state === 'starting';
    one.wanted = false;
    try {
      if (starting) one.source.stop();
      one.interior?.dispose();
    } catch (error) {
      console.error(`the interior of ${whose(one.owner)} block failed as it was disposed of`, error);
    }
    one.interior = undefined;
    one.spare.dispose();
    one.sparePanel?.dispose();
    this.#tell();
    this.emit('dropped', program.host);
  }

  #stepIn(one: HeldInterior): void {
    const { renderer } = this.world.graphics;
    one.before = readState(renderer);
    one.state = 'entered';
    try {
      if (this.world.graphics.pixelRatio > INSIDE_PIXEL_RATIO) {
        renderer.setPixelRatio(INSIDE_PIXEL_RATIO);
        one.interior!.resize(window.innerWidth, window.innerHeight, INSIDE_PIXEL_RATIO);
      }
      one.interior!.enter();
      this.#tell();
    } catch (error) {
      this.#fail(one, error);
    }
  }

  /** Has the interior give the renderer back, and makes sure of it: the world must come back exactly as it was. */
  #stepOut(one: HeldInterior): void {
    const { renderer, pixelRatio } = this.world.graphics;
    one.state = 'ready';
    this.#steer(false);
    one.panels?.destroy();
    one.panels = undefined;
    try {
      one.interior?.leave();
    } catch (error) {
      console.error(`the interior of ${whose(one.owner)} block failed as the visitor left`, error);
    }
    const left = one.before ? writeState(renderer, one.before) : [];
    one.before = undefined;
    // The ratio was the page's own to lower, so putting it back is nothing to warn of.
    if (pixelRatio > INSIDE_PIXEL_RATIO) {
      renderer.setPixelRatio(pixelRatio);
      try {
        one.interior?.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      } catch (error) {
        console.error(`the interior of ${whose(one.owner)} block failed as the canvas changed`, error);
      }
    }
    if (left.length) console.warn(`the interior of ${whose(one.owner)} block did not put back ${left.join(', ')} when the visitor left; the page did`);
    this.#tell();
  }

  /** The interior's camera sees as the one the world is drawn with, for the same window. */
  #project({ camera }: HeldInterior): void {
    const from = this.world.graphics.view;
    if (camera.fov === from.fov && camera.aspect === from.aspect && camera.near === from.near && camera.far === from.far) return;
    camera.fov = from.fov;
    camera.aspect = from.aspect;
    camera.near = from.near;
    camera.far = from.far;
    suit(camera, this.world.graphics.renderer);
  }

  /**
   * Puts the visitor's head and feet where they are in the interior's frame: the block's box, whose
   * origin is the middle of the block's floor and whose axes are the world's. The interior's camera goes
   * where the one is that the world is drawn with, which is the program's while it holds the visitor.
   */
  #place(one: HeldInterior, block: BlockInfo): void {
    this.#toInterior.makeTranslation(-(block.min.x + block.size.x / 2), 0, -(block.min.z + block.size.z / 2));
    const { camera, eye, feet } = one;
    const { entities: { player }, graphics } = this.world;
    camera.matrix.multiplyMatrices(this.#toInterior, graphics.view.matrixWorld).decompose(camera.position, camera.quaternion, this.#scale);
    feet.copy(graphics.rig.position).applyMatrix4(this.#toInterior);
    eye.position.setFromMatrixPosition(graphics.camera.matrixWorld).applyMatrix4(this.#toInterior);
    // Not the head's own rotation in the world: while a program holds the visitor, that has the program's yaw.
    eye.rotation.set(player.body.pitch, player.body.yaw, 0, 'YXZ');
    eye.updateMatrixWorld();
    this.#project(one);
    camera.updateMatrixWorld();
  }

  /**
   * Whether the visitor is in a block with this box, or so little past its sides that the program that holds them has
   * not let them out. This is a sum and no PhysX trigger: it goes by the point the camera turns about where the picture
   * has it, which lies between two steps of the body and rises and falls with the eye, so that the side of a wall the
   * camera is kept on and what is drawn are always the same; a trigger is set off by the body where its last step left
   * it, at most a step before, and only in a step.
   */
  #isInside(box: Box): boolean {
    return outside(this.world.entities.player.pivot, 0, raised(box)) < (this.steering ? STEP : 0);
  }

  /**
   * The window changed its size, and the renderer has the new one: every interior is given it. `width`
   * and `height` are the canvas's, in CSS pixels. It is said as well when the person has chosen another
   * pixel ratio, which is capped here if they are inside.
   */
  #resized(width: number, height: number): void {
    const { renderer, pixelRatio } = this.world.graphics;
    if (this.#entered()) renderer.setPixelRatio(Math.min(pixelRatio, INSIDE_PIXEL_RATIO));
    for (const one of this.#all()) {
      this.#project(one);
      try {
        one.interior?.resize(width, height, renderer.getPixelRatio());
      } catch (error) {
        this.#fail(one, error);
      }
    }
  }

  /**
   * Called once a tick, after the rig has moved and the world's matrices are up to date. Draws the
   * interior the visitor is inside, if there is one and it is ready, and says whether it did: if not,
   * the world is still to be drawn this tick. `time` and `delta` are the tick's, in seconds.
   */
  #draw(time: number, delta: number): boolean {
    let entered: HeldInterior | undefined;
    let enteredBlock: BlockInfo | undefined;
    for (const one of this.#all()) {
      const block = this.world.entities.blocks.get(one.program.host);
      // A block that went, or went to another owner, takes its interior with it.
      if (!block || block.owner !== one.owner) {
        this.#drop(one);
        continue;
      }
      // Where the visitor stands is told to every interior, not only to the one they are in: the nearest is got ready first.
      if (one.state !== 'entered') one.feet.copy(this.world.graphics.rig.position).sub({ x: block.min.x + block.size.x / 2, y: 0, z: block.min.z + block.size.z / 2 });
      // Nobody goes in before every solid thing of the inside is in the page's physics.
      const cooked = one.state !== 'ready' || this.world.physics.cooked(block.host);
      // Through solid walls one goes by a door, whose trigger their feet are in, and out when the program asks.
      if (one.state === 'ready' && cooked && !this.steering && this.#wallsOf(one) && this.world.programs.closed(block) === null) {
        const door = this.world.physics.door(block.host);
        if (door >= 0 && door < one.interior!.doors.length) this.#arrive(one, block, door);
      } else if (one.state === 'entered') {
        const door = this.#leaving(one);
        if (door !== null) this.#putOut(one, block, door);
      }
      const inside = this.#isInside(block);
      if (one.state === 'ready' && inside && cooked) this.#stepIn(one);
      else if (one.state === 'entered' && !inside) this.#stepOut(one);
      // Whoever stands in an interior keeps it, visited or not.
      one.unvisited = block.visit === 'visiting' || one.state === 'entered' ? 0 : one.unvisited + delta;
      if (one.unvisited > LINGER_SECONDS) this.#drop(one);
      else if (one.state === 'entered') [entered, enteredBlock] = [one, block];
    }
    // Of those that only linger, no more than a few are kept: the ones left longest ago go.
    const lingering = this.#all().filter((one) => one.unvisited > 0).sort((a, b) => a.unvisited - b.unvisited);
    for (const one of lingering.slice(MAX_LINGERING)) this.#drop(one);
    if (this.#visit && !this.#isInside(this.#visit.box)) this.#visit = null;
    if (!entered || !enteredBlock) return false;
    // The box and not the block, which may have another one by the time the visitor has left this ground.
    const { min, size } = enteredBlock;
    const visit = (this.#visit ??= { box: { min, size }, silences: 0 });
    visit.box = { min, size };

    // The picture before is still being drawn: it stays on the canvas, and the world is not drawn over it.
    if (entered.drawing) return true;
    const one = entered;
    const interior = one.interior!;
    this.#place(one, enteredBlock);
    try {
      const { controls, entities: { player }, graphics } = this.world;
      // A body that a program moves stands on the floor or on nothing.
      const grounded = this.steering ? graphics.rig.position.y === 0 : player.body.grounded;
      interior.give({ held: visit.silences >= MAX_SILENCES ? 2 : this.steering ? 1 : 0, grounded, ...controls.given });
      // A stand-in interior of a test may have no panels.
      if (interior.panels) {
        one.panels ??= new ProgramPanels(this.world, interior, { x: min.x + size.x / 2, z: min.z + size.z / 2 });
        one.panels.update();
      }
      interior.update(time, delta);
      this.world.stage.gather({ block: enteredBlock, people: interior.people, known: interior.known });
      // The program's panels on the screen go over the picture, as its last step (../systems/ClientPanels).
      interior.overlay?.(this.world.panels?.drawScreen(this.world.graphics.renderer) ?? null);
      const drawn = interior.render();
      if (drawn) {
        one.drawing = true;
        drawn.then(
          () => (one.drawing = false),
          (error: unknown) => {
            one.drawing = false;
            this.#fail(one, error);
          },
        );
      }
    } catch (error) {
      this.#fail(one, error);
      return false;
    }
    return true;
  }
}

declare module '../World' {
  interface Systems {
    interiors: ClientInteriors;
  }
}
