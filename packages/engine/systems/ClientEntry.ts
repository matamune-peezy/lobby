// Dissolve the street while the visitor presses into a loading wall, then
// uncover the inside (or the street again if they turn back).
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import { Fn, floor, max, min, screenSize, screenUV, sin, smoothstep, time, uniform, vec3, vec4 } from 'three/tsl';
import { cellLight, cellSeed } from '../extras/world/fog';
import { HORIZON } from '../extras/world/sky';
import { System } from './System';

export class ClientEntry extends System {
  readonly #amount = uniform(0);
  readonly #reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  #quad?: QuadMesh;
  #cut = false;

  /** Zero for a clear view, one when the cells cover the whole picture. */
  get progress(): number {
    return this.#amount.value;
  }

  start(): void {
    this.world.interiors.on('cut', () => { this.#cut = true; });
  }

  #make(): QuadMesh {
    const material = new NodeMaterial();
    material.depthTest = material.depthWrite = false;
    material.transparent = true;
    material.fragmentNode = Fn(() => {
      // Keep square cells centred and in place across changes of pixel ratio.
      const size = max(12, min(screenSize.x, screenSize.y).div(20));
      const face = screenUV.sub(0.5).mul(screenSize).div(size).add(0.5);
      const cell = floor(face);
      const seed = cellSeed(vec3(cell, 1));
      // The edge goes first. Each cell lights up as it disappears, then
      // settles into the horizon colour with a faint pulse during long waits.
      const radius = cell.mul(size).div(screenSize).length();
      const start = smoothstep(0, 0.7, radius).oneMinus().mul(0.38).add(seed.mul(0.34));
      const cover = smoothstep(start, start.add(0.28), this.#amount);
      const pulse = sin(time.mul(1.8).add(seed.mul(25))).mul(0.5).add(0.5);
      const sky = vec3(...HORIZON).mul(pulse.mul(0.25).add(0.21));
      const light = cellLight(face, seed, cover);
      const strength = smoothstep(0.5, 1, cover).oneMinus().add(pulse.pow(4).mul(0.08));
      return vec4(sky.add(light.mul(strength)), cover);
    })();
    return new QuadMesh(material);
  }

  // A ready block can jump straight to its arrival. Cover that first frame
  // without making movement or the program wait for an animation.
  commit(): void {
    const { graphics, interiors, delta } = this.world;
    const cut = this.#cut;
    this.#cut = false;
    if (this.#reduced.matches) {
      this.#amount.value = 0;
      return;
    }
    const waiting = interiors.waitingAtWall;
    if (!cut && !waiting && !this.#amount.value) return;
    this.#amount.value = cut ? 1 : Math.min(1, Math.max(0, this.#amount.value + delta * (waiting ? 2 : -2.5)));
    if (!this.#amount.value) return;
    const { renderer } = graphics;
    const clear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      (this.#quad ??= this.#make()).render(renderer);
    } finally {
      renderer.autoClear = clear;
    }
  }
}

declare module '../World' {
  interface Systems { entry: ClientEntry }
}
