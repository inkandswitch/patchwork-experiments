// The status bar: how the sheet is being evaluated (and why), how far along that is,
// what is known about the scenarios that match the filters, who helped, and the
// controls for changing all that.
//
// What it says about the matching scenarios is one verdict, the best thing known about
// them, with what else there is to say beside it in a quieter voice: once they have been
// counted exactly, the count is the verdict and the estimate is retired. (Saying both
// with the same weight left the person to work out which to believe.)

import { For, Show, createSignal, onCleanup } from 'solid-js';
import { printCount, printNumber, printPercent, printShare } from '../lang/values';
import { EXHAUSTIVE_MAX_FORCED, type EvalMode } from '../model/run';
import { useSheet } from './state';

const MODES: { mode: EvalMode; label: string; title: string }[] = [
  {
    mode: 'auto',
    label: 'Auto',
    title: 'Check every scenario when there are few enough of them; otherwise sample.',
  },
  { mode: 'exhaustive', label: 'Exhaustive', title: 'Always check every scenario. Exact, but can be slow.' },
  { mode: 'montecarlo', label: 'Monte Carlo', title: 'Always sample scenarios at random. Approximate, but fast.' },
];

interface Verdict {
  /** The best thing known about the scenarios that match the filters. */
  text: string;
  /** What else there is to say about them, said more quietly. */
  aside?: string;
  title?: string;
  kind: 'exact' | 'estimate' | 'searching' | 'none';
}

/** A count in few characters: 100k, 2.6M. */
const compact = (n: number) =>
  !Number.isFinite(n)
    ? '∞'
    : n >= 1e9
      ? printCount(n)
      : n >= 1e6
        ? `${+(n / 1e6).toFixed(1)}M`
        : n >= 1e4
          ? `${Math.round(n / 1e3)}k`
          : printNumber(n);

const percent = (part: number, whole: number) => Math.floor((part / Math.max(1, whole)) * 100);

