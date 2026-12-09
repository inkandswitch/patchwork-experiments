// The details panel: everything about the selected cell. For a cell with several values
// that means a set of "value viewers", each a different way of looking at (and filtering
// on) those values.

import { For, Index, Show, createMemo, createSignal } from 'solid-js';
import { isError, posOf, printNumber, printPercent, printValue } from '../lang/values';
import { ambLabel, ambSize, displayName, options, type AmbInfo, type CellInfo } from '../model/compile';
import {
  aggregate,
  density,
  histogram,
  isRangeValued,
  lineChart,
  pivot,
  tableDimensions,
  type Aggregation,
  type Bin,
  type Filter,
  type Histogram,
  type NumberSummary,
  type Summary,
} from '../model/analysis';
import { ExampleList, ExamplesPanel, fill } from './Examples';
import { isOpen, setOpen } from './layout';
import { RangeSlider } from './RangeSlider';
import { Reference } from './Reference';
import { useSheet } from './state';

export function Details() {
  const s = useSheet();
  const info = s.activeInfo;
  const summary = () => (info() ? s.summaries().get(info()!.addr) : undefined);
  const isEmptySheet = () => s.run().compiled.cells.size === 0;

  const title = () =>
    s.panel() === 'reference' ? 'Reference' : s.panel() === 'examples' ? 'Examples' : info() ? displayName(info()!) : s.activeAddr();

  return (
    <aside class="details" data-closed={isOpen('details') ? undefined : ''}>
      <Show when={!isOpen('details')}>
        <button class="rail" title="Show this panel" onClick={() => setOpen('details', true)}>
          <span class="chevron">‹</span>
          <span>{title()}</span>
        </button>
      </Show>
      <div class="panel-title">
        <button class="fold" title="Put this panel away, to leave the grid the room" onClick={() => setOpen('details', false)}>
          <span class="chevron">›</span>
        </button>
        <span class="name">{title()}</span>
        <Show when={s.panel() !== 'cell'}>
          <button class="link" onClick={() => s.setPanel('cell')}>
            Back to the cell
          </button>
        </Show>
      </div>
      <Show when={s.panel() === 'reference'}>
        <div class="panel-body">
          <Reference />
        </div>
      </Show>
      <Show when={s.panel() === 'examples'}>
        <div class="panel-body">
          <ExamplesPanel />
        </div>
      </Show>
      <div class="panel-body" hidden={s.panel() !== 'cell'}>
        <Show when={isEmptySheet()}>
          <Welcome />
        </Show>
        <Show when={!info() && !isEmptySheet()}>
          <p class="hint">
            An empty cell. Type a value, an amb like <code>{'{1, 2}'}</code>, or a formula starting with <code>=</code>.
          </p>
        </Show>
        <Show when={info()}>
          {(info) => (
            <>
              <div class="cell-kind">{describe(info())}</div>
              <Show when={info().kind !== 'const' && s.scenarioRow() !== null}>
                <div class="in-scenario">
                  In the scenario on show: <b>{printValue(s.scenarioValue(info().addr)) || '(empty)'}</b>
                </div>
              </Show>
              <Show when={info().kind === 'const' && isError(info().value)}>
                <div class="error">
                  {printValue(info().value)}: {(info().value as any).msg}
                </div>
              </Show>
              <Show when={info().kind !== 'const' && summary()}>
                <Errors summary={summary()!} />
                <Viewers info={info()} summary={summary()!} />
              </Show>
            </>
          )}
        </Show>
      </div>
    </aside>
  );
}

/**
 * For a cell that is an error in some scenarios: what the errors are, and in how many
 * scenarios. (The grid can only show "#REF!"; this is where it says what that means.)
 */
function Errors(props: { summary: Summary }) {
  const s = useSheet();
  const errors = () => (props.summary.values ?? []).filter((v) => isError(v.value));
  const share = (count: number) =>
    count === props.summary.n
      ? 'In every scenario'
      : s.run().mode === 'montecarlo'
        ? `In ${printPercent(count, props.summary.n)} of the scenarios`
        : `In ${printNumber(count)} of ${printNumber(props.summary.n)} scenarios`;
  return (
    <For each={errors()}>
      {(error) => (
        <div class="error">
          {share(error.count)}: <b>{printValue(error.value)}</b> {(error.value as any).msg}
        </div>
      )}
    </For>
  );
}

