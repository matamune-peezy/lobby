// The letters of every panel, in one picture: each is drawn once, the first time anything says it, with the
// browser's own text and so in its own fonts. What is kept of a letter is how far each pixel is from its outline,
// so that one drawing of it is sharp at any size and any distance.
//
// A letter is a silhouette in one colour, so a colour emoji is one too. Letters are set one after the other by their
// widths: scripts whose letters join or change with their neighbours, such as Arabic, are not shaped.

import * as THREE from 'three/webgpu';

/** How large letters are drawn into the atlas, in pixels. Everything in a `Glyph` is at this size. */
export const GLYPH_SIZE = 48;
/**
 * How far from a letter's outline distances are kept, and the room left round it for that, unless an atlas is made
 * with more. An outline round letters, or their shadow's blur, reaches no farther.
 */
const REACH = 8;
const SIDE = 1024;
/** The largest letter with its room. What is larger is cut. */
const CELL = 256;
const FAR = 1e20;

export interface Glyph {
  /** How far the next letter is from this one. */
  advance: number;
  /** The drawn part, from the point on the line where the letter begins, y down. A space has none. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Where that is in the atlas. */
  uv: readonly [left: number, top: number, right: number, bottom: number];
}

export class GlyphAtlas {
  readonly texture: THREE.DataTexture;
  /** How far from a letter's outline its distances are kept, in pixels of the atlas. */
  readonly reach: number;
  /** A letter was left out since the last `clear`, because there was no room for it. */
  full = false;
  readonly #data = new Uint8Array(SIDE * SIDE);
  readonly #glyphs = new Map<string, Glyph | null>();
  readonly #lines = new Map<string, { ascent: number; descent: number }>();
  readonly #pen: CanvasRenderingContext2D;
  /** Letters stand in rows, and this is where the next one goes. */
  #x = 0;
  #y = 0;
  #row = 0;
  // Scratch of `#draw`, for the largest letter.
  readonly #outer = new Float64Array(CELL * CELL);
  readonly #inner = new Float64Array(CELL * CELL);
  readonly #f = new Float64Array(CELL);
  readonly #z = new Float64Array(CELL + 1);
  readonly #v = new Uint16Array(CELL);

  constructor(reach = REACH) {
    this.reach = reach;
    this.texture = new THREE.DataTexture(this.#data, SIDE, SIDE, THREE.RedFormat, THREE.UnsignedByteType);
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = CELL;
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    if (!pen) throw new Error('no canvas to draw letters on');
    this.#pen = pen;
  }

  /** How far a line of this font reaches above and below where its letters stand. A font is its weight and its family: `600 system-ui`. */
  line(font: string): { ascent: number; descent: number } {
    let line = this.#lines.get(font);
    if (!line) {
      this.#use(font);
      const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = this.#pen.measureText('Hg');
      this.#lines.set(font, (line = { ascent, descent }));
    }
    return line;
  }

  /** A letter of a font, or null if there is no room left for it. */
  glyph(font: string, letter: string): Glyph | null {
    const key = `${font}|${letter}`;
    let glyph = this.#glyphs.get(key);
    if (glyph === undefined) this.#glyphs.set(key, (glyph = this.#draw(font, letter)));
    return glyph;
  }

  /** How wide a text is, set in one line. */
  width(font: string, text: string): number {
    let width = 0;
    for (const letter of text) width += this.glyph(font, letter)?.advance ?? 0;
    return width;
  }

  /** Forgets every letter. Whoever has some laid out has to ask for them again before the next picture. */
  clear(): void {
    this.#data.fill(0);
    this.#glyphs.clear();
    this.#x = this.#y = this.#row = 0;
    this.full = false;
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }

  /** Sets the pen to a font, which is its style and weight if it has them and then its family: `italic 600 system-ui`. */
  #use(font: string): void {
    const [, before, family] = /^((?:(?:normal|italic|oblique|bold|\d+)\s+)*)(.*)$/.exec(font)!;
    this.#pen.font = `${before}${GLYPH_SIZE}px ${family}`;
  }

