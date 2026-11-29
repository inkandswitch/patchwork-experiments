// A dinghy's sailor (DESIGN.md, "A dinghy's sailor"): where they sit at the
// tiller and how they move across her, where they go when she goes over, and
// where they stand to right her. Pure: the stations (stations.js) and the
// physics (physics.js `controls.crew`, `controls.board`, rightingFooting)
// read the same numbers, all from her rig contract's crew, hull and board,
// in her body frame (bow −Z, starboard +X, the waterline y = 0).
//
// The position a sailor at the tiller chooses is the physics' crew value:
// −1..1 of the contract crew's arm, + starboard. They sit on the side deck
// (`seat`: her half-beam over the arm), hike out to 1 or sit in toward the
// centreline, at HIKE_RATE; crossing puts them on the other side deck, and
// the physics carries their weight across at its own CREW_RATE. Climbing in
// (from her board, or over her side from the water), they come in low, in
// the middle of her cockpit (crew 0), and hike out from there.

import { SAILOR_HIKED, SAILOR_LEANING, SAILOR_SEATED, SAILOR_STANDING, TURTLE_UP, rightingFooting } from "./physics.js";
import { toBody } from "./rig-contract.js";

const DEG = Math.PI / 180;
/** The rudder's travel when her contract gives none (physics.js RUDDER_MAX). */
export const RUDDER_TRAVEL = 35 * DEG;
/** How fast a sailor hikes out or sits in (of the arm, per second). */
export const HIKE_RATE = 0.8;
/** How high a sailor's eye is over the side deck, sitting on it (m): the top of them (physics.js SAILOR_SEATED). */
export const SEATED_EYE = SAILOR_SEATED;
/** How much lower it is, hiked right out (leaning back over the water, m; SAILOR_HIKED), and how much further out than their weight (m). */
export const HIKED_DROP = SAILOR_HIKED;
export const HIKED_OUT = 0.15;
/** How far forward of the tiller's stock a sailor sits (m): within reach of the extension. */
export const SEAT_FORWARD = 0.7;
/** Past this heel either way the sailor at the tiller goes over the side (rad). */
export const OVERBOARD = 65 * DEG;
/** Under this heel (cos: her mast this far up) she's righted: the sailor on the board climbs back in, once she's settled. */
export const RIGHTED_UP = Math.cos(25 * DEG);
/** She's settled when she's rolling slower than this (rad/s): a sailor doesn't climb into a boat still swinging. */
export const SETTLED_ROLL = 15 * DEG;
/** Settled short of righted but not knocked down (lying over on her other side, held there by her sail) this long (s), they climb in anyway. */
export const SETTLED_WAIT = 2;
/** Knocked down (cos: her mast no higher than this): the board can be climbed onto. */
export const KNOCKED_UP = Math.cos(50 * DEG);
/** How fast a sailor on the board leans back or comes in (per second). */
export const LEAN_RATE = 0.6;
/** How high a righting sailor's eye is over their footing, leaning back right out less (m): the top of them (physics.js SAILOR_STANDING, SAILOR_LEANING). */
export const STANDING_EYE = SAILOR_STANDING;
export const LEANING_DROP = SAILOR_LEANING;

/**
 * A dinghy's sailor, from her rig contract (patchwork-rig v1 `extras.rig`),
 * in her body frame: the crew's arm and the side deck as a fraction of it
 * (`seat`), the deck's height, her half-beam, her board's root (null when her
 * keel isn't a board: nothing to stand on) and the rudder's travel (rad).
 * Null without a contract crew to place.
 * @returns {{ arm: number, seat: number, deckY: number, halfBeam: number, rootY: number | null, travel: number } | null}
 */
export function dinghyOf(contract) {
  const crew = contract?.loading?.crew;
  const H = contract?.hull;
  if (!crew || !(crew.armM > 0) || !(crew.massKg > 0) || !H) return null;
  const halfBeam = (H.beamM ?? 0) / 2;
  const sheer = [H.stemheadM?.[2], H.sternM?.[2]].filter(Number.isFinite);
  const deckY = sheer.length ? Math.min(...sheer) : 0;
  const keel = (contract.appendages ?? []).find((a) => a.id === "keel");
  const board = keel && (keel.kind === "centreboard" || keel.kind === "daggerboard") && Array.isArray(keel.cornersM?.rootLE) ? toBody(keel.cornersM.rootLE)[1] : null;
  const rudder = (contract.appendages ?? []).find((a) => a.id === "rudder");
  const travel = Number.isFinite(rudder?.stock?.maxDeg) ? rudder.stock.maxDeg * DEG : RUDDER_TRAVEL;
  return { arm: crew.armM, seat: Math.min(1, halfBeam / crew.armM), deckY, halfBeam, rootY: board, travel };
}

/** −1 port, +1 starboard: the side a crew position is on (0 counts as `side`). */
export const sideOf = (crew, side = 1) => (crew < 0 ? -1 : crew > 0 ? 1 : side < 0 ? -1 : 1);

/** Sitting on her side deck on `side`. */
export const seatOn = (d, side) => sideOf(side) * d.seat;

/** Across her: the other side deck from where they are (or are going); from the middle, from `side`, the one they'd hike out on. */
export const crossed = (d, crew, side = 1) => -sideOf(crew, side) * d.seat;

/** Hiking out (`dir` +1) or sitting in (−1) for `dt` seconds, on the side they're on: never past the centreline or their arm. */
export function hikeStep(crew, dir, dt, side = 1) {
  const s = sideOf(crew, side);
  const out = Math.min(1, Math.max(0, s * crew + Math.sign(dir) * HIKE_RATE * dt));
  return s * out;
}

/** How far hiked out they are, 0 on the side deck (or further in) to 1 right out. */
export const hikeOf = (d, crew) => (d.seat >= 1 ? 0 : Math.min(1, Math.max(0, (Math.abs(crew) - d.seat) / (1 - d.seat))));

/**
 * The sailor's eye at the tiller, in her body frame: over their weight
 * (crew·arm), on the deck at SEATED_EYE, leaning further out and lower as
 * they hike; `z` where they sit along her.
 */
export function seatedEye(d, crew, z) {
  const h = hikeOf(d, crew);
  return [crew * d.arm + sideOf(crew) * HIKED_OUT * h, d.deckY + SEATED_EYE - HIKED_DROP * h, z];
}

/**
 * The righting sailor's weight (body x, y), as the physics puts it
 * (rightingFooting), leaning back `lean` on `side`, her mast pointing `up`.
 */
export function boardFooting(d, lean, side, up) {
  return rightingFooting({ rootY: d.rootY, halfBeam: d.halfBeam, deckY: d.deckY }, lean, side, up);
}

/**
 * Does the sailor on her board climb in? Once she's righted and settled
 * (`up` cos of her heel, `roll` her roll rate, rad/s); or after she's lain
 * settled, not knocked down, for SETTLED_WAIT (`calm`: how long, s). Climbing
 * into her while she still swings, their weight going from the water to her
 * cockpit, would carry her straight over the other way.
 */
export const climbsIn = (up, roll, calm) => Math.abs(roll) < SETTLED_ROLL && (up >= RIGHTED_UP || (up > KNOCKED_UP && calm >= SETTLED_WAIT));

/** Is she knocked down far enough to climb onto her board (or turned turtle)? */
export const knockedDown = (up) => up <= KNOCKED_UP;

/** Is she past the heel a sailor at the tiller stays aboard at? */
export const overboard = (heel) => Math.abs(heel) > OVERBOARD;

/** On her gunwale (turned turtle), not her board? */
export const onGunwale = (up) => up < TURTLE_UP;
