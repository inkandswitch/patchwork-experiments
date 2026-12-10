// A histogram to filter by: the cell's numbers as bars, with a slider under them for the
// range to keep. Point at a bar to see which scenarios it stands for; click one to keep
// just it, or drag across several to keep those. Bars outside the range kept are faded,
// so the chart shows what the filter leaves at a glance. The details panel draws it tall,
// with the cell's statistics; the filters panel draws it short, for each cell with too
// many numbers to list.

import { Index, Show, createSignal } from "solid-js";
import { printNumber } from "../lang/values";
import {
  density,
  type Bin,
  type Filter,
  type Histogram,
} from "../model/analysis";
import { displayName } from "../model/compile";
import { RangeSlider } from "./RangeSlider";
import { useSheet } from "./state";

const WIDTH = 300;

export function RangeChart(props: {
  addr: string;
  data: Histogram;
  height: number;
}) {
  const s = useSheet();
  const data = () => props.data;
  const H = () => props.height;

  // Across: the bins in order, each as wide as what it covers.
  const left = () => data().bins[0].x0;
  const right = () => data().bins[data().bins.length - 1].x1;
  const x = (value: number) => ((value - left()) / (right() - left())) * WIDTH;
  const percentAcross = (value: number) => (x(value) / WIDTH) * 100;
  // Up: the densest bin's bar is as tall as the chart. When the matching scenarios are a
  // sample of their own (see focus.ts), their counts say nothing about how common they
  // are, so their bars get a scale of their own.
  const height = (bin: Bin, count: number, peak: number) =>
    peak > 0 ? (density(bin, count) / peak) * H() : 0;

  const rangeFilter = () => {
    const f = s.filters().get(props.addr);
    return f?.kind === "range" ? f : null;
  };
  const lo = () => Math.max(data().min, rangeFilter()?.min ?? -Infinity);
  const hi = () => Math.min(data().max, rangeFilter()?.max ?? Infinity);
  const keep = (min: number, max: number) =>
    s.setFilter(
      props.addr,
      min <= data().min && max >= data().max
        ? null
        : { kind: "range", min, max },
    );
  /** A bin is outside the range kept if none of it is in it. */
  const outside = (bin: Bin) =>
    rangeFilter() !== null && (bin.x1 <= lo() || bin.x0 > hi());

  const binFilter = (from: number, to: number): Filter => {
    const last = to === data().bins.length - 1;
    return {
      kind: "range",
      min: data().bins[from].x0,
      max: data().bins[to].x1,
      maxExclusive: !last,
    };
  };
  const hoverBins = (from: number, to: number) =>
    s.setHover(new Map([[props.addr, binFilter(from, to)]]));

  // Clicking a bar keeps it (or, if it is all that is kept, lets go of it); dragging keeps
  // the bars from the one pressed to the one let go over.
  const [dragFrom, setDragFrom] = createSignal<number | null>(null);
  const [dragTo, setDragTo] = createSignal<number | null>(null);
  const span = () => {
    const a = dragFrom();
    const b = dragTo() ?? a;
    return a === null || b === null
      ? null
      : ([Math.min(a, b), Math.max(a, b)] as const);
  };
  const release = () => {
    const picked = span();
    setDragFrom(null);
    setDragTo(null);
    if (!picked) return;
    // (show what is kept, rather than a preview of the bar the pointer was let go over)
    s.setHover(null);
    const [from, to] = picked;
    // (the numbers in those bins: a bin's edges lie between numbers, never on one)
    const min = Math.max(data().min, data().bins[from].x0);
    const max = Math.min(data().max, data().bins[to].x1);
    const same =
      rangeFilter() && rangeFilter()!.min === min && rangeFilter()!.max === max;
    if (same) s.setFilter(props.addr, null);
    else keep(min, max);
  };
  const dragging = (i: number) => {
    const picked = span();
    return picked !== null && i >= picked[0] && i <= picked[1];
  };

  return (
    <div class="range-chart" style={{ "--chart-height": H() + "px" }}>
      <svg
        viewBox={`0 0 ${WIDTH} ${H()}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        onMouseLeave={() => {
          s.setHover(null);
          if (dragFrom() !== null) release();
        }}
        onPointerUp={release}
      >
        <Index each={data().bins}>
          {(bin, i) => {
            const width = () => x(bin().x1) - x(bin().x0);
            const all = () => height(bin(), bin().count, data().peak.all);
            const passing = () =>
              height(bin(), bin().passing, data().peak.passing);
            return (
              <g
                class="bin"
                data-outside={outside(bin()) ? "" : undefined}
                data-dragged={dragging(i) ? "" : undefined}
                onPointerDown={(e) => {
                  e.preventDefault();
                  setDragFrom(i);
                }}
                onMouseEnter={() => {
                  if (dragFrom() !== null) setDragTo(i);
                  const picked = span();
                  if (picked) hoverBins(picked[0], picked[1]);
                  else hoverBins(i, i);
                }}
              >
                {/* a full-height (invisible) target, so short bars are easy to point at */}
                <rect
                  class="target"
                  x={x(bin().x0)}
                  y="0"
                  width={width()}
                  height={H()}
                />
                <rect
                  class="bar"
                  x={x(bin().x0) + 0.5}
                  y={H() - all()}
                  width={Math.max(0.5, width() - 1)}
                  height={all()}
                />
                <rect
                  class="bar passing"
                  x={x(bin().x0) + 0.5}
                  y={H() - passing()}
                  width={Math.max(0.5, width() - 1)}
                  height={passing()}
                />
              </g>
            );
          }}
        </Index>
      </svg>
      {/* The slider runs from the smallest number to the largest. Those are the ends of the
          chart, unless the bars are centred on the numbers: then the slider is set in to be
          under the middles of the first bar and the last. */}
      <div
        style={{
          "margin-left": percentAcross(data().min) + "%",
          "margin-right": 100 - percentAcross(data().max) + "%",
        }}
      >
        <RangeSlider
          min={data().min}
          max={data().max}
          lo={lo()}
          hi={hi()}
          whole={data().whole}
          of={(() => {
            const info = s.run().compiled.cells.get(props.addr);
            return info ? displayName(info) : props.addr;
          })()}
          onChange={keep}
        />
        {/* The ends of the axis, whatever the filter (under a chart, numbers at its ends read
          as its extent), and between them the range kept, if one is. */}
        <div class="range-labels">
          <span>{printNumber(data().min)}</span>
          <Show when={rangeFilter()}>
            <span class="picked">
              {printNumber(lo())} to {printNumber(hi())}
              <button
                class="link"
                onClick={() => s.setFilter(props.addr, null)}
                title="Keep every number again"
              >
                Clear
              </button>
            </span>
          </Show>
          <span>{printNumber(data().max)}</span>
        </div>
      </div>
    </div>
  );
}