function describe(info: CellInfo): string {
  const spec = info.spec;
  if (spec) {
    switch (spec.kind) {
      case 'discrete':
      case 'pick':
        return `Amb with ${printNumber(ambSize(spec))} choice${ambSize(spec) === 1 ? '' : 's'}`;
      case 'normal':
        return `Normal distribution (mean ${printNumber(spec.mean)}, standard deviation ${printNumber(spec.stdev)})`;
      case 'uniform':
        return `Uniform distribution (from ${printNumber(spec.min)} to ${printNumber(spec.max)})`;
      case 'derived':
        return spec.description;
      case 'permutation':
        return `${printNumber(spec.values.length)} values in any order (${printNumber(ambSize(spec))} possible orders)`;
      case 'combination':
        return `${printNumber(spec.k)} of ${printNumber(spec.values.length)} values, in no particular order (${printNumber(ambSize(spec))} possible ways)`;
    }
  }
  if (info.kind === 'formula') return 'Formula with several possible values';
  return isError(info.value) ? 'Error' : 'A single value';
}

function Welcome() {
  const s = useSheet();
  return (
    <div class="welcome">
      <p>
        In an ambsheet a cell can hold several values at once. Type <code>{'{500, 1200}'}</code> into a cell and
        every formula that uses it is computed for both.
      </p>
      <p>Or start from an example:</p>
      <ExampleList onPick={(example) => fill(s, example)} />
    </div>
  );
}

