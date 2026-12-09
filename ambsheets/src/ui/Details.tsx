// The details panel: everything about the selected cell. For a cell with several values
// that means a set of "value viewers", each a different way of looking at (and filtering
// on) those values.

import { For, Index, Show, createMemo, createSignal } from 'solid-js';
import { isError, posOf, printApprox, printNumber, printPercent, printValue, type ASError } from '../lang/values';
import { ambLabel, ambSize, displayName, options, type AmbInfo, type CellInfo } from '../model/compile';
import {
  aggregate,
  histogram,
  isFocused,
  isRangeValued,
  lineChart,
  pivot,
  tableDimensions,
  type Aggregation,
  type Histogram,
  type NumberSummary,
  type Summary,
} from '../model/analysis';
import { ExampleList, ExamplesPanel, fill } from './Examples';
import { ValueList } from './FiltersPanel';
import { isOpen, setOpen } from './layout';
import { RangeChart } from './RangeChart';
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
        {/* (a cell's own name is the author's words: kept as written, not set in capitals) */}
        <span class="name" data-cell={s.panel() === 'cell' ? '' : undefined}>
          {title()}
        </span>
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
            An empty cell. Type a value, several at once like <code>{'{1, 2}'}</code>, or a formula starting with <code>=</code>.
          </p>
        </Show>
        <Show when={info()}>
          {(info) => (
            <>
              <div class="cell-kind">{describe(info(), summary())}</div>
              <Show when={info().kind !== 'const' && s.scenarioRow() !== null}>
                <div class="in-scenario">
                  In the scenario on show: <b>{printValue(s.scenarioValue(info().addr)) || '(empty)'}</b>
                </div>
              </Show>
              <Show when={info().kind === 'const' && isError(info().value)}>
                <div class="error">
                  <b>{printValue(info().value)}</b> {(info().value as ASError).msg}
                  <Show when={adviceFor(info().value as ASError)}>{(advice) => <p class="advice">{advice()}</p>}</Show>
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
          {share(error.count)}: <b>{printValue(error.value)}</b> {(error.value as ASError).msg}
          <Show when={adviceFor(error.value as ASError)}>{(advice) => <p class="advice">{advice()}</p>}</Show>
        </div>
      )}
    </For>
  );
}

/**
 * What can be done about an error, in words: the grid can only say "#REF!", and the error's
 * own message says what went wrong, not what to do about it.
 */
export function adviceFor(error: ASError): string | null {
  const name = /^undeclared cell name (.+)$/.exec(error.msg)?.[1];
  if (name) return `No cell is called ${name}. To name one, start it with “${name} =”. Or check the spelling.`;
  switch (error.shortMsg) {
    case '#DIV/0!':
      return 'Something is divided by 0 in these scenarios. To give them a value of their own, use IF: =IF(b = 0, 0, a / b). Or filter them out.';
    case '#REF!':
      return error.msg.includes('deleted')
        ? 'Point the formula at a cell that is still there.'
        : 'The formula refers to a cell outside the sheet.';
    case '#NAME?':
      return 'Reference (at the top) lists the functions there are.';
    case '#VALUE!':
      return 'A value is of the wrong kind here: text where a number is wanted, say.';
    case '#CYCLE!':
      return 'The formula uses its own value, through the cells it refers to. One of them has to get its value some other way.';
    case '#SYNTAX!':
      return 'Formulas start with “=” (or “name =”), and text inside one goes in quotes.';
    case '#NUM!':
      return 'The result is too large, or not a number at all (the square root of a negative number, say).';
    case '#N/A':
      return error.msg === 'key not found' ? 'VLOOKUP looks for the key in the first column of its range, and it isn’t there.' : null;
  }
  return null;
}

