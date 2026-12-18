// The wall of the yard, as a field of bricks: what a shot does to it, and how it is drawn.
//
// It is the same for everybody, though the shots land in another order on every screen, since each flies from
// where that screen shows the shooter. So a brick counts its hits, which needs no order, and is painted by the
// shot that was added last, which need not be the one that landed last.
import * as THREE from 'three';

export const WALL = { z: -13, width: 20, height: 5, brick: 0.2 };
const COLUMNS = WALL.width / WALL.brick, ROWS = WALL.height / WALL.brick;
const REACH = 0.3, LASTS = 5; // how far from its middle a shot hits, in metres, and how many hits a brick takes

const hits = new Uint16Array(COLUMNS * ROWS), painted = new Uint16Array(COLUMNS * ROWS), colours = new Uint8Array(COLUMNS * ROWS);
let bricks = null;

/** Shot number `n` lands at (x, y) and paints in `colour`, a number from 0 to 7. */
export function land(n, x, y, colour) {
  const column = (x + WALL.width / 2) / WALL.brick - 0.5, row = y / WALL.brick - 0.5, reach = REACH / WALL.brick;
  for (let i = Math.max(0, Math.ceil(column - reach)); i <= Math.min(COLUMNS - 1, column + reach); i++) {
    for (let j = Math.max(0, Math.ceil(row - reach)); j <= Math.min(ROWS - 1, row + reach); j++) {
      if (Math.hypot(i - column, j - row) > reach) continue;
      const at = j * COLUMNS + i;
      hits[at] += 1;
      if (n >= painted[at]) { painted[at] = n; colours[at] = colour + 1; }
      draw(at);
    }
  }
}

/** Every brick is back, and clean. */
export function mend() {
  for (const field of [hits, painted, colours]) field.fill(0);
  for (let at = 0; at < hits.length; at++) draw(at);
}

/** One number for how the wall looks: equal for equal walls. */
export function look() {
  let sum = 0;
  for (let at = 0; at < hits.length; at++) if (hits[at] > 0) sum = (sum * 31 + at * 7 + hits[at] * 13 + colours[at]) % 16777213;
  return sum;
}

const matrix = new THREE.Matrix4(), colour = new THREE.Color();
function draw(at) {
  if (!bricks) return; // the host half has no wall to look at
  const gone = hits[at] >= LASTS ? 0 : 1;
  matrix.makeScale(gone, gone, gone).setPosition(((at % COLUMNS) + 0.5) * WALL.brick - WALL.width / 2, (Math.floor(at / COLUMNS) + 0.5) * WALL.brick, WALL.z);
  bricks.setMatrixAt(at, matrix);
  bricks.setColorAt(at, colours[at] ? colour.setHSL((colours[at] - 1) / 8, 0.8, 0.5) : colour.setHex(0xb9b2a4));
  bricks.instanceMatrix.needsUpdate = bricks.instanceColor.needsUpdate = true;
}

export function build(scene) {
  const side = WALL.brick * 0.96;
  bricks = new THREE.InstancedMesh(new THREE.BoxGeometry(side, side, 0.3), new THREE.MeshStandardMaterial({ roughness: 0.9 }), COLUMNS * ROWS);
  for (let at = 0; at < hits.length; at++) draw(at);
  scene.add(bricks);
}
