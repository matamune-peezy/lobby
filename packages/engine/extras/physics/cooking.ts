// Drawn geometry made into what PhysX collides with: a triangle mesh, cooked once for each geometry however many
// solid things draw it, and held for as long as one of them is in a scene (`MeshCache`). Where a drawn thing stands
// is its matrix, which may stretch, shear or mirror as a drawing may; PhysX takes a pose that only moves and turns,
// and a stretch along turned axes, so the matrix is taken apart into those (`decomposeAffine`).
//
// Cooking costs time on the thread that does it: a few milliseconds for ten thousand triangles. Whoever cooks spreads
// it over frames (../../systems/ClientPhysics) and asks first what a geometry would cost (`trianglesOf`).

import * as THREE from 'three';
import type PhysXModule from 'physx-js-webidl';
import type { PhysXRealm } from './loadPhysX';

/**
 * An affine map p' = L p + t taken apart as L = R S, R a rotation (`rotation`) and S symmetric, S = V diag(σ) Vᵀ, with
 * V a rotation (`axes`) and σ the stretch along V's axes (`scale`). For a map that mirrors, R would be a reflection;
 * the reflection is moved into S instead, as a σ along V's first axis that is below 0.
 */
export interface AffineParts {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
  scale: THREE.Vector3;
  axes: THREE.Quaternion;
}

/**
 * The polar decomposition of `matrix`, any affine map that does not flatten. S² = LᵀL, so V and σ² are the
 * eigenvectors and the eigenvalues of LᵀL (Jacobi's method, exact enough in doubles for the matrices a drawing
 * holds), and R = L V diag(1/σ) Vᵀ.
 */
export function decomposeAffine(matrix: THREE.Matrix4, target: AffineParts = { position: new THREE.Vector3(), rotation: new THREE.Quaternion(), scale: new THREE.Vector3(), axes: new THREE.Quaternion() }): AffineParts {
  const e = matrix.elements;
  // L by rows, from three's elements, which are by columns.
  const l = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
  target.position.set(e[12], e[13], e[14]);
  const c = new Array<number>(9);
  for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) c[3 * i + j] = l[i] * l[j] + l[3 + i] * l[3 + j] + l[6 + i] * l[6 + j];
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  jacobi(c, v);
  // V has to be a rotation, and its columns may come out of either handedness.
  if (det(v) < 0) for (let i = 0; i < 3; i += 1) v[3 * i + 2] = -v[3 * i + 2];
  const sigma = [Math.sqrt(Math.max(c[0], 0)), Math.sqrt(Math.max(c[4], 0)), Math.sqrt(Math.max(c[8], 0))];
  if (det(l) < 0) sigma[0] = -sigma[0];
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      let sum = 0;
      for (let k = 0; k < 3; k += 1) {
        const lv = l[3 * i] * v[k] + l[3 * i + 1] * v[3 + k] + l[3 * i + 2] * v[6 + k];
        sum += (lv / sigma[k]) * v[3 * j + k];
      }
      r[3 * i + j] = sum;
    }
  }
  target.scale.fromArray(sigma);
  target.rotation.setFromRotationMatrix(rows.set(r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, 0, 0, 0, 1)).normalize();
  target.axes.setFromRotationMatrix(rows.set(v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, 0, 0, 0, 1)).normalize();
  return target;
}

const rows = new THREE.Matrix4();
const PAIRS = [
  [0, 1],
  [0, 2],
  [1, 2],
] as const;

const det = (m: number[]): number => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

/** Jacobi's method on a symmetric 3 × 3 matrix `a`, by rows: leaves its eigenvalues on its diagonal, and gathers the turns in `v`, whose columns become the eigenvectors. */
function jacobi(a: number[], v: number[]): void {
  for (let sweep = 0; sweep < 32; sweep += 1) {
    const off = a[1] * a[1] + a[2] * a[2] + a[5] * a[5];
    const diagonal = a[0] * a[0] + a[4] * a[4] + a[8] * a[8];
    if (off <= diagonal * 1e-30) return;
    for (const [p, q] of PAIRS) {
      const apq = a[3 * p + q];
      if (apq === 0) continue;
      const theta = (a[3 * q + q] - a[3 * p + p]) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cos = 1 / Math.sqrt(t * t + 1);
      const sin = t * cos;
      // A becomes Jᵀ A J and V becomes V J, J the turn by (cos, sin) in the plane of p and q.
      for (let k = 0; k < 3; k += 1) {
        const [akp, akq] = [a[3 * k + p], a[3 * k + q]];
        a[3 * k + p] = cos * akp - sin * akq;
        a[3 * k + q] = sin * akp + cos * akq;
      }
      for (let k = 0; k < 3; k += 1) {
        const [apk, aqk] = [a[3 * p + k], a[3 * q + k]];
        a[3 * p + k] = cos * apk - sin * aqk;
        a[3 * q + k] = sin * apk + cos * aqk;
      }
      // None by the way it is made, which rounding would leave at a few units in the last place.
      a[3 * p + q] = a[3 * q + p] = 0;
      for (let k = 0; k < 3; k += 1) {
        const [vkp, vkq] = [v[3 * k + p], v[3 * k + q]];
        v[3 * k + p] = cos * vkp - sin * vkq;
        v[3 * k + q] = sin * vkp + cos * vkq;
      }
    }
  }
}

/** The part of `geometry` that is drawn, as whole triangles: the first index (or vertex, without an index) and how many. */
function drawn(geometry: THREE.BufferGeometry): { start: number; count: number } {
  const all = geometry.index ? geometry.index.count : (geometry.getAttribute('position')?.count ?? 0);
  const start = Math.max(0, Math.min(all, geometry.drawRange.start));
  const count = Math.max(0, Math.min(all - start, geometry.drawRange.count));
  return { start, count: count - (count % 3) };
}

