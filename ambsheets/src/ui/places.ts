// Where the thumbs of a range slider can be, and what numbers those places stand for.
//
// A slider over the numbers from `min` to `max` has PLACES + 1 places for a thumb, evenly
// spaced: place 0 is `min`, and place PLACES is `max`, exactly. (So a thumb at either end
// means "no limit on this side", with no rounding to get in the way.)

export const PLACES = 200;

/** The place nearest to a number (the ends, for numbers beyond them). */
export function placeOf(x: number, min: number, max: number): number {
  if (!(max > min)) return x > min ? PLACES : 0;
  return Math.round(Math.max(0, Math.min(1, (x - min) / (max - min))) * PLACES);
}

/** The number at a place. When the numbers are `whole`, the whole number nearest to it. */
export function numberAt(place: number, min: number, max: number, whole = false): number {
  if (place <= 0) return min;
  if (place >= PLACES) return max;
  const x = min + (place / PLACES) * (max - min);
  return whole ? Math.round(x) : x;
}
