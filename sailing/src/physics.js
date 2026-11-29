// The ship as a rigid body, moved only by the forces on it: its weight,
// the water's buoyancy sampled over the hull, the hull's resistance, the
// keel and rudder as hydrofoils, the sail's lift and drag in the apparent
// wind, the wind on the hull and rig, and an anchor's rode. Pure: no THREE,
// no clock; `step` returns a new state.
//
// Body frame: bow toward −Z, starboard +X, up +Y, waterline at y = 0.
// World: +Y up, sea level y = 0. SI units, radians.
//
// The integration runs at a fixed 120 Hz. `step` adds dt to the time it
// owes (`state.acc`), takes as many whole substeps as fit and carries the
// remainder, so any frame rate gives the same motion. Past MAX_SUBSTEPS in
// one call the rest is dropped, not owed: the caller skips that time (sim.js).
//
// The boom is the one part with a state of its own (`state.boom`): it swings
// toward where the wind and the sheet put it no faster than BOOM_RATE, so a
// gybe takes most of a second, not a frame. A rig contract's ship has two
// more: her crew (`state.crew`) and, with a headsail, its clew (`state.jib`),
// and flies each of its sails as its own foil (riggedSails).

import { buildHull, mergeSpec, plainWindage, SLOOP, specFromBox } from "./hull-model.js";
import { liftSlope, foilCL, foilCD, sailCL, sailCD, planformAspect, planformSlope, planformCL, planformCD, ittc57, rigSailCoeffs } from "./physics-foils.js";
import { contractResistance } from "./resistance.js";
import { rigSails, swungCE } from "./rig-sails.js";
import { windageInBody } from "./rig-contract.js";
import { heldEitherSide } from "./trim.js";
import { elementForce, mastSection } from "./windage.js";

export { SLOOP, specFromBox };

export const SUBSTEP = 1 / 120;
/** After a stall (a hidden tab, a slow frame) no more than this many substeps in one step. */
export const MAX_SUBSTEPS = 30;

const G = 9.81;
const RHO = 1025;
const RHO_AIR = 1.225;
const NU = 1.19e-6; // sea water's kinematic viscosity
const DEG = Math.PI / 180;
const RUDDER_MAX = 35 * DEG;
// no traveller: the sheet pulls the boom down and in, never quite amidships
const BOOM_IN = 10 * DEG;
const BOOM_OUT = 85 * DEG;
const BOOM_RATE = 200 * DEG; // per second: a gybe swings across in about a second
// a chain's pull is bounded by what the anchor holds: past this it would drag
const ANCHOR_HOLD = 0.5; // of the ship's weight
// going astern the keel and rudder lead with their trailing edges, and the
// transom pushes water: the hull's lengthwise resistance is this much more
const STERNWAY = 6;
const CE_HEIGHT = 0.38; // up the luff
// A rig contract's crew (spec.rig.crew) sits to windward of the apparent
// wind, all the way out once she heels this far to leeward and coming in
// as she comes upright, so a light wind doesn't roll her to windward; they
// cross over in CREW_RATE: the whole arm per second, two seconds tack to tack.
const CREW_FULL_HEEL = 3 * DEG;
const CREW_RATE = 1;
// They move for the heel she's coming to, CREW_LEAD ahead by her roll rate,
// not the heel she has: a crew chasing her heel alone, at their arm a
// second, lags a dinghy's small roll inertia into a limit cycle (a Laser on
// a reach in 4–6 m/s rolled ±17° on a 2.7 s period). Still, it's her heel.
const CREW_LEAD = 0.3;
// Someone who holds the tiller sits where they choose (`controls.crew`: −1..1
// of the arm, + starboard), and gets there at CREW_RATE as the wind's crew
// does. Capsized, a sailor in the water climbs onto her to right her
// (`controls.board`: 0..1, how far they lean back; `controls.boardSide`, the
// gunwale they're on): they stand on her centreboard (BOARD_STAND along it
// from its root) or, once she's turned past TURTLE_UP (the board pointing up
// too steeply to stand on), her upturned gunwale on their side, and lean
// back out from it, their weight up to BOARD_LEAN further out, holding the
// board. Her whole weight then carries
// theirs, so their moment about her CG is their weight at their own CG's
// horizontal offset: how high above their footing they stand changes nothing.
export const BOARD_STAND = 0.25;
export const BOARD_LEAN = 0.9;

// A sailor's body, for how much of them is in the water (a person is about
// as dense as water: what is under weighs nothing, and drags): upright in
// the world, from their footing to their head. Standing (righting her),
// SAILOR_STANDING tall, SAILOR_LEANING less leaning right back; sitting on
// her side deck (at the tiller), SAILOR_SEATED, SAILOR_HIKED less hiked
// right out. dinghy.js puts their eye at the top.
export const SAILOR_STANDING = 1.5;
export const SAILOR_LEANING = 0.7;
export const SAILOR_SEATED = 0.8;
export const SAILOR_HIKED = 0.45;
/**
 * What moving a mass `mass` of a body of mass `M` by (ox, oy) (body x, y)
 * from `c0` (body, from the whole's centre of gravity) adds to the whole's
 * moments of inertia about its centre of gravity, body axes [pitch (x), yaw
 * (y), roll (z)], into `out`: its own term about the old centre,
 * mass·(|c₁⊥|² − |c₀⊥|²), less the whole's about the new one, which has moved
 * mass/M of the way: M·|s⊥|², s = mass·o/M. (The products of inertia it adds
 * are left out, as the diagonal inertia leaves out hers.)
 */
export function movedInertia(M, mass, c0, ox, oy, out = [0, 0, 0]) {
  const x0 = c0[0], y0 = c0[1];
  const x1 = x0 + ox, y1 = y0 + oy;
  const sx = (mass * ox) / M, sy = (mass * oy) / M;
  out[0] = mass * (y1 * y1 - y0 * y0) - M * sy * sy;
  out[1] = mass * (x1 * x1 - x0 * x0) - M * sx * sx;
  out[2] = mass * (x1 * x1 - x0 * x0 + y1 * y1 - y0 * y0) - M * (sx * sx + sy * sy);
  return out;
}

/** A sailor's drag in the water (Cd·A, m²): a person, bluff whichever way they're pulled through it. */
const SAILOR_CDA = 0.5;
/** The rudder's full travel for a spec (rad): her contract's rudder's, else RUDDER_MAX. As createShip steers by it. */
export const rudderTravel = (spec) => (spec?.rig && Number.isFinite(spec?.rudder?.maxDeg) ? spec.rudder.maxDeg * DEG : RUDDER_MAX);

/** cos of the heel past which a sailor rights her from her gunwale, not her board (135°: the board points 45° up). */
export const TURTLE_UP = -Math.SQRT1_2;

/**
 * Where a sailor righting her is (body x, y: their weight), leaning back
 * `lean` (0..1) on gunwale `side` (−1 port, +1 starboard), her mast pointing
 * `up` (cos of her heel): on her board, BOARD_STAND down it from its root
 * (`rootY`) and leaning out further down it; or, past TURTLE_UP, on that
 * gunwale (`halfBeam` out, at `deckY`), leaning out from it. The physics
 * puts their weight there; the station puts their eye over it.
 */
export function rightingFooting({ rootY, halfBeam, deckY }, lean, side, up, out = [0, 0]) {
  const l = Math.min(1, Math.max(0, lean)) * BOARD_LEAN;
  if (up < TURTLE_UP) {
    out[0] = side * (halfBeam + l);
    out[1] = deckY;
  } else {
    out[0] = 0;
    out[1] = rootY - BOARD_STAND - l;
  }
  return out;
}
// The rig in the water (knocked down, capsized): her mast and her main meet
// the water as a cylinder and a flat plate, sampled at WET_SAIL² patches of
// the sail and WET_MAST lengths of the mast, each pushed against how it moves
// through the water there; the mast, sealed, floats. That is what holds a
// dinghy on her side, mast on the water, and slows her turning turtle and
// coming back up. Only what is within WET_BAND of her waterplane is sampled.
// The drag at a piece is never more than its share (1 / WET_N) of what stops
// its motion through the water in one substep (water is 800 times air: a
// sail swept through it is far stiffer than the integrator's step), taking
// her as rigid with her least moment of inertia: all of them together can't
// make an explicit step overshoot.
const WET_SAIL = 3;
const WET_MAST = 6;
const CD_PLATE = 1.2;
const CD_SPAR = 1.0;
const WET_BAND = 3;
const WET_N = WET_MAST + WET_SAIL * WET_SAIL + 1; // and a sailor in the water (forces: the crew)
/** The appendage kinds a sailor can stand on to right her (the contract's §3.5 kinds). */
const BOARDS = new Set(["centreboard", "daggerboard"]);
// A rig contract's headsails (spec.rig.sails) swing on their sheets as the
// boom does; backed, they're held to windward of the apparent wind, except
// within this of dead ahead, where they stay on the side they're on
const JIB_RATE = BOOM_RATE;
const BACKED_DEADBAND = 10 * DEG;



// Water's resistance to the hull moving through it other than lengthwise
// (that is the resistance below): per column, a linear part so small
// motions die away and a quadratic cross-flow part. Heave is damped hardest.
const HEAVE_LINEAR = 2500; // N·s/m per m² of plan area
const HEAVE_CD = 0.6;
const SWAY_LINEAR = 300; // N·s/m per m² of lateral area
const SWAY_CD = 1.0;
const FORM_FACTOR = 0.15;
// and a little lengthwise, so a slow creep through the water dies away; it
// stops growing past a creep (N per m² wetted, reached at 0.1 m/s)
const SURGE_CREEP = 3;

// Added mass: water the hull has to push aside when it accelerates, as a
// fraction of the ship's own mass (and inertia), scaled by how much of it
// is in the water. Body axes: x sway / pitch, y heave / yaw, z surge / roll.
export const ADDED_MASS = [0.6, 0.8, 0.05];
const ADDED_INERTIA = [0.8, 0.5, 0.3];

/**
 * @typedef {{ position: number[], quaternion: number[], velocity: number[], spin: number[], t: number, acc?: number, boom?: number, crew?: number, jib?: number }} ShipState
 * `velocity` is the body origin's, `spin` the world angular velocity; `acc`
 * is time owed to the integrator, less than one substep; `boom` where the
 * boom is (radians, + to starboard; missing: where the wind puts it);
 * `crew`, only for a ship whose rig contract has one, where they sit
 * (−1..1 of their arm, + starboard; missing: where the wind puts them);
 * `jib`, only for a ship whose rig contract has a headsail, where its clew
 * is (the chord tack to clew, radians, + to starboard; missing: where the
 * wind and its sheet put it).
 * @typedef {{ rudder?: number, sail?: number, sheet?: number, anchor?: null | { at: number[], rode: number }, jibSheet?: number, jibBacked?: boolean, jibHeld?: -1 | 1, furl?: number, flat?: number, crew?: number, board?: number, boardSide?: -1 | 1 }} ShipControls
 * A rig contract's crew read `crew` (where whoever holds the tiller sits:
 * −1..1 of their arm, + starboard; missing: where the wind and her heel put
 * them) and `board` (0..1: the crew is righting her, on her centreboard or
 * her upturned gunwale, leaning back that far; missing: they're aboard) with
 * `boardSide` (−1 port, +1 starboard: the gunwale they're on; missing: the
 * lower). `board` wins over `crew`; it does nothing on a ship whose keel
 * isn't a centreboard or a daggerboard.
 * A rig contract's sails also read `jibSheet` (0..1, hard in at the least
 * sheeting angle to eased at the most; missing: the headsail trimmed to the
 * main's sheet angle, within its own range), `jibBacked` (held to
 * windward), `jibHeld` (−1 port, +1 starboard: its clew made fast on that
 * side, drawing there while it's leeward and backed while it's windward;
 * wins over jibBacked), `furl` (0..1 of LP rolled away; missing: the contract's furl,
 * or more as the main comes down, 1 − sail) and `flat` (§6.3's flattening,
 * flatMin..1; missing: 1). `sail` is the main's hoist: lowered, it is reefed
 * by 1 − sail of its luff.
 * @typedef {{ water?: { heightAt: Function, velocityAt: Function }, wind?: { at: Function } }} ShipEnv
 */

const CALM = { heightAt: () => 0, velocityAt: (x, y, z, t, out = [0, 0, 0]) => ((out[0] = out[1] = out[2] = 0), out) };
const STILL = { at: (x, z, t, out = [0, 0]) => ((out[0] = out[1] = 0), out) };

/**
 * A ship from a spec (the default 12 m sloop's numbers fill in anything
 * missing). See DESIGN.md for the state, controls and diagnostics.
 * @param {Partial<import("./hull-model.js").ShipSpec>} [input]
 */
