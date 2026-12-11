// The answer: the line above the grid that says what the filters are and what is known
// about the scenarios that match them. "Straight flush? true → Exactly 40 of 2.6M match
// (1 in 65k) · 33 of them found". The question asked of the sheet and its answer are one
// thing, in one place, in words; how it is known is a click away, said in full, not in a
// tooltip. (It used to be a fragment at the bottom of the window, beside the machinery.)
//
// What it says is one verdict, the best thing known, with what else there is to say beside
// it in a quieter voice: once the matching scenarios have been counted exactly, the count
// is the verdict and the estimate is retired. (Saying both with the same weight left the
// person to work out which to believe.)

import { For, Show, createSignal } from 'solid-js';
import { printCount, printNumber, printPercent, printShare, printShort } from '../lang/values';
import { AppliedFilter } from './FiltersPanel';
import { useSheet } from './state';

export interface Verdict {
  /** The best thing known about the scenarios that match the filters. */
  text: string;
  /** What else there is to say about them, said more quietly. */
  aside?: string;
  /** How it is known, in full. */
  title?: string;
  kind: 'exact' | 'estimate' | 'searching' | 'none';
}

/** What is known about the scenarios that match the filters, for the answer line and the status bar. */
export function useVerdict() {
  const s = useSheet();
  const run = s.run;
  const sampling = () => run().mode === 'montecarlo';
  /** The exact count, once it has got under way (before that it would only say 0%). */
  const exact = () => {
    const e = s.exact();
    return e && (e.done || e.checked > 0) ? e : null;
  };
  /** How far the exact count has got, while it is going on (a meter: words would crowd out the verdict). */
  const counting = () => {
    const e = exact();
    return e && !e.done ? e.checked / Math.max(1, e.cardinality) : null;
  };

  /** What is known about the scenarios that match the filters (null: there are no filters). */
  const verdict = (): Verdict | null => {
    const count = exact();
    if (count?.done) {
      const of = printShort(count.cardinality);
      const found = s.focus()?.phase === 'sampling' ? s.scenarioCount() : s.passing();
      return {
        kind: 'exact',
        text:
          count.matching === 0
            ? `None of the ${of} scenarios match`
            : `Exactly ${printShort(count.matching)} of ${of} match (${printShare(count.matching / count.cardinality)})`,
        aside:
          count.matching === 0 || found === 0
            ? undefined
            : found >= count.matching
              ? 'all of them found'
              : `${printShort(found)} of them found`,
        title:
          `Exactly ${printNumber(count.matching)} of the ${printCount(count.cardinality)} scenarios match the filters. ` +
          'Every scenario was checked against them, so this is the true number.' +
          (found > 0 && found < count.matching
            ? ` Of those, ${printNumber(found)} were found, and One at a time steps through them. (Finding them is sampling at random, so some can be missed; the count checks every scenario.)`
            : ''),
      };
    }

    const focus = s.focus();
    if (focus?.phase === 'searching') {
      return {
        kind: 'searching',
        text: 'Searching for matches…',
        aside: `${printShort(focus.evaluations)} scenarios tried`,
        title:
          'Too few of the sampled scenarios match, so Ambsheets is homing in on ones that do, a step at a time: each step keeps the scenarios that come closest to matching, and varies them.',
      };
    }
    if (focus?.phase === 'failed') {
      return {
        kind: 'none',
        text: 'No matching scenarios found',
        aside: `${printShort(focus.evaluations)} tried`,
        title:
          `Ambsheets went looking for scenarios that match the filters (${printNumber(focus.evaluations)} tries) without finding any. ` +
          'They may not exist. Or the filters may give it nothing to home in on: a filter on text, or on a true/false cell that is not built from comparisons, is only met by chance.',
      };
    }
    if (focus?.phase === 'sampling') {
      const error = Math.round(focus.relativeError * 100);
      // The search finds the same scenario again and again when only a few match (there are
      // 40 straight flushes, and it finds 20,000). Once it is done, say how many it found that
      // are different: that is the real measure of what it found. (Worked out only then, since
      // it means comparing every scenario found with the others.)
      const found = s.passing();
      const different = focus.done ? s.scenarioCount() : found;
      const repeats = different < found;
      return {
        kind: 'estimate',
        text: `About ${printShare(focus.probability)} match`,
        aside: `${printShort(repeats ? different : found)} found` + (!repeats && focus.acceptance < 0.02 ? ', many of them near-duplicates' : ''),
        title:
          `Too few of the sampled scenarios match, so matching ones were searched for (${printNumber(focus.evaluations)} scenarios tried, in ${focus.levels} steps). ` +
          `The estimate of how many match is rough: give or take ${Math.max(error, 5)}% or more. ` +
          (repeats
            ? `Of the ${printNumber(found)} scenarios found, ${printNumber(different)} are different: the rest are those same ones, found again. Step through the different ones with One at a time.`
            : `Scenarios found one after another resemble each other: only ${Math.round(focus.acceptance * 100)}% of the attempts to vary them succeeded.`),
      };
    }
    if (!s.filtering()) return null;
    const [passing, n] = [s.passing(), run().n];
    if (passing === 0 && sampling()) {
      return s.focusEnabled() && s.filters().size > 0
        ? {
            kind: 'searching',
            text: 'None in the sample so far',
            aside: run().done ? 'searching next' : 'will search next',
            title:
              'When too few of the sampled scenarios match the filters, Ambsheets searches for ones that do. (That can be turned off, behind the button at the bottom right.)',
          }
        : { kind: 'none', text: 'None of the sample match' };
    }
    if (passing === 0) return { kind: 'none', text: `None of the ${printShort(n)} scenarios match` };
    return sampling()
      ? {
          kind: 'estimate',
          text: `About ${printPercent(passing, n)} match`,
          aside: `${printShort(passing)} of the ${printShort(n)} sampled`,
          title: `Of the ${printNumber(n)} scenarios sampled at random, ${printNumber(passing)} match the filters. The share of all the scenarios that match is about the same, give or take a little: the more are sampled, the less.`,
        }
      : {
          kind: 'exact',
          text: `${printNumber(passing)} of ${printNumber(n)} match (${printPercent(passing, n)})`,
          title: `Every one of the ${printNumber(n)} scenarios was checked against the filters, so this is the true number.`,
        };
  };

  /** What a screen reader is told: only when an answer arrives, not as it is worked on. */
  const announcement = () => {
    const v = verdict();
    return v && (v.kind === 'exact' || (v.kind === 'estimate' && s.focus()?.done)) ? v.text : '';
  };

  return { exact, counting, verdict, announcement };
}

