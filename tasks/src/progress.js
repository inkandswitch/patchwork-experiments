/**
 * progress.js — how a task says how far along it is, and how a view reads it.
 *
 * A task's code reports progress with `ctx.progress(value)` (job-context.ts),
 * and whoever is watching hears the latest value; it is never kept. Any value
 * that can be sent may be reported, but views understand three shapes:
 *
 * - a number, the fraction done, from 0 to 1: `ctx.progress(0.3)`
 * - a sentence, saying what it is doing: `ctx.progress('Sampling scenario 40')`
 * - both, as `{ fraction?, says? }`, or as steps, `{ step: 3, of: 10 }`,
 *   which is the fraction 0.3 and the sentence "3 of 10" unless it says one
 *
 * A view shows the sentence, and a bar for the fraction. `progressParts`
 * reads a reported value as those two parts, whatever it is: what it cannot
 * read it leaves out, and never throws.
 */

/** The most of a progress sentence that is kept: a line, not a document. */
const MAX_SAYS_LENGTH = 200;

/**
 * What a view shows of a task's progress: the fraction done, from 0 to 1, for
 * a bar, and a sentence. Either may be missing.
 * @typedef {{ fraction?: number, says?: string }} ProgressParts
 */

/**
 * A reported progress value as the parts a view shows (see above). A
 * fraction out of 0..1 is brought into it; a number that is not finite, an
 * empty sentence, and anything else that is not one of the three shapes
 * give nothing.
 * @param {unknown} value  what the task's code last reported
 * @returns {ProgressParts}
 */
export function progressParts(value) {
  try {
    return partsOf(value);
  } catch {
    return {}; // not anything a pool sends (they come through JSON), but a view is never broken by it
  }
}

/**
 * @param {unknown} value
 * @returns {ProgressParts}
 */
function partsOf(value) {
  if (typeof value === 'number') {
    const fraction = fractionOf(value);
    return fraction === null ? {} : { fraction };
  }
  if (typeof value === 'string') {
    const says = saysOf(value);
    return says === null ? {} : { says };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const { fraction, says, step, of } = /** @type {Record<string, unknown>} */ (value);
  /** @type {ProgressParts} */
  const parts = {};
  const steps =
    typeof step === 'number' && Number.isFinite(step) && typeof of === 'number' && Number.isFinite(of) && of > 0;
  const given = typeof fraction === 'number' ? fractionOf(fraction) : null;
  const counted = steps ? fractionOf(step / of) : null;
  if (given !== null) {
    parts.fraction = given;
  } else if (counted !== null) {
    parts.fraction = counted;
  }
  const said = typeof says === 'string' ? saysOf(says) : null;
  if (said !== null) {
    parts.says = said;
  } else if (steps) {
    parts.says = `${step} of ${of}`;
  }
  return parts;
}

/**
 * A number as a fraction done, brought into 0..1; null if it is not finite.
 * @param {number} value
 * @returns {number | null}
 */
function fractionOf(value) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
}

/**
 * A sentence as it is shown: trimmed and cut to MAX_SAYS_LENGTH; null if
 * nothing is left.
 * @param {string} value
 * @returns {string | null}
 */
function saysOf(value) {
  const says = value.trim().slice(0, MAX_SAYS_LENGTH).trimEnd();
  return says === '' ? null : says;
}