export function StatusBar() {
  const s = useSheet();
  const run = s.run;
  const sampling = () => run().mode === 'montecarlo';
  const progress = () => (run().target > 0 ? Math.min(1, run().n / run().target) : 1);
  const canEnumerate = () => !run().compiled.continuous && run().compiled.cardinality <= EXHAUSTIVE_MAX_FORCED;
  /** The exact count, once it has got under way (before that it would only say 0%). */
  const exact = () => {
    const e = s.exact();
    return e && (e.done || e.checked > 0) ? e : null;
  };
  /** What to add while the exact count is going on. */
  const counting = () => {
    const e = exact();
    return e && !e.done ? `counting exactly… ${percent(e.checked, e.cardinality)}%` : null;
  };

  const summary = () => {
    const r = run();
    const total = r.compiled.cardinality;
    // (shorter when there is a verdict beside it, which matters more: the numbers in full are in its tooltip)
    if (sampling()) {
      return s.filtering() || s.focus()
        ? `${compact(r.n)} of ${compact(total)} sampled`
        : `${printNumber(r.n)} of ${printCount(total)} scenarios sampled`;
    }
    if (!r.done) return `${printNumber(r.n)} of ${printCount(total)} scenarios`;
    return total === 1 ? '1 scenario' : `all ${printCount(total)} scenarios`;
  };

  /** Why the sheet is evaluated the way it is. */
  const reason = () =>
    exact()
      ? `There are ${printCount(run().compiled.cardinality)} scenarios: too many to show them all, but few enough to count the ones that match the filters, which is done in the background.`
      : run().reason;

  /** What is known about the scenarios that match the filters (null: there are no filters). */
  const verdict = (): Verdict | null => {
    const count = exact();
    if (count?.done) {
      const of = printCount(count.cardinality);
      const found = s.focus()?.phase === 'sampling' ? s.scenarioCount() : s.passing();
      return {
        kind: 'exact',
        text:
          count.matching === 0
            ? `None of the ${of} scenarios match the filters`
            : `Exactly ${printNumber(count.matching)} of ${of} scenarios match (${printShare(count.matching / count.cardinality)})`,
        aside:
          count.matching === 0 || found === 0
            ? undefined
            : found >= count.matching
              ? 'all of them to step through'
              : `${printNumber(found)} of them found to step through`,
        title:
          'Every scenario was checked against the filters, so this is the true number.' +
          (found > 0 && found < count.matching
            ? ` The ${printNumber(found)} that One at a time steps through are the different ones that sampling found.`
            : ''),
      };
    }

    const focus = s.focus();
    if (focus?.phase === 'searching') {
      return {
        kind: 'searching',
        text: 'Searching for scenarios that match the filters…',
        aside: `step ${focus.levels + 1}, ${printNumber(focus.evaluations)} tried`,
        title:
          'Too few of the sampled scenarios match, so Ambsheets is homing in on ones that do, a step at a time: each step keeps the scenarios that come closest to matching and varies them.',
      };
    }
    if (focus?.phase === 'failed') {
      return {
        kind: 'none',
        text: 'No matching scenarios found',
        aside: `${printNumber(focus.evaluations)} tried`,
        title:
          `Ambsheets went looking for scenarios that match the filters (${printNumber(focus.evaluations)} tries) without finding any. ` +
          'They may not exist. Or the filters may give it nothing to home in on: a filter on text, or on a true/false cell that is not built from comparisons, is only met by chance.',
      };
    }
    if (focus?.phase === 'sampling') {
      const error = Math.round(focus.relativeError * 100);
      // The search finds the same scenario again and again when only a few match (there are
      // 40 straight flushes, and it finds 20,000). Once it is done, say how many it found that
      // are different: that is the real measure of its variety. (Worked out only then, since
      // it means comparing every scenario found with the others.)
      const found = s.passing();
      const different = focus.done ? s.scenarioCount() : found;
      const repeats = different < found;
      return {
        kind: 'estimate',
        text: `About ${printShare(focus.probability)} scenarios match`,
        aside: [
          (repeats ? `${printNumber(different)} different ones found` : `${printNumber(found)} found`) +
            (!repeats && focus.acceptance < 0.02 ? ', little variety' : ''),
          counting(),
        ]
          .filter(Boolean)
          .join(' · '),
        title:
          `Too few of the sampled scenarios match, so these were sought out (${printNumber(focus.evaluations)} scenarios tried, in ${focus.levels} steps). ` +
          `The estimate of how many match is rough: give or take ${Math.max(error, 5)}% or more. ` +
          (repeats
            ? `Of the ${printNumber(found)} scenarios found, ${printNumber(different)} are different: the rest are those same ones, found again. Step through the different ones with One at a time.`
            : `Consecutive scenarios resemble each other; ${Math.round(focus.acceptance * 100)}% of the attempts to vary them succeeded.`),
      };
    }
    if (!s.filtering()) return null;
    if (s.passing() === 0 && sampling()) {
      return s.focusEnabled() && s.filters().size > 0
        ? {
            kind: 'searching',
            text: 'None in the sample so far',
            aside: [run().done ? 'about to search for some' : 'they are searched for once it is drawn', counting()]
              .filter(Boolean)
              .join(' · '),
            title: 'When too few of the sampled scenarios match the filters, Ambsheets searches for ones that do (Seek matches).',
          }
        : { kind: 'none', text: 'None of the sample match the filters', aside: counting() ?? undefined };
    }
    return {
      kind: 'estimate',
      text: `${printNumber(s.passing())} match the filters (${printPercent(s.passing(), run().n)})`,
      aside: counting() ?? undefined,
    };
  };

  /** Who helped with the work the verdict is about, if anyone did. */
  const credit = () => {
    const count = exact();
    const focus = s.focus();
    const [work, helped, verb] =
      count?.done && count.helped > 0
        ? (['exact', count.helped, 'checked'] as const)
        : focus && focus.helped > 0
          ? (['focus', focus.helped, 'found'] as const)
          : (['run', run().helped, 'drawn'] as const);
    if (helped <= 0) return null;
    const { cores, others } = s.helpers(work, helped);
    return {
      cores,
      others,
      verb,
      title:
        `Of the scenarios ${verb} for this, ${printNumber(helped)} were ${verb} elsewhere: ` +
        [
          cores > 0 ? `${printNumber(cores)} by this machine's other cores` : null,
          others > 0 ? `${printNumber(others)} through sharing, by the machines that share this sheet's work` : null,
        ]
          .filter(Boolean)
          .join(', and ') +
        '.',
    };
  };

  /** What a screen reader is told: only when an answer arrives, not as it is worked on. */
  const announcement = () => {
    const v = verdict();
    return v && (v.kind === 'exact' || (v.kind === 'estimate' && s.focus()?.done)) ? v.text : '';
  };

  return (
    <footer class="status">
      <div class="story">
        <span class="mode" data-mode={run().mode} title={reason()}>
          {sampling() ? 'Monte Carlo' : 'Exhaustive'}
        </span>
        <span class="summary" title={`${printNumber(run().n)} of ${printCount(run().compiled.cardinality)} scenarios ${sampling() ? 'sampled' : 'checked'}. ${reason()}`}>
          {summary()}
        </span>
        <Show when={!run().done}>
          <span class="progress" role="progressbar" aria-valuenow={Math.round(progress() * 100)}>
            <span style={{ width: progress() * 100 + '%' }} />
          </span>
        </Show>
        <Show when={verdict()}>
          {(v) => (
            <span class="verdict" data-kind={v().kind} title={v().title}>
              <span class="verdict-text">{v().text}</span>
              <Show when={v().aside}>
                <span class="aside">{v().aside}</span>
              </Show>
            </span>
          )}
        </Show>
        <Show when={credit()?.cores}>
          {/* (what other people did is said by the sharing switch, which always has room for it) */}
          <span class="credit" title={credit()!.title}>
            {credit()!.verb} {printNumber(credit()!.cores)} on other cores
          </span>
        </Show>
        <span class="reason" title={reason()}>
          {reason()}
        </span>
        <span class="visually-hidden" aria-live="polite">
          {announcement()}
        </span>
      </div>

      <div class="controls">
        <ShareControl credit={credit()} />
        <Show when={sampling()}>
          <span class="group">
            <Show when={s.filters().size > 0}>
              <button
                data-on={s.focusEnabled() ? '' : undefined}
                aria-pressed={s.focusEnabled()}
                title="When few of the sampled scenarios match the filters, search for ones that do."
                onClick={() => s.setFocusEnabled(!s.focusEnabled())}
              >
                Seek matches
              </button>
            </Show>
            <select
              title="How many scenarios to sample"
              value={s.samples()}
              onChange={(e) => s.setEvaluation({ samples: Number(e.currentTarget.value) })}
            >
              <For each={[...new Set([...s.sampleSizes, s.samples()])].sort((a, b) => a - b)}>
                {(size) => <option value={size}>{printNumber(size)} samples</option>}
              </For>
            </select>
            <button disabled={!run().done} onClick={s.sampleMore} title="Draw more samples, adding to the ones so far">
              More
            </button>
            <button onClick={s.resample} title="Start over with different random samples">
              Resample
            </button>
          </span>
        </Show>
        <span class="segmented" role="group" aria-label="Evaluation">
          <For each={MODES}>
            {({ mode, label, title }) => (
              <button
                data-on={s.mode() === mode ? '' : undefined}
                aria-pressed={s.mode() === mode}
                disabled={mode === 'exhaustive' && !canEnumerate()}
                title={
                  mode === 'exhaustive' && !canEnumerate()
                    ? run().compiled.continuous
                      ? 'This model has continuous values, so its scenarios cannot be checked one by one.'
                      : `This model has too many scenarios to check one by one (the limit is ${printCount(EXHAUSTIVE_MAX_FORCED)}).` +
                        (exact() ? ' The ones that match the filters are still counted exactly.' : '')
                    : title
                }
                onClick={() => s.setEvaluation({ mode })}
              >
                {label}
              </button>
            )}
          </For>
        </span>
      </div>
    </footer>
  );
}

