// The filters panel: everything that has more than one value, split into inputs (the
// ambs, whether they are a cell of their own or written inside a formula) and outputs
// (the formulas that depend on them). Checking values, or narrowing a
// range, keeps only the scenarios that match, and everything else on the sheet shows
// which of its values are still possible.

import { For, Index, Show, createMemo, createSignal } from 'solid-js';
import { printNumber, printPercent, printValue } from '../lang/values';
import type { Subject } from '../model/compile';
import { isRangeValued, type Summary, type ValueCount } from '../model/analysis';
import { isOpen, setOpen } from './layout';
import { RangeSlider } from './RangeSlider';
import { useSheet } from './state';

const COLLAPSED_VALUES = 5;

export function FiltersPanel() {
  const s = useSheet();
  // The filters that are on come first, under a heading of their own: on a sheet with
  // dozens of cells that vary, the one the sheet is filtered on could otherwise be a long
  // scroll down, out of sight of the "1 active" that says it is there.
  const filtered = (subject: Subject) => s.filters().has(subject.id);
  const active = () => s.run().compiled.subjects.filter(filtered);
  const inputs = () => s.run().compiled.subjects.filter((subject) => subject.isAmb && !filtered(subject));
  const outputs = createMemo(() =>
    s.run().compiled.subjects.filter((subject) => {
      if (subject.isAmb || filtered(subject) || isRangeValued(s.run(), subject.id)) return false;
      const summary = s.summaries().get(subject.id);
      return summary !== undefined && (summary.values === null || summary.values.length > 1);
    }),
  );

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
              No cell has more than one value yet. Type an amb like <code>{'{500, 1200}'}</code> into a cell.
            </p>
          }
        >
          <Show when={active().length > 0}>
            <h3>Filtering on</h3>
            <For each={active()}>{(subject) => <SubjectFilter subject={subject} />}</For>
          </Show>
          <Show when={inputs().length > 0}>
            <h3>Inputs</h3>
            <For each={inputs()}>{(subject) => <SubjectFilter subject={subject} />}</For>
          </Show>
          <Show when={outputs().length > 0}>
            <h3>Outputs</h3>
            <For each={outputs()}>{(subject) => <SubjectFilter subject={subject} />}</For>
          </Show>
        </Show>
      </div>
    </aside>
  );
}

function SubjectFilter(props: { subject: Subject }) {
  const s = useSheet();
  const addr = () => props.subject.id;
  const summary = () => s.summaries().get(addr());
  const [expanded, setExpanded] = createSignal(false);
  const values = () => summary()?.values ?? null;
  // (a "show 1 more" would take as much room as the one value it hides)
  const folds = () => values()!.length > COLLAPSED_VALUES + 1;
  const shown = () => (expanded() || !folds() ? values()! : values()!.slice(0, COLLAPSED_VALUES));

  return (
    <div class="cell-filter" data-filtered={s.filters().has(addr()) ? '' : undefined}>
      <button class="cell-filter-name" onClick={() => s.select(props.subject.pos)} title="Select this cell">
        {props.subject.label}
      </button>
      <Show when={summary()}>
        {(summary) => (
          <Show when={values()} fallback={<RangeFilter addr={addr()} summary={summary()} />}>
            {/* by index, so the checkboxes stay put while new samples keep changing the counts */}
            <Index each={shown()}>{(v) => <ValueCheckbox addr={addr()} value={v()} n={summary().n} />}</Index>
            <Show when={folds()}>
              <button class="link" onClick={() => setExpanded(!expanded())}>
                {expanded() ? 'Show less' : `+ Show ${values()!.length - COLLAPSED_VALUES} more`}
              </button>
            </Show>
          </Show>
        )}
      </Show>
    </div>
  );
}

function ValueCheckbox(props: { addr: string; value: ValueCount; n: number }) {
  const s = useSheet();
  // Exact counts when every scenario was checked; shares of the sample otherwise.
  const share = () =>
    s.run().mode === 'montecarlo' ? printPercent(props.value.count, props.n) : printNumber(props.value.count);

  return (
    <label class="value-option" data-out={props.value.passing === 0 ? '' : undefined}>
      <input
        type="checkbox"
        checked={s.isValueSelected(props.addr, props.value.key)}
        onChange={() => s.toggleValue(props.addr, props.value.value)}
      />
      <span class="value">{printValue(props.value.value) || '(empty)'}</span>
      <span class="count">{share()}</span>
    </label>
  );
}

/** For cells with too many distinct values to list: filter on a range of numbers. */
function RangeFilter(props: { addr: string; summary: Summary }) {
  const s = useSheet();
  // (a range that isn't finite can't be laid out along a slider)
  const stats = () => {
    const stats = props.summary.stats;
    return stats && Number.isFinite(stats.min) && Number.isFinite(stats.max) ? stats : null;
  };
  const filter = () => {
    const f = s.filters().get(props.addr);
    return f?.kind === 'range' ? f : null;
  };
  const lo = () => Math.max(stats()!.min, filter()?.min ?? -Infinity);
  const hi = () => Math.min(stats()!.max, filter()?.max ?? Infinity);

  return (
    <Show when={stats()} fallback={<div class="hint">many values</div>}>
      <div class="range-filter">
        <div class="range-labels">
          <span>{printNumber(lo())}</span>
          <span>{printNumber(hi())}</span>
        </div>
        <RangeSlider
          min={stats()!.min}
          max={stats()!.max}
          lo={lo()}
          hi={hi()}
          onChange={(min, max) =>
            s.setFilter(
              props.addr,
              min <= stats()!.min && max >= stats()!.max ? null : { kind: 'range', min, max },
            )
          }
        />
      </div>
    </Show>
  );
}
