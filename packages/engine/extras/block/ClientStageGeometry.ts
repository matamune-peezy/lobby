// The outside stage's one index of solids. A handle identifies an instance for
// its lifetime. Visible instances get fresh, dense GPU slots as the view changes.
import * as T from 'three/webgpu';
import { LooseOctree, type SpatialHandle } from '../world/LooseOctree';
import { ShapeGeometry } from './ClientShapeGeometry';
import type { Shape } from './ExteriorShapes';

export interface StageHit {
  host: string;
  instance: number;
  distance: number;
  point: T.Vector3;
}

export interface StageHandle {
  /** Move the origin and replace the clipping box, both in world coordinates. */
  move(origin: T.Vector3, box: T.Box3): void;
  remove(): void;
}

export interface Coverage { start: number; end: number }

interface Entry {
  host: string;
  instance: number;
  clip: T.Box3;
  matrix: T.Matrix4;
  coverage: Coverage;
  source: { shape: Shape; batch: Batch };
}

interface Batch {
  geometry: T.BufferGeometry;
  bytes: number;
  references: number;
  visible: Entry[];
  mesh?: T.InstancedMesh;
}

interface Owner {
  add(object: T.Object3D): void;
  remove(object: T.Object3D): void;
}

const fields = ['blockLow', 'blockHigh', 'finish'];
const stride = (16 + fields.length * 4) * 4;

export class StageGeometry {
  readonly #owner: Owner;
  readonly #material: T.Material;
  readonly #templates = new ShapeGeometry();
  readonly #batches = new Map<T.BufferGeometry, Batch>();
  readonly #tree = new LooseOctree<Entry>();
  readonly #frustum = new T.Frustum();
  readonly #clip = new T.Matrix4();
  readonly #last = new T.Matrix4();
  readonly #drawn = new Set<string>();
  #dirty = true;
  /** Geometry and instance buffer bytes only. */
  readonly stats = { drawn: 0, allocated: 0, active: 0 };

  constructor(owner: Owner, material: T.Material) {
    this.#owner = owner;
    this.#material = material;
  }

  spare(): T.InstancedMesh {
    return this.#create(new T.BoxGeometry(), 1);
  }

  get size() { return this.#tree.size; }

  instance(host: string, instance: number, shape: Shape, origin: T.Vector3, box: T.Box3,
    full: boolean, coverage: Coverage): StageHandle {
    const { geometry, matrix } = this.#templates.place(shape, origin, full);
    let batch = this.#batches.get(geometry);
    if (!batch) {
      const bytes = Object.values(geometry.attributes).reduce((n,a) => n + a.array.byteLength, geometry.index?.array.byteLength ?? 0);
      batch = { geometry, bytes, visible: [], references: 0 };
      this.#batches.set(geometry, batch);
    }
    batch.references++;
    return this.#track({ host, instance, clip: box.clone(), matrix, coverage, source: { batch, shape } }, origin);
  }

  #track(entry: Entry, origin: T.Vector3): StageHandle {
    const { source, matrix, clip } = entry;
    const offset = new T.Vector3().setFromMatrixPosition(matrix).sub(origin);
    let spatial: SpatialHandle | undefined;
    let removed = false;
    const move = (next: T.Vector3, box: T.Box3) => {
      if (removed) return;
      matrix.setPosition(next.x + offset.x, next.y + offset.y, next.z + offset.z);
      clip.copy(box);
      const geometry = source.batch.geometry;
      const bounds = geometry.boundingBox!.clone().applyMatrix4(matrix).intersect(clip);
      if (bounds.isEmpty()) {
        spatial?.remove();
        spatial = undefined;
      } else if (spatial) spatial.move(bounds);
      else spatial = this.#tree.insert(entry, bounds);
      this.#dirty = true;
    };
    move(origin, clip);
    return {
      move,
      remove: () => {
        if (removed) return;
        removed = true;
        spatial?.remove();
        this.#dirty = true;
        source.batch.references--;
      },
    };
  }

