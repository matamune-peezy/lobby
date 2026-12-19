// The one-metre band around a nearby block. One rounded strip for the
// approach and one thin blue rim for the detailed exterior. Per block only
// the footprint and colour change. Neither drawing asks for any content.
import * as T from 'three/webgpu';
import { attribute, positionGeometry, vec3, vec4 } from 'three/tsl';
import { CLOSE_DETAIL_M, KEEP_DETAIL_M } from '../entities/Exterior';
import { DOORSTEP_M } from '../extras/block/Doorstep';
import { LOAD_COLORS, strip, type LoadPhase } from '../extras/block/LoadBands';
import { System } from './System';

const colors = {
  request: new T.Color(LOAD_COLORS.request),
  build: new T.Color(LOAD_COLORS.build),
  gpu: new T.Color(LOAD_COLORS.gpu),
  ready: new T.Color(LOAD_COLORS.ready),
};

function template() {
  const position: number[] = [], corners: number[] = [], indices: number[] = [];
  const band = (steps: number, detail: number, stops: number[][]) => {
    strip(indices, position.length / 3, steps, stops, (u, v, x, y, z, light) => {
      position.push(x, y, z);
      corners.push(u, v, light, detail);
    });
  };
  const d = DOORSTEP_M;
  band(8, 0, [
    [.025, 1.6, 0], [.025, .03, .38], [d - .12, .03, .15],
    [d - .04, .03, .88], [d, .03, .88], [d, .42, 0],
  ]);
  band(4, 1, [[.045, .04, .9], [.045, .13, .9], [.045, .45, 0]]);
  const geometry = new T.InstancedBufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(position, 3));
  geometry.setAttribute('corner', new T.Float32BufferAttribute(corners, 4));
  geometry.setIndex(indices);
  return geometry;
}

function material() {
  const surface = new T.NodeMaterial();
  surface.transparent = surface.forceSinglePass = true;
  surface.side = T.DoubleSide;
  surface.blending = T.AdditiveBlending;
  surface.fog = surface.depthWrite = false;
  const corner = attribute('corner', 'vec4');
  const bounds = attribute('footprint', 'vec4');
  const tint = attribute('aura', 'vec4');
  const base = bounds.xy.add(bounds.zw.mul(corner.xy));
  surface.positionNode = positionGeometry.add(vec3(base.x, 0, base.y));
  const { r, g, b } = new T.Color(LOAD_COLORS.detail);
  const blue = vec3(r, g, b).mul(tint.w);
  const rgb = tint.rgb.mul(corner.w.oneMinus()).add(blue.mul(corner.w));
  surface.fragmentNode = vec4(rgb.mul(corner.z), 1);
  return surface;
}

// A busy street normally fits in one batch. Keep the buffers across changes
// to the set of visible blocks, and upload only when the contents change.
const CAPACITY = 64;
class Batch {
  readonly mesh = new T.Mesh(template(), material());
  readonly bounds = new T.InstancedBufferAttribute(new Float32Array(4 * CAPACITY), 4);
  readonly tint = new T.InstancedBufferAttribute(new Float32Array(4 * CAPACITY), 4);
  #dirty = false;
  count = 0;

  constructor() {
    this.mesh.name = 'Block auras';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.geometry.setAttribute('footprint', this.bounds);
    this.mesh.geometry.setAttribute('aura', this.tint);
    this.mesh.geometry.instanceCount = 0;
  }

  add(x: number, z: number, width: number, depth: number, color: T.Color, full: boolean): void {
    const i = this.count++;
    const { bounds, tint } = this;
    if (bounds.getX(i) === x && bounds.getY(i) === z && bounds.getZ(i) === width && bounds.getW(i) === depth &&
        tint.getX(i) === Math.fround(color.r) && tint.getY(i) === Math.fround(color.g) &&
        tint.getZ(i) === Math.fround(color.b) && tint.getW(i) === Number(full)) return;
    bounds.setXYZW(i, x, z, width, depth);
    tint.setXYZW(i, color.r, color.g, color.b, Number(full));
    this.#dirty = true;
  }

  finish(): void {
    if (this.#dirty) this.bounds.needsUpdate = this.tint.needsUpdate = true;
    this.#dirty = false;
    this.mesh.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    this.count = 0;
  }
}

export class ClientAuras extends System {
  readonly #batches: Batch[] = [];
  readonly #frustum = new T.Frustum();
  readonly #matrix = new T.Matrix4();
  readonly #box = new T.Box3();
  #warming?: string;

  init(): void {
    const batch = this.#add();
    this.world.stage.keep(batch.mesh.clone());
  }

  #add(): Batch {
    const batch = new Batch();
    this.world.stage.add(batch.mesh);
    this.#batches.push(batch);
    return batch;
  }

  start(): void {
    this.world.interiors.on('pipelines', host => { this.#warming = host; });
    this.world.interiors.on('dropped', () => { this.#warming = undefined; });
  }

  phase(host: string): LoadPhase {
    const state = this.world.interiors.state(host);
    if (state === 'starting') return this.#warming === host ? 'gpu' : 'build';
    return state === 'ready' || state === 'entered' ? 'ready' : 'request';
  }

  postLateUpdate(): void {
    const { graphics, entities, outsides, interiors } = this.world;
    const { view } = graphics;
    const eye = view.position;
    let index = 0;
    let batch = this.#batches[index];
    if (graphics.blockOutlines && !interiors.drawn) {
      this.#frustum.setFromProjectionMatrix(this.#matrix.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse),
        view.coordinateSystem, view.reversedDepth);
      for (const block of entities.blocks.values()) {
        const { min, size, host } = block;
        const full = outsides.level(host) === 2;
        const range = Math.min(graphics.viewDistance, full ? KEEP_DETAIL_M : CLOSE_DETAIL_M);
        this.#box.min.set(min.x, 0, min.z);
        this.#box.max.set(min.x + size.x, size.y, min.z + size.z);
        if (this.#box.distanceToPoint(eye) > range) continue;
        this.#box.max.y = 1.6;
        if (!this.#frustum.intersectsBox(this.#box.expandByScalar(DOORSTEP_M))) continue;
        if (batch.count === CAPACITY) batch = this.#batches[++index] ?? this.#add();
        batch.add(min.x, min.z, size.x, size.z, colors[this.phase(host)], full);
      }
    }
    for (const one of this.#batches) one.finish();
  }
}

declare module '../World' {
  interface Systems { auras: ClientAuras }
}
