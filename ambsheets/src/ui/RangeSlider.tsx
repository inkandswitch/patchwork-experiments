// A slider with two thumbs, for picking a range of numbers. It is two native range
// inputs on top of each other; only their thumbs take pointer events.

import { printNumber } from '../lang/values';
import { PLACES, numberAt, placeOf } from './places';

export function RangeSlider(props: {
  min: number;
  max: number;
  lo: number;
  hi: number;
  /** The numbers are whole numbers, so those are what the thumbs stop at. */
  whole?: boolean;
  /** What the numbers are of, for the thumbs' labels: "TOTAL (B11)". */
  of: string;
  onChange: (lo: number, hi: number) => void;
}) {
  const place = (x: number) => placeOf(x, props.min, props.max);
  const number = (input: HTMLInputElement) => numberAt(input.valueAsNumber, props.min, props.max, props.whole);
  const percent = (x: number) => (place(x) / PLACES) * 100;

  // The inputs themselves always run from 0 to PLACES, and what number a place stands for
  // is worked out here (see places.ts). Were `min` and `max` given to the inputs, a thumb
  // could be set before its input's new limits were, and stay wherever the old limits
  // let it go: showing another cell, the slider would look as if it had been dragged.
  return (
    <div class="range-slider">
      <div class="track" />
      <div class="fill" style={{ left: percent(props.lo) + '%', right: 100 - percent(props.hi) + '%' }} />
      <input
        type="range"
        aria-label={`Lowest ${props.of} to keep`}
        aria-valuetext={printNumber(props.lo)}
        min="0"
        max={PLACES}
        step="1"
        value={place(props.lo)}
        onInput={(e) => props.onChange(Math.min(number(e.currentTarget), props.hi), props.hi)}
      />
      <input
        type="range"
        aria-label={`Highest ${props.of} to keep`}
        aria-valuetext={printNumber(props.hi)}
        min="0"
        max={PLACES}
        step="1"
        value={place(props.hi)}
        onInput={(e) => props.onChange(props.lo, Math.max(number(e.currentTarget), props.lo))}
      />
    </div>
  );
}
