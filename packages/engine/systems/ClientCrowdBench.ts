// A made-up crowd to measure drawing people by: a page opened with `?crowd=N` has N people walk and fly around
// where it starts, as if a node had introduced them, and shows how long its frames take. Without `?crowd=` it
// does nothing at all.
//
//   ?crowd=200             how many people
//   &crowdspread=150       the radius they are spread over, in metres (default 150)
//   &crowddraw=each        draws each ghost by its own meshes, as before ./ClientCrowd, to compare
//   &crowdfar=1            has them come as a node tells of the people out to the view distance, twice a second
//                          (../entities/PlayerFar), and not as peers
//
// The people are made up in the page: nothing of them goes over the network, and they never leave.

import * as THREE from 'three/webgpu';
import { System } from './System';
import type { WorldOptions } from '../World';

const params = new URLSearchParams(location.search);
/** How many made-up people, or 0. */
export const BENCH_PEOPLE = Math.max(0, Math.min(5000, Math.floor(Number(params.get('crowd')) || 0)));
const SPREAD = Math.max(5, Number(params.get('crowdspread')) || 150);
/** Whether they come as people out to the view distance, and not as peers. */
const FAR = params.has('crowdfar');
/** How often a node tells of those, in milliseconds (`Crowd::EVERY_MS` in shared/proto). */
const FAR_INTERVAL = 500;
/** How often each of them sends a pose, in milliseconds, as a peer does. */
const INTERVAL = 100;
/** How often the numbers on the screen are new, in seconds. */
const REFRESH = 0.5;

interface Walker {
  peer: string;
  center: THREE.Vector2;
  radius: number;
  speed: number;
  angle: number;
  height: number;
  climb: number;
  sent: number;
}

const pose = new Float32Array(29);
const turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

/** A random hex string of `length` characters, from `random`. */
const hex = (random: () => number, length: number) =>
  Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join('');

export class ClientCrowdBench extends System {
  readonly #walkers: Walker[] = [];
  #panel: HTMLElement | null = null;
  #frames = 0;
  #since = 0;
  #busy = 0;
  #gpu = 0;
  #gpuFrames = 0;

  init(_options: WorldOptions): void {
    if (!BENCH_PEOPLE) return;
    this.#panel = document.createElement('pre');
    Object.assign(this.#panel.style, {
      position: 'fixed', left: '8px', top: '8px', zIndex: '1000', margin: '0', padding: '8px 10px',
      font: '12px/1.4 ui-monospace, monospace', color: '#cfe', background: 'rgba(0, 4, 16, 0.72)',
      borderRadius: '6px', pointerEvents: 'none', whiteSpace: 'pre',
    });
    this.#panel.textContent = `crowd of ${BENCH_PEOPLE}: starting`;
    document.body.append(this.#panel);
  }

  start(): void {
    if (!BENCH_PEOPLE) return;
    const { world } = this;
    // For whoever measures from the browser's console or a script.
    Object.assign(globalThis, { crowdBenchWorld: world });
    // How long the page's own work in a frame takes, drawing included: everything but waiting for the screen.
    const tick = world.tick.bind(world);
    (world as { tick: (time: number) => void }).tick = (time: number) => {
      const begun = performance.now();
      tick(time);
      this.#busy += performance.now() - begun;
    };
    let state = 9001;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const { x, z } = world.graphics.rig.position;
    for (let i = 0; i < BENCH_PEOPLE; i++) {
      // Evenly over the disc, so most are far off, as in a city.
      const r = Math.sqrt(random()) * SPREAD, a = random() * Math.PI * 2;
      const walker: Walker = {
        peer: `b${i.toString(16).padStart(7, '0')}${hex(random, 24)}`,
        center: new THREE.Vector2(x + Math.cos(a) * r, z + Math.sin(a) * r),
        radius: 2 + random() * 10,
        speed: (0.6 + random() * 3.5) * (random() < 0.5 ? -1 : 1),
        angle: random() * Math.PI * 2,
        height: random() < 0.25 ? 1 + random() * 12 : 0,
        climb: random() * Math.PI * 2,
        sent: -Infinity,
      };
      this.#walkers.push(walker);
      if (!FAR) world.entities.peerJoined(walker.peer, hex(random, 64));
    }
  }

