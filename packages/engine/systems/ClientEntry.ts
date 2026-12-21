// Dissolve the street on an inward step into the aura. Reveal the inside
// when ready, or the street again if entry fails.
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import { Fn, floor, max, min, screenSize, screenUV, sin, smoothstep, time, uniform, vec3, vec4 } from 'three/tsl';
import { cellLight, cellSeed } from '../extras/world/fog';
import { HORIZON } from '../extras/world/sky';
import { System } from './System';

export class ClientEntry extends System {
  readonly #amount = uniform(0);
  readonly #filled = uniform(0);
  #host?: string;
  readonly #reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  #quad?: QuadMesh;
  #cut = false;

  /** Zero for a clear view, one when the cells cover the whole picture. */
  get progress(): number {
    return this.#amount.value;
  }

  get reducedMotion(): boolean {
    return this.#reduced.matches;
  }

  start(): void {
    this.world.interiors.on('cut', () => { this.#cut = true; });
  }

  /** The sweep tracks completed work. Leave the last cell
   * for actual entry, including the GPU flush and physics preparation. */
  #completed(host: string): number {
    const { interiors, content, entities } = this.world;
    const state = interiors.state(host);
    if (state === 'ready') return 0.94;
    const warm = interiors.warmProgress(host);
    if (warm !== undefined) return 0.5 + 0.42 * warm;
    if (state === 'starting') return 0.4;
    const files = content.list().find(one => one.host === host);
    if (!files) return entities.blocks.get(host)?.visit === 'visiting' ? 0.06 : 0;
    const { bytes, bytesTotal } = files.progress;
    return 0.12 + 0.23 * (files.complete ? 1 : bytes / (bytesTotal || 1));
  }

  /** How much of the grid has lit up, independent of how far the street has dissolved. */
  get filled(): number {
    return this.#filled.value;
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
      // Advance across the same grid in whole cells. The existing pulse
      // picks out the lighter squares, with a brighter seam at the leading edge.
      const columns = screenSize.x.div(size);
      const x = cell.x.add(columns.mul(0.5)).clamp(0.5, columns.sub(0.5));
      const behind = this.#filled.mul(columns).sub(x);
      const reached = smoothstep(-0.5, 0.5, behind);
      const front = reached.mul(smoothstep(0, 1.8, behind).oneMinus());
      const visible = smoothstep(0.55, 1, this.#amount);
      const bright = smoothstep(0.2, 1, pulse).mul(0.92).add(0.08);
      const glow = vec3(0.035, 0.3, 0.42).mul(bright).mul(reached.add(front.mul(0.65)));
      const seam = strength.add(front.mul(visible).mul(pulse.mul(0.28).add(0.08)));
      return vec4(sky.add(light.mul(seam)).add(glow.mul(visible)), cover);
    })();
    return new QuadMesh(material);
  }

  // A ready block can jump straight to its arrival. Cover that first frame
  // without making movement or the program wait for an animation.
  commit(): void {
    const { graphics, interiors, delta } = this.world;
    const cut = this.#cut;
    this.#cut = false;
    if (this.reducedMotion) {
      this.#host = undefined;
      this.#filled.value = 0;
      this.#amount.value = 0;
      return;
    }
    const host = interiors.entering;
    const waiting = host !== undefined;
    if (waiting) {
      if (this.#host !== host) this.#filled.value = 0;
      this.#host = host;
      const target = this.#completed(host);
      this.#filled.value = Math.max(this.filled, Math.min(target, this.filled + delta * 1.8));
    } else if (this.#host && interiors.drawn === this.#host) {
      this.#filled.value = 1;
    }
    if (!cut && !waiting && !this.#amount.value) return;
    this.#amount.value = cut ? 1 : Math.min(1, Math.max(0, this.#amount.value + delta * (waiting ? 2 : -2.5)));
    if (!this.#amount.value) {
      this.#host = undefined;
      this.#filled.value = 0;
      return;
    }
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