export function Answer() {
  const s = useSheet();
  const { verdict, counting, announcement } = useVerdict();
  const active = () => s.run().compiled.subjects.filter((subject) => s.filters().has(subject.id));
  const [why, setWhy] = createSignal(false);

  return (
    <>
      <Show when={active().length > 0 || verdict()}>
        <div class="answer" data-kind={verdict()?.kind}>
          <div class="answer-line">
            <Show when={active().length > 0}>
              <span class="applied-filters">
                <For each={active()}>{(subject) => <AppliedFilter subject={subject} />}</For>
              </span>
              <span class="arrow" aria-hidden="true">
                →
              </span>
            </Show>
            <Show when={verdict()}>
              {(v) => (
                <>
                  <span class="answer-text">{v().text}</span>
                  <Show when={v().aside}>
                    <span class="aside">{v().aside}</span>
                  </Show>
                  <Show when={counting() !== null}>
                    <span
                      class="progress counting"
                      role="progressbar"
                      aria-label="Counting exactly"
                      aria-valuenow={Math.floor(counting()! * 100)}
                      title={`Counting the matching scenarios exactly, one by one: ${Math.floor(counting()! * 100)}% done`}
                    >
                      <span style={{ width: counting()! * 100 + '%' }} />
                    </span>
                  </Show>
                  <Show when={v().kind === 'none' && s.filters().size > 0}>
                    <button class="link" onClick={s.clearFilters}>
                      Clear the filters
                    </button>
                  </Show>
                  <Show when={v().title}>
                    <button class="link why" aria-expanded={why()} onClick={() => setWhy(!why())}>
                      {why() ? 'Less' : 'How do we know?'}
                    </button>
                  </Show>
                </>
              )}
            </Show>
          </div>
          <Show when={why() && verdict()?.title}>
            <p class="answer-why">{verdict()!.title}</p>
          </Show>
        </div>
      </Show>
      <span class="visually-hidden" aria-live="polite">
        {announcement()}
      </span>
    </>
  );
}
