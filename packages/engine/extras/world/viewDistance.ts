// How far the visitor sees on the street: one distance just inside which the fog is whole, and at which building previews stop
// being drawn and the node stops sending them (`WatchSkyline`). The insides of blocks keep their own.
// No three.js here: the loading screen reads it before the world is loaded. The fog itself is ./fog.

/**
 * The view distance in metres: the least and most a person may choose, and what each graphics quality starts
 * with. `WatchSkyline` asks for a cell of 64 m at least and 32 at most, which this stays within.
 */
export const VIEW_DISTANCE = { min: 50, max: 1000, low: 200, normal: 350 } as const;

/** Where the street's fog begins and where it is whole, as shares of the view distance (./fog). */
export const FOG_BEGINS = 0.78;
export const FOG_WHOLE = 0.9;

/** `metres` within the range a person may choose, or the default for `quality` if it is not a number. */
export function clampViewDistance(metres: number, quality: 'low' | 'auto' | 'high' = 'auto'): number {
  if (!Number.isFinite(metres)) return quality === 'low' ? VIEW_DISTANCE.low : VIEW_DISTANCE.normal;
  return Math.max(VIEW_DISTANCE.min, Math.min(VIEW_DISTANCE.max, Math.round(metres)));
}

/** The view distance the page will start with, from what ../../ui/Tablet saved: a chosen distance, or else the quality's. */
export function savedViewDistance(distance: string | null, quality: string | null): number {
  const chosen = Number(distance);
  return chosen ? clampViewDistance(chosen) : clampViewDistance(NaN, quality === 'low' ? 'low' : 'auto');
}