  #draw(font: string, letter: string): Glyph | null {
    const pen = this.#pen;
    this.#use(font);
    const size = pen.measureText(letter);
    const { width: advance } = size;
    const left = Math.ceil(size.actualBoundingBoxLeft);
    const ascent = Math.ceil(size.actualBoundingBoxAscent);
    const inkWidth = left + Math.ceil(size.actualBoundingBoxRight);
    const inkHeight = ascent + Math.ceil(size.actualBoundingBoxDescent);
    if (inkWidth <= 0 || inkHeight <= 0) return { advance, x: 0, y: 0, width: 0, height: 0, uv: [0, 0, 0, 0] };
    const width = Math.min(CELL, inkWidth + 2 * this.reach);
    const height = Math.min(CELL, inkHeight + 2 * this.reach);
    if (this.#x + width > SIDE) {
      this.#x = 0;
      this.#y += this.#row;
      this.#row = 0;
    }
    if (this.#y + height > SIDE) {
      this.full = true;
      return null;
    }
    const [x, y] = [this.#x, this.#y];
    this.#x += width;
    this.#row = Math.max(this.#row, height);

    pen.clearRect(0, 0, CELL, CELL);
    pen.fillStyle = '#fff';
    pen.textBaseline = 'alphabetic';
    pen.textAlign = 'left';
    pen.fillText(letter, this.reach + left, this.reach + ascent);
    const { data } = pen.getImageData(0, 0, width, height);
    const [outer, inner] = [this.#outer, this.#inner];
    for (let i = 0; i < width * height; i += 1) {
      // A pixel the outline goes through is partly covered, and by how much says how far the outline is.
      const cover = data[i * 4 + 3] / 255;
      outer[i] = cover === 0 ? FAR : Math.max(0, 0.5 - cover) ** 2;
      inner[i] = cover === 1 ? FAR : Math.max(0, cover - 0.5) ** 2;
    }
    this.#distances(outer, width, height);
    this.#distances(inner, width, height);
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const i = row * width + column;
        const distance = Math.sqrt(outer[i]) - Math.sqrt(inner[i]);
        // One half on the outline, and more within it.
        this.#data[(y + row) * SIDE + x + column] = Math.round(255 * THREE.MathUtils.clamp(0.5 - distance / (2 * this.reach), 0, 1));
      }
    }
    this.texture.needsUpdate = true;
    return { advance, x: -(left + this.reach), y: -(ascent + this.reach), width, height, uv: [x / SIDE, y / SIDE, (x + width) / SIDE, (y + height) / SIDE] };
  }

  /** Makes of every number in `grid` the squared distance to the nearest zero, by Felzenszwalb and Huttenlocher: the columns, then the rows. */
  #distances(grid: Float64Array, width: number, height: number): void {
    for (let x = 0; x < width; x += 1) this.#pass(grid, x, width, height);
    for (let y = 0; y < height; y += 1) this.#pass(grid, y * width, 1, width);
  }

  #pass(grid: Float64Array, from: number, step: number, length: number): void {
    const [f, z, v] = [this.#f, this.#z, this.#v];
    for (let q = 0; q < length; q += 1) f[q] = grid[from + q * step];
    v[0] = 0;
    z[0] = -FAR;
    z[1] = FAR;
    for (let q = 1, k = 0; q < length; q += 1) {
      let s: number;
      do {
        const r = v[k];
        s = (f[q] - f[r] + q * q - r * r) / (q - r) / 2;
      } while (s <= z[k] && --k > -1);
      k += 1;
      v[k] = q;
      z[k] = s;
      z[k + 1] = FAR;
    }
    for (let q = 0, k = 0; q < length; q += 1) {
      while (z[k + 1] < q) k += 1;
      const r = v[k];
      grid[from + q * step] = f[r] + (q - r) ** 2;
    }
  }
}
