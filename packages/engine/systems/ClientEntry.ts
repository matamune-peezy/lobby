// A short pull toward the middle of the picture while the visitor presses
// against a loading block. Copy the frame only while the effect is visible.
import { NodeMaterial, QuadMesh } from 'three/webgpu';
import { atan, cos, length, mix, screenUV, sin, smoothstep, uniform, vec3, vec4, viewportTexture } from 'three/tsl';
import { System } from './System';

export class ClientEntry extends System {
  readonly #amount = uniform(0);
  readonly #clock = uniform(0);
  readonly #reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  #quad?: QuadMesh;

  #make(): QuadMesh {
    const material = new NodeMaterial();
    material.depthTest = material.depthWrite = false;
    const p = screenUV.sub(0.5);
    const r = length(p);
    const angle = atan(p.y, p.x);
    const edge = smoothstep(0.09, 0.72, r).mul(this.#amount);
    // Keep the centre steady. A moving band of violet light travels out
    // across the edges, with the scene stretched slightly behind it.
    const wave = cos(r.mul(19).sub(this.#clock.mul(4))).mul(0.5).add(0.5);
    const pull = edge.mul(wave.mul(0.04).add(0.14));
    const scene = viewportTexture(screenUV.sub(p.mul(pull)));
    const rays = sin(angle.mul(84).add(sin(angle.mul(37)).mul(5))).mul(0.5).add(0.5).pow(12);
    const glow = mix(vec3(0.22, 0.15, 0.65), vec3(0.38, 0.78, 1), rays);
    const light = glow.mul(wave.pow(3).mul(0.31).add(rays.mul(0.35)).add(0.09));
    material.fragmentNode = vec4(mix(scene.rgb, scene.rgb.mul(0.44).add(light), edge), 1);
    return new QuadMesh(material);
  }

  // After graphics has drawn the street, or the program has drawn its inside.
  commit(): void {
    const { graphics, interiors, delta } = this.world;
    const waiting = interiors.waitingAtWall && !this.#reduced.matches;
    if (!waiting && !this.#amount.value) return;
    this.#amount.value = Math.min(1, Math.max(0, this.#amount.value + delta * (waiting ? 3 : -4)));
    if (!this.#amount.value) return;
    this.#clock.value = this.world.time;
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
