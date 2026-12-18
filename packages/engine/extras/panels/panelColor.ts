// The colours panels are written in, as CSS has them: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(), or as a
// program's cross the wire, four numbers from 0 to 1. What comes of one is the numbers the screen shows, which is what
// the street's materials write (../../systems/ClientGraphics).

export type PanelColor = readonly [red: number, green: number, blue: number, alpha: number];

/** Panels are drawn anew with the same few. */
const known = new Map<string, PanelColor>();

export function panelColor(css: string | PanelColor): PanelColor {
  if (typeof css !== 'string') return css;
  let color = known.get(css);
  if (!color) known.set(css, (color = read(css.trim())));
  return color;
}

/** A colour with its alpha times `opacity`: the same colour where that is 1. */
export function faded(color: PanelColor, opacity: number): PanelColor {
  return opacity === 1 ? color : [color[0], color[1], color[2], color[3] * opacity];
}

function read(css: string): PanelColor {
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(css)?.[1];
  if (hex) {
    const pairs = hex.length < 6 ? [...hex].map((digit) => digit + digit) : hex.match(/../g)!;
    const [r, g, b, a = 1] = pairs.map((pair) => parseInt(pair, 16) / 255);
    return [r, g, b, a];
  }
  const numbers = /^rgba?\(([^)]+)\)$/i.exec(css)?.[1].split(',').map(Number);
  if (numbers && (numbers.length === 3 || numbers.length === 4) && numbers.every(Number.isFinite)) {
    const [r, g, b, a = 1] = numbers;
    return [r / 255, g / 255, b / 255, a];
  }
  throw new Error(`not a colour a panel can have: ${css}`);
}
