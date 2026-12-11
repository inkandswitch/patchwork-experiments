// What the sharing switch in the status bar says (StatusBar.tsx's ShareControl), and its
// tooltip: in words, from how sharing stands.
//
// Turning sharing on doesn't mean that any of the work is handed out: only pieces that
// would take this machine long enough are (model/share.ts decides). In practice that is
// searches for scenarios that match the filters, and long exact counts; most sampling is
// quicker done here than sent, and checking every scenario one by one is never split up.
// So, with sharing on, the switch says which it is: work handed out, work quick enough to
// do here, every scenario checked here, or nothing handed out yet (while that can't be
// told). It never says that work is handed out when none is, or the other way round.

import type { Handed } from '../model/share';

export interface SharingNow {
  /** Whether this page shares the sheet's work. */
  on: boolean;
  /** How many other machines are doing work for the sheet right now (this one not counted). */
  others: number;
  /** How much of the work that is going on (or last went on) has been handed out. */
  handed: Handed;
  /** Whether the sheet is evaluated by checking every scenario (which is done here, always). */
  everyScenario?: boolean;
}

const people = (n: number) => (n === 1 ? '1 other' : `${n} others`);
const pieces = (n: number) => (n === 1 ? '1 piece' : `${n} pieces`);

/** What the switch says. */
export function shareLabel({ on, others, handed, everyScenario }: SharingNow): string {
  if (!on) return others === 0 ? 'Share the work' : `Join ${people(others)} sharing the work`;
  if (others > 0) return `Sharing with ${people(others)}`;
  if (handed.asked > 0) return 'Sharing · work handed out';
  if (everyScenario) return 'Sharing · every scenario checked here';
  if (handed.worth === 'no') return 'Sharing · quick enough to do here';
  return 'Sharing · nothing handed out yet';
}

/** Which work is handed out, and which isn't: said in every tooltip of the switch while it is on. */
export const WHICH_WORK =
  'Only work slow enough to be worth sending is handed out: usually searches for scenarios that match the filters, and long exact counts.';

/** What the switch's tooltip says. */
export function shareTitle({ on, others, handed, everyScenario }: SharingNow): string {
  if (!on) return 'Share the work of this sheet with the others who have it open.';
  const who =
    others > 0
      ? `${others === 1 ? '1 other has this sheet open and shares' : `${others} others have this sheet open and share`} its work; this browser helps with theirs. `
      : '';
  const what =
    handed.asked > 0
      ? `${pieces(handed.asked)} of this sheet's work handed out${handed.out > 0 ? ` (${handed.out} not back yet)` : ''}.` +
        (others === 0 ? ' Nobody else is sharing it right now, so this browser does them.' : '')
      : everyScenario
        ? 'Every scenario is checked here, one by one: that is never split up and handed out.'
        : handed.worth === 'no'
          ? "Nothing is handed out: this sheet's work is quick enough to do here."
          : 'Nothing is handed out yet.';
  return `${who}${what} ${WHICH_WORK} Click to stop.`;
}