/** Two people, drawn: for what has to do with other people's machines. */
function PeopleIcon() {
  return (
    <svg class="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="6" cy="5.2" r="2.4" fill="none" stroke="currentColor" stroke-width="1.4" />
      <path
        d="M1.8 13.4c.5-2.4 2.2-3.8 4.2-3.8s3.7 1.4 4.2 3.8"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
      />
      <circle cx="11.2" cy="5.8" r="1.9" fill="none" stroke="currentColor" stroke-width="1.3" />
      <path d="M11.6 9.7c1.5.2 2.4 1.4 2.7 3.1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
    </svg>
  );
}

const people = (n: number) => (n === 1 ? '1 other' : `${n} others`);

/**
 * The control for sharing this sheet's work with the other people who have it open. It
 * is only there where the host has such a thing: in Patchwork, where the Tasks package is
 * installed (see sharing.ts).
 *
 * Joining lends this browser to the others, so it is asked about first, in words (after
 * that, this browser remembers, for this sheet, and it is not asked again until it is
 * turned off). Who else is at it is shown whether or not this browser has joined, and a
 * failure is said next to the switch, not hidden in its tooltip.
 */
function ShareControl(props: { credit: { others: number; verb: string; title: string } | null }) {
  const { sharing } = useSheet();
  const [asking, setAsking] = createSignal(false);
  /** The problem that was last put away (it is shown again if there is a new one). */
  const [dismissed, setDismissed] = createSignal<string | null>(null);
  let group: HTMLSpanElement | undefined;

  const label = () => {
    const n = sharing.others();
    if (sharing.on()) return n === 0 ? 'Sharing · nobody else yet' : `Sharing with ${people(n)}`;
    return n === 0 ? 'Share the work' : `Join ${people(n)} sharing the work`;
  };
  const title = () =>
    sharing.on()
      ? `This sheet's searches and counts are shared with the others who have it open and have turned this on${
          sharing.others() > 0 ? ` (${people(sharing.others())} right now)` : ''
        }. While it is open here, this browser does pieces of their work too. Click to stop.`
      : 'Share the work of this sheet with the others who have it open.';

  const join = () => {
    setAsking(false);
    sharing.turnOn();
  };
  const onClick = () => (sharing.on() ? sharing.turnOff() : setAsking(!asking()));

  // (the question goes away on Escape, or on a click anywhere else)
  const away = (e: Event) => {
    if (!asking() || !group) return;
    if (e instanceof KeyboardEvent ? e.key === 'Escape' : !group.contains(e.target as Node)) setAsking(false);
  };
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', away, true);
  onCleanup(() => {
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', away, true);
  });

  return (
    <Show when={sharing.available()}>
      <span class="group share" ref={group}>
        <Show when={sharing.problem() !== dismissed() && sharing.problem()}>
          {(problem) => (
            <div class="share-note share-problem" role="alert">
              <p>
                <b>Couldn’t share the work.</b> {problem()}
              </p>
              <div class="buttons">
                <button class="primary" onClick={join}>
                  Try again
                </button>
                <button onClick={() => setDismissed(problem())}>Dismiss</button>
              </div>
            </div>
          )}
        </Show>
        <Show when={props.credit?.others}>
          <span class="credit by-others" title={props.credit!.title}>
            {printNumber(props.credit!.others)} {props.credit!.verb} by others
          </span>
        </Show>
        <button
          class="sharing"
          data-on={sharing.on() ? '' : undefined}
          data-others={sharing.others() > 0 ? '' : undefined}
          aria-pressed={sharing.on()}
          aria-expanded={sharing.on() ? undefined : asking()}
          title={title()}
          onClick={onClick}
        >
          <PeopleIcon />
          <span>{label()}</span>
        </button>
        <Show when={asking()}>
          <div class="share-note" role="dialog" aria-label="Share the work">
            <p>
              Others who have this sheet open and share it will do pieces of its searches and counts for you. In
              return, while the sheet is open here, this browser does pieces of theirs.
            </p>
            <p class="small">
              Only the work is shared: the sheet itself, and pieces of its scenarios. It stops when you close the sheet,
              and starts again when you open it, until you turn it off.
            </p>
            <div class="buttons">
              <button class="primary" onClick={join}>
                Share while it’s open
              </button>
              <button onClick={() => setAsking(false)}>Not now</button>
            </div>
          </div>
        </Show>
      </span>
    </Show>
  );
}