  /** Exact triangle test after the broad phase. A clipped front face must not
   * hide a later valid intersection. Pick the dominant level during a fade. */
  raycast(ray: T.Ray, near = 0, far = Infinity): StageHit | undefined {
    const caster = new T.Raycaster(ray.origin, ray.direction.clone().normalize(), near, far);
    const hits: T.Intersection[] = [];
    let best: StageHit | undefined;
    let probe: T.Mesh | undefined;
    this.#tree.raycast(caster.ray, near, far, ({ host, instance, source, clip, coverage, matrix }, enter) => {
      if (enter > caster.far || coverage.start > .5 || coverage.end <= .5) return;
      const geometry = source.batch.geometry;
      probe ??= new T.Mesh(geometry, this.#material);
      probe.geometry = geometry;
      probe.matrixWorld.copy(matrix);
      hits.length = 0;
      probe.raycast(caster, hits);
      for (const { point, distance } of hits) {
        if (distance > caster.far || !clip.containsPoint(point)) continue;
        best = { host, instance, point, distance };
        caster.far = distance;
      }
    });
    return best;
  }

  /** One pass after the camera and exterior levels settle, before either scene is drawn. */
  update(camera: T.PerspectiveCamera, changed: boolean): void {
    this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!this.#dirty && !changed && this.#clip.equals(this.#last)) return;
    this.#last.copy(this.#clip);
    this.#dirty = false;
    this.#frustum.setFromProjectionMatrix(this.#clip, camera.coordinateSystem, camera.reversedDepth);
    this.#drawn.clear();
    for (const batch of this.#batches.values()) batch.visible.length = 0;
    this.#tree.visible(this.#frustum, entry => {
      const { coverage, source } = entry;
      if (coverage.start >= coverage.end) return;
      this.#drawn.add(entry.host);
      source.batch.visible.push(entry);
    });

    const stats = this.stats;
    stats.drawn = this.#drawn.size;
    stats.active = stats.allocated = 0;
    for (const [geometry, batch] of this.#batches) {
      if (!batch.references) {
        this.#discard(batch);
        this.#batches.delete(geometry);
        this.#templates.release(geometry);
        continue;
      }
      const count = batch.visible.length;
      if (count) {
        this.#write(batch);
        stats.active += batch.bytes + stride * count;
      } else if (batch.mesh) {
        batch.mesh.count = 0;
        batch.mesh.visible = false;
      }
      stats.allocated += batch.bytes + stride * (batch.mesh?.instanceMatrix.count ?? 0);
    }
  }

  #discard(batch: Batch): void {
    if (!batch.mesh) return;
    this.#owner.remove(batch.mesh);
    batch.mesh.dispose();
    batch.mesh = undefined;
  }

  #create(geometry: T.BufferGeometry, capacity: number): T.InstancedMesh {
    for (const key of fields) geometry.setAttribute(key, new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
    return new T.InstancedMesh(geometry, this.#material, capacity);
  }

  #write(batch: Batch): void {
    const { geometry, visible } = batch;
    const count = visible.length;
    if (!batch.mesh || batch.mesh.instanceMatrix.count < count || batch.mesh.instanceMatrix.count > 4 * batch.references) {
      if (batch.mesh) {
        this.#discard(batch);
        // Release the old instance attributes before replacing them.
        geometry.dispose();
      }
      const capacity = T.MathUtils.ceilPowerOfTwo(count);
      batch.mesh = this.#create(geometry, capacity);
      batch.mesh.frustumCulled = false;
      this.#owner.add(batch.mesh);
    }
    const mesh = batch.mesh;
    mesh.count = count;
    mesh.visible = true;
    const { blockLow, blockHigh, finish } = geometry.attributes;
    for (let i = 0; i < count; i++) {
      const { source, matrix, clip, coverage } = visible[i];
      const { colour, finish: paint } = source.shape;
      mesh.setMatrixAt(i, matrix);
      blockLow.setXYZW(i, clip.min.x, clip.min.y, clip.min.z, coverage.start);
      blockHigh.setXYZW(i, clip.max.x, clip.max.y, clip.max.z, coverage.end);
      finish.setXYZW(i, (colour >> 16) / 255, (colour >> 8 & 255) / 255, (colour & 255) / 255, paint);
    }
    for (const attribute of [mesh.instanceMatrix, blockLow, blockHigh, finish]) {
      if (!(attribute instanceof T.BufferAttribute)) continue;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }
}
