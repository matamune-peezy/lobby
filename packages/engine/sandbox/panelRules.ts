// The rules of a panel's props (the wire's rule 13), as one pure function of `PANEL_PROPS`: the gate holds what
// comes up to it (./checks.ts), and the tests hold what ./inside/css.js makes of CSS to it, so the sandbox can
// never write a value that the gate would refuse.
//
// What it reads is a stranger's value: structured data, plain records and arrays, no getters. Every loop has a
// bound of ours.

import { PANEL_EASED, PANEL_EASINGS, PANEL_LIMITS, PANEL_PROPS } from './wire';
import type { PanelKind, PanelPropName, PanelRule } from './wire';

const own = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);
const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
const finite = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const list = (value: unknown, length: number): value is unknown[] => Array.isArray(value) && value.length === length;
const unit = (value: unknown) => finite(value, 0, 1);
const colour = (value: unknown, at = 0, from: unknown[] = value as unknown[]) =>
  [0, 1, 2, 3].every((i) => unit(from[at + i]));

/** The biggest a shadow's or a text shadow's offset and blur may be, in pixels. */
export const PANEL_SHADOW_REACH = 1024;
const PERCENT = 1000;

/** Whether a kind of node takes a prop. */
export function panelTakes(kind: PanelKind, name: string): name is PanelPropName {
  if (!own(PANEL_PROPS, name)) return false;
  const { on } = PANEL_PROPS[name as PanelPropName];
  return on === 'all' || (on === 'ui' && kind === 'ui') || (on === 'text' && kind === 'uitext') || (on === 'image' && kind === 'uiimage');
}

function length(value: unknown, min: number, max: number): boolean {
  if (list(value, 1)) return finite(value[0], -PERCENT, PERCENT);
  return finite(value, min, max);
}

/** Why a value breaks its prop's rule, or null if it keeps it. `depth` is how deep in states it is: a state holds no state. */
export function panelValue(kind: PanelKind, name: string, value: unknown, depth = 0): string | null {
  if (!panelTakes(kind, name)) return `a ${kind} has no prop ${name}`;
  const rule: PanelRule = PANEL_PROPS[name].rule;
  const bad = `${name} is not as the wire's rule for it says`;
  const nullable = 'null' in rule && rule.null === true;
  if (value === null) return (nullable && rule.t !== 'edges') || rule.t === 'gradient' ? null : bad;
  switch (rule.t) {
    case 'enum':
      return typeof value === 'string' && rule.of.includes(value) ? null : bad;
    case 'num':
      return finite(value, rule.min, rule.max) ? null : bad;
    case 'int':
      return finite(value, rule.min, rule.max) && Number.isInteger(value) ? null : bad;
    case 'len':
      return length(value, rule.min, rule.max) ? null : bad;
    case 'edges':
    case 'corners':
      return list(value, 4) && value.every((side) => (side === null && nullable) || length(side, rule.min, rule.max)) ? null : bad;
    case 'widths':
      return list(value, 4) && value.every((side) => finite(side, rule.min, rule.max)) ? null : bad;
    case 'vec2':
      return list(value, 2) && value.every((axis) => finite(axis, rule.min, rule.max)) ? null : bad;
    case 'color':
      return list(value, 4) && colour(value) ? null : bad;
    case 'colors':
      return list(value, 4) && value.every((side) => list(side, 4) && colour(side)) ? null : bad;
    case 'bool':
      return typeof value === 'boolean' ? null : bad;
    case 'text':
      return typeof value === 'string' && value.length <= PANEL_LIMITS.value ? null : bad;
    case 'gradient': {
      if (!plain(value) || Object.keys(value).length !== 3 || !own(value, 'g') || !own(value, 'angle') || !own(value, 'stops')) return bad;
      const { g, angle, stops } = value;
      if ((g !== 'linear' && g !== 'radial') || !finite(angle, -3600, 3600)) return bad;
      if (!Array.isArray(stops) || stops.length < 2 || stops.length > 4) return bad;
      return stops.every((stop) => list(stop, 5) && colour(stop) && unit(stop[4])) ? null : bad;
    }
    case 'shadows':
      return Array.isArray(value) && value.length <= 2 && value.every((shadow) => list(shadow, 9)
        && finite(shadow[0], -PANEL_SHADOW_REACH, PANEL_SHADOW_REACH) && finite(shadow[1], -PANEL_SHADOW_REACH, PANEL_SHADOW_REACH)
        && finite(shadow[2], 0, PANEL_SHADOW_REACH) && finite(shadow[3], -PANEL_SHADOW_REACH, PANEL_SHADOW_REACH)
        && colour(shadow, 4) && (shadow[8] === 0 || shadow[8] === 1)) ? null : bad;
    case 'textShadows':
      return Array.isArray(value) && value.length <= 2 && value.every((shadow) => list(shadow, 7)
        && finite(shadow[0], -PANEL_SHADOW_REACH, PANEL_SHADOW_REACH) && finite(shadow[1], -PANEL_SHADOW_REACH, PANEL_SHADOW_REACH)
        && finite(shadow[2], 0, PANEL_SHADOW_REACH) && colour(shadow, 3)) ? null : bad;
    case 'stroke':
      return list(value, 5) && finite(value[0], 0, 64) && colour(value, 1) ? null : bad;
    case 'transform':
      return list(value, 4) && length(value[0], -16384, 16384) && length(value[1], -16384, 16384)
        && finite(value[2], 0, 100) && finite(value[3], 0, 100) ? null : bad;
    case 'transitions':
      return Array.isArray(value) && value.length <= PANEL_EASED.length && value.every((one) => list(one, 4)
        && (PANEL_EASED as readonly unknown[]).includes(one[0]) && finite(one[1], 0, 60_000)
        && (PANEL_EASINGS as readonly unknown[]).includes(one[2]) && finite(one[3], 0, 60_000)) ? null : bad;
    case 'state': {
      if (depth > 0 || !plain(value)) return bad;
      let count = 0;
      for (const key in value) {
        if ((count += 1) > 64) return bad;
        if (key === 'value' || key === 'transition' || PANEL_PROPS[key as PanelPropName]?.rule.t === 'state') return `${name} cannot hold ${key}`;
        const why = panelValue(kind, key, value[key], depth + 1);
        if (why) return `${name}: ${why}`;
      }
      return null;
    }
  }
}
