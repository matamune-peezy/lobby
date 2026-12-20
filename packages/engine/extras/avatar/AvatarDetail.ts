import type * as THREE from 'three';
import type { Design } from './AvatarDesign';
import type { Avatar } from './Avatar';

// Share meshes by recipe. Keep a small working set when the camera turns,
// independent of the number of drawings worn elsewhere in the world.
interface Recipe {
  template: number;
  coat: number;
  build: () => THREE.BufferGeometry;
}

export class AvatarDetail {
  // Bench recipes stay local. The normal peer decoder only accepts the compact drawing.
  readonly recipes = new WeakMap<Design, Recipe>();
  readonly #cache = new Map<number, THREE.BufferGeometry>();
  readonly #active = new Set<Avatar>();
  readonly #near: Avatar[] = [];
  get count() { return this.#active.size; }

  consider(avatar: Avatar, eye: THREE.Vector3, showcase: boolean): void {
    if (showcase || avatar.object.position.distanceToSquared(eye) <= 25) this.#near.push(avatar);
  }

  draw(eye: THREE.Vector3, own: Avatar | undefined, showcase: boolean): void {
    const rank = (a: Avatar) => a.object.position.distanceToSquared(eye) * (this.#active.has(a) ? 0.8 : 1);
    this.#near.sort((a, b) => rank(a) - rank(b));
    this.#near.length = Math.min(this.#near.length, showcase ? 32 : 8);
    if (own?.design && own.object.visible) this.#near.unshift(own);
    for (const a of this.#active) if (!this.#near.includes(a)) a.useGeometry();
    this.#active.clear();
    let built = false;
    for (const avatar of this.#near) {
      const design = avatar.design!;
      const recipe = this.recipes.get(design);
      if (!recipe) continue;
      const { template: key, build, coat } = recipe;
      let geometry = this.#cache.get(key);
      if (geometry) this.#cache.delete(key);
      else {
        if (built) continue;
        geometry = build();
        built = true;
      }
      this.#cache.set(key, geometry);
      avatar.useGeometry(geometry, coat);
      this.#active.add(avatar);
    }
    this.#near.length = 0;
    if (this.#cache.size > 40) {
      const oldest = this.#cache.keys().next().value!;
      this.#cache.get(oldest)?.dispose();
      this.#cache.delete(oldest);
    }
  }

  dispose(): void {
    for (const a of this.#active) a.useGeometry();
    this.#active.clear();
    for (const geometry of this.#cache.values()) geometry?.dispose();
    this.#cache.clear();
    this.#near.length = 0;
  }
}
