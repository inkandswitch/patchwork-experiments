// The status bar: how the sheet is being evaluated (and why), how far along that is, who
// helped, and the controls for changing all that. (What is known about the scenarios
// that match the filters, the answer, has a line of its own above the grid: Answer.tsx.)

import { For, Show, createSignal, onCleanup } from 'solid-js';
import { printCount, printNumber, printPercent, printShare, printShort } from '../lang/values';
import { EXHAUSTIVE_MAX_FORCED, type EvalMode } from '../model/run';
import { useVerdict } from './Answer';
import { useSheet } from './state';

const MODES: { mode: EvalMode; label: string; doc: string }[] = [
  {
    mode: 'auto',
    label: 'Auto',
    doc: 'Every scenario when there are few enough to check quickly, a random sample when there are not.',
  },
  { mode: 'exhaustive', label: 'Every scenario', doc: 'Exact. Can be slow.' },
  { mode: 'montecarlo', label: 'A random sample', doc: 'Quick. The numbers are estimates.' },
];

const percent = (part: number, whole: number) => Math.floor((part / Math.max(1, whole)) * 100);

export function StatusBar() {
  const s = useSheet();
  const run = s.run;
  const sampling = () => run().mode === 'montecarlo';
  const progress = () => (run().target > 0 ? Math.min(1, run().n / run().target) : 1);
  const canEnumerate = () => !run().compiled.continuous && run().compiled.cardinality <= EXHAUSTIVE_MAX_FORCED;
  const { exact, verdict } = useVerdict();

  const summary = () => {
    const r = run();
    const total = r.compiled.cardinality;
    // (short, to leave the room to the verdict: the numbers in full are in its tooltip)
    if (sampling())
      return r.n > total && !r.compiled.continuous
        ? `${printShort(r.n)} samples of ${printShort(total)} scenarios`
        : `${printShort(r.n)} of ${printShort(total)} sampled`;
    if (!r.done) return `${printShort(r.n)} of ${printShort(total)} checked`;
    return total === 1 ? (r.compiled.ambs.length === 0 ? 'Nothing varies yet' : '1 scenario') : `all ${printShort(total)} scenarios`;
  };

  /** Why the sheet is evaluated the way it is. */
  const reason = () =>
    exact()
      ? `There are ${printCount(run().compiled.cardinality)} scenarios: too many to show them all, but few enough to count the ones that match the filters, which is done in the background.`
      : run().reason;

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
          cores > 0 ? `${printNumber(cores)} by this computer's other cores (that needs no sharing: nothing leaves this computer)` : null,
          others > 0 ? `${printNumber(others)} by the people this sheet's work is shared with` : null,
        ]
          .filter(Boolean)
          .join(', and ') +
        '.',
    };
  };

  return (
    <footer class="status">
      <div class="story">
        <span class="summary" title={`${printNumber(run().n)} of ${printCount(run().compiled.cardinality)} scenarios ${sampling() ? 'sampled' : 'checked'}. ${reason()}`}>
          {summary()}
        </span>
        <Show when={!run().done}>
          <span class="progress" role="progressbar" aria-valuenow={Math.round(progress() * 100)}>
            <span style={{ width: progress() * 100 + '%' }} />
          </span>
        </Show>
        <Show when={credit()?.cores}>
          {/* (what other people did is said by the sharing switch, which always has room for it) */}
          <span class="credit" title={credit()!.title}>
            {printShort(credit()!.cores)} {credit()!.verb} by this computer’s other cores
          </span>
        </Show>
        <span class="reason" title={reason()}>
          {reason()}
        </span>
      </div>

      <div class="controls">
        <ShareControl credit={credit()} />
        <EvaluationControl reason={reason()} about={verdict()?.title} canEnumerate={canEnumerate()} counted={exact() !== null} />
      </div>
    </footer>
  );
}

/**
 * A popover's open state, shut on Escape or on a pointer going down anywhere outside
 * `group()`.
 */
function usePopover(group: () => HTMLElement | undefined) {
  const [open, setOpen] = createSignal(false);
  const away = (e: Event) => {
    const g = group();
    if (!open() || !g) return;
    if (e instanceof KeyboardEvent ? e.key === 'Escape' : !g.contains(e.target as Node)) setOpen(false);
  };
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', away, true);
  onCleanup(() => {
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', away, true);
  });
  return [open, setOpen] as const;
}

let popovers = 0;

/**
 * How the scenarios are worked out, said in words on one button ("Auto: a sample"), and
 * everything to do with it behind it: why it is done that way, the other ways, and for a
 * sample, its size and the buttons for more or different ones. (They used to be four
 * controls and a segmented switch along the bar, crowding out the answer.)
 */
