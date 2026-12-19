// Each strip follows a constant distance from the footprint,
// including the circular arcs around its corners. All strips share one draw.
import * as T from 'three/webgpu';
import type { Site } from '../../entities/Exterior';
import { CLOSE_DETAIL_M, KEEP_DETAIL_M } from '../../entities/Exterior';

export const LOAD_COLORS = {
  detail: '#39deff', request: '#ffb441', build: '#b487ff', gpu: '#ff579d', ready: '#4bf4aa',
};

export type LoadPhase = Exclude<keyof typeof LOAD_COLORS, 'detail'>;

export interface Band extends Site {
  phase: LoadPhase;
  focus: boolean;
  detail: boolean;
  full: boolean;
  marks?: Partial<Record<LoadPhase, { x: number; z: number }>>;
}

/** A cross-section is a row of [radius, height, brightness] stops. Emit the
 * offset from each corner separately so instances can share the same strip. */
export function strip(indices: number[], first: number, steps: number, stops: number[][],
  vertex: (u: number, v: number, x: number, y: number, z: number, light: number) => void): void {
  const width = stops.length;
  for (let corner = 0; corner < 4; corner++) {
    const u = corner === 0 || corner === 3 ? 1 : 0;
    const v = corner < 2 ? 1 : 0;
    for (let step = 0; step <= steps; step++) {
      const angle = (corner + step / steps) * Math.PI / 2;
      for (const [r, height, light] of stops) {
        vertex(u, v, r * Math.cos(angle), height, r * Math.sin(angle), light);
      }
    }
  }
  const end = first + 4 * (steps + 1) * width;
  for (let i = first; i < end; i += width) {
    const next = i + width === end ? first : i + width;
    for (let k = 0; k < width - 1; k++) {
      indices.push(i+k, next+k, i+k+1, i+k+1, next+k, next+k+1);
    }
  }
}

/** Only the diagnostic view builds world-space distance rings and event markers. */
export function loadBands(bands: Band[]): T.BufferGeometry {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  for (const { min, size, detail, full, marks } of bands) {
    const ring = (color: string, steps: number, stops: number[][], point?: { x: number; z: number }) => {
      const tint = new T.Color(color);
      strip(indices, positions.length / 3, steps, stops, (u, v, x, y, z, light) => {
        positions.push((point?.x ?? min.x + u * size.x) + x, y, (point?.z ?? min.z + v * size.z) + z);
        colors.push(tint.r * light, tint.g * light, tint.b * light);
      });
    };
    // Drawing every overlapping 50 m zone would hide the street. Only show the selected one.
    if (detail) {
      const r = CLOSE_DETAIL_M;
      ring(LOAD_COLORS.detail, 32, [
        [r - 3, .04, 0], [r - .16, .04, .28], [r - .1, .04, 1], [r, .04, 1], [r, .85, 0],
      ]);
      if (full) ring(LOAD_COLORS.detail, 32, [[KEEP_DETAIL_M - .14, .04, .45], [KEEP_DETAIL_M, .04, .45]]);
    }
    if (marks) {
      // Nested footprints remain distinct even when a visitor stood still.
      for (const [i, step] of (['request', 'build', 'gpu', 'ready'] as const).entries()) {
        const point = marks[step];
        if (!point) continue;
        const radius = .39 - .09 * i;
        ring(LOAD_COLORS[step], 10, [[radius - .055, .06, 1.5], [radius, .06, 1.5]], point);
      }
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  return geometry;
}