  #told = -Infinity;

  update(delta: number): void {
    if (!BENCH_PEOPLE) return;
    const now = performance.now();
    if (FAR) {
      for (const walker of this.#walkers) walker.angle += (walker.speed / walker.radius) * delta;
      if (now - this.#told < FAR_INTERVAL) return;
      this.#told = now;
      const people = this.#walkers.map(({ center, radius, angle, speed, height, climb }, id) => {
        const y = height ? height + Math.sin(now / 1500 + climb) * 0.8 : 0;
        return {
          id,
          position: [center.x + Math.cos(angle) * radius, y, center.y + Math.sin(angle) * radius] as const,
          velocity: [-Math.sin(angle) * speed, 0, Math.cos(angle) * speed] as const,
          hue: [(id * 47) % 256, (id * 101 + 60) % 256] as const,
        };
      });
      this.world.entities.crowd(true, people);
      return;
    }
    for (const walker of this.#walkers) {
      walker.angle += (walker.speed / walker.radius) * delta;
      if (now - walker.sent < INTERVAL) continue;
      walker.sent = now;
      const { center, radius, angle, speed } = walker;
      const y = walker.height ? walker.height + Math.sin(now / 1500 + walker.climb) * 0.8 : 0;
      pose[0] = center.x + Math.cos(angle) * radius;
      pose[1] = y;
      pose[2] = center.y + Math.sin(angle) * radius;
      // Along the circle, the way it goes round.
      const vx = -Math.sin(angle) * speed, vz = Math.cos(angle) * speed;
      pose[3] = vx;
      pose[4] = 0;
      pose[5] = vz;
      pose[6] = pose[0];
      pose[7] = y + 1.6;
      pose[8] = pose[2];
      turn.setFromAxisAngle(UP, Math.atan2(-vx, -vz));
      turn.toArray(pose, 9);
      pose[13] = 0;
      pose[21] = 0;
      this.world.entities.peerPose(walker.peer, pose.slice(), now, INTERVAL);
    }
  }

  postTick(): void {
    if (!this.#panel) return;
    this.#frames += 1;
    this.#since += this.world.delta;
    if (this.#since < REFRESH) return;
    const { graphics, crowd } = this.world;
    const renderer = graphics.renderer;
    void renderer.resolveTimestampsAsync?.('render').then((ms) => {
      if (typeof ms === 'number' && ms > 0) {
        this.#gpu += ms;
        this.#gpuFrames += 1;
      }
    }).catch(() => {});
    const lines = [
      `crowd of ${BENCH_PEOPLE} over ${SPREAD} m${FAR ? ' told of by a node' : ''}, drawn ${crowd.crowd ? 'together' : 'each by its own meshes'}`,
      `fps        ${(this.#frames / this.#since).toFixed(0)}`,
      `cpu/frame  ${(this.#busy / this.#frames).toFixed(2)} ms`,
      `gpu/frame  ${this.#gpuFrames ? (this.#gpu / this.#gpuFrames).toFixed(2) + ' ms' : 'not measured'}`,
      `draws      ${renderer.info.render.drawCalls}`,
      `triangles  ${renderer.info.render.triangles}`,
    ];
    if (crowd.crowd) lines.push(`levels     ${crowd.crowd.drawn.join(' / ')} (near to far)`);
    this.#panel.textContent = lines.join('\n');
    this.#frames = 0;
    this.#since = 0;
    this.#busy = 0;
    this.#gpu = 0;
    this.#gpuFrames = 0;
  }

  destroy(): void {
    this.#panel?.remove();
  }
}

declare module '../World' {
  interface Systems {
    crowdBench: ClientCrowdBench;
  }
}
