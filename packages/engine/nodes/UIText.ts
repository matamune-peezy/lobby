// Text in a panel (./UI). It is set as CSS sets the text of a box: changed by `textTransform`, its spaces kept or run
// together by `whiteSpace`, with `letterSpacing` after every letter, broken into lines where its box is narrower than
// it, and cut at `maxLines`, the last line kept ending in '…' where `textOverflow` says so. Unlike a page, a line break
// in it always breaks it (as CSS's `pre-line` does), whatever `whiteSpace` is, and a word longer than a line breaks
// between its letters (as CSS's `overflow-wrap: anywhere`), so that text never spills out of a box of a fixed width.
// A line that never breaks ('nowrap') and is wider than its box is cut to fit with '…' where `textOverflow` is
// 'ellipsis'; the box is still as wide as the whole line would be, as in a page.
//
// It reads its style from its `look`, so a hover style may change its letters too. Its letters are measured with
// the panel's atlas, as the panel draws them.

import { GLYPH_SIZE, type GlyphAtlas } from '../extras/panels/GlyphAtlas';
import type { Size } from '../extras/panels/panelLayout';
import { PROGRAM_FONTS, TEXT_DEFAULTS, type TextStyle } from '../extras/panels/panelStyle';
import { UIView, defineStyle, type UIViewData, type ViewStyle } from './UIView';

export interface UITextData extends UIViewData, Partial<TextStyle> {}

/** What a line may be wider than its box by, in pixels: a box made to fit a line must not break it for a rounding. */
const SLACK = 0.01;
const ELLIPSIS = '…';

/**
 * A line of text where the layout put it, in pixels from the top left of the panel: its text, where the pen starts
 * (`x`, the left of its first letter) and its baseline (`y`), and how wide it is. Each letter of it, as `for...of`
 * gives them, stands at the pen, and the pen moves on by the letter's advance in the atlas times `fontSize /
 * GLYPH_SIZE`, and then by `letterSpacing`.
 */
export interface TextLine {
  text: string;
  x: number;
  y: number;
  width: number;
}

/** A line as it was broken: its letters, how far each moves the pen, and how wide it is without the spaces at its end. */
interface Broken {
  letters: string[];
  advances: number[];
  width: number;
}

const transform = (text: string, how: TextStyle['textTransform']): string =>
  how === 'uppercase'
    ? text.toUpperCase()
    : how === 'lowercase'
      ? text.toLowerCase()
      : how === 'capitalize'
        ? text.replace(/(^|\s)(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
        : text;

export interface UIText extends TextStyle {}
export class UIText extends UIView {
  declare readonly style: ViewStyle & TextStyle;

  /** Its style with its states laid over it, its text's style among it. */
  override get look(): ViewStyle & TextStyle {
    return super.look as ViewStyle & TextStyle;
  }

  #broken: Broken[] = [];

  constructor(data: UITextData = {}) {
    super(data, TEXT_DEFAULTS);
  }

  /** Its font as the atlas takes it: style, weight and family, `italic 600 system-ui`. A program's family is the page's font for it. */
  get font(): string {
    const { fontStyle, fontWeight, fontFamily } = this.look;
    return `${fontStyle === 'italic' ? 'italic ' : ''}${fontWeight} ${PROGRAM_FONTS[fontFamily] ?? fontFamily}`;
  }

  get #atlas(): GlyphAtlas {
    return this.ui!.atlas!;
  }

  /** For the layout: breaks the text into lines no wider than `maxWidth` where it may, and says how large they are. */
  measure(maxWidth: number): Size {
    const look = this.look;
    const atlas = this.#atlas;
    const font = this.font;
    const scale = look.fontSize / GLYPH_SIZE;
    const spacing = look.letterSpacing;
    const advances = new Map<string, number>();
    const advance = (letter: string) => {
      let width = advances.get(letter);
      if (width === undefined) advances.set(letter, (width = atlas.width(font, letter) * scale + spacing));
      return width;
    };
    const lines: Broken[] = [];
    const keep = look.whiteSpace === 'pre-wrap';
    const wraps = look.whiteSpace !== 'nowrap';
    const value = transform(look.value, look.textTransform);
    for (let paragraph of value === '' ? [] : value.split('\n')) {
      if (!keep) paragraph = paragraph.replace(/[ \t\r\f]+/g, ' ').trim();
      let line: Broken = { letters: [], advances: [], width: 0 };
      /** How wide the line is with the spaces at its end, which hang past its box rather than break it. */
      let reach = 0;
      const push = (letter: string) => {
        const moved = advance(letter);
        line.letters.push(letter);
        line.advances.push(moved);
        reach += moved;
        if (letter !== ' ') line.width = reach;
      };
      const next = () => {
        lines.push(line);
        line = { letters: [], advances: [], width: 0 };
        reach = 0;
      };
      for (const token of paragraph.match(/ +|[^ ]+/g) ?? []) {
        if (token[0] === ' ') {
          for (const letter of token) push(letter);
          continue;
        }
        const letters = [...token];
        if (wraps && line.letters.length > 0) {
          let wide = 0;
          for (const letter of letters) wide += advance(letter);
          if (reach + wide > maxWidth + SLACK) next();
        }
        for (const letter of letters) {
          // A word longer than a line breaks between its letters.
          if (wraps && line.letters.length > 0 && reach + advance(letter) > maxWidth + SLACK) next();
          push(letter);
        }
      }
      lines.push(line);
    }
    // Spaces a line broke after are not drawn where they are run together.
    if (!keep) for (const line of lines) while (line.letters.at(-1) === ' ') (line.letters.pop(), line.advances.pop());
    let widest = 0;
    const max = look.maxLines ?? Infinity;
    const dropped = lines.length > max;
    if (dropped) lines.length = max;
    for (const line of lines) widest = Math.max(widest, line.width);
    if (look.textOverflow === 'ellipsis') {
      lines.forEach((line, i) => {
        const last = dropped && i === lines.length - 1;
        if (last || (!wraps && line.width > maxWidth + SLACK)) this.#ellipsis(line, maxWidth, advance(ELLIPSIS));
      });
    }
    this.#broken = lines;
    return { width: widest, height: lines.length * look.fontSize * look.lineHeight };
  }

  /** Ends a line in '…', taking letters off its end until it fits in `maxWidth`, but never the first. */
  #ellipsis(line: Broken, maxWidth: number, ellipsis: number): void {
    const trim = () => {
      while (line.letters.at(-1) === ' ') (line.letters.pop(), line.advances.pop());
      line.width = line.advances.reduce((sum, moved) => sum + moved, 0);
    };
    trim();
    while (line.letters.length > 1 && line.width + ellipsis > maxWidth + SLACK) {
      line.letters.pop();
      line.advances.pop();
      trim();
    }
    line.letters.push(ELLIPSIS);
    line.advances.push(ellipsis);
    line.width += ellipsis;
  }

  /** The lines as `measure` last broke them, where the layout has put them, each aligned in the box within its padding. */
  lines(): TextLine[] {
    const look = this.look;
    const { ascent, descent } = this.#atlas.line(this.font);
    const scale = look.fontSize / GLYPH_SIZE;
    const high = look.fontSize * look.lineHeight;
    const { left, top, width } = this.contentBox;
    const base = top + (high + (ascent - descent) * scale) / 2;
    const aside = { left: 0, center: 0.5, right: 1 }[look.textAlign];
    return this.#broken.map((line, i) => ({ text: line.letters.join(''), x: left + aside * (width - line.width), y: base + i * high, width: line.width }));
  }
}
defineStyle(UIText, TEXT_DEFAULTS);
