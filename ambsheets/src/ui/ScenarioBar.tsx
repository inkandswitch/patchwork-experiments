// The strip above the grid that says how the scenarios are shown, and switches between
// the two ways. All at once: a cell shows every value it could have. One at a time: the
// whole sheet as it is in a single scenario, like an ordinary spreadsheet, with what
// steps through them. (Which scenarios those are is decided in state.ts: the ones that
// match the filters, each once.)

import { Show } from 'solid-js';
import { printNumber, printShort } from '../lang/values';
import { useSheet } from './state';

export function ScenarioBar() {
  const s = useSheet();
  const one = () => s.scenarioIndex() !== null;
  /**
   * How many match in all, when that is known and more than were found to step through
   * (the 40 straight flushes, of which a search found 35): said here too, in the same
   * words as the status bar, so that the two numbers are seen to be different things.
   */
  const missed = () => {
    const count = s.exact();
    return count?.done && count.matching > s.scenarioCount() ? count.matching : null;
  };
  const countTitle = () =>
    missed() !== null
      ? `Exactly ${printNumber(missed()!)} scenarios match the filters (every one was checked). ${printNumber(s.scenarioCount())} of them were found, and these are the ones stepped through.`
      : s.filtering()
        ? 'The scenarios that match the filters, each once.'
        : 'Every scenario, each once.';
  return (
    <div class="scenario-bar">
      <span class="label">Scenarios</span>
      <span class="segmented" role="group" aria-label="How the scenarios are shown">
        <button data-on={one() ? undefined : ''} title="Every cell shows all the values it could have (Esc)" onClick={() => s.setScenario(null)}>
          All at once
        </button>
        <button
          data-on={one() ? '' : undefined}
          disabled={s.passing() === 0}
          title={
            s.passing() === 0
              ? 'No scenario matches the filters, so there is none to show.'
              : 'The whole sheet as it is in one scenario, and then the next (the ones that match the filters, if there are filters).'
          }
          onClick={() => one() || s.setScenario(0)}
        >
          One at a time
        </button>
      </span>
      <Show when={one()} fallback={<span class="hint">Each cell shows every value it could have.</span>}>
        <span class="stepper">
          <button title="Previous scenario (Alt+←)" onClick={() => s.stepScenario(-1)}>
            ‹
          </button>
          <input
            type="number"
            min="1"
            max={s.scenarioCount()}
            value={s.scenarioIndex()! + 1}
            aria-label="Which scenario"
            onChange={(e) => s.setScenario(Number(e.currentTarget.value) - 1)}
          />
          <button title="Next scenario (Alt+→)" onClick={() => s.stepScenario(1)}>
            ›
          </button>
        </span>
        <span class="count" title={countTitle()}>
          of {printNumber(s.scenarioCount())}
          {missed() !== null ? ` found (${printShort(missed()!)} match)` : s.filtering() ? ' that match' : ''}
        </span>
      </Show>
    </div>
  );
}
