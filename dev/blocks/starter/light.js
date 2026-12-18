// The light of an empty room, worked out once as it opens: what lamps in its walls give, and what walls, floor
// and ceiling throw back of it to each other, round after round. It is why corners are soft and no shadow is black.

/**
 * What every place of a room `[width, height, depth]` receives. Each of its six faces is cut into N x N squares.
 * `lamp(face, x, y, z)` is the light a place gives by itself, and `albedo(face)` the part of what falls on it that it
 * gives back, both as [r, g, b]. A place is told in metres from the room's low corner, a face as { axis, far }:
 * axis 0, 1 or 2 for x, y or z, far 1 for the face at its end.
 *
 * Returns { N, texels, at }: `texels` is RGBA floats, three faces wide (x, y, z) and two high (near, far), and
 * `at(axis, far)` the mean light a face gives back.
 */
export function bake(size, lamp, albedo, { N = 18, rounds = 5 } = {}) {
  const faces = [0, 1, 2, 3, 4, 5].map((n) => ({ axis: n >> 1, far: n & 1 }));
  const S = N * N, all = 6 * S;
  const own = new Float32Array(all * 3), back = faces.map(albedo), place = [0, 0, 0];
  const middle = (n, i, j) => {
    const { axis, far } = faces[n], u = (axis + 1) % 3, v = (axis + 2) % 3;
    place[axis] = far * size[axis]; place[u] = ((i + 0.5) / N) * size[u]; place[v] = ((j + 0.5) / N) * size[v];
    return place;
  };
  for (let n = 0; n < 6; n++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) own.set(lamp(faces[n], ...middle(n, i, j)), (n * S + j * N + i) * 3);

  // How much of what a square sees is each other square: exact for flat rectangles, so it holds in the corners too.
  const part = new Float32Array(all * all), edge = new Float32Array((N + 1) ** 2);
  for (let n = 0; n < 6; n++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const { axis, far } = faces[n], p = [...middle(n, i, j)], row = (n * S + j * N + i) * all;
    for (let m = 0; m < 6; m++) {
      const to = faces[m];
      if (to.axis === axis && to.far === far) continue;
      const u = (to.axis + 1) % 3, v = (to.axis + 2) % 3, gap = Math.abs(to.far * size[to.axis] - p[to.axis]);
      for (let b = 0; b <= N; b++) for (let a = 0; a <= N; a++) {
        const x = (a / N) * size[u] - p[u], y = (b / N) * size[v] - p[v];
        let g;
        if (to.axis === axis) {
          const q = Math.hypot(x, gap), r = Math.hypot(y, gap);
          g = (x / q) * Math.atan(y / q) + (y / r) * Math.atan(x / r);
        } else {
          const [up, along] = u === axis ? [x, y] : [y, x], c = Math.hypot(up, gap);
          g = (gap / c) * Math.atan(along / c);
        }
        edge[b * (N + 1) + a] = g / (2 * Math.PI);
      }
      for (let b = 0, k = row + m * S; b < N; b++) for (let a = 0; a < N; a++, k++) {
        const e = b * (N + 1) + a;
        part[k] = Math.abs(edge[e] + edge[e + N + 2] - edge[e + 1] - edge[e + N + 1]);
      }
    }
  }

  let given = own.slice(), got;
  for (let round = 0; round < rounds; round++) {
    got = new Float32Array(all * 3);
    for (let k = 0; k < all; k++) {
      let r = 0, g = 0, b = 0;
      for (let q = 0, w = k * all, c = 0; q < all; q++, w++, c += 3) { const f = part[w]; r += f * given[c]; g += f * given[c + 1]; b += f * given[c + 2]; }
      got[k * 3] = r; got[k * 3 + 1] = g; got[k * 3 + 2] = b;
    }
    given = got.map((value, k) => own[k] + value * back[(k / 3 / S) | 0][k % 3]);
  }

  const texels = new Float32Array(all * 4);
  for (let n = 0; n < 6; n++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const from = (n * S + j * N + i) * 3, to = ((faces[n].far * N + j) * 3 * N + faces[n].axis * N + i) * 4;
    for (let c = 0; c < 3; c++) texels[to + c] = got[from + c];
    texels[to + 3] = 1;
  }
  const at = (axis, far) => [0, 1, 2].map((c) => { let sum = 0; for (let k = 0, f = (axis * 2 + far) * S; k < S; k++) sum += given[(f + k) * 3 + c]; return sum / S; });
  return { N, texels, at };
}