export function createShip(input) {
  const spec = mergeSpec(SLOOP, input);
  const hull = buildHull(spec);
  const m = spec.mass;
  const L = spec.length;
  const cb = hull.cb;
  // A rig contract (spec.rig, rig-contract.js) states her mass properties,
  // foils and crew; without one, everything is as it always was.
  const rig = spec.rig ?? null;
  // ballasted to float on its lines: the centre of gravity is over the
  // centre of buoyancy; a contract's is where its mass roll-up put it, so
  // she trims to it (the trait's cg, a height, still wins)
  const CG = rig ? [rig.cgM[0], spec.cg ?? rig.cgM[1], rig.cgM[2]] : [cb[0], spec.cg ?? SLOOP.cg * (spec.draft / SLOOP.draft), cb[2]];

  const hb = spec.draft + spec.freeboard;
  const B = spec.beam;
  let I;
  if (rig?.gyradiiM) {
    // the contract's radii of gyration about her centre of gravity, body axes [pitch, yaw, roll]
    I = rig.gyradiiM.map((k) => m * k * k);
  } else {
    // inertia of a box thinned toward its ends, and the mast up high
    I = [
      (m * 0.8 * (hb * hb + L * L)) / 12, // pitch
      (m * 0.8 * (B * B + L * L)) / 12, // yaw
      (m * (B * B + hb * hb)) / 12, // roll
    ];
    const y0 = spec.sail.tack[1] - CG[1];
    const y1 = y0 + spec.sail.luff;
    const mast = 0.03 * m * ((y1 * y1 * y1 - y0 * y0 * y0) / (3 * spec.sail.luff));
    I[0] += mast;
    I[2] += mast;
  }

  // everything below is relative to the centre of gravity, in the body frame
  const C = hull.cols;
  const nc = C.n;
  const cx = new Float64Array(nc), cz = new Float64Array(nc), cb0 = new Float64Array(nc), ct = new Float64Array(nc);
  for (let i = 0; i < nc; i++) {
    cx[i] = C.x[i] - CG[0];
    cz[i] = C.z[i] - CG[2];
    cb0[i] = C.bottom[i] - CG[1];
    ct[i] = C.top[i] - CG[1];
  }
  const rel = (p) => [p[0] - CG[0], p[1] - CG[1], p[2] - CG[2]];
  // the water's motion is sampled once per row of columns abreast: it
  // hardly changes across the beam, and the ocean's queries are the cost
  const stationAt = hull.stations.map(rel);
  const stationVel = new Float64Array(3 * stationAt.length);
  const keelAt = rel([cb[0], -spec.keel.depth, hull.keel.z]);
  const rudderAt = rel(spec.rudder.at);
  const hullAt = rel(cb); // where the hull's resistance acts
  const tack = rel(spec.sail.tack);
  const center = spec.center ?? [0, 0];
  const bowAt = rel([center[0], spec.freeboard, center[1] - L / 2 + 0.03 * L]);
  const keelSlope = liftSlope(hull.keel.aspect);
  const rudderAspect = 3; // with the hull above it as an end plate
  const rudderSlope = liftSlope(rudderAspect);
  const sailAspect = (1.3 * spec.sail.luff * spec.sail.luff) / spec.sail.area;
  // Windage (§3.13's elements, §6.1's force law: windage.js elementForce):
  // a contract's, or on the plain path the same rules' from her box and
  // lumped mast (hull-model.js plainWindage), both in her body frame. Each
  // acts at its centre from the centre of gravity, lifted zPerSinHeelM·|sin φ|
  // up the mast as she heels, where a body's side area grows by
  // sidePerSinHeelM2·|sin φ|: heel either way, since the exposed side grows
  // whichever side is down. One air density for her sails and her windage:
  // her contract's, or the standard atmosphere's.
  const rhoAir = rig ? rig.sailModel.rhoAirKgM3 : RHO_AIR;
  const windage = rig ? rig.windage : windageInBody(plainWindage(spec));
  const windageAt = windage.map((e) => rel(e.atM));
  // the heel §6.1's (ORC's) windage holds to: her contract's VPP's heel limit, else the plain ships' 25°
  const orcHeel = (Number.isFinite(rig?.heelLimitDeg) ? rig.heelLimitDeg : 25) * DEG;
  // The rig in the water: her main (a contract's, else her lumped sail) as a
  // triangle from its tack up its luff and out along its boom, and her mast
  // (a contract's, else from her deck at the tack up the luff), from the CG
  const mainS = rig?.sails?.find((x) => x.id === "main") ?? null;
  const wetTack = rel(mainS ? mainS.tackM : spec.sail.tack);
  const wetLuff = mainS ? sub3(mainS.headM, mainS.tackM) : [0, spec.sail.luff, 0];
  const wetFoot = mainS ? mainS.footM : spec.sail.foot;
  const mastLo = rel(rig?.mast ? rig.mast.stepM : [spec.sail.tack[0], spec.freeboard, spec.sail.tack[2]]);
  const mastHi = rel(rig?.mast ? rig.mast.headM : [spec.sail.tack[0], spec.sail.tack[1] + spec.sail.luff, spec.sail.tack[2]]);
  const mastLen = Math.hypot(mastHi[0] - mastLo[0], mastHi[1] - mastLo[1], mastHi[2] - mastLo[2]);
  const mastD = rig?.mast?.sectionM > 0 ? rig.mast.sectionM : mastSection(mastLen);
  // the sail's patches, as (u, v) up its luff and out its foot: the centroids of WET_SAIL² equal triangles
  const wetUV = [];
  for (let i = 0; i < WET_SAIL; i++)
    for (let j = 0; j < WET_SAIL - i; j++) {
      wetUV.push((i + 1 / 3) / WET_SAIL, (j + 1 / 3) / WET_SAIL);
      if (i + j < WET_SAIL - 1) wetUV.push((i + 2 / 3) / WET_SAIL, (j + 2 / 3) / WET_SAIL);
    }
  const wetP = [0, 0, 0], wetW = [0, 0, 0];
  const wetInvI = 1 / Math.min(I[0], I[1], I[2]);
  const windageF = [0, 0];
  const anchorK = 2.5 * m; // a chain's catenary, as a spring
  // damped twice critically: a chain lying on the bottom soaks up a snatch, it doesn't hand it back
  const anchorC = 4 * Math.sqrt(anchorK * m * (1 + ADDED_MASS[2]));
  const anchorMax = ANCHOR_HOLD * m * G;
  const sqrtGL = Math.sqrt(G * L);

  // A contract's keel and rudder (§6.4): each a planform acting at its own
  // MAC's quarter chord, with its own aspect ratio, sweep and stall, wet as
  // far as its span is under the surface; the keel's downwash turns the
  // flow the rudder meets. The keel first, so its downwash is known.
  const planforms = rig ? rig.appendages.filter((a) => (a.id === "keel" || a.id === "rudder") && a.areaM2 > 0).sort((a, b) => (a.id === "keel" ? -1 : 1) - (b.id === "keel" ? -1 : 1)).map(planformOf) : null;
  const rudderMax = rudderTravel(spec);
  function planformOf(a) {
    const c = a.cornersM;
    const quarter = (le, te) => [le[0] + 0.25 * (te[0] - le[0]), le[1] + 0.25 * (te[1] - le[1]), le[2] + 0.25 * (te[2] - le[2])];
    const tan = Math.tan((a.sweepHalfDeg ?? 0) * DEG);
    return {
      rudder: a.id === "rudder",
      at: rel(a.qcM),
      root: rel(quarter(c.rootLE, c.rootTE)),
      tip: rel(quarter(c.tipLE, c.tipTE)),
      // its MAC's chord, leading to trailing edge (body axes, m): going astern its trailing edge leads
      chord: (() => {
        const d = [0, 1, 2].map((i) => c.rootTE[i] - c.rootLE[i] + c.tipTE[i] - c.tipLE[i]);
        const n = Math.hypot(...d) || 1;
        return d.map((v) => (v / n) * a.macM);
      })(),
      area: a.areaM2,
      arGeom: a.arGeom,
      endPlate: a.endPlateFactor ?? 1,
      secHalf2: 1 + tan * tan,
      stall: (a.stallDeg ?? 15) * DEG,
      mac: a.macM,
      // the contract's appendage friction: 2·C_f·(1 + 2t/c + 60(t/c)⁴), C_f at the MAC's Reynolds number
      form: 2 * (1 + 2 * a.tc + 60 * a.tc ** 4),
    };
  }

  // A contract's canoe body in the water (§6.4, §6.5): its resistance from
  // the contract's R(V, φ) table (resistance.js) along the flow at her LCB,
  // the induced drag of her whole side force, and her canoe body's side
  // force, Y_h = q·LWL²·|Y'v|·sin λ·cos φ. That is a linear sway damping
  // ½ρ·LWL²·|Y'v|·V in place of the columns' own SWAY_LINEAR, shared among
  // the wet columns by their lateral area as it is at that moment (heeled,
  // the lee topsides add area, and the side force doesn't grow with it):
  // each column's sway through the water, ux, is V·sin λ·cos φ, so the shares
  // add up to Y_h, and a turn's sway along her damps it. Slow, where that is
  // less than SWAY_LINEAR over her lateral area at rest, that stands. It is
  // moved to act at mid-LWL, as §6.4's does, and the Munk moment
  // N_h = ½ρ·LWL³·|N'v|·u·v (§6.4's q·sin λ·cos φ for small leeway) turns
  // her broadside to her flow: her bow to windward going ahead, and the same
  // with the flow reversed, so going astern (in irons) it turns her off the
  // wind, not back into it. Both fade as she leaves the water (subRatio).
  const cres = rig ? contractResistance(rig) : null;
  const sideF = rig?.hull?.sideForce ?? null;
  const yhPerV = sideF ? 0.5 * RHO * sideF.lwlM * sideF.lwlM * Math.abs(sideF.yv) : 0; // N per (m/s of sway) per (m/s of her speed)
  let latRest = 0; // the columns' lateral area afloat on her lines
  for (let i = 0; i < nc; i++) if (C.station[i] >= 0) latRest += C.side[i] * Math.max(0, Math.min(0, C.top[i]) - C.bottom[i]);
  const swayLinear = cres ? 0 : SWAY_LINEAR; // per column: a contract's is all in the aggregate
  // and the columns' quadratic cross-flow (SWAY_CD) only where §6.4 stops
  // holding: weighted by how far sin²λ (her leeway at the LCB) is past her
  // keel's stall, so none in normal sailing and all of it sliding broadside
  const crossStall2 = cres ? Math.sin(planforms?.find((f) => !f.rudder)?.stall ?? 15 * DEG) ** 2 : 0;
  // and a keel's bulb's skin friction (§6.5.4): q·S·C_f(Re_L)·(1 + 1.5(D/L)^1.5 + 7(D/L)³), S a spheroid's
  const bulbs = cres
    ? rig.appendages
        .filter((a) => a.bulb && a.bulb.lengthM > 0 && a.bulb.diameterM > 0)
        .map(({ bulb: b }) => {
          const ra = b.lengthM / 2, rb = b.diameterM / 2;
          const e = ra > rb ? Math.sqrt(1 - (rb * rb) / (ra * ra)) : 0;
          const dl = b.diameterM / b.lengthM;
          return { at: rel(b.centreM), length: b.lengthM, area: e > 0 ? 2 * Math.PI * rb * rb * (1 + (ra / (rb * e)) * Math.asin(e)) : 4 * Math.PI * rb * rb, form: 1 + 1.5 * dl ** 1.5 + 7 * dl ** 3 };
        })
    : [];
  const nhPerV = sideF ? 0.5 * RHO * sideF.lwlM ** 3 * Math.abs(sideF.nv) : 0;
  const midAt = sideF ? sideF.midZM - CG[2] : 0; // mid-LWL, body z from the centre of gravity
  const hullLatY = (sideF?.atM?.[1] ?? cb[1]) - CG[1]; // the canoe body's lateral centroid's depth, from the centre of gravity
  // what this step's foils and canoe body push sideways (body x, N) and its moment's height: for the induced drag
  let sideLift = 0, sideLiftY = 0;

  // the crew's weight, out on the windward side by its arm (§6.6): a pure
  // moment, since cgM already has them, on the centreline
  const crew = rig?.crew && rig.crew.massKg > 0 && Math.abs(rig.crew.armM) > 0 ? { w: rig.crew.massKg * G, arm: Math.abs(rig.crew.armM) } : null;
  const sinFullHeel = Math.sin(CREW_FULL_HEEL);
  // her centreboard, for a crew standing on it: its root's height and its
  // span (body y; the board reaches straight down), and how far below where
  // cgM has the crew (their station's height, else her deck's) its root is
  const keelA = crew ? (rig.appendages ?? []).find((a) => a.id === "keel") : null;
  const boardOf = keelA && BOARDS.has(keelA.kind) && keelA.cornersM?.rootLE && keelA.spanM > 0
    ? { rootY: Math.max(keelA.cornersM.rootLE[1], keelA.cornersM.rootTE?.[1] ?? -Infinity), span: keelA.spanM }
    : null;
  const crewY = Number.isFinite(rig?.crew?.stations?.[0]?.atM?.[1]) ? rig.crew.stations[0].atM[1] : spec.freeboard;
  // her side deck's height (body y): where a crew sits, and a righting sailor's gunwale
  const crewDeckY = Number.isFinite(rig?.hull?.stemheadM?.[1]) ? Math.min(rig.hull.stemheadM[1], rig.hull.sternM?.[1] ?? Infinity) : spec.freeboard;
  // what a righting sailor stands on: her board's root, her gunwales (rightingFooting)
  const footing = boardOf ? { rootY: boardOf.rootY, halfBeam: spec.beam / 2, deckY: crewDeckY } : null;
  const crewO = [0, 0];
  const crewF = [0, 0];
  // where cgM has the crew, from her centre of gravity (body: on the centreline at their station), and their mass
  const crewC = crew ? [0, crewY - CG[1], (Number.isFinite(rig.crew.stations?.[0]?.atM?.[2]) ? rig.crew.stations[0].atM[2] : CG[2]) - CG[2]] : null;
  const crewM = crew ? rig.crew.massKg : 0;
  // what the crew's moving adds to her inertia about her centre of gravity (body axes [pitch, yaw, roll]; crewInertia)
  const crewI = [0, 0, 0];
  // how far hiked out a crew position is: 0 on the side deck (or in from it) to 1 at their arm
  const crewSeat = crew ? Math.min(1, spec.beam / 2 / crew.arm) : 1;
  const hikeFrac = (c) => (crewSeat >= 1 ? 0 : clamp((Math.abs(c) - crewSeat) / (1 - crewSeat), 0, 1));

  // A contract's sails (§6.2–6.3; rig-sails.js), when it states them: each
  // its own foil, with its own area, CE, lift slope and family's
  // coefficients, in the air at its own CE. The main is the boom; the
  // headsails swing together on their sheets (`jibAt`, the first one's
  // chord; another's is held within its own range). Without them a
  // contract boat flies its lumped sail (§6.8), as every other ship does.
  const rs = rig ? rigSails(rig) : null;
  const sailN = rs ? rs.sails.length : 0;
  const head0 = rs && rs.heads.length ? rs.heads[0] : null;
  // headsails first: the main's upwash reads their lift (§6.3)
  const sailOrder = rs ? [...rs.heads, ...(rs.main ? [rs.main] : [])].map((x) => rs.sails.indexOf(x)) : [];
  const sAir = new Float64Array(2 * sailN); // each sail's air across and along her (body x, z)
  const sArm = new Float64Array(3 * sailN); // its CE from the centre of gravity (world)
  const sArea = new Float64Array(sailN), sSlope = new Float64Array(sailN), sCl = new Float64Array(sailN), sCd = new Float64Array(sailN);
  // what read().sails reports, per sail (trim.js reads it): where the sheet
  // lets it go (rad), its air's angle (rad, + from starboard), its sheeting
  // angle δ_s, its upwash ε and its α (deg), and its air's dynamic pressure (Pa)
  const sLimit = new Float64Array(sailN), sFrom = new Float64Array(sailN), sSheet = new Float64Array(sailN);
  const sUp = new Float64Array(sailN), sAlpha = new Float64Array(sailN), sQ = new Float64Array(sailN);
  const ceAt = [0, 0, 0];
  const coef = new Float64Array(2);
  let jibAt = NaN; // the headsails' chord (radians, + to starboard); NaN: not yet known (where the wind and the sheet put it)
  let jibGoal = 0;
  /** A headsail's chord when the jib's is `a`: the jib's own, another's held within its range. */
  const headAngle = (S, a) => (S === head0 ? a : a >= 0 ? Math.min(a, S.max) : Math.max(a, -S.max));
  /**
   * Where a sail its sheet doesn't hold lies, for its air going `free` (rad,
   * + to starboard): at its zero-lift angle with its upwash `eps` (deg; the
   * main's from the headsails, §6.3), α = β_e − δ − ε = alpha0, so
   * alpha0 + ε further out than along its air (P1). Never past the
   * centreline: head to wind with ε > −alpha0 it lies amidships.
   */
  /** The main's upwash ε (deg) in the air sAir gives sail i, from the headsails' lift (their CL·area summed, and area). */
  const upwashOf = (i, aJib, clJib) => {
    const ux = sAir[2 * i], uz = sAir[2 * i + 1];
    const be = ux * ux + uz * uz < 1e-12 ? 0 : Math.abs(Math.atan2(-ux, uz)) / DEG;
    return rs.kInt * (aJib > 0 ? clJib / aJib : 0) * (1 - smooth(be, rs.upwash[0], rs.upwash[1]));
  };
  const lies = (free, S, eps = 0) => Math.sign(free) * Math.max(0, Math.abs(free) - ((S.model?.alpha0 ?? 0) + eps) * DEG);

  // working state: the centre of gravity's position and velocity, the
  // orientation and its rotation matrix, the spin
  const P = new Float64Array(3), V = new Float64Array(3), Q = new Float64Array(4), W = new Float64Array(3);
  const R = new Float64Array(9);
  const F = new Float64Array(3), T = new Float64Array(3);
  // scratch for the water's velocity and the true wind, which an ocean or
  // wind may write into instead of allocating (or ignore and return its own)
  const wv = [0, 0, 0];
  const tw = [0, 0];
  const foil = new Float64Array(2);
  // what read() reports, filled in by forces()
  const diag = { boom: 0, awSpeed: 0, awAngle: 0, sailForce: 0, submerged: 0, surge: 0, sway: 0, planing: 0 };
  let subRatio = 0;
  let boomAt = NaN; // the carried boom angle; NaN: not yet known (it starts where the wind puts it)
  let boomGoal = 0; // where the wind and the sheet would put it
  // a contract's crew: where they sit, −1..1 of their arm (+ starboard); NaN: not yet known (where the wind puts them)
  let crewAt = NaN;
  let crewGoal = 0;
  // nobody in her (`controls.aboard` false): the crew's mass that has gone from her (kg; integrate), else 0
  let crewGone = 0;
  // how much of her main is out of the water, this substep (mainDry): the air drives only that (riggedSails)
  let sailDry = 1;
  // gravity's pull on her boom and main about the mast, per unit of her mast's lean (N·m; riggedSails), and the air's
  // lever on her main, a third of its foot out from the mast (m)
  const boomWeight = G * (rig?.boomSwingKgM ?? 0);
  const sailLever = wetFoot / 3;
  // what planformForce found: the foil's lift coefficient, and its lift across her (body x, N)
  let foilCl = 0;
  let foilLiftX = 0;

  function rotation() {
    const x = Q[0], y = Q[1], z = Q[2], w = Q[3];
    R[0] = 1 - 2 * (y * y + z * z);
    R[1] = 2 * (x * y - z * w);
    R[2] = 2 * (x * z + y * w);
    R[3] = 2 * (x * y + z * w);
    R[4] = 1 - 2 * (x * x + z * z);
    R[5] = 2 * (y * z - x * w);
    R[6] = 2 * (x * z - y * w);
    R[7] = 2 * (y * z + x * w);
    R[8] = 1 - 2 * (x * x + y * y);
  }

  /** Force f (world) at arm a (world, from the centre of gravity). */
  function apply(fx, fy, fz, ax, ay, az) {
    F[0] += fx;
    F[1] += fy;
    F[2] += fz;
    T[0] += ay * fz - az * fy;
    T[1] += az * fx - ax * fz;
    T[2] += ax * fy - ay * fx;
  }

  /**
   * A foil's force in its plane, into `foil` as body (x, z): (ux, uz) the
   * flow past it, (chx, chz) its chord from leading to trailing edge, q·area
   * the dynamic pressure times its area. Lift is across the flow toward the
   * face the flow pushes on, drag along it.
   */
  function foilForce(ux, uz, chx, chz, qa, sail, slope, aspect) {
    foil[0] = foil[1] = 0;
    const s = Math.hypot(ux, uz);
    if (s < 1e-6 || qa <= 0) return;
    const fx = ux / s, fz = uz / s;
    const along = fx * chx + fz * chz;
    let nx = chz, nz = -chx;
    let across = fx * nx + fz * nz;
    if (across < 0) {
      nx = -nx;
      nz = -nz;
      across = -across;
    }
    const alpha = Math.atan2(across, along);
    const cl = sail ? sailCL(alpha) : foilCL(alpha, slope);
    const cd = sail ? sailCD(alpha, cl, aspect) : foilCD(alpha, cl, aspect);
    let lx = nx - across * fx, lz = nz - across * fz;
    const ll = Math.hypot(lx, lz);
    if (ll > 1e-9) {
      lx /= ll;
      lz /= ll;
    } else lx = lz = 0;
    foil[0] = qa * (cl * lx + cd * fx);
    foil[1] = qa * (cl * lz + cd * fz);
  }

  /**
   * foilForce for a contract's planform: §6.4's lift (planformCL), its own
   * friction and induced drag (planformCD). Leaves its lift coefficient in
   * foilCl.
   */
  function planformForce(ux, uz, chx, chz, qa, slope, aspect, cd0, stall) {
    foil[0] = foil[1] = 0;
    foilCl = 0;
    foilLiftX = 0;
    const s = Math.hypot(ux, uz);
    if (s < 1e-6 || qa <= 0) return;
    const fx = ux / s, fz = uz / s;
    const along = fx * chx + fz * chz;
    let nx = chz, nz = -chx;
    let across = fx * nx + fz * nz;
    if (across < 0) {
      nx = -nx;
      nz = -nz;
      across = -across;
    }
    const alpha = Math.atan2(across, along);
    const cl = planformCL(alpha, slope, stall);
    const cd = planformCD(alpha, cl, aspect, cd0, stall);
    foilCl = cl;
    let lx = nx - across * fx, lz = nz - across * fz;
    const ll = Math.hypot(lx, lz);
    if (ll > 1e-9) {
      lx /= ll;
      lz /= ll;
    } else lx = lz = 0;
    foilLiftX = qa * cl * lx;
    foil[0] = qa * (cl * lx + cd * fx);
    foil[1] = qa * (cl * lz + cd * fz);
  }

  /**
   * A contract's keel and rudder (§6.4), into F and T. Each acts at its MAC's
   * quarter chord, or, part out of the water, the wet part's (from its low
   * end, linear to the quarter chord when all of it is in); its area is the
   * wet fraction of its span. The rudder meets the flow turned by the keel's
   * downwash, ε = dε/dα·α_k with dε/dα = a_k/(π·AR_eff,k), α_k here the
   * keel's lift over its slope (α_k while it's unstalled), and none going astern.
   */
  function planformFoils(t, controls, water, px, py, pz, vx, vy, vz, w0, w1, w2) {
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    let downwash = 0;
    // with the contract's resistance, induced drag is the whole side force's (§6.5.5), not each foil's own
    const ownInduced = !cres;
    for (let k = 0; k < planforms.length; k++) {
      const f = planforms[k];
      const yr = py + r3 * f.root[0] + r4 * f.root[1] + r5 * f.root[2];
      const yt = py + r3 * f.tip[0] + r4 * f.tip[1] + r5 * f.tip[2];
      const low = yt <= yr ? f.tip : f.root;
      const lo = yt <= yr ? yt : yr, hi = yt <= yr ? yr : yt;
      const p0 = f.at;
      const h = water.heightAt(px + r0 * p0[0] + r1 * p0[1] + r2 * p0[2], pz + r6 * p0[0] + r7 * p0[1] + r8 * p0[2], t);
      const wet = hi - lo > 1e-3 ? clamp((h - lo) / (hi - lo), 0, 1) : h > lo ? 1 : 0;
      if (wet <= 0) continue;
      const bx = low[0] + wet * (p0[0] - low[0]), by = low[1] + wet * (p0[1] - low[1]), bz = low[2] + wet * (p0[2] - low[2]);
      const ax = r0 * bx + r1 * by + r2 * bz;
      const ay = r3 * bx + r4 * by + r5 * bz;
      const az = r6 * bx + r7 * by + r8 * bz;
      const wu = water.velocityAt(px + ax, py + ay, pz + az, t, wv);
      const rx = wu[0] - (vx + w1 * az - w2 * ay);
      const ry = wu[1] - (vy + w2 * ax - w0 * az);
      const rz = wu[2] - (vz + w0 * ay - w1 * ax);
      let ux = r0 * rx + r3 * ry + r6 * rz;
      let uz = r2 * rx + r5 * ry + r8 * rz;
      if (f.rudder && downwash !== 0) {
        // the flow's angle θ = atan2(ux, uz) less ε
        const c = Math.cos(downwash), s = Math.sin(downwash);
        const nx = ux * c - uz * s;
        uz = uz * c + ux * s;
        ux = nx;
      }
      const s2 = ux * ux + uz * uz;
      const aspect = planformAspect(f.arGeom, f.endPlate, r4);
      const slope = planformSlope(aspect, f.secHalf2);
      const cd0 = f.form * ittc57((Math.sqrt(s2) * f.mac) / NU);
      const qa = 0.5 * RHO * s2 * f.area * wet;
      if (f.rudder) {
        // + rudder: the trailing edge to starboard, which pushes the stern to port and the bow to starboard
        const d = clamp(controls.rudder ?? 0, -1, 1) * rudderMax;
        planformForce(ux, uz, Math.sin(d), Math.cos(d), qa, slope, ownInduced ? aspect : 0, cd0, f.stall);
      } else {
        planformForce(ux, uz, 0, 1, qa, slope, ownInduced ? aspect : 0, cd0, f.stall);
        // flowing from ahead, its downwash: the same sign as the flow's angle
        if (uz > 0 && slope > 0) downwash = (ux >= 0 ? 1 : -1) * (foilCl / slope) * (slope / (Math.PI * aspect)) * wet;
      }
      const fx = foil[0], fz = foil[1];
      // flowing from astern its trailing edge leads, and its centre of pressure goes with the leading
      // edge: from the quarter chord broadside to the three-quarter chord dead astern (ahead: as it was)
      const back = uz < 0 && s2 > 1e-12 ? (0.5 * -uz) / Math.sqrt(s2) : 0;
      const cx = back * f.chord[0], cy = back * f.chord[1], cz = back * f.chord[2];
      apply(r0 * fx + r2 * fz, r3 * fx + r5 * fz, r6 * fx + r8 * fz, ax + r0 * cx + r1 * cy + r2 * cz, ay + r3 * cx + r4 * cy + r5 * cz, az + r6 * cx + r7 * cy + r8 * cz);
      sideLift += foilLiftX;
      sideLiftY += foilLiftX * by;
    }
  }

  /**
   * A contract's sails (§6.2–6.3), into F and T. Each sail's CE is where its
   * swing about its luff has put it, and the air there (the true wind less
   * her motion at that point, across and along her: §6.1's heeled sail
   * plane) gives its β_e, the side the wind is on and its pressure. Its
   * sheeting angle δ is its chord's angle to leeward of that (negative: to
   * windward); α = β_e − δ, the main's less the headsails' upwash, a
   * leeward headsail's coefficients blanketed, a goose-winged one's ×
   * wing.qFactor. The rig's CL is the area-weighted sum, flattened; its
   * induced drag CL²/(π·ARe) is shared out as each sail's CL·CL_rig/(π·ARe),
   * so it adds up to the rig's. Each sail's drive and heeling force (§6.3,
   * its own q) act at its own CE, square to the mast.
   *
   * The boom goes where the main's own air would put it, within the sheet's
   * travel (the contract's 0..85°: a traveller); the jib where its air puts
   * it, within its sheet's (no closer than its least sheeting angle, its
   * lead's line); backed, it is held to windward at its sheet's angle (from
   * β_e ≥ wing.fromBeta goose-winged, at the wing's), and within
   * BACKED_DEADBAND of dead ahead on the side it is on.
   */
  function riggedSails(t, controls, wind, px, py, pz, vx, vy, vz, w0, w1, w2) {
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    const raised = clamp(controls.sail ?? 0, 0, 1);
    const flat = clamp(Number.isFinite(controls.flat) ? controls.flat : 1, rs.flatMin, 1);
    const furlIn = Number.isFinite(controls.furl) ? clamp(controls.furl, 0, 1) : NaN;
    const M = rs.main;
    const mainLimit = M ? M.min + (M.max - M.min) * clamp(controls.sheet ?? 0.5, 0, 1) : 0;
    const js = Number.isFinite(controls.jibSheet) ? clamp(controls.jibSheet, 0, 1) : NaN;

    // each sail's shape for the hoist and furl, where its CE is, the air
    // there (a sail not yet placed is sampled on the centreline, then again
    // once the wind has placed it, below)
    const boomKnown = Number.isFinite(boomAt), jibKnown = Number.isFinite(jibAt);
    for (let i = 0; i < sailN; i++) {
      const S = rs.sails[i];
      const g = S.shape(S.main ? 1 - raised : Number.isFinite(furlIn) ? furlIn : Math.max(S.furl, 1 - raised));
      sArea[i] = g.area;
      sSlope[i] = g.slope;
      sampleSail(i, g.ce, S.main ? (boomKnown ? boomAt : 0) : jibKnown ? headAngle(S, jibAt) : 0, t, wind, px, pz, vx, vy, vz, w0, w1, w2);
    }

    // where the sheets would put the boom and the jib. A sail its sheet
    // doesn't hold (eased past where its air puts it) lies at its family's
    // zero-lift angle, alpha0 further out than along its air (P1): it
    // flogs, and drives her not at all
    let jibLimit = 0;
    let jibSide = 0; // the side the jib is backed on, made fast there: the side its air is from, for its coefficients
    if (head0) {
      const i = rs.sails.indexOf(head0);
      const ux = sAir[2 * i], uz = sAir[2 * i + 1];
      const calm = ux * ux + uz * uz <= 1e-4;
      const free = calm ? 0 : lies(Math.atan2(ux, uz), head0);
      const from = calm ? 0 : Math.atan2(-ux, uz); // + from starboard
      const W = head0.wing;
      const k = Number.isFinite(js) ? js : 0;
      // held to windward at its sheet's angle (on the family's travel: rig-sails.js backMax), goose-winged from wing.fromBeta
      const backedAt = () => (W && Math.abs(from) >= W.from * DEG ? W.lo + (W.hi - W.lo) * k : head0.min + (head0.backMax - head0.min) * k);
      const lim = Number.isFinite(js) ? head0.min + (head0.max - head0.min) * js : clamp(mainLimit, head0.min, head0.max);
      // made fast on one side (P2: the station's `held`), whatever the wind does. A sheet only
      // pulls: on the side its air puts it (leeward), the sheet stops it going further out than
      // its angle and no more, so it draws, or (eased past its air) luffs at free. On the other
      // side (windward) its air presses it against the sheet: backed. Within its zero-lift angle
      // of dead ahead its air can't say which side is which (heldEitherSide): backed on whichever
      // side it's held, as B at the helm counts on
      const held = controls.jibHeld === 1 || controls.jibHeld === -1 ? controls.jibHeld : 0;
      if (held) {
        const lee = !calm && Math.sign(free) === held && !heldEitherSide(from, head0.model?.alpha0 ?? 0);
        jibLimit = lee ? lim : backedAt();
        jibGoal = held * (lee ? Math.min(Math.abs(free), lim) : jibLimit);
        // backed there, its cloth bellies away from that side, so that's the side its air is from
        // (by its sign the same, but for the band at dead ahead where its sign can't say)
        if (!lee) jibSide = held;
      } else if (controls.jibBacked) {
        const side = Math.abs(from) < BACKED_DEADBAND && Number.isFinite(jibAt) && jibAt !== 0 ? Math.sign(jibAt) : from >= 0 ? 1 : -1;
        jibLimit = backedAt();
        jibGoal = side * jibLimit;
      } else {
        jibLimit = lim;
        jibGoal = free >= 0 ? Math.min(free, lim) : Math.max(free, -lim);
      }
      if (!Number.isFinite(jibAt)) jibAt = jibGoal;
    }
    if (!jibKnown) {
      for (let i = 0; i < sailN; i++) {
        const S = rs.sails[i];
        if (!S.main) sampleSail(i, S.shape(Number.isFinite(furlIn) ? furlIn : Math.max(S.furl, 1 - raised)).ce, headAngle(S, jibAt), t, wind, px, pz, vx, vy, vz, w0, w1, w2);
      }
    }

    // each sail's coefficients, the headsails first: the main's upwash
    // reads their lift, and where the main lies free reads its upwash
    const up = rs.upwash, bl = rs.blanket;
    let A = 0, aJib = 0, clJib = 0;
    for (let n = 0; n < sailOrder.length; n++) {
      const i = sailOrder[n];
      const S = rs.sails[i];
      if (S === M) {
        // where the sheet would put the boom: a free main lies at its zero-lift angle, its upwash counted (P1)
        const ux = sAir[2 * i], uz = sAir[2 * i + 1];
        const v2 = ux * ux + uz * uz;
        const free = v2 > 1e-4 ? lies(Math.atan2(ux, uz), M, upwashOf(i, aJib, clJib)) : 0;
        // and gravity: her boom and main hang toward her low side as her mast leans (her body's down, in the plane
        // the boom swings in: −(r3, r5)). Each pulls the boom toward its own direction as a vane or a pendulum
        // does, ∝ the sine of the angle off it, so they balance where the boom lies along their sum: the air's
        // ½ρv²·A·(the lever) on what of the main is dry, gravity's boomWeight. Level, it's where the air puts it.
        const hang = boomWeight * Math.hypot(r3, r5) > 0;
        const ka = hang ? 0.5 * rs.rho * v2 * sArea[i] * sailLever * sailDry : 0;
        const lie = hang ? Math.atan2(ka * Math.sin(free) - boomWeight * r3, ka * Math.cos(free) - boomWeight * r5) : free;
        boomGoal = lie >= 0 ? Math.min(lie, mainLimit) : Math.max(lie, -mainLimit);
        if (!boomKnown) {
          boomAt = boomGoal;
          sampleSail(i, S.shape(1 - raised).ce, boomAt, t, wind, px, pz, vx, vy, vz, w0, w1, w2);
        }
      }
      sCl[i] = sCd[i] = 0;
      const ux = sAir[2 * i], uz = sAir[2 * i + 1];
      const v2 = ux * ux + uz * uz;
      const from = v2 < 1e-12 ? 0 : Math.atan2(-ux, uz);
      const side = S === head0 && jibSide ? jibSide : from >= 0 ? 1 : -1;
      const be = (side * from) / DEG; // |from|, but for a jib backed at dead ahead (jibSide), a little less than 0
      const dS = (-side * (S.main ? boomAt : headAngle(S, jibAt))) / DEG; // + to leeward
      sLimit[i] = S.main ? mainLimit : S === head0 ? jibLimit : Math.min(jibLimit, S.max);
      sFrom[i] = from;
      sSheet[i] = dS;
      sQ[i] = 0.5 * rs.rho * v2;
      sUp[i] = S.main ? upwashOf(i, aJib, clJib) : 0;
      sAlpha[i] = be - dS - sUp[i];
      const area = sArea[i];
      if (!(area > 0)) continue;
      A += area;
      if (!S.main) aJib += area;
      if (v2 < 1e-12) continue;
      const alpha = sAlpha[i];
      const q = S.main ? 1 : dS < 0 ? (S.wing && be >= S.wing.from ? S.wing.q : 1) : 1 - bl.max * smooth(be, bl.from, bl.to);
      rigSailCoeffs(coef, S.model, sSlope[i], alpha, dS, rs.cnExp);
      sCl[i] = coef[0] * q;
      sCd[i] = coef[1] * q;
      if (!S.main && dS >= 0) clJib += sCl[i] * area;
    }
    diag.boom = M ? boomAt : 0;

    // the rig's lift and induced drag, and each sail's force at its CE
    diag.sailForce = 0;
    if (!(A > 0)) return;
    let CL = 0;
    for (let i = 0; i < sailN; i++) CL += flat * sCl[i] * sArea[i];
    CL /= A;
    const are = (rs.he * rs.he) / A;
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < sailN; i++) {
      const area = sArea[i];
      if (!(area > 0)) continue;
      const ux = sAir[2 * i], uz = sAir[2 * i + 1];
      const v2 = ux * ux + uz * uz;
      if (v2 < 1e-12) continue;
      const from = Math.atan2(-ux, uz);
      const side = rs.sails[i] === head0 && jibSide ? jibSide : from >= 0 ? 1 : -1;
      const be = side * from;
      const cl = flat * sCl[i];
      const cd = sCd[i] + (are > 0 ? (cl * CL) / (Math.PI * are) : 0);
      const q = 0.5 * rs.rho * v2 * area * (rs.sails[i].main ? sailDry : 1);
      const sb = Math.sin(be), cb = Math.cos(be);
      const fx = -side * q * (cl * cb + cd * sb); // the heeling force, to leeward
      const fz = -q * (cl * sb - cd * cb); // the drive, forward (−z)
      const wx = r0 * fx + r2 * fz, wy = r3 * fx + r5 * fz, wz = r6 * fx + r8 * fz;
      apply(wx, wy, wz, sArm[3 * i], sArm[3 * i + 1], sArm[3 * i + 2]);
      sx += wx;
      sy += wy;
      sz += wz;
    }
    diag.sailForce = Math.hypot(sx, sy, sz);
  }

  /** A contract sail's CE swung to θ (sArm, world, from the CG) and the air there (sAir, body x and z). */
  function sampleSail(i, ce, theta, t, wind, px, pz, vx, vy, vz, w0, w1, w2) {
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    swungCE(ceAt, rs.sails[i], ce, theta);
    const bx = ceAt[0] - CG[0], by = ceAt[1] - CG[1], bz = ceAt[2] - CG[2];
    const ax = r0 * bx + r1 * by + r2 * bz;
    const ay = r3 * bx + r4 * by + r5 * bz;
    const az = r6 * bx + r7 * by + r8 * bz;
    sArm[3 * i] = ax;
    sArm[3 * i + 1] = ay;
    sArm[3 * i + 2] = az;
    const tv = wind.at(px + ax, pz + az, t, tw);
    const qx = tv[0] - (vx + w1 * az - w2 * ay);
    const qy = -(vy + w2 * ax - w0 * az);
    const qz = tv[1] - (vz + w0 * ay - w1 * ax);
    sAir[2 * i] = r0 * qx + r3 * qy + r6 * qz;
    sAir[2 * i + 1] = r2 * qx + r5 * qy + r8 * qz;
  }

  /**
   * Where a contract's crew would sit: where whoever holds the tiller says
   * (`held`), else to windward of the air (body x) `ux`, out as far as her heel asks.
   */
  function crewTo(ux, r3, held) {
    if (Number.isFinite(held)) {
      crewGoal = clamp(held, -1, 1);
      return;
    }
    // to windward (the apparent wind from starboard, ux < 0: starboard),
    // out as far as her heel to leeward asks; a wind from dead ahead keeps them where they are
    const side = ux < -0.1 ? 1 : ux > 0.1 ? -1 : crewAt < 0 ? -1 : 1;
    // her heel CREW_LEAD ahead, by her roll rate (her spin about her bow-to-stern axis)
    const ahead = r3 + CREW_LEAD * (R[2] * W[0] + R[5] * W[1] + R[8] * W[2]);
    crewGoal = side * clamp((side * ahead) / sinFullHeel, 0, 1);
  }

  /**
   * One piece of the rig, at `b` (body, from the CG), meeting the water: if
   * it is under the surface, its drag against the water's motion there
   * (`cd`·`area` across `n`, a unit body vector: across it for a plate; for a
   * spar, `n` is its axis and the flow across it counts) and, for a spar, its
   * buoyancy (`vol`, m³), as much as is under.
   */
  function wetPiece(t, water, b, n, plate, cdA, vol, depth) {
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    const ax = r0 * b[0] + r1 * b[1] + r2 * b[2];
    const ay = r3 * b[0] + r4 * b[1] + r5 * b[2];
    const az = r6 * b[0] + r7 * b[1] + r8 * b[2];
    const x = P[0] + ax, y = P[1] + ay, z = P[2] + az;
    if (y > P[1] - CG[1] * r4 + WET_BAND) return;
    const h = water.heightAt(x, z, t);
    // how much of it is under: a plate's patch at its point; a spar across its own section
    const under = plate ? (y < h ? 1 : 0) : clamp((h - y) / depth + 0.5, 0, 1);
    if (under <= 0) return;
    const wv0 = water.velocityAt(x, y, z, t, wv);
    // its motion through the water there
    const ux = V[0] + W[1] * az - W[2] * ay - wv0[0];
    const uy = V[1] + W[2] * ax - W[0] * az - wv0[1];
    const uz = V[2] + W[0] * ay - W[1] * ax - wv0[2];
    const nx = r0 * n[0] + r1 * n[1] + r2 * n[2];
    const ny = r3 * n[0] + r4 * n[1] + r5 * n[2];
    const nz = r6 * n[0] + r7 * n[1] + r8 * n[2];
    const un = ux * nx + uy * ny + uz * nz;
    // the most drag (N per m/s) that stops this point in one substep, her rigid at her least inertia
    const cap = 1 / (WET_N * SUBSTEP * (1 / m + (b[0] * b[0] + b[1] * b[1] + b[2] * b[2]) * wetInvI));
    let fx, fy, fz;
    if (plate) {
      // a flat plate, across its face only
      const k = -Math.min(0.5 * RHO * cdA * under * Math.abs(un), cap) * un;
      fx = k * nx;
      fy = k * ny;
      fz = k * nz;
    } else {
      // a spar: the flow across it, and what it displaces
      const px = ux - un * nx, py = uy - un * ny, pz = uz - un * nz;
      const k = -Math.min(0.5 * RHO * cdA * under * Math.hypot(px, py, pz), cap);
      fx = k * px;
      fy = k * py + RHO * G * vol * under;
      fz = k * pz;
    }
    apply(fx, fy, fz, ax, ay, az);
  }

  /**
   * How much of her main is out of the water (0..1): wetRig's WET_SAIL²
   * patches of it, each in the air or under. Lying on the water, a sail is
   * no sail: the air drives only what's out (riggedSails), as the water
   * drags what's in (wetRig).
   */
  function mainDry(t, water, raised) {
    if (!(raised > 0) || !(wetFoot > 0)) return 1;
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    const b = Number.isFinite(boomAt) ? boomAt : 0;
    const fx = wetFoot * Math.sin(b), fz = wetFoot * Math.cos(b);
    const lx = wetLuff[0] * raised, ly = wetLuff[1] * raised, lz = wetLuff[2] * raised;
    // as wetPiece: nothing this high over her centre of gravity is near the water
    const top = -CG[1] * r4 + WET_BAND;
    let under = 0;
    const n = wetUV.length / 2;
    for (let i = 0; i < wetUV.length; i += 2) {
      const u = wetUV[i], v = wetUV[i + 1];
      const bx = wetTack[0] + u * lx + v * fx, by = wetTack[1] + u * ly, bz = wetTack[2] + u * lz + v * fz;
      const ay = r3 * bx + r4 * by + r5 * bz;
      if (ay > top) continue;
      const x = P[0] + r0 * bx + r1 * by + r2 * bz, z = P[2] + r6 * bx + r7 * by + r8 * bz;
      if (P[1] + ay < water.heightAt(x, z, t)) under++;
    }
    return n > 0 ? 1 - under / n : 1;
  }

  /** Her mast and her main (hoisted `raised`, swung to the boom) meeting the water. */
  function wetRig(t, water, raised) {
    // the mast, sealed: WET_MAST lengths of it, each its own spar
    const seg = mastLen / WET_MAST;
    const ex = (mastHi[0] - mastLo[0]) / mastLen, ey = (mastHi[1] - mastLo[1]) / mastLen, ez = (mastHi[2] - mastLo[2]) / mastLen;
    const axis = [ex, ey, ez];
    for (let i = 0; i < WET_MAST; i++) {
      const f = (i + 0.5) / WET_MAST;
      wetP[0] = mastLo[0] + f * (mastHi[0] - mastLo[0]);
      wetP[1] = mastLo[1] + f * (mastHi[1] - mastLo[1]);
      wetP[2] = mastLo[2] + f * (mastHi[2] - mastLo[2]);
      wetPiece(t, water, wetP, axis, false, CD_SPAR * mastD * seg, (Math.PI / 4) * mastD * mastD * seg, mastD);
    }
    if (!(raised > 0) || !(wetFoot > 0)) return;
    // the main: up its luff as far as it's hoisted, out along the boom
    const b = Number.isFinite(boomAt) ? boomAt : 0;
    const fx = wetFoot * Math.sin(b), fz = wetFoot * Math.cos(b);
    const lx = wetLuff[0] * raised, ly = wetLuff[1] * raised, lz = wetLuff[2] * raised;
    // its face: luff × foot
    let nx = ly * fz, ny = lz * fx - lx * fz, nz = -ly * fx;
    const nl = Math.hypot(nx, ny, nz);
    if (!(nl > 0)) return;
    const patch = nl / 2 / (WET_SAIL * WET_SAIL);
    nx /= nl;
    ny /= nl;
    nz /= nl;
    wetW[0] = nx;
    wetW[1] = ny;
    wetW[2] = nz;
    for (let i = 0; i < wetUV.length; i += 2) {
      const u = wetUV[i], v = wetUV[i + 1];
      wetP[0] = wetTack[0] + u * lx + v * fx;
      wetP[1] = wetTack[1] + u * ly;
      wetP[2] = wetTack[2] + u * lz + v * fz;
      wetPiece(t, water, wetP, wetW, true, CD_PLATE * patch, 0, 0);
    }
  }

  /** The crew moved by (ox, oy) from where cgM has them (body): what that adds to her inertia, into crewI (movedInertia). */
  function crewInertia(ox, oy) {
    movedInertia(m, crewM, crewC, ox, oy, crewI);
  }

  /**
   * Nobody in her: her crew taken out of her, from where cgM has them. Their
   * weight comes off there (an upward force crew.w at crewC), their mass off
   * what moves (crewGone), and their inertia off hers about her centre of
   * gravity (−crewM·r⊥² per axis). She still turns about the CG she has
   * with them (the rest's lies crewM·crewC/(m − crewM) away): her statics
   * are right, her swing about that point is close.
   */
  function crewEmpty() {
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    const x = crewC[0], y = crewC[1], z = crewC[2];
    apply(0, crew.w, 0, r0 * x + r1 * y + r2 * z, r3 * x + r4 * y + r5 * z, r6 * x + r7 * y + r8 * z);
    crewI[0] = -crewM * (y * y + z * z);
    crewI[1] = -crewM * (x * x + z * z);
    crewI[2] = -crewM * (x * x + y * y);
    crewGone = crewM;
  }

  /** The sum of forces and torques about the centre of gravity, into F and T. */
  function forces(t, controls, water, wind) {
    rotation();
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    const px = P[0], py = P[1], pz = P[2];
    const vx = V[0], vy = V[1], vz = V[2];
    const w0 = W[0], w1 = W[1], w2 = W[2];
    F[0] = F[2] = T[0] = T[1] = T[2] = 0;
    F[1] = -m * G;

    // A contract's canoe body: how she moves through the water at her LCB,
    // and (in the columns' loop) her wet lateral area and the sway across it
    let hrx = 0, hrz = 0, hu = 0, hs = 0, hv = 0, hax = 0, hay = 0, haz = 0, crossFlow = 1;
    let lat = 0, latZ = 0, latU = 0, latUY = 0, latUZ = 0;
    // and the horizontal square to her keel line, (x, z) world
    let shx = 0, shz = 0;
    if (cres) {
      const l = Math.hypot(r2, r8);
      if (l > 1e-9) {
        shx = -r8 / l;
        shz = r2 / l;
      }
      hax = r0 * hullAt[0] + r1 * hullAt[1] + r2 * hullAt[2];
      hay = r3 * hullAt[0] + r4 * hullAt[1] + r5 * hullAt[2];
      haz = r6 * hullAt[0] + r7 * hullAt[1] + r8 * hullAt[2];
      const wu = water.velocityAt(px + hax, py + hay, pz + haz, t, wv);
      hrx = vx + w1 * haz - w2 * hay - wu[0];
      const hry = vy + w2 * hax - w0 * haz - wu[1];
      hrz = vz + w0 * hay - w1 * hax - wu[2];
      hu = r2 * hrx + r5 * hry + r8 * hrz; // + astern
      hs = r0 * hrx + r3 * hry + r6 * hrz; // + sliding to starboard
      hv = Math.hypot(hrx, hrz); // her speed through the water, horizontal
      // her leeway: her horizontal slide square to her keel line against her way along it (heeled right over,
      // her body's sway is up and down, and sliding broadside on her side would read as going ahead)
      const sh = hrx * shx + hrz * shz;
      const s2 = sh * sh + hu * hu;
      crossFlow = s2 > 1e-12 ? clamp((sh * sh) / s2 - crossStall2, 0, 1) / (1 - crossStall2) : 1;
    }
    sideLift = sideLiftY = 0;

    // Buoyancy: each column displaces what of it is below the surface
    // there, pushing up through the middle of that part. Heeling puts more
    // of the low side under, which is the righting moment.
    let vSub = 0, bx = 0, by = 0, bz = 0;
    // and a plane fitted to the surface under the hull: its slope is the
    // pressure gradient that pushes a floating body down a wave's face
    let sn = 0, sx = 0, sz = 0, sh = 0, sxx = 0, szz = 0, sxz = 0, sxh = 0, szh = 0;
    let sampled = -1;
    for (let i = 0; i < nc; i++) {
      const ax = cx[i], az = cz[i], ab = cb0[i], at = ct[i];
      const wx = r0 * ax + r2 * az, wz = r6 * ax + r8 * az;
      // the waterline point is at body y = 0, which is −CG[1] from the centre of gravity
      const wlx = wx - r1 * CG[1], wlz = wz - r7 * CG[1];
      const h = water.heightAt(px + wlx, pz + wlz, t);
      if (C.station[i] >= 0) {
        sn++;
        sx += wlx;
        sz += wlz;
        sh += h;
        sxx += wlx * wlx;
        szz += wlz * wlz;
        sxz += wlx * wlz;
        sxh += wlx * h;
        szh += wlz * h;
      }
      const yb = py + r3 * ax + r4 * ab + r5 * az;
      const yt = py + r3 * ax + r4 * at + r5 * az;
      // the column fills from whichever end is lower (the deck, capsized)
      const up = yt >= yb;
      const span = up ? yt - yb : yb - yt;
      let f = span > 1e-3 ? (h - (up ? yb : yt)) / span : h > yb ? 1 : 0;
      if (f <= 0) continue;
      if (f > 1) f = 1;
      // the submerged part's middle, in the body and then from the centre of gravity
      const cy = up ? ab + 0.5 * f * (at - ab) : at - 0.5 * f * (at - ab);
      const kx = wx + r1 * cy, ky = r3 * ax + r4 * cy + r5 * az, kz = wz + r7 * cy;
      const vol = f * C.vol[i];
      const lift = RHO * G * vol;
      F[1] += lift;
      T[0] -= kz * lift;
      T[2] += kx * lift;
      vSub += vol;
      bx += vol * kx;
      by += vol * ky;
      bz += vol * kz;

      const st = C.station[i];
      if (st >= 0) {
        if (st !== sampled) {
          const p = stationAt[st];
          const u = water.velocityAt(
            px + r0 * p[0] + r1 * p[1] + r2 * p[2],
            py + r3 * p[0] + r4 * p[1] + r5 * p[2],
            pz + r6 * p[0] + r7 * p[1] + r8 * p[2],
            t,
            wv,
          );
          stationVel[3 * st] = u[0];
          stationVel[3 * st + 1] = u[1];
          stationVel[3 * st + 2] = u[2];
          sampled = st;
        }
        const rx = vx + w1 * kz - w2 * ky - stationVel[3 * st];
        const ry = vy + w2 * kx - w0 * kz - stationVel[3 * st + 1];
        const rz = vz + w0 * ky - w1 * kx - stationVel[3 * st + 2];
        const ux = r0 * rx + r3 * ry + r6 * rz;
        const uy = r1 * rx + r4 * ry + r7 * rz;
        const depth = f * (at - ab);
        const wet = depth < 0.3 ? depth / 0.3 : 1;
        const a = C.area[i] * wet;
        const sa = C.side[i] * depth;
        const fx = -(swayLinear + 0.5 * RHO * SWAY_CD * crossFlow * Math.abs(ux)) * sa * ux;
        if (cres) {
          // a contract's: heave damped along her body's vertical as every
          // ship's is (moving ahead pitched, that's her bottom's lift, which
          // steadies her in a sea), less her slide across her keel line
          // (horizontal, square to it): heeled, that would be damped as heave,
          // a second side force on top of §6.4's (below). Sliding broadside
          // (crossFlow), where §6.4 stops holding, that slide meets the
          // columns' cross-flow drag on the face it pushes, as their sway
          // does: on her side, it is all of what holds her in the water
          const slide = (rx * shx + rz * shz) * (r1 * shx + r7 * shz);
          const uh = uy - slide;
          const fy = -(HEAVE_LINEAR + 0.5 * RHO * HEAVE_CD * Math.abs(uh)) * a * uh - crossFlow * 0.5 * RHO * SWAY_CD * Math.abs(slide) * a * slide;
          lat += sa;
          latZ += sa * az;
          latU += sa * ux;
          latUY += sa * ux * cy;
          latUZ += sa * ux * az;
          apply(r0 * fx + r1 * fy, r3 * fx + r4 * fy, r6 * fx + r7 * fy, kx, ky, kz);
        } else {
          const fy = -(HEAVE_LINEAR + 0.5 * RHO * HEAVE_CD * Math.abs(uy)) * a * uy;
          apply(r0 * fx + r1 * fy, r3 * fx + r4 * fy, r6 * fx + r7 * fy, kx, ky, kz);
        }
      }
    }
    subRatio = Math.min(1, vSub / hull.restVolume);
    diag.submerged = vSub / hull.totalVolume;

    if (vSub > 0) {
      bx /= vSub;
      by /= vSub;
      bz /= vSub;
      // Froude–Krylov: the surface's slope under the hull
      const mx = sx / sn, mz = sz / sn, mh = sh / sn;
      const cxx = sxx - sn * mx * mx, czz = szz - sn * mz * mz, cxz = sxz - sn * mx * mz;
      const cxh = sxh - sn * mx * mh, czh = szh - sn * mz * mh;
      const det = cxx * czz - cxz * cxz;
      if (det > 1e-6) {
        const gx = (cxh * czz - czh * cxz) / det;
        const gz = (czh * cxx - cxh * cxz) / det;
        const push = RHO * G * vSub;
        apply(-push * gx, 0, -push * gz, bx, by, bz);
      }
    }

    if (cres) {
      // A contract's canoe body: the table's R(V, φ) along the flow, at her
      // LCB, more going astern (STERNWAY) and less as she leaves the water;
      // below a creep, SURGE_CREEP so a slow drift dies away, gone by 0.5 m/s
      diag.surge = -hu;
      diag.sway = hs;
      diag.planing = cres.planing(hv);
      if (hv > 1e-6 && vSub > 0) {
        const heelDeg = Math.asin(clamp(Math.abs(r3), 0, 1)) / DEG;
        let r = cres.hull(hv, heelDeg) * subRatio;
        r *= 1 + (STERNWAY - 1) * clamp(hu / hv, 0, 1);
        r += SURGE_CREEP * hull.wetted * (hv < 0.1 ? hv / 0.1 : hv < 0.5 ? (0.5 - hv) / 0.4 : 0);
        apply((-r * hrx) / hv, 0, (-r * hrz) / hv, hax, hay, haz);
      }
      // her canoe body's side force (§6.4): the linear sway damping shared by
      // lateral area (a force across her and its moments, body axes), moved
      // from her lateral area's centroid to mid-LWL; and the Munk moment
      // (about her body's vertical, + turning the bow to port)
      if (lat > 0) {
        // Y_h is lift: square to her flow at the LCB (in her body's
        // horizontal, (hs, hu)), as §6.4–6.6 have it, so it does no work
        // and, going ahead, leans forward by her leeway (Y_h·sin λ of it
        // along her bow); the slow floor under it is damping, across her.
        // Past her keel's stall §6.4's small-leeway lift gives way to the
        // columns' cross-flow drag (crossFlow), gone sliding broadside.
        const kl = (yhPerV * hv * subRatio * (1 - crossFlow)) / lat;
        const kd = (Math.max(0, SWAY_LINEAR * latRest - yhPerV * hv) * subRatio) / lat;
        const hb = Math.hypot(hs, hu);
        const c = hb > 1e-9 ? Math.abs(hu) / hb : 1; // cos λ: the lift's share across her
        const k = kl * c + kd;
        const fx = -k * latU;
        // the lift's lean, along body z, at mid-LWL and the side force's height
        const fz = hb > 1e-9 ? (kl * latU * hs * (hu < 0 ? -1 : 1)) / hb : 0;
        const tx = Math.abs(latU) > 1e-12 ? (latUY / latU) * fz : 0;
        const ty = -k * latUZ - (midAt - latZ / lat) * k * lat * hs + nhPerV * -hu * hs * subRatio + CG[0] * fz;
        const tz = k * latUY;
        F[0] += r0 * fx + r2 * fz;
        F[1] += r3 * fx + r5 * fz;
        F[2] += r6 * fx + r8 * fz;
        T[0] += r0 * tx + r1 * ty + r2 * tz;
        T[1] += r3 * tx + r4 * ty + r5 * tz;
        T[2] += r6 * tx + r7 * ty + r8 * tz;
      }
    } else
    // Hull resistance, lengthwise: skin friction (ITTC '57) and wave-making,
    // which climbs steeply toward a Froude number of 0.4, the hull speed
    {
      const ax = r0 * hullAt[0] + r1 * hullAt[1] + r2 * hullAt[2];
      const ay = r3 * hullAt[0] + r4 * hullAt[1] + r5 * hullAt[2];
      const az = r6 * hullAt[0] + r7 * hullAt[1] + r8 * hullAt[2];
      const wu = water.velocityAt(px + ax, py + ay, pz + az, t, wv);
      const rx = vx + w1 * az - w2 * ay - wu[0];
      const ry = vy + w2 * ax - w0 * az - wu[1];
      const rz = vz + w0 * ay - w1 * ax - wu[2];
      const u = r2 * rx + r5 * ry + r8 * rz; // + is moving astern
      diag.surge = -u;
      diag.sway = r0 * rx + r3 * ry + r6 * rz;
      const s = Math.abs(u);
      if (s > 1e-6 && vSub > 0) {
        const wetted = hull.wetted * Math.cbrt(Math.min(1.5, vSub / hull.restVolume) ** 2);
        const lg = Math.log10(Math.max(1e5, (s * L) / NU)) - 2;
        const cf = 0.075 / (lg * lg);
        const friction = 0.5 * RHO * s * s * wetted * cf * (1 + FORM_FACTOR) + SURGE_CREEP * wetted * Math.min(1, s / 0.1);
        const r = s / sqrtGL / 0.4;
        const r4_ = r * r * r * r;
        const waves = m * G * (0.004 * r4_ + 0.016 * r4_ * r4_) * subRatio;
        const f = -(u > 0 ? STERNWAY : -1) * (friction + waves);
        apply(r2 * f, r5 * f, r8 * f, ax, ay, az);
      }
    }

    // Keel and rudder: foils in the water flowing past them
    if (planforms) planformFoils(t, controls, water, px, py, pz, vx, vy, vz, w0, w1, w2);
    // a contract keel's bulb, along the flow past it, while it's under
    for (let k = 0; k < bulbs.length; k++) {
      const b = bulbs[k], p = b.at;
      const ax = r0 * p[0] + r1 * p[1] + r2 * p[2];
      const ay = r3 * p[0] + r4 * p[1] + r5 * p[2];
      const az = r6 * p[0] + r7 * p[1] + r8 * p[2];
      if (water.heightAt(px + ax, pz + az, t) <= py + ay) continue;
      const wu = water.velocityAt(px + ax, py + ay, pz + az, t, wv);
      const rx = vx + w1 * az - w2 * ay - wu[0];
      const ry = vy + w2 * ax - w0 * az - wu[1];
      const rz = vz + w0 * ay - w1 * ax - wu[2];
      const sp = Math.hypot(rx, ry, rz);
      if (sp < 1e-6) continue;
      const d = 0.5 * RHO * sp * b.area * ittc57((sp * b.length) / NU) * b.form; // the drag over the speed
      apply(-d * rx, -d * ry, -d * rz, ax, ay, az);
    }
    // and a contract's induced drag (§6.5.5): R_i = Y²/(π·T_e²·q) for her
    // whole side force Y (foils and canoe body, in her heeled plane), along
    // the flow at her LCB and the side force's height; ahead only
    if (cres && hv > 0.05) {
      const yh = lat > 0 ? (-yhPerV * hv * subRatio * (1 - crossFlow) * latU) / lat : 0; // the canoe body's Y_h
      const Y = sideLift + yh;
      const te = cres.effectiveDraft(hv);
      const ri = (clamp(-hu / hv, 0, 1) * Y * Y) / (Math.PI * te * te * 0.5 * RHO * hv * hv);
      if (ri > 0) {
        const yY = Math.abs(Y) > 1e-9 ? (sideLiftY + yh * hullLatY) / Y : hullLatY;
        const ax = r0 * hullAt[0] + r1 * yY + r2 * hullAt[2];
        const ay = r3 * hullAt[0] + r4 * yY + r5 * hullAt[2];
        const az = r6 * hullAt[0] + r7 * yY + r8 * hullAt[2];
        apply((-ri * hrx) / hv, 0, (-ri * hrz) / hv, ax, ay, az);
      }
    }
    // the lumped keel and rudder, for a ship without a contract's planforms
    // (a contract's flies only its own, at every speed)
    if (!planforms) for (let k = 0; k < 2; k++) {
      const p = k === 0 ? keelAt : rudderAt;
      const area = k === 0 ? spec.keel.area : spec.rudder.area;
      if (area <= 0) continue;
      const ax = r0 * p[0] + r1 * p[1] + r2 * p[2];
      const ay = r3 * p[0] + r4 * p[1] + r5 * p[2];
      const az = r6 * p[0] + r7 * p[1] + r8 * p[2];
      const h = water.heightAt(px + ax, pz + az, t);
      const wet = Math.min(1, Math.max(0, (h - py - ay) / 0.3 + 0.5));
      if (wet <= 0) continue;
      const wu = water.velocityAt(px + ax, py + ay, pz + az, t, wv);
      // the flow past the foil is the water's velocity less the foil's
      const rx = wu[0] - (vx + w1 * az - w2 * ay);
      const ry = wu[1] - (vy + w2 * ax - w0 * az);
      const rz = wu[2] - (vz + w0 * ay - w1 * ax);
      const ux = r0 * rx + r3 * ry + r6 * rz;
      const uz = r2 * rx + r5 * ry + r8 * rz;
      const qa = 0.5 * RHO * (ux * ux + uz * uz) * area * wet;
      if (k === 0) foilForce(ux, uz, 0, 1, qa, false, keelSlope, hull.keel.aspect);
      else {
        // + rudder: the trailing edge to starboard, which pushes the stern to port and the bow to starboard
        const d = clamp(controls.rudder ?? 0, -1, 1) * RUDDER_MAX;
        foilForce(ux, uz, Math.sin(d), Math.cos(d), qa, false, rudderSlope, rudderAspect);
      }
      const fx = foil[0], fz = foil[1];
      apply(r0 * fx + r2 * fz, r3 * fx + r5 * fz, r6 * fx + r8 * fz, ax, ay, az);
    }

    // The wind, sampled once at the mast: it doesn't change across a deck
    const mx = r0 * tack[0] + r1 * (tack[1] + CE_HEIGHT * spec.sail.luff) + r2 * tack[2];
    const my = r3 * tack[0] + r4 * (tack[1] + CE_HEIGHT * spec.sail.luff) + r5 * tack[2];
    const mz = r6 * tack[0] + r7 * (tack[1] + CE_HEIGHT * spec.sail.luff) + r8 * tack[2];
    const tv = wind.at(px + mx, pz + mz, t, tw);
    const twx = tv[0], twz = tv[1];

    // The sail. The apparent wind at the mast decides where the boom goes:
    // to leeward, as far as the sheet lets it. Either it lies along the wind,
    // luffing, or it is pinned at the sheet and the wind meets it at an angle.
    {
      const ax = twx - (vx + w1 * mz - w2 * my);
      const ay = -(vy + w2 * mx - w0 * mz);
      const az = twz - (vz + w0 * my - w1 * mx);
      const ux = r0 * ax + r3 * ay + r6 * az;
      const uz = r2 * ax + r5 * ay + r8 * az;
      if (rs) {
        // a contract's own sails, each in its own air
        diag.awSpeed = Math.hypot(ux, uz);
        diag.awAngle = Math.atan2(-ux, uz);
        if (crew) crewTo(ux, r3, controls.aboard === false ? 0 : controls.crew);
        sailDry = mainDry(t, water, clamp(controls.sail ?? 0, 0, 1));
        riggedSails(t, controls, wind, px, py, pz, vx, vy, vz, w0, w1, w2);
      } else {
      // where the boom would lie if let go (amidships in a flat calm)
      const free = ux * ux + uz * uz > 1e-4 ? Math.atan2(ux, uz) : 0;
      const limit = BOOM_IN + (BOOM_OUT - BOOM_IN) * clamp(controls.sheet ?? 0.5, 0, 1);
      boomGoal = free >= 0 ? Math.min(free, limit) : Math.max(free, -limit);
      if (!Number.isFinite(boomAt)) boomAt = boomGoal;
      const boom = boomAt;
      diag.boom = boom;
      diag.awSpeed = Math.hypot(ux, uz);
      diag.awAngle = Math.atan2(-ux, uz);
      if (crew) crewTo(ux, r3, controls.aboard === false ? 0 : controls.crew);
      diag.sailForce = 0;
      const raised = clamp(controls.sail ?? 0, 0, 1);
      if (raised > 0) {
        const sb = Math.sin(boom), cbm = Math.cos(boom);
        const qa = 0.5 * rhoAir * (ux * ux + uz * uz) * spec.sail.area * raised;
        foilForce(ux, uz, sb, cbm, qa, true, 0, sailAspect);
        const fx = foil[0], fz = foil[1];
        diag.sailForce = Math.hypot(fx, fz);
        // the centre of effort: a third along the foot, and up the luff where
        // a main and jib's together is, a little above the triangle's centroid
        const ex = tack[0] + (spec.sail.foot / 3) * sb, ey = tack[1] + CE_HEIGHT * spec.sail.luff, ez = tack[2] + (spec.sail.foot / 3) * cbm;
        apply(
          r0 * fx + r2 * fz,
          r3 * fx + r5 * fz,
          r6 * fx + r8 * fz,
          r0 * ex + r1 * ey + r2 * ez,
          r3 * ex + r4 * ey + r5 * ez,
          r6 * ex + r7 * ey + r8 * ez,
        );
      }
      }
    }

    // The crew's weight out to windward: a moment, their weight off the
    // centreline by crewAt·arm; or on her centreboard, below her (body −y).
    // A weight w at body offset o from where cgM has it adds (r_z·w, 0, −r_x·w), r = R·o.
    // Nobody in her (a dinghy whose sailor is in the water, or not yet aboard): she's
    // empty, her crew's weight gone from where cgM has them (crewEmpty).
    crewGone = 0;
    if (crew && !Number.isFinite(crewAt)) crewAt = crewGoal;
    if (crew && controls.aboard === false) crewEmpty();
    else if (crew) {
      const lean = boardOf ? controls.board : NaN;
      // righting her, where they stand (rightingFooting), from where cgM has them (on the centreline at their station's height)
      const bside = controls.boardSide < 0 ? -1 : controls.boardSide > 0 ? 1 : r3 > 0 ? -1 : 1;
      if (Number.isFinite(lean)) {
        rightingFooting(footing, lean, bside, r4, crewO);
        rightingFooting(footing, 0, bside, r4, crewF); // their feet: leaning back moves their weight, not where they stand
      }
      const ox = Number.isFinite(lean) ? crewO[0] : crewAt * crew.arm;
      const oy = Number.isFinite(lean) ? crewO[1] - crewY : 0;
      T[0] += (r6 * ox + r7 * oy) * crew.w;
      T[2] -= (r0 * ox + r1 * oy) * crew.w;
      crewInertia(ox, oy);
      // their footing (their feet on the board or a gunwale; at the tiller, her side deck under their weight),
      // from her centre of gravity (body) and in the world, and how tall they are above it
      const cx = Number.isFinite(lean) ? crewF[0] : crewC[0] + ox, cy = (Number.isFinite(lean) ? crewF[1] : crewDeckY) - CG[1], cz = crewC[2];
      const tall = Number.isFinite(lean) ? SAILOR_STANDING - SAILOR_LEANING * clamp(lean, 0, 1) : SAILOR_SEATED - SAILOR_HIKED * hikeFrac(crewAt);
      const fx0 = r0 * cx + r1 * cy + r2 * cz, fy0 = r3 * cx + r4 * cy + r5 * cz, fz0 = r6 * cx + r7 * cy + r8 * cz;
      // their weight, in the world: their body runs straight from their feet through it to their head, so what
      // of them is under the surface (the bottom `under` of `tall`) is buoyed up, and dragged, at its middle:
      // `under` of the way from their feet to their weight (all under, at their weight: they weigh nothing)
      const gx = r0 * (crewC[0] + ox) + r1 * (crewC[1] + oy) + r2 * cz, gz = r6 * (crewC[0] + ox) + r7 * (crewC[1] + oy) + r8 * cz;
      const eta = water.heightAt(px + fx0, pz + fz0, t);
      const under = clamp((eta - (py + fy0)) / tall, 0, 1);
      const wx = fx0 + under * (gx - fx0), wy = fy0 + (under * tall) / 2, wz = fz0 + under * (gz - fz0);
      if (under > 0) {
        // and dragged through it, a bluff body (SAILOR_CDA) whichever way they go, as much as is under:
        // no more than stops them in a substep, as the rig's pieces (wetPiece)
        const wv0 = water.velocityAt(px + wx, py + wy, pz + wz, t, wv);
        const ux = vx + w1 * wz - w2 * wy - wv0[0];
        const uy = vy + w2 * wx - w0 * wz - wv0[1];
        const uz = vz + w0 * wy - w1 * wx - wv0[2];
        const cap = 1 / (WET_N * SUBSTEP * (1 / m + (wx * wx + wy * wy + wz * wz) * wetInvI));
        const k = -Math.min(0.5 * RHO * SAILOR_CDA * under * Math.hypot(ux, uy, uz), cap);
        apply(k * ux, k * uy + under * crew.w, k * uz, wx, wy, wz);
      }
    }

    wetRig(t, water, clamp(controls.sail ?? 0, 0, 1));

    // Windage (§6.1): each element in the air at its centre (the true wind
    // less her motion there), in her heeled sail plane: ux square to her
    // centreplane and uz along it are AWS_e·sin β_e and AWS_e·cos β_e. A
    // spar feels nothing along its own length, so that is all of it. Her
    // hull (a body) shows the wind its heeled side area, ORC's projection of
    // her above the water on the vertical across her. ORC resolves it in her
    // heeled sail plane, as a VPP does, to the heel her predictions go to
    // (orcHeel); past it, it hands over (smoothly, all of it by 90°) to the
    // horizontal air square to her keel line, pushing her that way: on her
    // side, the wind on her bottom, which her heeled sail plane (body x,
    // then straight up) never sees.
    const sinHeel = Math.abs(r3);
    const tilt = Math.acos(clamp(r4, -1, 1));
    const past = tilt <= orcHeel ? 0 : tilt >= Math.PI / 2 ? 1 : smooth(tilt, orcHeel, Math.PI / 2);
    const kh = Math.hypot(r2, r8);
    const hx = kh > 1e-9 ? r8 / kh : r0, hz = kh > 1e-9 ? -r2 / kh : r6, hy = kh > 1e-9 ? 0 : r3;
    for (let k = 0; k < windage.length; k++) {
      const e = windage[k], at = windageAt[k];
      const ex = at[0], ey = at[1] + e.zPerSinHeelM * sinHeel, ez = at[2];
      const ax = r0 * ex + r1 * ey + r2 * ez;
      const ay = r3 * ex + r4 * ey + r5 * ez;
      const az = r6 * ex + r7 * ey + r8 * ez;
      const rx = twx - (vx + w1 * az - w2 * ay);
      const ry = -(vy + w2 * ax - w0 * az);
      const rz = twz - (vz + w0 * ay - w1 * ax);
      const ux = r0 * rx + r3 * ry + r6 * rz;
      const uz = r2 * rx + r5 * ry + r8 * rz;
      const h = e.shape === "body" ? past : 0;
      if (h < 1) {
        elementForce(e, ux, uz, sinHeel, rhoAir, windageF);
        const fx = windageF[0] * (1 - h), fz = windageF[1] * (1 - h);
        apply(r0 * fx + r2 * fz, r3 * fx + r5 * fz, r6 * fx + r8 * fz, ax, ay, az);
      }
      if (h > 0) {
        elementForce(e, hx * rx + hy * ry + hz * rz, uz, sinHeel, rhoAir, windageF);
        const fx = windageF[0] * h, fz = windageF[1] * h;
        apply(hx * fx + r2 * fz, hy * fx + r5 * fz, hz * fx + r8 * fz, ax, ay, az);
      }
    }

    // The anchor: a rode from the bow that pulls once it is taut
    const anchor = controls.anchor;
    if (anchor && anchor.at) {
      const ax = r0 * bowAt[0] + r1 * bowAt[1] + r2 * bowAt[2];
      const ay = r3 * bowAt[0] + r4 * bowAt[1] + r5 * bowAt[2];
      const az = r6 * bowAt[0] + r7 * bowAt[1] + r8 * bowAt[2];
      const dx = anchor.at[0] - (px + ax), dy = anchor.at[1] - (py + ay), dz = anchor.at[2] - (pz + az);
      const d = Math.hypot(dx, dy, dz);
      const over = d - Math.max(0, anchor.rode ?? 0);
      if (over > 0 && d > 1e-6) {
        const nx = dx / d, ny = dy / d, nz = dz / d;
        // how fast the bow is moving away from the anchor
        const out = -((vx + w1 * az - w2 * ay) * nx + (vy + w2 * ax - w0 * az) * ny + (vz + w0 * ay - w1 * ax) * nz);
        const pull = Math.min(anchorMax, Math.max(0, anchorK * over + anchorC * out));
        apply(pull * nx, pull * ny, pull * nz, ax, ay, az);
      }
    }
  }

  /** One semi-implicit Euler substep from F and T. */
  function integrate(h) {
    const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
    // linear: in the body frame, where the added mass is diagonal
    const fx = (r0 * F[0] + r3 * F[1] + r6 * F[2]) / ((m - crewGone) * (1 + ADDED_MASS[0] * subRatio));
    const fy = (r1 * F[0] + r4 * F[1] + r7 * F[2]) / ((m - crewGone) * (1 + ADDED_MASS[1] * subRatio));
    const fz = (r2 * F[0] + r5 * F[1] + r8 * F[2]) / ((m - crewGone) * (1 + ADDED_MASS[2] * subRatio));
    V[0] += (r0 * fx + r1 * fy + r2 * fz) * h;
    V[1] += (r3 * fx + r4 * fy + r5 * fz) * h;
    V[2] += (r6 * fx + r7 * fy + r8 * fz) * h;
    P[0] += V[0] * h;
    P[1] += V[1] * h;
    P[2] += V[2] * h;
    // angular: Euler's equations in the body frame
    const tx = r0 * T[0] + r3 * T[1] + r6 * T[2];
    const ty = r1 * T[0] + r4 * T[1] + r7 * T[2];
    const tz = r2 * T[0] + r5 * T[1] + r8 * T[2];
    let ox = r0 * W[0] + r3 * W[1] + r6 * W[2];
    let oy = r1 * W[0] + r4 * W[1] + r7 * W[2];
    let oz = r2 * W[0] + r5 * W[1] + r8 * W[2];
    const lx = (I[0] + crewI[0]) * ox, ly = (I[1] + crewI[1]) * oy, lz = (I[2] + crewI[2]) * oz;
    const gx = oy * lz - oz * ly, gy = oz * lx - ox * lz, gz = ox * ly - oy * lx;
    ox += ((tx - gx) / (I[0] * (1 + ADDED_INERTIA[0] * subRatio) + crewI[0])) * h;
    oy += ((ty - gy) / (I[1] * (1 + ADDED_INERTIA[1] * subRatio) + crewI[1])) * h;
    oz += ((tz - gz) / (I[2] * (1 + ADDED_INERTIA[2] * subRatio) + crewI[2])) * h;
    const wx = r0 * ox + r1 * oy + r2 * oz;
    const wy = r3 * ox + r4 * oy + r5 * oz;
    const wz = r6 * ox + r7 * oy + r8 * oz;
    W[0] = wx;
    W[1] = wy;
    W[2] = wz;
    // q̇ = ½ ω ⊗ q
    const qx = Q[0], qy = Q[1], qz = Q[2], qw = Q[3];
    const k = 0.5 * h;
    const nx = qx + k * (qw * wx + wy * qz - wz * qy);
    const ny = qy + k * (qw * wy + wz * qx - wx * qz);
    const nz = qz + k * (qw * wz + wx * qy - wy * qx);
    const nw = qw - k * (wx * qx + wy * qy + wz * qz);
    const n = Math.hypot(nx, ny, nz, nw);
    Q[0] = nx / n;
    Q[1] = ny / n;
    Q[2] = nz / n;
    Q[3] = nw / n;
  }

  /** Copy a state into the working arrays, as the centre of gravity's motion. */
  function load(state) {
    const q = state.quaternion ?? [0, 0, 0, 1];
    const p = state.position ?? [0, 0, 0];
    const v = state.velocity ?? [0, 0, 0];
    const w = state.spin ?? [0, 0, 0];
    boomAt = Number.isFinite(state.boom) ? state.boom : NaN;
    if (crew) crewAt = Number.isFinite(state.crew) ? state.crew : NaN;
    if (head0) jibAt = Number.isFinite(state.jib) ? state.jib : NaN;
    Q[0] = q[0];
    Q[1] = q[1];
    Q[2] = q[2];
    Q[3] = q[3];
    W[0] = w[0];
    W[1] = w[1];
    W[2] = w[2];
    rotation();
    const ax = R[0] * CG[0] + R[1] * CG[1] + R[2] * CG[2];
    const ay = R[3] * CG[0] + R[4] * CG[1] + R[5] * CG[2];
    const az = R[6] * CG[0] + R[7] * CG[1] + R[8] * CG[2];
    P[0] = p[0] + ax;
    P[1] = p[1] + ay;
    P[2] = p[2] + az;
    V[0] = v[0] + W[1] * az - W[2] * ay;
    V[1] = v[1] + W[2] * ax - W[0] * az;
    V[2] = v[2] + W[0] * ay - W[1] * ax;
  }

  /** The working arrays as a new state of the body origin. */
  function store(t, acc) {
    rotation();
    const ax = R[0] * CG[0] + R[1] * CG[1] + R[2] * CG[2];
    const ay = R[3] * CG[0] + R[4] * CG[1] + R[5] * CG[2];
    const az = R[6] * CG[0] + R[7] * CG[1] + R[8] * CG[2];
    const out = {
      position: [P[0] - ax, P[1] - ay, P[2] - az],
      quaternion: [Q[0], Q[1], Q[2], Q[3]],
      velocity: [V[0] - (W[1] * az - W[2] * ay), V[1] - (W[2] * ax - W[0] * az), V[2] - (W[0] * ay - W[1] * ax)],
      spin: [W[0], W[1], W[2]],
      t,
      acc,
      boom: boomAt,
    };
    if (crew) out.crew = crewAt;
    if (head0) out.jib = jibAt;
    return out;
  }

  /**
   * Each of a contract's sails as forces() last flew it (read().sails;
   * trim.js reads the trim off it): its chord now and where the wind and
   * sheet put it (rad, + to starboard), the sheet's angle (rad, ≥ 0), its
   * air's angle (rad, + from starboard) and β_e, its sheeting angle δ_s (+
   * to leeward), upwash ε and α (deg), CL and CD (blanket or wing applied,
   * before flattening), area (m², after reef or furl) and q (Pa).
   */
  // read().sails: one array of one object per sail, filled in place on each read (no allocation)
  const sailsOut = [];
  function sailsRead() {
    for (let i = 0; i < sailN; i++) {
      const S = rs.sails[i];
      const o = sailsOut[i] ?? (sailsOut[i] = { id: S.id, main: S.main });
      o.angle = S.main ? boomAt : headAngle(S, jibAt);
      o.goal = S.main ? boomGoal : headAngle(S, jibGoal);
      o.limit = sLimit[i];
      o.from = sFrom[i];
      o.beta = Math.abs(sFrom[i]) / DEG;
      o.sheet = sSheet[i];
      o.upwash = sUp[i];
      o.alpha = sAlpha[i];
      o.cl = sCl[i];
      o.cd = sCd[i];
      o.area = sArea[i];
      o.q = sQ[i];
    }
    return sailsOut;
  }

  return {
    spec,
    /** her moments of inertia about her centre of gravity (kg·m², body axes: pitch, yaw, roll), without added mass */
    inertia: [I[0], I[1], I[2]],
    /** her centre of gravity in the body frame */
    cg: [CG[0], CG[1], CG[2]],
    /** hull speed (m/s): 1.34·√(LWL in feet) knots */
    hullSpeed: 1.34 * Math.sqrt(L / 0.3048) * 0.514444,

    /**
     * Floating level with its waterline at sea level, still.
     * `yaw` is the rotation about +Y (the object's), so the heading is −yaw.
     * @returns {ShipState}
     */
    rest({ position = [0, 0, 0], yaw = 0, t = 0 } = {}) {
      return {
        position: [position[0] ?? 0, 0, position[2] ?? 0],
        quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
        velocity: [0, 0, 0],
        spin: [0, 0, 0],
        t,
        acc: 0,
      };
    },

    /**
     * Advance by dt, in whole 1/120 s substeps; the remainder is carried in
     * `acc` to the next call.
     * @param {ShipState} state
     * @param {ShipControls} controls
     * @param {ShipEnv} env
     * @param {number} dt
     * @returns {ShipState}
     */
    step(state, controls = {}, env = {}, dt = 0) {
      let acc = (state.acc ?? 0) + Math.max(0, dt);
      let n = Math.floor(acc / SUBSTEP + 1e-6);
      acc = Math.max(0, acc - n * SUBSTEP);
      if (acc < 1e-9) acc = 0;
      if (n > MAX_SUBSTEPS) n = MAX_SUBSTEPS;
      const water = env.water ?? CALM;
      const wind = env.wind ?? STILL;
      const c = controls ?? {};
      load(state);
      let t = state.t ?? 0;
      for (let i = 0; i < n; i++) {
        forces(t, c, water, wind);
        integrate(SUBSTEP);
        boomAt += clamp(boomGoal - boomAt, -BOOM_RATE * SUBSTEP, BOOM_RATE * SUBSTEP);
        if (crew) crewAt += clamp(crewGoal - crewAt, -CREW_RATE * SUBSTEP, CREW_RATE * SUBSTEP);
        if (head0) jibAt += clamp(jibGoal - jibAt, -JIB_RATE * SUBSTEP, JIB_RATE * SUBSTEP);
        t += SUBSTEP;
      }
      return store(t, acc);
    },

    /**
     * The forces and moments on her at a state, with no integration: the
     * sum `step` would integrate in its first substep, except that the boom
     * is where the wind and the sheet put it (its goal), not where its
     * swing has got to. Gravity, buoyancy, resistance, foils, sail, windage
     * and the anchor, all in the world frame: `force` (N), `torque` (N·m)
     * about her centre of gravity `cg` (world), and her weight (N). A rig
     * contract's crew sit at `pose.crew` (−1..1 of their arm, + starboard,
     * as the state's) if it's given, else where the wind and her heel put
     * them; `crew` says where that was. Its headsails are at `pose.jib` (as
     * the state's) if it's given, else at their goal, as the boom; `jib`
     * says where that was.
     * @param {{ position: number[], quaternion: number[], t?: number, crew?: number, jib?: number }} pose  her body origin's
     * @param {{ velocity?: number[], spin?: number[] }} [motion]  the body origin's velocity, world spin
     * @param {ShipControls} [controls]
     * @param {ShipEnv} [env]
     */
    wrench(pose, motion = {}, controls = {}, env = {}) {
      load({ position: pose.position, quaternion: pose.quaternion, velocity: motion?.velocity, spin: motion?.spin, crew: pose.crew, jib: pose.jib });
      forces(pose.t ?? 0, controls ?? {}, env.water ?? CALM, env.wind ?? STILL);
      const out = {
        force: [F[0], F[1], F[2]],
        torque: [T[0], T[1], T[2]],
        cg: [P[0], P[1], P[2]],
        boom: boomAt,
        weight: m * G,
      };
      if (crew) out.crew = crewAt;
      if (head0) out.jib = jibAt;
      return out;
    },

    /**
     * What a sailor would read off the boat: speed through the water
     * (forward, m/s; negative going astern), heading (0 = −Z, increasing
     * toward +X), heel (+ starboard down), pitch (+ bow up), leeway (the
     * angle between the bow and the way the hull moves through the water,
     * + sliding to starboard), the apparent wind's speed and the angle it
     * comes from (+ from starboard), the boom's angle (+ out to starboard),
     * the sail's force (N) and how much of the hull is under water (0..1).
     * @param {ShipState} state
     * @param {ShipControls} controls
     * @param {ShipEnv} env
     */
    read(state, controls = {}, env = {}) {
      load(state);
      forces(state.t ?? 0, controls ?? {}, env.water ?? CALM, env.wind ?? STILL);
      // the bow (−Z) and starboard (+X) in the world
      const fx = -R[2], fy = -R[5], fz = -R[8];
      const sy = R[3];
      const speed = diag.surge;
      const sway = diag.sway;
      return {
        speed,
        heading: Math.atan2(fx, -fz),
        heel: Math.asin(clamp(-sy, -1, 1)),
        // how fast her heel is changing (rad/s, the heel's sense): her spin about her bow-to-stern axis
        roll: -(R[2] * W[0] + R[5] * W[1] + R[8] * W[2]),
        pitch: Math.asin(clamp(fy, -1, 1)),
        leeway: Math.hypot(speed, sway) > 0.05 ? Math.atan2(sway, Math.abs(speed)) : 0,
        apparentWind: { speed: diag.awSpeed, angle: diag.awAngle },
        boom: diag.boom,
        sailForce: diag.sailForce,
        submerged: diag.submerged,
        ...(crew ? { crew: crewAt } : null),
        ...(head0 ? { jib: jibAt } : null),
        ...(cres ? { planing: diag.planing } : null),
        ...(rs ? { sails: sailsRead() } : null),
      };
    },
  };
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Smoothstep: 0 at lo, 1 at hi, S = t²(3 − 2t) between (§6.2's S). */
function smooth(x, lo, hi) {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}