/** How many triangles of `geometry` are drawn, which is what cooking it costs. */
export function trianglesOf(geometry: THREE.BufferGeometry): number {
  return geometry.getAttribute('position') ? drawn(geometry).count / 3 : 0;
}

/** A cooked mesh as the cache holds it. */
interface Cooked {
  key: string;
  mesh: PhysXModule.PxTriangleMesh | null;
  holders: number;
}

/** One hold on a cooked mesh: `mesh` is null for a geometry that has no triangle PhysX would keep. Release it once. */
export interface MeshHold {
  readonly mesh: PhysXModule.PxTriangleMesh | null;
  release(): void;
}

/**
 * The triangle meshes cooked in one realm, by the geometry they were cooked from and the part of it that is drawn:
 * a geometry is cooked once however many solid things draw it, and its mesh is released when the last of them
 * lets go. A shape that uses the mesh keeps a reference of its own in PhysX, so a mesh may be released as soon as
 * its shapes are made. A geometry whose positions or index change is another mesh from then on.
 */
export class MeshCache {
  readonly #realm: PhysXRealm;
  readonly #params: PhysXModule.PxCookingParams;
  readonly #cooked = new WeakMap<THREE.BufferGeometry, Map<string, Cooked>>();

  constructor(realm: PhysXRealm) {
    this.#realm = realm;
    this.#params = new realm.P.PxCookingParams(realm.scale);
    this.#params.suppressTriangleMeshRemapTable = true;
  }

  /** Whether `take` would cook `geometry`, and not find it cooked. */
  has(geometry: THREE.BufferGeometry): boolean {
    return this.#cooked.get(geometry)?.has(keyOf(geometry)) === true;
  }

  /** A hold on the mesh of `geometry`, cooked now if it has not been. */
  take(geometry: THREE.BufferGeometry): MeshHold {
    const key = keyOf(geometry);
    let byKey = this.#cooked.get(geometry);
    if (!byKey) this.#cooked.set(geometry, (byKey = new Map()));
    let cooked = byKey.get(key);
    if (!cooked) byKey.set(key, (cooked = { key, mesh: this.#cook(geometry), holders: 0 }));
    cooked.holders += 1;
    const one = cooked;
    let held = true;
    return {
      mesh: one.mesh,
      release: () => {
        if (!held) return;
        held = false;
        one.holders -= 1;
        if (one.holders > 0) return;
        one.mesh?.release();
        byKey.delete(one.key);
      },
    };
  }

  /** The triangles PhysX makes of the part of `geometry` that is drawn, or null if it keeps none of them. */
  #cook(geometry: THREE.BufferGeometry): PhysXModule.PxTriangleMesh | null {
    const position = geometry.getAttribute('position');
    if (!position) return null;
    const { start, count } = drawn(geometry);
    if (count < 3) return null;
    // Only the vertices of the part that is drawn go in, renumbered from 0.
    const index = geometry.index;
    const used = new Map<number, number>();
    const indices = new Uint32Array(count);
    for (let k = 0; k < count; k += 1) {
      const vertex = index ? index.getX(start + k) : start + k;
      let at = used.get(vertex);
      if (at === undefined) used.set(vertex, (at = used.size));
      indices[k] = at;
    }
    const points = new Float32Array(used.size * 3);
    for (const [vertex, at] of used) {
      points[3 * at] = position.getX(vertex);
      points[3 * at + 1] = position.getY(vertex);
      points[3 * at + 2] = position.getZ(vertex);
    }
    if (!points.every(Number.isFinite)) return null;
    return cookTriangles(this.#realm, this.#params, points, indices);
  }
}

/** What the cache knows a geometry by besides itself: the part that is drawn, and the versions of its positions and its index. */
function keyOf(geometry: THREE.BufferGeometry): string {
  const { start, count } = drawn(geometry);
  const position = geometry.getAttribute('position') as (THREE.BufferAttribute & { data?: { version: number } }) | undefined;
  return `${start}:${count}:${position?.data?.version ?? position?.version ?? 0}:${geometry.index?.version ?? 0}`;
}

/** A PhysX triangle mesh of these points and triangles, or null if PhysX keeps none of them. */
export function cookTriangles({ P }: PhysXRealm, params: PhysXModule.PxCookingParams, points: Float32Array, indices: Uint32Array): PhysXModule.PxTriangleMesh | null {
  // The bindings give out their memory as bytes and its own way to take and give back a part of it.
  const memory = P as unknown as { HEAPU8: Uint8Array; _webidl_malloc(bytes: number): number; _webidl_free(at: number): void };
  const pointsAt = memory._webidl_malloc(points.byteLength);
  const indicesAt = memory._webidl_malloc(indices.byteLength);
  const desc = new P.PxTriangleMeshDesc();
  try {
    memory.HEAPU8.set(new Uint8Array(points.buffer, points.byteOffset, points.byteLength), pointsAt);
    memory.HEAPU8.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), indicesAt);
    desc.points.count = points.length / 3;
    desc.points.stride = 12;
    desc.points.data = pointsAt;
    desc.triangles.count = indices.length / 3;
    desc.triangles.stride = 12;
    desc.triangles.data = indicesAt;
    const mesh = P.CreateTriangleMesh(params, desc);
    return mesh && P.getPointer(mesh) !== 0 ? mesh : null;
  } finally {
    P.destroy(desc);
    memory._webidl_free(indicesAt);
    memory._webidl_free(pointsAt);
  }
}
