// Data only. No object from the author crosses this boundary.
import { checkShapes } from '../../wasm/mv_mesh_web.js';

export interface Shape {
  kind: number;
  finish: number;
  colour: number;
  values: number[];
}

/** Pass only a private, fixed buffer taken from the sandbox. */
export function readShapes(bytes: Uint8Array, size: number[]) {
  if (bytes.byteLength > 512 * 74 || !(bytes.buffer instanceof ArrayBuffer) ||
      size.length !== 3 || !size.every((n,i) => Number.isInteger(n) && n > 0 && n <= (i === 1 ? 64 : 232))) {
    throw Error('Invalid exterior input');
  }
  const triangles = checkShapes(bytes, size[0], size[1], size[2]);
  return { triangles, shapes: decodeShapes(bytes) };
}

/** The production gate has already run the same rule in its worker. */
export function decodeShapes(bytes: Uint8Array): Shape[] {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shapes: Shape[] = [];
  for (let i = 0; i < bytes.length;) {
    const kind = bytes[i], finish = bytes[i+1], points = bytes[i+5];
    const colour = bytes[i+2] << 16 | bytes[i+3] << 8 | bytes[i+4];
    const count = [6, 8, 8, 6, 2 + 2 * points][kind];
    i += 6;
    const values = [];
    for (let k = 0; k < count; k++, i += 2) values.push(data.getInt16(i, true) / 256);
    shapes.push({ kind, finish, colour, values });
  }
  return shapes;
}