function EvaluationControl(props: { reason: string; about?: string; canEnumerate: boolean; counted: boolean }) {
  const s = useSheet();
  let group: HTMLSpanElement | undefined;
  const [open, setOpen] = usePopover(() => group);
  const name = `ambsheet-mode-${++popovers}`;
  const sampling = () => s.run().mode === 'montecarlo';
  const way = () => (sampling() ? 'a sample' : 'every scenario');
  const label = () => (s.mode() === 'auto' ? `Auto: ${way()}` : sampling() ? 'A random sample' : 'Every scenario');
  const compiled = () => s.run().compiled;
  /** Why a way can't be picked, if it can't. */
  const whyNot = (mode: EvalMode): string | null => {
    if (mode === 'exhaustive' && !props.canEnumerate)
      return compiled().continuous
        ? 'Not here: some values are continuous, so there are infinitely many scenarios.'
        : `Not here: there are more than ${printCount(EXHAUSTIVE_MAX_FORCED)} scenarios.` +
            (props.counted ? ' The ones that match the filters are still counted exactly.' : '');
    // (a sample of six scenarios is six scenarios drawn again and again: only less exact)
    if (mode === 'montecarlo' && !compiled().continuous && compiled().cardinality <= s.samples())
      return `Not here: with only ${printCount(compiled().cardinality)} scenarios, checking every one is exact and as quick.`;
    return null;
  };

  return (
    <span class="group evaluation" ref={group}>
      <button
        class="evaluation-button"
        aria-haspopup="dialog"
        aria-expanded={open()}
        title="How the scenarios are worked out, and why"
        onClick={() => setOpen(!open())}
      >
        {label()}
        <svg class="caret" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path d="M2 6.5l3-3 3 3" />
        </svg>
      </button>
      <Show when={open()}>
        <div class="share-note evaluation-note" role="dialog" aria-label="How the scenarios are worked out">
          <p>{props.reason}</p>
          <div class="modes" role="radiogroup" aria-label="How to work out the scenarios">
            <For each={MODES}>
              {({ mode, label, doc }) => (
                <label class="mode" data-disabled={whyNot(mode) && s.mode() !== mode ? '' : undefined}>
                  <input
                    type="radio"
                    name={name}
                    checked={s.mode() === mode}
                    disabled={whyNot(mode) !== null && s.mode() !== mode}
                    onChange={() => s.setEvaluation({ mode })}
                  />
                  <span>
                    <b>{label}</b>
                    <Show when={mode === 'auto' && s.mode() === 'auto'}>
                      <span class="picked"> (now: {way()})</span>
                    </Show>
                    <span class="doc">{whyNot(mode) ?? doc}</span>
                  </span>
                </label>
              )}
            </For>
          </div>
          <Show when={sampling()}>
            <div class="sample-row">
              <label>
                Sample{' '}
                <select value={s.samples()} onChange={(e) => s.setEvaluation({ samples: Number(e.currentTarget.value) })}>
                  <For each={[...new Set([...s.sampleSizes, s.samples()])].sort((a, b) => a - b)}>
                    {(size) => <option value={size}>{printShort(size)} scenarios</option>}
                  </For>
                </select>
              </label>
              <button disabled={!s.run().done} onClick={s.sampleMore} title="Draw more, adding to the ones so far">
                More
              </button>
              <button onClick={s.resample} title="Start over with a different sample">
                Resample
              </button>
            </div>
            <Show when={s.filters().size > 0}>
              <label class="check">
                <input type="checkbox" checked={s.focusEnabled()} onChange={(e) => s.setFocusEnabled(e.currentTarget.checked)} />
                <span>When too few of the sample match the filters, search for scenarios that do</span>
              </label>
            </Show>
          </Show>
          <Show when={props.about}>
            <p class="small">{props.about}</p>
          </Show>
        </div>
      </Show>
    </span>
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
  let group: HTMLSpanElement | undefined;
  const [asking, setAsking] = usePopover(() => group);
  /** The problem that was last put away (it is shown again if there is a new one). */
  const [dismissed, setDismissed] = createSignal<string | null>(null);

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

  // (the question goes away on Escape, or on a click anywhere else: see usePopover)
  return (
    <Show when={sharing.available()}>
      <span class="group share" ref={group}>
        <Show when={sharing.problem() !== dismissed() && sharing.problem()}>
          {(problem) => (
            <div class="share-note share-problem" role="alert">
              <p>
                <b>The others sharing this sheet can’t be reached.</b> The sheet still works on this computer, only
                without their help.
              </p>
              <p class="small detail">{problem()}</p>
              <div class="buttons">
                <button class="primary" onClick={() => setDismissed(problem())}>
                  Keep working alone
                </button>
                <button onClick={join}>Try again</button>
              </div>
            </div>
          )}
        </Show>
        <Show when={props.credit?.others}>
          <span class="credit by-others" title={props.credit!.title}>
            {printShort(props.credit!.others)} {props.credit!.verb} by others sharing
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
            <p>Others with this sheet open will do pieces of its searches and counts for you, and this browser does pieces of theirs.</p>
            <p class="small">
              While the sheet is open here, it and pieces of its scenarios go to the others sharing it. (This computer’s
              own cores help either way: that needs no sharing.) You can stop any time, and this sheet remembers what
              you chose.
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