function describe(info: CellInfo, summary?: Summary): string {
  const spec = info.spec;
  if (spec) {
    switch (spec.kind) {
      case 'discrete':
      case 'pick':
        return `Any one of ${printNumber(ambSize(spec))} value${ambSize(spec) === 1 ? '' : 's'}`;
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
  if (info.kind === 'formula')
    return summary?.values?.length === 1 ? 'Formula with the same value in every scenario' : 'Formula with several possible values';
  return isError(info.value) ? 'Error' : 'A single value, the same in every scenario';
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
  // (a cell that is the same in every scenario, an error say, has nothing to break down)
  const showTable = () => dimensions().length > 0 && props.info.kind === 'formula' && !ranges() && values()?.length !== 1;
  /**
   * The values one by one, with how common each is (the same rows as in the Filters
   * panel): for anything that isn't numbers to chart (the nine poker hands, true and false).
   */
  const showList = () => {
    const vs = values();
    return vs !== null && vs.length > 1 && !ranges() && !(numeric() && chart());
  };

  return (
    <>
      <Show when={ranges()}>
        <Section title="Line chart">
          <LineChartViewer info={props.info} />
        </Section>
      </Show>
      <Show when={showList()}>
        <Section title="Values">
          <div class="cell-filter">
            <ValueList addr={props.info.addr} summary={props.summary} />
          </div>
        </Section>
      </Show>
      <Show when={numeric() && chart()}>
        <Section title="Histogram">
          <HistogramViewer info={props.info} data={chart()} />
        </Section>
      </Show>
      <Show when={showTable()}>
        <Section title="Table">
          <TableViewer info={props.info} dimensions={dimensions()} />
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

function HistogramViewer(props: { info: CellInfo; data: Histogram | null }) {
  const s = useSheet();
  const data = () => props.data!;
  /** How many scenarios the chart leaves out, because the cell isn't a number in them. */
  const leftOut = () => s.run().n - data().all.count;

  return (
    <Show when={props.data} fallback={<div class="hint">No numbers to chart.</div>}>
      <div class="histogram">
        <RangeChart addr={props.info.addr} data={data()} height={96} />
        <Show when={!s.filters().has(props.info.addr)}>
          <div class="hint chart-hint">Click a bar, or drag across several, to keep only those.</div>
        </Show>
        <StatsTable all={data().all} passing={data().passing} focused={data().separate} leftOut={leftOut()} />
      </div>
    </Show>
  );
}

function StatsTable(props: { all: NumberSummary; passing: NumberSummary | null; focused: boolean; leftOut: number }) {
  const s = useSheet();
  const rows: [string, (stats: NumberSummary) => number, string?][] = [
    ['Scenarios', (stats) => stats.count],
    ['Average', (stats) => stats.avg],
    ['Give or take', (stats) => stats.stdev, 'How far from the average the values typically are (the standard deviation)'],
    ['Lowest', (stats) => stats.min],
    ['Highest', (stats) => stats.max],
  ];
  // (from a sample, to the figures a sample is worth: see printApprox. The count is a count.)
  const print = (label: string, value: number) =>
    s.run().mode === 'montecarlo' && label !== 'Scenarios' ? printApprox(value) : printNumber(value);
  // Scenarios that were sought out are found again and again (there are 40 straight
  // flushes, and the search draws 20,000): how many are different is what is said of them
  // everywhere, once it is known, and nothing until then.
  const matchingCount = () => (props.focused ? (s.focus()?.done ? printNumber(s.scenarioCount()) : '…') : null);
  return (
    <table class="stats">
      <thead>
        <tr>
          <th />
          <th>All</th>
          <Show when={s.filtering()}>
            <th class="passing">{props.focused ? 'Found' : 'Matching'}</th>
          </Show>
        </tr>
      </thead>
      <tbody>
        <For each={rows}>
          {([label, get, title]) => (
            <tr>
              <th title={title}>{label}</th>
              <td>{print(label, get(props.all))}</td>
              <Show when={s.filtering()}>
                <td class="passing">
                  {label === 'Scenarios' && matchingCount() !== null
                    ? matchingCount()
                    : props.passing
                      ? print(label, get(props.passing))
                      : '–'}
                </td>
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
            Too few of them match, so matching ones were searched for: the Found column is of those, and the blue
            bars are drawn to their own scale, to show where matching scenarios fall, not how common they are.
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
  const [chosen, setAggregation] = createSignal<Aggregation | null>(null);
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
  const sought = () => s.filtering() && isFocused(s.view());
  // What a table of the cell's values can show: averages and so on of numbers; how often
  // a true/false cell is true (an average of trues and falses would be nothing at all);
  // and for anything else, only how many scenarios there are of each.
  const kind = () => table()?.kind ?? 'number';
  const choices = (): Aggregation[] =>
    kind() === 'number' ? ['avg', 'sum', 'count', 'min', 'max'] : kind() === 'boolean' ? ['true', 'count'] : ['count'];
  const aggregation = () => (choices().includes(chosen()!) ? chosen()! : choices()[0]);
  /**
   * How long a cell's bar is, as a share of its width: the largest number in the table
   * fills its cell, so they compare at a glance without reading them. From 0 when they
   * are all at least 0 (so twice as long is twice as much); from the smallest otherwise.
   */
  const bars = createMemo(() => {
    const t = table();
    if (!t) return null;
    const values = t.cells.flat().flatMap((cell) => {
      const value = cell.scenarios === 0 ? null : aggregate(cell, aggregation());
      return value !== null && Number.isFinite(value) ? [value] : [];
    });
    if (values.length < 2) return null;
    // (how often something is true is a share of all the scenarios: a full bar is always)
    if (aggregation() === 'true') return (value: number) => value;
    const max = Math.max(...values);
    const min = Math.min(0, ...values);
    return max > min ? (value: number) => (value - min) / (max - min) : null;
  });
  const barOf = (value: number | null) => {
    const bar = bars();
    return bar && value !== null && Number.isFinite(value) ? { '--share': bar(value).toFixed(3) } : undefined;
  };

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
            <For each={choices()}>{(a) => <option value={a}>{a === 'true' ? '% true' : a}</option>}</For>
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
                    {(label, i) => (
                      <th
                        tabindex="0"
                        title={`Point at this (or focus it) to see the sheet when ${ambLabel(x(), s.run().compiled)} is ${label()}`}
                        onMouseEnter={() => hoverChoice([[x(), table().xChoices[i]]])}
                        onFocus={() => hoverChoice([[x(), table().xChoices[i]]])}
                        onBlur={() => s.setHover(null)}
                      >
                        {label()}
                      </th>
                    )}
                  </Index>
                </tr>
              </thead>
              <tbody>
                <Index each={table().cells}>
                  {(row, j) => (
                    <tr>
                      <th
                        tabindex={y() ? '0' : undefined}
                        onMouseEnter={() => y() && hoverChoice([[y()!, table().yChoices[j]]])}
                        onFocus={() => y() && hoverChoice([[y()!, table().yChoices[j]]])}
                        onBlur={() => s.setHover(null)}
                      >
                        {table().yLabels[j]}
                      </th>
                      <Index each={row()}>
                        {(cell, i) => (
                          <td
                            data-in={filtering() && cell().passing > 0 ? '' : undefined}
                            data-out={cell().scenarios === 0 ? undefined : s.outness(cell().passing)}
                            style={barOf(cell().scenarios === 0 ? null : aggregate(cell(), aggregation()))}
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
                                  if (value === null) return '–';
                                  // (from a sample, an average or a sum is worth two or three figures)
                                  return aggregation() === 'true'
                                    ? printPercent(cell().trues, cell().booleans)
                                    : aggregation() === 'count' && cell().matched && sought()
                                      ? printPercent(cell().passing, s.passing())
                                    : s.run().mode === 'montecarlo' && aggregation() !== 'count'
                                      ? printApprox(value)
                                      : printNumber(value);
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
      <Show when={table() && filtering()}>
        <div class="hint">
          Tinted: there are matching scenarios here, and the figure is of those. Grey: there are none, and the figure is
          of all of them.
        </div>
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
                  data-out={s.outness(series().passing ? 1 : 0)}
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
                  tabindex="0"
                  style={{ '--series': i }}
                  data-out={s.outness(series().passing ? 1 : 0)}
                  onMouseEnter={() => hoverSeries(series().choices)}
                  onFocus={() => hoverSeries(series().choices)}
                  onBlur={() => s.setHover(null)}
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

