// The filters panel: everything that has more than one value, split into inputs (the
// ambs, whether they are a cell of their own or written inside a formula) and outputs
// (the formulas that depend on them). Checking values, or narrowing a
// range, keeps only the scenarios that match, and everything else on the sheet shows
// which of its values are still possible.

import { For, Index, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { printNumber, printPercent, printShort, printValue } from '../lang/values';
import type { CompiledSheet, Subject } from '../model/compile';
import { histogram, isFocused, isRangeValued, valueCounts, type Summary, type ValueCount } from '../model/analysis';
import { isOpen, setOpen } from './layout';
import { RangeChart } from './RangeChart';
import { useSheet } from './state';

const COLLAPSED_VALUES = 5;

/**
 * A run of cells side by side in one row under one label (Rank in B6, C6, … F6): filtered
 * on one at a time, they take the room of one, with their addresses to switch between.
 */
interface Group {
  caption: string;
  members: Subject[];
}

/**
 * Folds the runs of a list of subjects that share a row (or a column) and a label (see
 * Group). Cells with no label to go by are folded when they are the same amb, written
 * the same way: a column of ten dice, each {1 to 6}, is one filter rather than ten.
 */
function grouped(subjects: Subject[], compiled: CompiledSheet): (Subject | Group)[] {
  const out: (Subject | Group)[] = [];
  let run: Subject[] = [];
  const labelOf = (subject: Subject) => {
    const caption = compiled.cells.get(subject.id)?.caption;
    if (caption !== undefined) return caption;
    const amb = compiled.ambsById.get(subject.id);
    return amb?.whole && !compiled.cells.get(subject.id)?.name ? amb.source : undefined;
  };
  const flush = () => {
    if (run.length > 1) out.push({ caption: labelOf(run[0])!, members: run });
    else out.push(...run);
    run = [];
  };
  for (const subject of subjects) {
    const last = run[run.length - 1];
    const joins =
      last !== undefined &&
      labelOf(subject) !== undefined &&
      labelOf(subject) === labelOf(last) &&
      (subject.pos.row === last.pos.row || (subject.pos.col === last.pos.col && subject.pos.row === last.pos.row + 1));
    if (!joins) flush();
    run.push(subject);
  }
  flush();
  return out;
}

const isGroup = (item: Subject | Group): item is Group => 'members' in item;

export function FiltersPanel() {
  const s = useSheet();
  // Every filter stays where it is when it is turned on (were it to move to the top, it
  // would move out from under the pointer that is using it). What is on is said above the
  // grid instead, in the answer line, as a chip for each, to go to it by or take it off with.
  const inputs = () => s.run().compiled.subjects.filter((subject) => subject.isAmb);
  const outputs = createMemo(() =>
    s.run().compiled.subjects.filter((subject) => {
      if (subject.isAmb || isRangeValued(s.run(), subject.id)) return false;
      const summary = s.summaries().get(subject.id);
      return summary !== undefined && (summary.values === null || summary.values.length > 1);
    }),
  );
  // The outputs the sheet is for come first: the cells no other cell reads (the hand, and
  // the questions asked of it, like "Straight flush?"). The ones in between, that are only
  // steps along the way (Alike, Suited, "Suit of the first?"), are put away behind a
  // button when there are more than five of them, unless one is being filtered on.
  const read = createMemo(() => {
    const set = new Set<string>();
    for (const info of s.run().compiled.cells.values()) for (const ref of info.refs) set.add(ref);
    return set;
  });
  const finals = () => outputs().filter((subject) => !read().has(subject.id));
  const between = () => outputs().filter((subject) => read().has(subject.id));
  /** (counted by rows: a row of look-alike cells, the five cards, has one filter) */
  const betweenRows = () => new Set(between().map((subject) => subject.pos.row)).size;
  const folds = () => betweenRows() > 5 && finals().length > 0;
  const [showBetween, setShowBetween] = createSignal(false);
  const betweenShown = () => showBetween() || between().some((subject) => s.filters().has(subject.id));
  /** What the numbers beside the values are, said once. */
  const legend = () => {
    if (!s.filtering()) return null;
    if (isFocused(s.view())) return 'Shares of the matching scenarios found';
    return s.run().mode === 'montecarlo' ? 'Shares of the sample: matching / all' : 'Scenarios: matching / all';
  };

  return (
    <aside class="filters" data-closed={isOpen('filters') ? undefined : ''}>
      <Show when={!isOpen('filters')}>
        <button class="rail" title="Show the filters" onClick={() => setOpen('filters', true)}>
          <span class="chevron">›</span>
          <span>Filters{s.activeFilters().length > 0 ? ` · ${s.activeFilters().length} active` : ''}</span>
        </button>
      </Show>
      <div class="panel-title">
        <span class="name">Filters</span>
        <Show when={s.activeFilters().length > 0}>
          <span class="filter-count">
            {s.activeFilters().length} active ·{' '}
            <button class="link" onClick={s.clearFilters}>
              Clear
            </button>
          </span>
        </Show>
        <button class="fold" title="Put the filters away, to leave the grid the room" onClick={() => setOpen('filters', false)}>
          <span class="chevron">‹</span>
        </button>
      </div>
      <div class="panel-body">
        <Show
          when={s.run().compiled.subjects.some((subject) => subject.isAmb)}
          fallback={
            <p class="hint">
              No cell has more than one value yet. Type several at once, like <code>{'{500, 1200}'}</code>, into a cell.
            </p>
          }
        >
          <Show when={legend()}>
            <p class="hint legend">{legend()}</p>
          </Show>
          <Show when={inputs().length > 0}>
            <h3>Inputs</h3>
            <Filters subjects={inputs()} />
          </Show>
          <Show when={outputs().length > 0}>
            <h3>Outputs</h3>
            <Filters subjects={folds() ? finals() : outputs()} />
            <Show when={folds()}>
              <Show when={betweenShown()}>
                <h3>In between</h3>
                <Filters subjects={between()} />
              </Show>
              <Show when={!between().some((subject) => s.filters().has(subject.id))}>
                <button class="link between" aria-expanded={betweenShown()} onClick={() => setShowBetween(!showBetween())}>
                  {betweenShown() ? 'Hide the cells in between' : `+ ${betweenRows()} rows of cells in between`}
                </button>
              </Show>
            </Show>
          </Show>
        </Show>
      </div>
    </aside>
  );
}

function Filters(props: { subjects: Subject[] }) {
  const s = useSheet();
  // The same group, from one update to the next, is the same object: <For> would otherwise
  // build its filter anew each time samples arrive, and take the focus and what was typed
  // into it along with the old one.
  const known = new Map<string, Group>();
  const items = createMemo(() =>
    grouped(props.subjects, s.run().compiled).map((item) => {
      if (!isGroup(item)) return item;
      const key = `${item.caption}\n${item.members.map((m) => m.id).join(' ')}`;
      const old = known.get(key);
      if (old && old.members.every((m, i) => m === item.members[i])) return old;
      known.set(key, item);
      return item;
    }),
  );
  return (
    <For each={items()}>
      {(item) => (isGroup(item) ? <GroupFilter group={item} /> : <SubjectFilter subject={item} />)}
    </For>
  );
}

function GroupFilter(props: { group: Group }) {
  const s = useSheet();
  const [picked, setPicked] = createSignal<string | null>(null);
  // Selecting one of its cells on the grid shows that one here too.
  createEffect(() => {
    const addr = s.activeAddr();
    if (props.group.members.some((m) => m.id === addr)) setPicked(addr);
  });
  const shown = () => props.group.members.find((m) => m.id === picked()) ?? props.group.members[0];
  const first = () => props.group.members[0].id;
  const last = () => props.group.members[props.group.members.length - 1].id;

  const filtered = (m: Subject) => s.filters().has(m.id);
  return (
    <div
      class="cell-filter"
      data-addrs={props.group.members.map((m) => m.id).join(' ')}
      data-filtered={props.group.members.some(filtered) ? '' : undefined}
    >
      <Heading title={props.group.caption} addr={`${first()}:${last()}`} onClick={() => s.select(shown().pos)} />
      <div class="cell-switch" role="group" aria-label={`Which ${props.group.caption} to filter on`}>
        <For each={props.group.members}>
          {(m) => (
            <button
              aria-pressed={m === shown()}
              data-filtered={filtered(m) ? '' : undefined}
              onClick={() => setPicked(m.id)}
              title={filtered(m) ? `${m.label}: filtered` : m.label}
            >
              {m.id}
            </button>
          )}
        </For>
      </div>
      <SubjectValues subject={shown()} />
    </div>
  );
}

/** What a cell is called (its name, or the label beside it on the sheet), and where it is. */
function calledOf(subject: Subject, compiled: CompiledSheet): { title: string; addr: string | null } {
  const cell = compiled.cells.get(subject.id);
  const title = cell ? (cell.name ?? cell.caption) : null;
  return title ? { title, addr: subject.id } : { title: subject.label, addr: null };
}

function SubjectFilter(props: { subject: Subject }) {
  const s = useSheet();
  const called = () => calledOf(props.subject, s.run().compiled);
  return (
    <div class="cell-filter" data-addrs={props.subject.id} data-filtered={s.filters().has(props.subject.id) ? '' : undefined}>
      <Heading title={called().title} addr={called().addr} onClick={() => s.select(props.subject.pos)} />
      <SubjectValues subject={props.subject} />
    </div>
  );
}

/** A filter that is on, said in a few words: click to go to it, or the cross to take it off. */
/**
 * A filter that is on, as a chip: what it keeps, to go to it by (the cell, and its filter
 * in the Filters panel, opened if it is put away), or to take it off with.
 */
export function AppliedFilter(props: { subject: Subject }) {
  const s = useSheet();
  const goTo = (from: HTMLElement) => {
    s.select(props.subject.pos);
    setOpen('filters', true);
    requestAnimationFrame(() =>
      from
        .closest('.ambsheet')
        ?.querySelector(`.filters [data-addrs~="${CSS.escape(props.subject.id)}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
    );
  };
  const id = () => props.subject.id;
  const called = () => calledOf(props.subject, s.run().compiled);
  /** What it keeps: "true", "2,800, 3,700 +1", "7,525 to 20,025". */
  const keeps = () => {
    const filter = s.filters().get(id());
    if (!filter) return '';
    if (filter.kind === 'range') {
      const stats = s.summaries().get(id())?.stats;
      const lo = stats ? Math.max(stats.min, filter.min) : filter.min;
      const hi = stats ? Math.min(stats.max, filter.max) : filter.max;
      return `${printNumber(lo)} to ${printNumber(hi)}`;
    }
    const listed = s.summaries().get(id())?.values ?? valueCounts(s.view(), id());
    const values = listed.filter((v) => filter.keys.has(v.key));
    const named = values.slice(0, 2).map((v) => printValue(v.value) || '(empty)');
    const more = filter.keys.size - named.length;
    return named.join(', ') + (more > 0 ? ` +${more}` : '');
  };
  return (
    <span class="applied">
      <button class="go" onClick={(e) => goTo(e.currentTarget)} title={`Go to the filter on ${props.subject.label}`}>
        <span class="title">{called().title}</span> <b>{keeps()}</b>
      </button>
      <button
        class="remove"
        onClick={() => s.setFilter(id(), null)}
        aria-label={`Stop filtering on ${props.subject.label}`}
        title="Stop filtering on this"
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" />
        </svg>
      </button>
    </span>
  );
}

/** A filter's heading: what the cell is called, then where it is. Click it to go to the cell. */
function Heading(props: { title: string; addr: string | null; onClick: () => void }) {
  return (
    <button class="cell-filter-name" onClick={props.onClick} title="Go to this cell">
      <span class="title">{props.title}</span>
      <Show when={props.addr}>
        <span class="addr">{props.addr}</span>
      </Show>
    </button>
  );
}

/** The values of one cell to pick from, or the range to narrow. */
function SubjectValues(props: { subject: Subject }) {
  const s = useSheet();
  const addr = () => props.subject.id;
  const summary = () => s.summaries().get(addr());
  return (
    <Show when={summary()}>
      {(summary) => (
        <Show when={summary().values} fallback={<RangeFilter addr={addr()} summary={summary()} />}>
          <ValueList addr={addr()} summary={summary()} />
        </Show>
      )}
    </Show>
  );
}

/**
 * A cell's values as rows to pick from, the first few of them if there are many. (In the
 * details too, for a cell whose values are neither numbers to chart nor few enough to pile.)
 */
export function ValueList(props: { addr: string; summary: Summary }) {
  const s = useSheet();
  const [expanded, setExpanded] = createSignal(false);
  const values = () => props.summary.values!;
  // (a "show 1 more" would take as much room as the one value it hides)
  const folds = () => values().length > COLLAPSED_VALUES + 1;
  const shown = () => (expanded() || !folds() ? values() : values().slice(0, COLLAPSED_VALUES));
  /** The count of the most common value, whose bar is full: see ValueRow. (Of the matching scenarios found, when they were sought out.) */
  const most = () => Math.max(1, ...values().map((v) => (sought() ? v.passing : v.count)));
  const sought = () => s.filtering() && isFocused(s.view());
  return (
    <>
      {/* by index, so the rows stay put while new samples keep changing the counts */}
      <div class="value-options" role="group" onMouseLeave={() => s.setHover(null)}>
        <Index each={shown()}>{(v) => <ValueRow addr={props.addr} value={v()} n={props.summary.n} most={most()} />}</Index>
      </div>
      <Show when={folds()}>
        <button class="link more" onClick={() => setExpanded(!expanded())}>
          {expanded() ? 'Show less' : `+ Show ${values().length - COLLAPSED_VALUES} more`}
        </button>
      </Show>
    </>
  );
}

/**
 * One value to keep, with how common it is. The row is the control: point at it to see
 * the scenarios where the cell has that value, click it to keep only those (and any
 * others kept with it). Behind it, a bar as long as how common it is (the most common
 * value's is full), and inside that a stronger one for the scenarios that match the
 * filters: how the values compare is seen at a glance, without reading the numbers.
 */
function ValueRow(props: { addr: string; value: ValueCount; n: number; most: number }) {
  const s = useSheet();
  // When the matching scenarios were sought out (because a sample has too few of them),
  // they are a sample of their own: what is shown then is how common each value is among
  // them, the one thing they can tell. (Under "Straight flush? true", the hand is a
  // straight flush in all of them, not a high card in half.)
  const sought = () => s.filtering() && isFocused(s.view());
  const matching = () => (s.filtering() && !sought() ? props.value.passing / props.most : null);
  // Exact counts when every scenario was checked; shares of the sample otherwise. While
  // filtering, the matching ones first (the stronger bar), then out of how many in all
  // (the whole bar): two numbers for two bars, rather than one number for the wrong one.
  const sampled = () => s.run().mode === 'montecarlo';
  const print = (count: number) => (sampled() ? printPercent(count, props.n) : printNumber(count));
  const title = () => {
    if (sought()) return `In ${printPercent(props.value.passing, s.passing())} of the matching scenarios found`;
    const all = sampled()
      ? `${printPercent(props.value.count, props.n)} of the sampled scenarios`
      : `${printNumber(props.value.count)} of the ${printNumber(props.n)} scenarios`;
    return matching() === null
      ? `In ${all}`
      : `In ${all}; in ${sampled() ? printPercent(props.value.passing, props.n) + ' of them' : printNumber(props.value.passing)} that match the filters`;
  };
  const kept = () => s.isValueSelected(props.addr, props.value.key);
  const preview = () => s.hoverValues(props.addr, [props.value.value]);

  return (
    <button
      class="value-option"
      aria-pressed={kept()}
      data-out={s.outness(props.value.passing)}
      style={{
        '--share': ((sought() ? props.value.passing : props.value.count) / props.most).toFixed(3),
        '--matching': (sought() ? props.value.passing / props.most : (matching() ?? 0)).toFixed(3),
      }}
      onMouseEnter={preview}
      onFocus={preview}
      onBlur={() => s.setHover(null)}
      onClick={() => s.toggleValue(props.addr, props.value.value)}
    >
      <svg class="tick" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M2.5 6.5l2.25 2.25L9.5 3.75" />
      </svg>
      <span class="value">{printValue(props.value.value) || '(empty)'}</span>
      <span class="count" title={title()}>
        <Show
          when={matching() !== null}
          fallback={sought() ? printPercent(props.value.passing, s.passing()) : print(props.value.count)}
        >
          {print(props.value.passing)}
          <span class="of"> / {print(props.value.count)}</span>
        </Show>
      </span>
    </button>
  );
}

/** For cells with too many different numbers to list: a short histogram, to keep a range of. */
function RangeFilter(props: { addr: string; summary: Summary }) {
  const s = useSheet();
  // (only numbers can be charted; and a range that isn't finite can't be laid out along an axis)
  const numeric = () => {
    const stats = props.summary.stats;
    return stats !== null && stats !== undefined && Number.isFinite(stats.min) && Number.isFinite(stats.max);
  };
  const chart = createMemo(() => (numeric() ? histogram(s.view(), props.addr, 24) : null));

  return (
    <Show when={chart()} fallback={<ManyValues addr={props.addr} summary={props.summary} />}>
      {(chart) => (
        <div class="range-filter">
          <RangeChart addr={props.addr} data={chart()} height={34} />
        </div>
      )}
    </Show>
  );
}

/** A value rarer than this (a share of the scenarios) is not listed unless it is looked for. */
const RARE = 0.01;

/**
 * For cells with too many different values to list, that aren't numbers (cards, names,
 * hands): the most common few, as rows like any other values', and a box to find the rest
 * by what they say. Values that are kept stay listed, so that they can be let go of.
 */
function ManyValues(props: { addr: string; summary: Summary }) {
  const s = useSheet();
  const all = createMemo(() => valueCounts(s.view(), props.addr));
  const [query, setQuery] = createSignal('');
  const found = createMemo(() => {
    const q = query().trim().toLowerCase();
    const list = all();
    return q === '' ? list : list.filter((v) => (printValue(v.value) || '(empty)').toLowerCase().includes(q));
  });
  /**
   * Whether any value is common enough to be worth listing before anything is looked for:
   * of the 2.6M poker hands, the "most common" five are five hands that each turned up once.
   */
  const common = () => (all()[0]?.count ?? 0) >= props.summary.n * RARE;
  const searching = () => query().trim() !== '';
  const shown = () => {
    const top = common() || searching() ? found().slice(0, COLLAPSED_VALUES) : [];
    const filter = s.filters().get(props.addr);
    const kept = filter?.kind === 'values' ? all().filter((v) => filter.keys.has(v.key) && !top.includes(v)) : [];
    return [...top, ...kept];
  };
  const most = () => Math.max(1, all()[0]?.count ?? 1);
  const more = () => (common() || searching() ? found().length - Math.min(found().length, COLLAPSED_VALUES) : 0);

  return (
    <div class="many-values">
      <input
        class="value-search"
        type="search"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        placeholder={`Find one of ${printShort(all().length)} values`}
        aria-label={`Find a value of ${props.addr}`}
      />
      <div class="value-options" role="group" onMouseLeave={() => s.setHover(null)}>
        <Index each={shown()}>{(v) => <ValueRow addr={props.addr} value={v()} n={props.summary.n} most={most()} />}</Index>
      </div>
      <Show when={!common() && !searching()}>
        <div class="hint">Each one turns up in under 1% of the scenarios.</div>
      </Show>
      <Show when={found().length === 0}>
        <div class="hint">No value has “{query().trim()}” in it.</div>
      </Show>
      <Show when={more() > 0}>
        <div class="hint">and {printShort(more())} less common{query().trim() ? ' ones that match' : ''}</div>
      </Show>
    </div>
  );
}