function Section(props: { title: string; children: any }) {
  return (
    <section class="viewer">
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function Viewers(props: { info: CellInfo; summary: Summary }) {
  const s = useSheet();
  const values = () => props.summary.values;
  // The histogram is of the cell's numbers, whatever else it is in other scenarios (an
  // error, say, when its formula divides by something that can be 0).
  const chart = createMemo(() => histogram(s.view(), props.info.addr));
  const numeric = () => {
    const vs = values();
    return vs === null ? chart() !== null : vs.filter((v) => typeof v.value === 'number').length > 1;
  };
  // the choices this cell depends on (other than the cell itself, if it is one)
  const dependencies = () =>
    props.info.deps
      .filter((id) => id !== props.info.addr)
      .map((id) => s.run().compiled.ambsById.get(id))
      .filter((amb): amb is AmbInfo => amb !== undefined);
  const [allDeps, setAllDeps] = createSignal(false);
  const dimensions = createMemo(() => tableDimensions(s.run(), props.info));
  const ranges = () => isRangeValued(s.run(), props.info.addr);
  const showTable = () => dimensions().length > 0 && props.info.kind === 'formula' && !ranges();
  const showStacks = () => {
    const vs = values();
    return (
      !ranges() && vs !== null && vs.length > 1 && vs.length <= 5 && vs.every((v) => printValue(v.value).length <= 15)
    );
  };
  const showShades = () => {
    const vs = values();
    return vs !== null && vs.length > 1 && vs.every((v) => typeof v.value === 'number');
  };

  return (
    <>
      <Show when={ranges()}>
        <Section title="Line chart">
          <LineChartViewer info={props.info} />
        </Section>
      </Show>
      <Show when={showStacks()}>
        <Section title="Stacks">
          <Stacks info={props.info} summary={props.summary} />
        </Section>
      </Show>
      <Show when={numeric()}>
        <Section title="Histogram">
          <HistogramViewer info={props.info} data={chart()} />
        </Section>
      </Show>
      <Show when={showTable()}>
        <Section title="Table">
          <TableViewer info={props.info} dimensions={dimensions()} />
        </Section>
      </Show>
      <Show when={showShades()}>
        <Section title="Shades">
          <Shades info={props.info} summary={props.summary} />
        </Section>
      </Show>
      <Show when={dependencies().length > 0}>
        <Section title="Depends on">
          <div class="hint">The choices this cell's value depends on:</div>
          <ul class="dependencies">
            <For each={allDeps() ? dependencies() : dependencies().slice(0, DEPS_SHOWN)}>
              {(amb) => (
                <li>
                  <button class="link" onClick={() => s.select(posOf(amb.addr))}>
                    {amb.addr === props.info.addr ? `${amb.source} (in this cell)` : ambLabel(amb, s.run().compiled)}
                  </button>
                  <Show when={s.scenarioRow() !== null}>
                    {' '}
                    = <b>{printValue(s.scenarioValue(amb.id))}</b>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <Show when={dependencies().length > DEPS_SHOWN}>
            <button class="link" onClick={() => setAllDeps(!allDeps())}>
              {allDeps() ? 'Show fewer' : `+ ${dependencies().length - DEPS_SHOWN} more`}
            </button>
          </Show>
        </Section>
      </Show>
    </>
  );
}

/** How many of a cell's dependencies are listed before a "+ N more". */
const DEPS_SHOWN = 8;

/** How much of the whole a count is: exact when enumerating, a percentage when sampling. */
function useShare() {
  const s = useSheet();
  return (count: number, n: number) =>
    s.run().mode === 'montecarlo' ? printPercent(count, n) : `×${printNumber(count)}`;
}

/** One little pile of cards per distinct value. Hover to preview a filter, click to pin it. */
function Stacks(props: { info: CellInfo; summary: Summary }) {
  const s = useSheet();
  const share = useShare();
  const addr = () => props.info.addr;
  return (
    <div class="stacks" onMouseLeave={() => s.setHover(null)}>
      <Index each={props.summary.values!}>
        {(v) => (
          <button
            class="stack"
            data-out={v().passing === 0 ? '' : undefined}
            data-on={s.isValueSelected(addr(), v().key) ? '' : undefined}
            onMouseEnter={() => s.hoverValues(addr(), [v().value])}
            onClick={() => s.toggleValue(addr(), v().value)}
          >
            <span class="cards">
              <Index each={Array.from({ length: Math.min(4, Math.max(1, v().count)) })}>
                {(_, i) => (
                  <span class="card" style={{ transform: `translate(${i * 2}px, ${-i * 2}px)` }}>
                    {printValue(v().value) || '(empty)'}
                  </span>
                )}
              </Index>
            </span>
            <span class="count">{share(v().count, props.summary.n)}</span>
          </button>
        )}
      </Index>
    </div>
  );
}

const CHART_WIDTH = 300;
const CHART_HEIGHT = 96;

function HistogramViewer(props: { info: CellInfo; data: Histogram | null }) {
  const s = useSheet();
  const addr = () => props.info.addr;
  const data = () => props.data!;

  // Across: the bins side by side, each as wide as what it covers.
  const left = () => data().bins[0].x0;
  const right = () => data().bins[data().bins.length - 1].x1;
  const x = (value: number) => ((value - left()) / (right() - left())) * CHART_WIDTH;
  const percentAcross = (value: number) => (x(value) / CHART_WIDTH) * 100;
  // Up: the densest bin's bar is as tall as the chart. When the matching scenarios are a
  // sample of their own (see focus.ts), their counts say nothing about how common they
  // are, so their bars get a scale of their own.
  const height = (bin: Bin, count: number, peak: number) =>
    peak > 0 ? (density(bin, count) / peak) * CHART_HEIGHT : 0;

  const rangeFilter = () => {
    const f = s.filters().get(addr());
    return f?.kind === 'range' ? f : null;
  };
  const lo = () => Math.max(data().min, rangeFilter()?.min ?? -Infinity);
  const hi = () => Math.min(data().max, rangeFilter()?.max ?? Infinity);
  /** How many scenarios the chart leaves out, because the cell isn't a number in them. */
  const leftOut = () => s.run().n - data().all.count;

  const hoverBin = (i: number) => {
    const bin = data().bins[i];
    const last = i === data().bins.length - 1;
    const filter: Filter = { kind: 'range', min: bin.x0, max: bin.x1, maxExclusive: !last };
    s.setHover(new Map([[addr(), filter]]));
  };

  return (
    <Show when={props.data} fallback={<div class="hint">No numbers to chart.</div>}>
      <div class="histogram">
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          preserveAspectRatio="none"
          onMouseLeave={() => s.setHover(null)}
        >
          <Index each={data().bins}>
            {(bin, i) => {
              const width = () => x(bin().x1) - x(bin().x0);
              const all = () => height(bin(), bin().count, data().peak.all);
              const passing = () => height(bin(), bin().passing, data().peak.passing);
              return (
                <g onMouseEnter={() => hoverBin(i)}>
                  {/* a full-height (invisible) target, so short bars are easy to point at */}
                  <rect class="target" x={x(bin().x0)} y="0" width={width()} height={CHART_HEIGHT} />
                  <rect
                    class="bar"
                    x={x(bin().x0) + 0.5}
                    y={CHART_HEIGHT - all()}
                    width={Math.max(0.5, width() - 1)}
                    height={all()}
                  />
                  <rect
                    class="bar passing"
                    x={x(bin().x0) + 0.5}
                    y={CHART_HEIGHT - passing()}
                    width={Math.max(0.5, width() - 1)}
                    height={passing()}
                  />
                </g>
              );
            }}
          </Index>
        </svg>
        {/* The slider runs from the smallest number to the largest. Those are the ends of
            the chart, unless the numbers are on a grid: then they are in the middle of the
            first bar and of the last, and the slider is set in to be under them. */}
        <div style={{ 'margin-left': percentAcross(data().min) + '%', 'margin-right': 100 - percentAcross(data().max) + '%' }}>
          <RangeSlider
            min={data().min}
            max={data().max}
            lo={lo()}
            hi={hi()}
            whole={data().whole}
            onChange={(min, max) =>
              s.setFilter(addr(), min <= data().min && max >= data().max ? null : { kind: 'range', min, max })
            }
          />
          {/* The ends of the axis, whatever the filter: under a chart, numbers at the ends read as its extent. */}
          <div class="range-labels">
            <span>{printNumber(data().min)}</span>
            <Show when={rangeFilter()}>
              <span class="picked">
                {printNumber(lo())} to {printNumber(hi())}
              </span>
            </Show>
            <span>{printNumber(data().max)}</span>
          </div>
        </div>
        <StatsTable all={data().all} passing={data().passing} focused={data().separate} leftOut={leftOut()} />
      </div>
    </Show>
  );
}

function StatsTable(props: { all: NumberSummary; passing: NumberSummary | null; focused: boolean; leftOut: number }) {
  const s = useSheet();
  const rows: [string, (stats: NumberSummary) => number][] = [
    ['Count', (stats) => stats.count],
    ['Mean', (stats) => stats.avg],
    ['Std dev', (stats) => stats.stdev],
    ['Min', (stats) => stats.min],
    ['Max', (stats) => stats.max],
  ];
  return (
    <table class="stats">
      <thead>
        <tr>
          <th />
          <th>All</th>
          <Show when={s.filtering()}>
            <th class="passing">Filtered</th>
          </Show>
        </tr>
      </thead>
      <tbody>
        <For each={rows}>
          {([label, get]) => (
            <tr>
              <th>{label}</th>
              <td>{printNumber(get(props.all))}</td>
              <Show when={s.filtering()}>
                <td class="passing">{props.passing ? printNumber(get(props.passing)) : '–'}</td>
              </Show>
            </tr>
          )}
        </For>
      </tbody>
      <Show when={s.run().mode === 'montecarlo' || props.leftOut > 0}>
        <caption>
          <Show when={s.run().mode === 'montecarlo'}>Estimated from {printNumber(s.run().n)} sampled scenarios. </Show>
          <Show when={props.leftOut > 0}>
            In {printNumber(props.leftOut)} of {s.run().mode === 'montecarlo' ? 'them' : 'the scenarios'} this cell
            is not a number; those are left out here.{' '}
          </Show>
          <Show when={props.focused}>
            The filtered ones were sought out, and the blue bars are drawn to their own scale: they show where
            matching scenarios fall, not how common they are.
          </Show>
        </caption>
      </Show>
    </table>
  );
}

const MAX_TABLE_CHOICES = 20;

/** The cell's values broken down by the choices made in one or two of its dimensions. */
function TableViewer(props: { info: CellInfo; dimensions: AmbInfo[] }) {
  const s = useSheet();
  const [aggregation, setAggregation] = createSignal<Aggregation>('avg');
  const [xAddr, setXAddr] = createSignal<string | null>(null);
  const [yAddr, setYAddr] = createSignal<string | null | undefined>(undefined);

  // Default to the first two dimensions, and recover if a chosen one goes away.
  const x = () => props.dimensions.find((d) => d.id === xAddr()) ?? props.dimensions[0];
  const y = () => {
    if (yAddr() === null) return null;
    const others = props.dimensions.filter((d) => d !== x());
    return others.find((d) => d.id === yAddr()) ?? others[0] ?? null;
  };
  const numOptions = (amb: AmbInfo) => options(amb.spec).first.length;
  const tooBig = () => numOptions(x()) > MAX_TABLE_CHOICES || (y() !== null && numOptions(y()!) > MAX_TABLE_CHOICES);
  const table = createMemo(() => (tooBig() ? null : pivot(s.view(), props.info.addr, x(), y())));
  const filtering = s.filtering;

  const hoverChoice = s.hoverChoices;

  const DimensionSelect = (p: { value: string | null; onChange: (addr: string | null) => void; optional?: boolean }) => (
    <select value={p.value ?? ''} onChange={(e) => p.onChange(e.currentTarget.value || null)}>
      <Show when={p.optional}>
        <option value="">(none)</option>
      </Show>
      <For each={props.dimensions}>{(dim) => <option value={dim.id}>{ambLabel(dim, s.run().compiled)}</option>}</For>
    </select>
  );

  return (
    <div class="pivot">
      <div class="pivot-controls">
        <label>
          Columns <DimensionSelect value={x().id} onChange={(id) => setXAddr(id)} />
        </label>
        <Show when={props.dimensions.length > 1}>
          <label>
            Rows <DimensionSelect value={y()?.id ?? null} onChange={(id) => setYAddr(id)} optional />
          </label>
        </Show>
        <label>
          Show{' '}
          <select value={aggregation()} onChange={(e) => setAggregation(e.currentTarget.value as Aggregation)}>
            <For each={['avg', 'sum', 'count', 'min', 'max'] as Aggregation[]}>
              {(a) => <option value={a}>{a}</option>}
            </For>
          </select>
        </label>
      </div>
      <Show when={table()} fallback={<div class="hint">Too many distinct choices to display a table.</div>}>
        {(table) => (
          <div class="pivot-scroll">
            <table onMouseLeave={() => s.setHover(null)}>
              <thead>
                <tr>
                  <th />
                  <Index each={table().xLabels}>
                    {(label, i) => <th onMouseEnter={() => hoverChoice([[x(), table().xChoices[i]]])}>{label()}</th>}
                  </Index>
                </tr>
              </thead>
              <tbody>
                <Index each={table().cells}>
                  {(row, j) => (
                    <tr>
                      <th onMouseEnter={() => y() && hoverChoice([[y()!, table().yChoices[j]]])}>{table().yLabels[j]}</th>
                      <Index each={row()}>
                        {(cell, i) => (
                          <td
                            data-in={filtering() && cell().passing > 0 ? '' : undefined}
                            data-out={cell().passing === 0 ? '' : undefined}
                            onMouseEnter={() =>
                              hoverChoice(
                                y()
                                  ? [[x(), table().xChoices[i]], [y()!, table().yChoices[j]]]
                                  : [[x(), table().xChoices[i]]],
                              )
                            }
                          >
                            {cell().scenarios === 0
                              ? ''
                              : (() => {
                                  const value = aggregate(cell(), aggregation());
                                  return value === null ? '–' : printNumber(value);
                                })()}
                          </td>
                        )}
                      </Index>
                    </tr>
                  )}
                </Index>
              </tbody>
            </table>
          </div>
        )}
      </Show>
    </div>
  );
}

const LINE_WIDTH = 300;
const LINE_HEIGHT = 150;
const MAX_LEGEND = 12;

/**
 * For cells whose value is a range (like =A1:B5): one line per combination of the choices
 * the cell depends on. Hover a line to see what the rest of the sheet looks like for it.
 */
function LineChartViewer(props: { info: CellInfo }) {
  const s = useSheet();
  const chart = createMemo(() => lineChart(s.view(), props.info));
  const many = () => chart()!.series.length > MAX_LEGEND;

  const scale = (value: number, [min, max]: [number, number], size: number) =>
    max === min ? size / 2 : ((value - min) / (max - min)) * size;
  const path = (points: [number, number][]) =>
    points
      .map(([x, y]) => `${scale(x, chart()!.x, LINE_WIDTH)},${LINE_HEIGHT - scale(y, chart()!.y, LINE_HEIGHT)}`)
      .join(' ');
  const xLabel = (x: number) => chart()!.categories?.[x] ?? printNumber(x);

  const hoverSeries = s.hoverChoices;

  return (
    <Show when={chart()} fallback={<div class="hint">No numbers to chart.</div>}>
      <div class="line-chart" data-many={many() ? '' : undefined} onMouseLeave={() => s.setHover(null)}>
        <div class="axis">
          <span>{printNumber(chart()!.y[1])}</span>
        </div>
        <svg viewBox={`0 0 ${LINE_WIDTH} ${LINE_HEIGHT}`} preserveAspectRatio="none">
          <rect class="frame" x="0" y="0" width={LINE_WIDTH} height={LINE_HEIGHT} />
          <Index each={chart()!.series}>
            {(series, i) => (
              <g onMouseEnter={() => hoverSeries(series().choices)}>
                <polyline class="target" points={path(series().points)} />
                <polyline
                  class="line"
                  style={{ '--series': i }}
                  data-out={series().passing ? undefined : ''}
                  points={path(series().points)}
                />
              </g>
            )}
          </Index>
        </svg>
        <div class="axis">
          <span>{printNumber(chart()!.y[0])}</span>
        </div>
        <div class="axis">
          <span>{xLabel(chart()!.x[0])}</span>
          <span>{xLabel(chart()!.x[1])}</span>
        </div>
        <Show
          when={!many()}
          fallback={
            <div class="hint">
              {chart()!.total > chart()!.series.length
                ? `Showing ${printNumber(chart()!.series.length)} of ${printNumber(chart()!.total)} lines.`
                : `${printNumber(chart()!.series.length)} lines.`}
            </div>
          }
        >
          <div class="legend">
            <Index each={chart()!.series}>
              {(series, i) => (
                <div
                  style={{ '--series': i }}
                  data-out={series().passing ? undefined : ''}
                  onMouseEnter={() => hoverSeries(series().choices)}
                >
                  <i />
                  {series().label || 'all scenarios'}
                </div>
              )}
            </Index>
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** One square per distinct number, darker for larger ones. */
function Shades(props: { info: CellInfo; summary: Summary }) {
  const s = useSheet();
  const stats = () => props.summary.stats!;
  const strength = (value: number) => {
    const { min, max } = stats();
    return max === min ? 0.5 : (value - min) / (max - min);
  };
  return (
    <div class="shades" onMouseLeave={() => s.setHover(null)}>
      <Index each={props.summary.values!}>
        {(v) => (
          <span
            class="shade"
            data-out={v().passing === 0 ? '' : undefined}
            style={{ '--strength': `${Math.round(10 + strength(v().value as number) * 90)}%` }}
            title={printValue(v().value)}
            onMouseEnter={() => s.hoverValues(props.info.addr, [v().value])}
          />
        )}
      </Index>
    </div>
  );
}
