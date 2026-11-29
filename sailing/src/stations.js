// The verbs aboard (DESIGN.md, "Play"): what the use prompt offers when you
// look at the helm, the mainsheet, the mast and sail or the windlass from
// within reach (her ladder's Climb is walk's: walk.ladder), and what its keys do. Commands over the stage's
// contract (EDITOR.md, "A command"); held verbs are sessions the prompt keeps
// open while the key is down.
//
// Reach is the stage's (scene/STAGE.md, "Bodies"): each verb says `reach: true`,
// and the stage measures from the body's eye to what you look at (the point
// the look lands on, when it lands on the thing or something under it, else
// its box) against the body's reach (the crew's: 2.5 m). So the boom over
// the cockpit is in reach when it's over your head, however far its
// gooseneck is; in Look (the orbit camera) everything is. Looked at from further off than the
// body reaches (up to FAR), a station still
// answers, greyed, with where to go to work it ("Sail · walk to the cockpit"),
// or, when you're already at one of the sail's stations, which to take
// ("Sail · work it at the wheel or the mainsheet (F)").
//
// The stations you stand at and lock in to (crew.take: the "station" body
// over walk, its eye at the station's stand spot (walk.stand), its keys
// declared; F again leaves, and walk stands you there):
// - the helm: A / D steer; the sheet and the halyard are led aft, so Q / E
//   trim the sheet and hold R raises or lowers the sail from there too;
// - the mainsheet (a traveller aft in the cockpit, by the boom's end): Q / E
//   trim, hold R raises or lowers;
// - the mast (looking at the mast, or at the rig by its gooseneck): the
//   halyard, hold R. Not the sheet: the mast is no place to trim a sail
//   from, unless she has neither a helm nor a mainsheet to trim it at.
// Without locking in: the rig (and its mast) offers a quick hold R, and hold
// Q / E only on a ship with no mainsheet; the mainsheet a quick hold Q / E
// but not R (take it, F, to raise the sail there, as at the wheel); the
// windlass its own.
//
// A station's lasting setting is its trait, written through ctx.sim.commit
// when you let go (and at the helm each time a steering key comes up, so a
// tab that closes leaves the wheel where it was); while you work it, your
// live input goes through ctx.sim.input. Whoever is changing a station's
// value holds its "station" claim, so one person steers (or trims) at a
// time; a claim lost to someone else stops you without writing, and a
// station that's gone stops you too. The sail's claim is held only while a
// key is down, wherever it's worked from: someone at the mast (who holds the
// sail's "halyard" claim) doesn't stop the helmsman trimming. The helmsman
// holds the wheel's pose too, so it turns as their key does, not a round
// trip later.
//
// The jib (DESIGN.md, "Trim feedback" §2) is worked from its winches, port
// and starboard in the cockpit, each a post you lock in to (F): Q / E trim
// its sheet, but only from the winch on the side its clew is (the working
// sheet; the other is lazy), B makes it fast on this winch's side or lets it
// fly, hold R furls or unfurls it. Its `held` side is the physics' jibHeld:
// held on the windward side the jib is backed. From the helm, B backs it to
// windward (to bear away out of irons) or lets it fly; furled, B unrolls it
// backed (the furling line is led aft, as the sheets are). With its own air
// within its zero-lift angle of dead ahead, where the physics backs it on
// either side (trim.js heldEitherSide), B backs it on the side that turns her
// bow the way the wheel is over: that is how she leaves her anchor on the
// tack you choose. Further off, only windward backs it, so the wind decides,
// and the hint names the way her bow will go. Whoever is changing
// one of its fields holds the jib's "station" claim (only while the key is
// down, as the sail's), so two people can't trim one sheet; each winch's own
// "station" claim says who stands there.
//
// Looking at the mast (a part of the ship with no traits of its own) works
// the sail it carries: the rig hangs under it, or it carries the mast's tag.

import { ANCHOR, BOARD, HALYARD, HELM, MAINSHEET, RODE, SAIL, STATION, TILLER, WINCH, isUnder, shipOf, sideName, tillerTransform, wheelTransform } from "./traits.js";
import { heldEitherSide, trimOf } from "./trim.js";
import { apply, invert } from "./frames.js";
import { bodyOf, rigContractOf } from "./body.js";
import { KNOCKED_UP, LEANING_DROP, LEAN_RATE, OVERBOARD, RIGHTED_UP, RUDDER_TRAVEL, SETTLED_ROLL, SEATED_EYE, SEAT_FORWARD, STANDING_EYE, boardFooting, climbsIn, crossed, dinghyOf, hikeOf, hikeStep, knockedDown, seatOn, seatedEye, sideOf } from "./dinghy.js";

/** jibState's trim, written in place each frame (no allocation). */
const JIB_TRIM = {};

export { RODE };

/** How far off a station you look at still says where to go to work it (m). */
export const FAR = 12;
export const WHEEL_RATE = 0.6; // of the wheel's travel per second, while A or D is held
export const RAISE_RATE = 1 / 4; // the sail, all the way in 4 s
export const SHEET_RATE = 0.25; // per second
export const WINCH_RATE = RODE / 6; // m/s: a full rode comes up in 6 s
export const FURL_RATE = 1 / 4; // the jib, all the way in or out in 4 s (as the halyard)
const BREAKOUT = 4;

/**
 * The side B at the helm makes the jib fast on (−1 port, +1 starboard), by
 * its own air (`from`, rad, + from starboard; its zero-lift angle `alpha0`,
 * deg): to windward; where either side backs it (trim.js heldEitherSide),
 * opposite the wheel (`wheel`, −1..1: held to starboard, it pushes her bow
 * to port), or amidships to windward, else the clew's side (`clew`), else
 * starboard. Whichever, the side chosen backs it, so her bow goes to the
 * other side: the hint's "bow to …".
 */
export function helmBackSide({ from, alpha0 = 0, wheel = 0, clew = 0 }) {
  const a = Number(from) || 0;
  const w = Number(wheel) || 0;
  if (heldEitherSide(a, alpha0) && Math.abs(w) > 0.05) return -Math.sign(w);
  return (a > 0 ? 1 : a < 0 ? -1 : 0) || (clew > 0 ? 1 : clew < 0 ? -1 : 0) || 1;
} // m of winding to bring up an anchor that's down short

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Is `point` within `reach` (the body's: scene/STAGE.md, "Bodies") of an eye at `from`? */
export function within(from, point, reach) {
  if (!Array.isArray(from) || !Array.isArray(point)) return false;
  return dist(from, point) <= reach;
}

/**
 * How far a look is from `target` (m): to where it landed, when it landed on
 * the target or anything under it (its distance, else its point from the
 * eye); else from the eye to the target's origin. Infinity with no eye.
 * Pure.
 * @param {{ scene, from?: number[], hit?: { id, point?, distance? } }} c  the prompt's look
 * @param {string} target
 * @param {number[] | null} origin  the target's origin (world)
 */
export function lookDistance(c, target, origin) {
  const h = c?.hit;
  if (h?.id != null && isUnder(c.scene, h.id, target)) {
    if (Number.isFinite(h.distance)) return h.distance;
    if (Array.isArray(h.point) && Array.isArray(c.from)) return dist(c.from, h.point);
  }
  return Array.isArray(c?.from) && Array.isArray(origin) ? dist(c.from, origin) : Infinity;
}

/** Within this of a station (eye to its origin, m) you're at it, for where-to-go: a cockpit's length. */
export const NEAR = 3.5;

const orList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);

/**
 * Where to go to work a station of `kind` ("helm", "mainsheet", "sail",
 * "anchor") on a ship with these stations (ctx.sim.stationsOf): the greyed
 * line the prompt shows when it's out of reach. `near` says which of her
 * sail's stations you're already at (within NEAR): then it names the station
 * to take, not a place to walk to (at the wheel, the sail overhead isn't
 * "walk to the cockpit"). Pure.
 * @param {string} kind
 * @param {{ helm?, tiller?: boolean, mainsheet?, sail? }} stations  (`tiller`: her helm is a tiller)
 * @param {{ helm?: boolean, mainsheet?: boolean, mast?: boolean }} near
 */
export function walkTo(kind, stations = {}, near = {}) {
  const wheel = stations.tiller ? "the tiller" : "the wheel";
  switch (kind) {
    case "helm":
      return `Helm · walk to ${wheel}`;
    case "mainsheet":
      return "Mainsheet · walk to the cockpit";
    case "sail": {
      const here = [stations.helm && near.helm && wheel, stations.mainsheet && near.mainsheet && "the mainsheet", near.mast && "the mast"].filter(Boolean);
      if (here.length) return `Sail · work it at ${orList(here)} (F)`;
      if (stations.mainsheet) return "Sail · walk to the cockpit";
      if (stations.helm) return `Sail · walk to ${wheel}, or the mast`;
      return "Sail · walk to the mast";
    }
    case "anchor":
      return "Anchor · walk to the windlass";
    case "winch":
      return "Jib winch · walk to the cockpit";
    default:
      return null;
  }
}

// ─── the keys a station declares ──────────────────────────────────────
// Each with what it does (scene/STAGE.md, "Bodies": a label names the action, not
// its state, and codes labelled alike do the same thing): the key handlers
// below read ev.key, so these are the codes a keyboard (or the stage's touch
// pad, which presses the first of a label's codes) sends for them.
const declare = (code, label) => Object.freeze({ code, label });
/** Q / E: the sheet the station works (the main's at a post or the helm, the jib's at its winch) toward 0 hard in, 1 eased. */
const HAUL = declare("KeyQ", "Haul in");
const EASE = declare("KeyE", "Ease out");
/** Hold R: the main's halyard (raises it when it's down, lowers it when it's up). */
const HALYARD_KEY = declare("KeyR", "Halyard");
/** Hold R at a winch: the jib's furler (furls it when it's out, unrolls it when it's furled). */
const FURLER = declare("KeyR", "Furler");
/** B: back the jib (at a winch, make it fast on this side), or let it fly when it's held. */
const BACK = declare("KeyB", "Back jib / let fly");
/** A / ← and D / →: the wheel toward −1 or +1 (the rudder's sign: + turns her bow to starboard, physics.js). */
const STEER = Object.freeze([declare("KeyA", "Steer to port"), declare("KeyD", "Steer to starboard"), declare("ArrowLeft", "Steer to port"), declare("ArrowRight", "Steer to starboard")]);
const LEAVE = declare("KeyF", "Leave");
/** At a tiller: W / S hike out or sit in on the side you're on, Space crosses to the other side deck. */
const HIKE = Object.freeze([declare("KeyW", "Hike out"), declare("KeyS", "Sit in")]);
const CROSS = declare("Space", "Cross the boat");
/** On the board: W / S lean back or come in, F lets go. */
const LEAN = Object.freeze([declare("KeyW", "Lean back"), declare("KeyS", "Come in")]);
const LET_GO = declare("KeyF", "Let go");
/** How fast a righting sailor's eye moves to where they now stand (m/s of world time), and how far above the water it stays (m). */
const EYE_SPEED = 2;
const ABOVE_WATER = 0.4;

/** Whether the sheet can be trimmed at the mast: only on a ship with neither a helm nor a mainsheet to trim it at. */
export const sheetAtMast = (stations = {}) => !stations.helm && !stations.mainsheet;

/** The world's grid (s): processes are stepped at every multiple of it. Scene's STEP_S, copied (a package stands alone). */
export const STEP_S = 1 / 60;
/** The index of the last grid point at or before world time t. Scene's gridIndex, copied. */
export const gridIndex = (t) => Math.floor(t / STEP_S + 1e-9);

/**
 * A held station's clock: world time in whole steps of the world's grid.
 * Made with `clock` (this view's world time, `clock.t()`) where the
 * hold begins; each call gives back the grid steps t has crossed since the
 * last, n·STEP_S (the same double for the same n). A held key moves its
 * value by the world time it was held, never by the frames' dt: the dt's
 * last bits depend on how far the page's clock had run, and so does a
 * view's t, but not which grid points t has passed (DESIGN.md,
 * "Determinism"). So a hold moves only while the world runs, and on a
 * follower with the follower's t. A view's t never decreases (scene,
 * clock.js), so neither does a hold.
 * @param {() => number} clock
 * @returns {() => number}
 */
export function worldSteps(clock) {
  let k = gridIndex(clock());
  return () => {
    const n = gridIndex(clock()) - k;
    k += n;
    return n * STEP_S;
  };
}

/** `v` moved toward `goal` by at most `rate·dt`. */
export function approach(v, goal, rate, dt) {
  const d = goal - v;
  const s = rate * dt;
  return Math.abs(d) <= s ? goal : v + Math.sign(d) * s;
}

/** The wheel turned for `dt` with `dir` held (−1 port, +1 starboard): toward ±1, staying where it's left. */
export const wheelStep = (angle, dir, dt, rate = WHEEL_RATE) => (dir ? approach(angle, Math.sign(dir), rate, dt) : angle);

/**
 * A held verb that moves one number toward a goal while the key is down,
 * by the world time it's held (worldSteps on `clock`, read at each update:
 * the stage's dt is not used). Pure but for what it's handed: `input` for each live value, `commit` once
 * at the end (let go or cancelled: wherever it got to), `alive()` false when
 * the station's gone or the claim was lost (then it stops, writing nothing),
 * `done` when it's over either way.
 * @param {{ value: number, goal: number, rate: number, clock(): number, input(v), commit(v), alive?(): boolean, done?() }} o
 * @returns {{ update(), end(), cancel(), readonly value: number, readonly open: boolean }}
 */
export function heldTrim({ value, goal, rate, clock, input, commit, alive = () => true, done = () => {} }) {
  let v = value;
  let open = true;
  const steps = worldSteps(clock);
  const close = (write) => {
    if (!open) return;
    open = false;
    if (write) commit(v);
    done();
  };
  return {
    update() {
      if (!open) return;
      if (!alive()) return close(false);
      v = approach(v, goal, rate, steps());
      input(v);
    },
    end: () => close(alive()),
    cancel: () => close(alive()),
    get value() {
      return v;
    },
    get open() {
      return open;
    },
  };
}

/**
 * Winding the anchor up while the key is down: the chain comes in at
 * WINCH_RATE for the world time it's held (worldSteps on `clock`), and an
 * anchor down short still takes a moment to break out.
 * Up, it commits { down: false, rode: 0 } at once; let go before that, the
 * rode where it got to.
 * @param {{ rode: number, clock(): number, input(fields), commit(fields), alive?(): boolean, done?() }} o
 */
export function heldWeigh({ rode, clock, input, commit, alive = () => true, done = () => {} }) {
  const start = Math.max(0, Number(rode) || 0);
  let left = Math.max(start, BREAKOUT); // metres of winding still to do
  let open = true;
  const steps = worldSteps(clock);
  const out = () => Math.max(0, Math.min(start, left));
  const close = (fields) => {
    if (!open) return;
    open = false;
    if (fields) commit(fields);
    done();
  };
  return {
    update() {
      if (!open) return;
      if (!alive()) return close(null);
      left -= WINCH_RATE * steps();
      if (left <= 0) return close({ down: false, rode: 0 });
      input({ rode: out() });
    },
    end: () => close(alive() ? { rode: out() } : null),
    cancel: () => close(alive() ? { rode: out() } : null),
    get open() {
      return open;
    },
  };
}

/**
 * The commands for the use prompt, and Come aboard (Enter, and a button
 * on the bar of tools in every body: show ["world"]).
 * @param {object} api
 * @param {{ sea, sim, crew }} ctx
 */
export function stationCommands(api, ctx) {
  const clock = api.use("clock");
  const poses = api.use("poses");
  const claiming = api.use("claims");
  const objectOf = (sc, id) => sc?.objects?.[id] ?? null;
  const traitOf = (sc, id, key) => objectOf(sc, id)?.traits?.[key] ?? null;
  const originOf = (id) => {
    const m = api.worldOf(id);
    return m ? [m[12], m[13], m[14]] : null;
  };
  const distanceTo = (c, target) => lookDistance(c, target, originOf(target));
  // reach is the stage's: a verb that says `reach: true` applies only within the body's reach (from, reach on every surface)
  const reachOf = (c) => (typeof c?.reach === "number" ? c.reach : Infinity);
  const value = (id) => ctx.sim.value(id) ?? {};
  const someoneElse = (id, kind = STATION) => {
    const by = claiming.claimedBy(id, kind);
    return !!by && !by.mine;
  };
  const exists = (id) => !!api.scene().objects?.[id];
  const stationsOf = (sc, id) => {
    const ship = shipOf(sc, id);
    return ship ? (ctx.sim.stationsOf(ship) ?? {}) : {};
  };
  const me = () => ctx.crew.me() ?? {};

  // Held verbs' claims, counted: haul in and ease out at once share one
  // claim, and it goes when the last of them lets go.
  const claims = new Map(); // id → { release, lost, n }

  /**
   * Take a station's claim for a held verb; null when someone else has it.
   * `lost()` says whether it has gone since.
   */
  function claim(id) {
    let h = claims.get(id);
    if (!h || h.lost) {
      const entry = { release: null, lost: false, n: 0 };
      entry.release = claiming.claim(id, STATION, { onLost: () => (entry.lost = true) });
      if (!entry.release) return null;
      claims.set(id, (h = entry));
    }
    h.n++;
    let gone = false;
    return {
      lost: () => h.lost,
      release() {
        if (gone) return;
        gone = true;
        if (--h.n > 0) return;
        if (claims.get(id) === h) claims.delete(id);
        ctx.sim.input(id, null); // the lasting value is in the doc now
        h.release();
      },
    };
  }

  /** A held trim of one field of a station, under its claim. */
  function trim(id, field, goal, rate, fallback) {
    const c = claim(id);
    if (!c) return undefined;
    const v = Number(value(id)[field]);
    return heldTrim({
      value: Number.isFinite(v) ? v : fallback,
      goal,
      rate,
      clock: () => clock.t(),
      input: (x) => ctx.sim.input(id, { [field]: x }),
      commit: (x) => ctx.sim.commit(id, { [field]: x }),
      alive: () => !c.lost() && exists(id),
      done: () => c.release(),
    });
  }

  // ─── the sail, and what works it ───────────────────────────────────────

  const raised = (id) => {
    const v = Number(value(id).raised);
    return Number.isFinite(v) ? v : 1;
  };
  const pct = (v) => Math.round((Number(v) || 0) * 100);
  /** A held trim of the sheet, toward `goal` (0 in, 1 out). */
  const trimSheet = (id, goal) => trim(id, "sheet", goal, SHEET_RATE, 0.5);
  /** The halyard, held: a raised sail comes down, a lowered one goes up. */
  const hoist = (id) => trim(id, "raised", raised(id) > 0.5 ? 0 : 1, RAISE_RATE, 1);

  /**
   * The sail station a look at `target` works, and whether that look is at
   * its mast: the station itself; or (the mast) a traitless object aboard
   * the same ship that the rig hangs under, or one tagged as her mast.
   * Else null: anything else aboard (a table in the cockpit) is no part of
   * the sail.
   */
  function sailOf(sc, target) {
    if (traitOf(sc, target, SAIL)) return { id: target, mast: false };
    const o = objectOf(sc, target);
    if (!o || (o.traits && Object.keys(o.traits).length)) return null;
    const ship = shipOf(sc, target);
    const id = ship && ship !== target ? ctx.sim.stationsOf(ship)?.sail : null;
    if (!id || id === target) return null;
    if (isUnder(sc, id, target)) return { id, mast: true };
    return Array.isArray(o.tags) && o.tags.includes("sailing.mast") ? { id, mast: true } : null;
  }

  /** Is this look at the mast (the mast itself, or the rig within reach of its gooseneck)? Where the halyard is worked. */
  const atMast = (c, s) => s.mast || within(c?.from, originOf(s.id), reachOf(c));

  /**
   * The sail's keys at a station you stand at: Q / E trim the sheet (one at
   * a time), hold R raises or lowers the sail. Each held key is a trim under
   * the sail's own claim, taken on the press and let go on the release.
   * @param {string | null} sailId
   * @param {{ sheet: boolean, halyard: boolean }} o  which of them work here
   */
  function sailKeys(sailId, { sheet, halyard }) {
    const open = new Map(); // "sheet" | "raised" → { code, trim }
    // each frame's trims, without copying the map (deleting the entry being visited is safe in forEach)
    const tickOne = (h, slot) => {
      h.trim.update();
      if (!h.trim.open) open.delete(slot);
    };
    const start = (slot, code, make) => {
      if (open.has(slot)) return;
      const t = make();
      if (t) open.set(slot, { code, trim: t });
    };
    return {
      /** the keys these take, each with what it does (scene/STAGE.md, "Bodies": declared, so a shown key works) */
      keys: sailId ? [...(sheet ? [HAUL, EASE] : []), ...(halyard ? [HALYARD_KEY] : [])] : [],
      key(ev) {
        if (!sailId) return false;
        const k = String(ev.key).toLowerCase();
        if (sheet && (k === "q" || k === "e")) {
          if (!ev.repeat) start("sheet", ev.code, () => trimSheet(sailId, k === "q" ? 0 : 1));
          return true;
        }
        if (halyard && k === "r") {
          if (!ev.repeat) start("raised", ev.code, () => hoist(sailId));
          return true;
        }
        return false;
      },
      keyup(ev) {
        for (const [slot, h] of open) {
          if (h.code !== ev.code) continue;
          open.delete(slot);
          h.trim.end();
          return true;
        }
        return false;
      },
      /** each frame: every held key moves by the world time since the last (worldSteps) */
      tick() {
        open.forEach(tickOne);
      },
      end() {
        for (const h of open.values()) h.trim.end();
        open.clear();
      },
      /** What the keys do here, and how the sail stands: "Q / E sheet 50% · hold R lower sail". */
      hint() {
        if (!sailId) return "";
        const out = [];
        if (sheet) out.push(`Q / E sheet ${pct(value(sailId).sheet ?? 0.5)}%`);
        if (halyard) out.push(`hold R ${raised(sailId) > 0.5 ? "lower" : "raise"} sail`);
        return out.join(" · ");
      },
    };
  }

  /**
   * Stand at a post that works the sail (the mainsheet, the mast) and lock
   * in: `claimOn`'s `kind` claim says who's there; the sail's keys work
   * under the sail's own claim while they're down; F leaves.
   */
  function takePost(stationId, { claimOn, kind, sailId, sheet, halyard }) {
    let lost = false;
    let leave = null;
    const release = claiming.claim(claimOn, kind, {
      onLost: () => {
        lost = true;
        leave?.();
      },
    });
    if (!release) return;
    const keys = sailKeys(sailId, { sheet, halyard });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      keys.end();
      release();
    };
    leave = ctx.crew.take(stationId, {
      keys: [...keys.keys, LEAVE],
      key(ev) {
        if (keys.key(ev)) return true;
        if (String(ev.key).toLowerCase() !== "f") return false;
        if (!ev.repeat) leave?.();
        return true;
      },
      keyup: (ev) => keys.keyup(ev),
      tick() {
        if (lost || !exists(stationId) || (sailId && !exists(sailId))) return leave?.();
        keys.tick();
      },
      left: close,
      hint: () => [keys.hint(), "F leave", sailId ? `sail ${pct(raised(sailId))}%` : ""].filter(Boolean).join(" · "),
    });
    if (lost) leave?.();
  }

  // ─── the jib, and its winches ─────────────────────────────────────────

  /** A winch's side: −1 port, +1 starboard. */
  const winchSide = (sc, id) => (traitOf(sc, id, WINCH)?.side === "port" ? -1 : 1);
  const readOf = (sc, id) => {
    const ship = shipOf(sc, id);
    return ship ? (ctx.sim.read?.(ship) ?? null) : null;
  };
  /** Which side the jib's clew is on (−1 port, +1 starboard), as her physics has it; 0 when it doesn't say. */
  const clewSide = (sc, id) => {
    const j = readOf(sc, id)?.jib;
    return Number.isFinite(j) && j !== 0 ? Math.sign(j) : 0;
  };
  /** Her windward side (−1, +1) by the apparent wind; 0 dead ahead or unknown. */
  const windward = (sc, id) => {
    const a = readOf(sc, id)?.apparentWind?.angle;
    return Number.isFinite(a) && a !== 0 ? Math.sign(a) : 0;
  };
  /** The jib's own air as her physics reads it ({ from: rad, + from starboard; alpha0: deg }); null when it flies no jib. */
  const jibAir = (sc, id) => {
    const ship = shipOf(sc, id);
    const s = ship ? ctx.sim.read?.(ship)?.sails?.find((x) => !x.main) : null;
    if (!s || !Number.isFinite(s.from)) return null;
    return { from: s.from, alpha0: ctx.sim.sailModels?.(ship)?.[s.id]?.alpha0 ?? 0 };
  };
  /** The jib's windward side by its own air (−1, +1; by the apparent wind when it has none); 0 dead ahead or unknown. */
  const jibWindward = (sc, id) => {
    const air = jibAir(sc, id);
    return air ? (air.from > 0 ? 1 : air.from < 0 ? -1 : 0) : windward(sc, id);
  };
  /** Does making the jib fast on `side` back it (P2): to windward, or either side within its zero-lift angle of dead ahead? */
  const backs = (sc, id, side) => {
    const air = jibAir(sc, id);
    return (air != null && heldEitherSide(air.from, air.alpha0)) || jibWindward(sc, id) === side;
  };
  /** Is this winch's the working sheet: the one on the clew's side (either, while that's unknown)? */
  const working = (sc, winch) => {
    const c = clewSide(sc, winch);
    return !c || c === winchSide(sc, winch);
  };
  const jibField = (id, k, d) => {
    const v = value(id)[k];
    return v === undefined ? d : v;
  };
  const furlOf = (id) => {
    const v = Number(jibField(id, "furl", 0));
    return Number.isFinite(v) ? v : 0;
  };
  /** The jib's trim state ("drawing", "luffing", …: trim.js; "eased out · stalled" at its stop), from her read; null when her physics flies no jib. */
  function jibState(sc, id) {
    const ship = shipOf(sc, id);
    const sails = ship ? ctx.sim.read?.(ship)?.sails : null;
    if (!Array.isArray(sails)) return null;
    for (let i = 0; i < sails.length; i++) {
      const s = sails[i];
      if (s.main) continue;
      const k = ctx.sim.sailModels?.(ship)?.[s.id];
      if (!k) return null;
      const t = trimOf(s, k, JIB_TRIM);
      return t.atStop ? "eased out · stalled" : t.state;
    }
    return null;
  }

  /**
   * The jib's keys, at a winch (`winch`: Q / E its sheet from the working
   * winch, B made fast here or let fly, hold R furl) or at the helm (`from`
   * the wheel, `wheel()` its live angle: B backs it to windward, unrolling it
   * if it's furled, or lets it fly). Each change is under the jib's own
   * claim: a held key's for as long as it's down, B's for the moment of the
   * press (an unroll's until it's out); while someone else holds it, keys do
   * nothing.
   */
  function jibKeys(jibId, { winch = null, from = winch, wheel = () => 0 } = {}) {
    const open = new Map(); // "sheet" | "furl" → { code, trim, goal? } (goal: runs on its own until it's there)
    const tickOne = (h, slot) => {
      h.trim.update();
      if (h.goal !== undefined && h.trim.value === h.goal) h.trim.end();
      if (!h.trim.open) open.delete(slot);
    };
    const start = (slot, code, make) => {
      if (open.has(slot)) return;
      const t = make();
      if (t) open.set(slot, { code, trim: t });
    };
    const held = () => jibField(jibId, "held", null);
    /** What B does here: the side it makes the jib fast on (null: let it fly), and what that's called. */
    const back = () => {
      const sc = api.scene();
      if (held()) return { held: null, label: "let jib fly" };
      if (winch) {
        const side = winchSide(sc, winch);
        return { held: sideName(side), label: backs(sc, winch, side) ? "back jib" : "hold jib here" };
      }
      // at the helm: to windward by the jib's own air; where either side backs it, opposite the
      // wheel (held to starboard, it pushes her bow to port); amidships there, windward, the
      // clew's side, starboard. Either way the side chosen backs it, so the hint is the way she goes
      const air = jibAir(sc, from);
      const side = helmBackSide({ from: air ? air.from : readOf(sc, from)?.apparentWind?.angle, alpha0: air ? air.alpha0 : 0, wheel: wheel(), clew: clewSide(sc, from) });
      const verb = furlOf(jibId) > 0 ? "unroll jib backed" : "back jib";
      return { held: sideName(side), label: `${verb}, bow to ${sideName(-side)}` };
    };
    return {
      /** the keys these take (declared, as the sail's are) */
      keys: jibId ? [...(winch ? [HAUL, EASE, FURLER] : []), BACK] : [],
      key(ev) {
        if (!jibId) return false;
        const k = String(ev.key).toLowerCase();
        if (winch && (k === "q" || k === "e")) {
          if (!ev.repeat && working(api.scene(), winch)) start("sheet", ev.code, () => trim(jibId, "sheet", k === "q" ? 0 : 1, SHEET_RATE, 0.5));
          return true;
        }
        if (winch && k === "r") {
          if (!ev.repeat) start("furl", ev.code, () => trim(jibId, "furl", furlOf(jibId) < 0.5 ? 1 : 0, FURL_RATE, 0));
          return true;
        }
        if (k === "b") {
          if (ev.repeat || !exists(jibId)) return true;
          const c = claim(jibId);
          if (c) {
            const b = back();
            // furled (at the helm): it unrolls, backed, at the furler's rate, under its own claim till it's out
            if (!winch && b.held && furlOf(jibId) > 0 && !open.has("furl")) {
              const t = trim(jibId, "furl", 0, FURL_RATE, 0);
              if (t) open.set("furl", { code: null, trim: t, goal: 0 });
            }
            ctx.sim.commit(jibId, { held: b.held });
            c.release();
          }
          return true;
        }
        return false;
      },
      keyup(ev) {
        for (const [slot, h] of open) {
          if (h.code !== ev.code) continue;
          open.delete(slot);
          h.trim.end();
          return true;
        }
        return false;
      },
      /** each frame: every held key moves by the world time since the last (worldSteps) */
      tick() {
        open.forEach(tickOne);
      },
      end() {
        for (const h of open.values()) h.trim.end();
        open.clear();
      },
      /** "Q / E jib sheet 40% · B back jib · hold R furl jib" at a winch; "B back jib, bow to port" at the helm. */
      hint() {
        if (!jibId) return "";
        const out = [];
        if (winch) {
          const sc = api.scene();
          if (working(sc, winch)) out.push(`Q / E jib sheet ${pct(jibField(jibId, "sheet", 0.5))}%`);
          else out.push(`lazy sheet: the jib's to ${sideName(clewSide(sc, winch))}`);
        }
        out.push(`B ${back().label}`);
        if (winch) out.push(`hold R ${furlOf(jibId) < 0.5 ? "furl" : "unfurl"} jib`);
        return out.join(" · ");
      },
    };
  }

  /**
   * A point on the jib's luff `h` of the way up (0 tack, 1 head), in the
   * world: its cloth's luff (the Jib piece's extras.sail.cloth, in its own
   * frame, which the jib swings about) through the piece's world matrix;
   * null without one.
   */
  function jibLuffAt(jibId, h) {
    const luff = jibId ? api.content?.(jibId)?.extras?.sail?.cloth?.luff : null;
    const m = jibId ? api.worldOf?.(jibId) : null;
    if (!Array.isArray(luff) || luff.length < 6 || !m) return null;
    const n = luff.length / 3;
    const x = Math.min(1, Math.max(0, h)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x)), f = x - i;
    const p = [0, 1, 2].map((k) => luff[3 * i + k] + (luff[3 * i + 3 + k] - luff[3 * i + k]) * f);
    return apply(m, p);
  }

  /** Stand at a winch and lock in: its own claim says who's there; the jib's keys work under the jib's claim; F leaves. */
  function takeWinch(id) {
    let lost = false;
    let leave = null;
    const release = claiming.claim(id, STATION, {
      onLost: () => {
        lost = true;
        leave?.();
      },
    });
    if (!release) return;
    const jibId = stationsOf(api.scene(), id).jib ?? null;
    const keys = jibKeys(jibId, { winch: id });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      keys.end();
      release();
    };
    leave = ctx.crew.take(id, {
      keys: [...keys.keys, LEAVE],
      // arriving, the eye turns to the jib's luff halfway up, where its middle telltales are
      look: () => jibLuffAt(jibId, 0.5),
      key(ev) {
        if (keys.key(ev)) return true;
        if (String(ev.key).toLowerCase() !== "f") return false;
        if (!ev.repeat) leave?.();
        return true;
      },
      keyup: (ev) => keys.keyup(ev),
      tick() {
        if (lost || !exists(id) || (jibId && !exists(jibId))) return leave?.();
        keys.tick();
      },
      left: close,
      hint: () => {
        const sc = api.scene();
        const js = jibId && !someoneElse(jibId) ? jibState(sc, id) : null;
        const state = jibId && someoneElse(jibId) ? "someone's trimming the jib" : jibId ? js && `jib ${js}` : "no jib";
        return [keys.hint(), "F leave", state].filter(Boolean).join(" · ");
      },
    });
    if (lost) leave?.();
  }

  const winch = {
    id: "winch",
    name: "Take the jib sheet",
    key: "f",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    state(target, c) {
      if (!traitOf(c?.scene, target, WINCH)) return null;
      if (me().station === target) return null;
      const side = sideName(winchSide(c.scene, target));
      return someoneElse(target) ? { disabled: true, label: `Someone's at the ${side} winch` } : { label: `Take the ${side} jib sheet` };
    },
    run: (target) => takeWinch(target),
  };

  /** A quick hold of the jib's sheet at a winch, Q in and E out: only at the working winch (the lazy one says where the jib is). */
  const jibSheet = (cid, name, key, goal) => ({
    id: cid,
    name,
    key,
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    hold: true,
    state(target, c) {
      const sc = c?.scene;
      if (!traitOf(sc, target, WINCH)) return null;
      const jib = stationsOf(sc, target).jib;
      if (!jib) return null;
      if (!working(sc, target)) return goal === 0 ? { disabled: true, label: `Lazy sheet: the jib's to ${sideName(clewSide(sc, target))}` } : null;
      return someoneElse(jib) ? { disabled: true, label: "Someone's trimming the jib" } : {};
    },
    run(target) {
      const sc = api.scene();
      const jib = stationsOf(sc, target).jib;
      return jib && working(sc, target) ? trim(jib, "sheet", goal, SHEET_RATE, 0.5) : undefined;
    },
  });

  // ─── the helm ─────────────────────────────────────────────────────────

  /** Her body frame's matrix as drawn (rigid, metres: body.js bodyOf), or null. */
  const bodyM = (ship) => (ship ? bodyOf(api, ship) : null);
  /** A world point's place in her body frame, or null. */
  const inBody = (ship, p) => {
    const M = bodyM(ship);
    return M && p ? apply(invert(M), p) : null;
  };
  /** How far her mast points up as drawn (1 upright, 0 flat, −1 turned turtle), or null. */
  const mastUpOf = (ship) => {
    const M = bodyM(ship);
    return M ? M[5] / Math.hypot(M[4], M[5], M[6]) : null;
  };
  /** The world eye at the water's surface beside her bottom, by her board (else `z` along her): where a sailor goes over the side. */
  function overTheSide(ship, d, z) {
    const M = bodyM(ship);
    if (!M) return null;
    const boardId = ctx.sim.stationsOf(ship)?.board;
    const bz = boardId ? inBody(ship, originOf(boardId))?.[2] : null;
    const p = apply(M, [0, (d?.rootY ?? 0) - 0.4, Number.isFinite(bz) ? bz : z]);
    const water = ctx.sea?.oceanAt?.([p[0], null, p[2]], ship);
    const h = water?.heightAt?.(p[0], p[2], clock.t());
    return [p[0], (Number.isFinite(h) ? h : p[1]) + 0.3, p[2]];
  }

  /**
   * Take the helm (or a dinghy's tiller). `inboard`: having just climbed in
   * from the water, a dinghy's sailor sits in, in the middle of her cockpit
   * (dinghy.js), not where her crew were.
   */
  function takeHelm(id, { inboard = false } = {}) {
    let lost = false;
    let leave = null;
    const release = claiming.claim(id, STATION, {
      onLost: () => {
        lost = true;
        leave?.();
      },
    });
    if (!release) return;
    let angle = Number(value(id).angle) || 0;
    // a tiller: turned about its stock by the rudder's travel; on a dinghy, its sailor sits out (dinghy.js)
    const sc0 = api.scene();
    const ship = shipOf(sc0, id);
    const tiller = !!traitOf(sc0, id, TILLER);
    const d = tiller ? dinghyOf(rigContractOf(api, ship)) : null;
    const travel = d?.travel ?? RUDDER_TRAVEL;
    // where they sit (the physics' crew: −1..1 of the arm, + starboard): climbed in, in the middle; else where her
    // crew are now (her published read), so taking her over changes nothing, else on the windward side deck; the
    // side they'll hike out on (windward, sitting in); where the eye has got to; along her
    const read0 = ship ? ctx.sim.read(ship) : null;
    const now = inboard ? 0 : Number(read0?.crew);
    let side = sideOf(Number.isFinite(now) ? now : 0, (read0?.apparentWind?.angle ?? 1) >= 0 ? 1 : -1);
    let crew = d ? (Number.isFinite(now) ? Math.max(-1, Math.min(1, now)) : seatOn(d, side)) : 0;
    let eyeAt = crew;
    const seatZ = (inBody(ship, originOf(id))?.[2] ?? 0) - SEAT_FORWARD;
    const held = new Set();
    // the sheet and the halyard are led aft: both work from the wheel; and B backs the jib
    const st = stationsOf(api.scene(), id);
    const sailId = st.sail ?? null;
    const keys = sailKeys(sailId, { sheet: true, halyard: true });
    const jib = jibKeys(st.jib ?? null, { from: id, wheel: () => angle });
    const steps = worldSteps(() => clock.t()); // the wheel turns by world time, as the trims do
    const hikeSteps = worldSteps(() => clock.t());
    let closed = false;
    const steering = (code) => code === "KeyA" || code === "ArrowLeft" || code === "KeyD" || code === "ArrowRight";
    const hiking = (code) => !!d && (code === "KeyW" || code === "KeyS");
    const showWheel = () => {
      const o = api.scene().objects?.[id];
      if (o) poses?.hold(id, tiller ? tillerTransform(o.transform, angle, travel) : wheelTransform(o.transform, angle));
    };
    /** What this view says at the helm: the rudder, and on a dinghy where its sailor sits. */
    const say = () => ctx.sim.input(id, d ? { angle, crew } : { angle });
    const close = () => {
      if (closed) return;
      closed = true;
      keys.end();
      jib.end();
      if (!lost && exists(id)) ctx.sim.commit(id, { angle });
      ctx.sim.input(id, null);
      // the simulator draws it from here (and peers keep this pose until it does)
      poses?.release(id, { landed: true });
      release();
    };
    say();
    leave = ctx.crew.take(id, {
      // the jib's keys at the wheel (B) are none of the main's (Q, E, R); a dinghy's sailor hikes and crosses
      keys: [...STEER, ...keys.keys, ...jib.keys, ...(d ? [...HIKE, CROSS] : []), LEAVE],
      key(ev) {
        if (steering(ev.code) || hiking(ev.code)) {
          held.add(ev.code);
          return true;
        }
        if (d && ev.code === "Space") {
          if (!ev.repeat) {
            crew = crossed(d, crew, side);
            side = sideOf(crew, side);
            say();
          }
          return true;
        }
        if (keys.key(ev) || jib.key(ev)) return true;
        if (String(ev.key).toLowerCase() === "f") {
          if (!ev.repeat) leave?.();
          return true;
        }
        return false;
      },
      keyup(ev) {
        if (keys.keyup(ev) || jib.keyup(ev)) return true;
        if (!held.delete(ev.code)) return false;
        // let go of the wheel: where it was left is lasting
        if (steering(ev.code) && ![...held].some(steering) && !lost && exists(id)) ctx.sim.commit(id, { angle });
        return true;
      },
      tick(dt) {
        if (lost || !exists(id)) return leave?.();
        // she's going over: over the side, into the water by her board
        const r = d && ship ? ctx.sim.read(ship) : null;
        if (r && Math.abs(r.heel) > OVERBOARD) return leave?.(overTheSide(ship, d, seatZ));
        keys.tick();
        jib.tick();
        const dir = (held.has("KeyD") || held.has("ArrowRight") ? 1 : 0) - (held.has("KeyA") || held.has("ArrowLeft") ? 1 : 0);
        const next = wheelStep(angle, dir, steps());
        let changed = next !== angle;
        angle = next;
        if (d) {
          const out = (held.has("KeyW") ? 1 : 0) - (held.has("KeyS") ? 1 : 0);
          const t = hikeSteps();
          const was = crew;
          if (out && t > 0) crew = hikeStep(crew, out, t, side);
          changed ||= crew !== was;
          // the eye goes where the physics carries their weight, at its pace (CREW_RATE: their arm a second)
          const go = Math.max(0, Number(dt) || 0);
          eyeAt += Math.max(-go, Math.min(go, crew - eyeAt));
        }
        if (changed) say();
        showWheel();
      },
      eye: d ? () => {
        const M = bodyM(ship);
        return M ? apply(M, seatedEye(d, eyeAt, seatZ)) : null;
      } : undefined,
      // a dinghy's sailor faces forward, past the mast: a point well ahead of the seat at eye height
      look: d ? () => {
        const M = bodyM(ship);
        return M ? apply(M, [0, d.deckY + SEATED_EYE, seatZ - 4]) : null;
      } : undefined,
      left: close,
      hint: () => {
        const turn = angle > 0.02 ? "▶" : angle < -0.02 ? "◀" : "•";
        const wheel = tiller ? `tiller ${angle > 0.02 ? "◀" : angle < -0.02 ? "▶" : "•"} ${Math.round(Math.abs(angle) * 100)}%` : `wheel ${turn} ${Math.round(Math.abs(angle) * 100)}%`;
        const sail = [keys.hint(), jib.hint()].filter(Boolean).join(" · ");
        const sat = d ? `W / S hike out / sit in · Space cross · ${sideName(side)}, ${hikeOf(d, crew) > 0 ? `hiked ${Math.round(hikeOf(d, crew) * 100)}%` : Math.abs(crew) >= d.seat - 1e-9 ? "on the side deck" : "sitting in"}` : "";
        return `A / D steer${sail ? ` · ${sail}` : ""}${sat ? ` · ${sat}` : ""} · F leave · ${wheel}`;
      },
    });
    if (lost) leave?.();
  }

  const helm = {
    id: "helm",
    name: "Take the helm",
    key: "f",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    state(target, c) {
      if (!traitOf(c?.scene, target, HELM) && !traitOf(c?.scene, target, TILLER)) return null;
      // from the water you climb aboard first (a ladder, or a dinghy's board)
      if (me().station === target || me().swimming) return null;
      return someoneElse(target) ? { disabled: true, label: "Someone's at the helm" } : {};
    },
    run: (target) => takeHelm(target),
  };

  // ─── the centreboard: righting her ────────────────────────────────────

  function takeBoard(id) {
    const sc0 = api.scene();
    const ship = shipOf(sc0, id);
    const d = ship ? dinghyOf(rigContractOf(api, ship)) : null;
    if (!d || d.rootY == null) return;
    let lost = false;
    let leave = null;
    const release = claiming.claim(id, STATION, {
      onLost: () => {
        lost = true;
        leave?.();
      },
    });
    if (!release) return;
    // which gunwale, turned turtle: the side of her you came to
    const at = inBody(ship, me().eye);
    const side = sideOf(at?.[0] ?? 0);
    const boardZ = inBody(ship, originOf(id))?.[2] ?? 0;
    let lean = 0;
    // how long she's lain settled (s, world time; dinghy.js climbsIn)
    let calm = 0;
    let calmT = null;
    const held = new Set();
    const leanSteps = worldSteps(() => clock.t());
    let closed = false;
    const say = () => ctx.sim.input(id, { lean, side });
    const close = () => {
      if (closed) return;
      closed = true;
      ctx.sim.input(id, null);
      release();
    };
    /**
     * Their eye: over where their weight is (as the physics puts it), never
     * under the water's surface (leaning back off her upturned gunwale is
     * leaning back over the water), and moving there at EYE_SPEED by the
     * world's time (their footing changes from gunwale to board as she
     * passes 135°: they climb, they don't jump).
     */
    let eyeNow = null;
    let eyeT = null;
    const eyeAt = () => {
      const M = bodyM(ship);
      const up = mastUpOf(ship);
      if (!M || up == null) return null;
      const [x, y] = boardFooting(d, lean, side, up);
      const p = apply(M, [x, y, boardZ]);
      const h = ctx.sea?.oceanAt?.([p[0], null, p[2]], ship)?.heightAt?.(p[0], p[2], clock.t());
      const want = [p[0], Math.max(p[1] + STANDING_EYE - LEANING_DROP * lean, Number.isFinite(h) ? h + ABOVE_WATER : -Infinity), p[2]];
      const t = clock.t();
      if (!eyeNow || eyeT == null) eyeNow = want;
      else {
        const step = EYE_SPEED * Math.max(0, t - eyeT);
        const dv = want.map((v, i) => v - eyeNow[i]);
        const n = Math.hypot(...dv);
        eyeNow = n <= step ? want : eyeNow.map((v, i) => v + (dv[i] * step) / n);
      }
      eyeT = t;
      return [...eyeNow];
    };
    const eye = eyeAt;
    say();
    leave = ctx.crew.take(id, {
      keys: [...LEAN, LET_GO],
      key(ev) {
        if (ev.code === "KeyW" || ev.code === "KeyS") {
          held.add(ev.code);
          return true;
        }
        if (String(ev.key).toLowerCase() === "f") {
          if (!ev.repeat) leave?.(eye());
          return true;
        }
        return false;
      },
      keyup: (ev) => held.delete(ev.code),
      tick() {
        if (lost || !exists(id)) return leave?.(eye());
        const t = leanSteps();
        const dir = (held.has("KeyW") ? 1 : 0) - (held.has("KeyS") ? 1 : 0);
        if (dir && t > 0) {
          const next = Math.min(1, Math.max(0, lean + dir * LEAN_RATE * t));
          if (next !== lean) {
            lean = next;
            say();
          }
        }
        // she's up and settled (dinghy.js climbsIn): climb in, to the tiller if it's free, else into the water beside her
        const up = mastUpOf(ship);
        const roll = Number(ctx.sim.read(ship)?.roll);
        const now = clock.t();
        calm = up != null && Number.isFinite(roll) && Math.abs(roll) < SETTLED_ROLL && up > KNOCKED_UP ? calm + Math.max(0, now - (calmT ?? now)) : 0;
        calmT = now;
        if (up != null && Number.isFinite(roll) && climbsIn(up, roll, calm)) {
          const helmId = ctx.sim.stationsOf(ship)?.helm;
          const e = eye();
          if (helmId && !someoneElse(helmId)) {
            leave?.();
            takeHelm(helmId, { inboard: true });
          } else leave?.(e);
        }
      },
      eye,
      // turn to her: the board's root
      look: () => originOf(id),
      left: close,
      hint: () => {
        const up = mastUpOf(ship);
        // she's up but still swinging: they hang on in the water till she settles, then climb in
        if (up != null && up >= RIGHTED_UP) return "she's up: hold on till she settles, then climb in · F let go";
        return `W / S lean back / come in · F let go · ${up < -Math.SQRT1_2 ? `on the ${sideName(side)} gunwale` : "on the board"}, leaning ${Math.round(lean * 100)}%`;
      },
    });
    if (lost) leave?.();
  }

  // capsized, from the water: climb onto her board (her gunwale, turned turtle) and right her
  const board = {
    id: "board",
    name: "Climb onto the board",
    key: "f",
    reach: true,
    show: ["use"],
    state(target, c) {
      if (!traitOf(c?.scene, target, BOARD)) return null;
      const m = me();
      if (m.station === target || !m.swimming) return null;
      const ship = shipOf(c.scene, target);
      const up = mastUpOf(ship);
      if (up == null) return null;
      if (someoneElse(target)) return { disabled: true, label: "Someone's on the board" };
      // upright, it's the way aboard (a dinghy has no ladder): over her side by the board, straight to her tiller
      if (!knockedDown(up)) return { label: "Climb aboard" };
      return up < -Math.SQRT1_2 ? { label: "Climb onto her and right her" } : {};
    },
    run: (target) => takeBoard(target),
  };

  // ─── the mainsheet ────────────────────────────────────────────────────

  const mainsheet = {
    id: "mainsheet",
    name: "Take the mainsheet",
    key: "f",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    state(target, c) {
      if (!traitOf(c?.scene, target, MAINSHEET)) return null;
      if (me().station === target) return null;
      return someoneElse(target) ? { disabled: true, label: "Someone's at the mainsheet" } : {};
    },
    run(target) {
      const sailId = stationsOf(api.scene(), target).sail ?? null;
      takePost(target, { claimOn: target, kind: STATION, sailId, sheet: true, halyard: true });
    },
  };

  // ─── the mast: the halyard ────────────────────────────────────────────

  const halyard = {
    id: "halyard",
    name: "Work the halyard",
    key: "f",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    state(target, c) {
      const s = sailOf(c?.scene, target);
      if (!s || !atMast(c, s)) return null;
      if (me().station === s.id) return null;
      return someoneElse(s.id, HALYARD) ? { disabled: true, label: "Someone's at the mast" } : {};
    },
    run(target) {
      const sc = api.scene();
      const s = sailOf(sc, target);
      if (!s) return;
      takePost(s.id, { claimOn: s.id, kind: HALYARD, sailId: s.id, sheet: sheetAtMast(stationsOf(sc, s.id)), halyard: true });
    },
  };

  // ─── quick verbs on the sail and the mainsheet, held ──────────────────

  const busy = (id) => (someoneElse(id) ? { disabled: true, label: "Someone's at the sheet" } : null);

  const sail = {
    id: "sail",
    name: "Raise sail",
    key: "r",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    hold: true,
    state(target, c) {
      const s = sailOf(c?.scene, target);
      if (!s) return null;
      return busy(s.id) ?? { label: raised(s.id) > 0.5 ? "Lower sail" : "Raise sail" };
    },
    run(target) {
      const s = sailOf(api.scene(), target);
      return s ? hoist(s.id) : undefined;
    },
  };

  /**
   * The sail a quick sheet verb on `target` trims: the mainsheet's ship's;
   * or the rig itself, away from the mast, on a ship with no mainsheet (else
   * the sheet's at the mainsheet: walk there).
   */
  function sheetOf(c, target) {
    const sc = c?.scene;
    if (traitOf(sc, target, MAINSHEET)) return stationsOf(sc, target).sail ?? null;
    const s = sailOf(sc, target);
    if (!s || s.mast || stationsOf(sc, s.id).mainsheet || (c && atMast(c, s))) return null;
    return s.id;
  }
  const sheet = (cid, name, key, goal) => ({
    id: cid,
    name,
    key,
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    hold: true,
    state(target, c) {
      const id = sheetOf(c, target);
      return id ? (busy(id) ?? {}) : null;
    },
    run(target) {
      const id = sheetOf({ scene: api.scene() }, target);
      return id ? trimSheet(id, goal) : undefined;
    },
  });

  // ─── the anchor ───────────────────────────────────────────────────────

  const isDown = (id) => value(id).down !== false;

  const weigh = {
    id: "weigh",
    name: "Raise anchor",
    key: "f",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    hold: true,
    state(target, c) {
      if (!traitOf(c?.scene, target, ANCHOR) || !isDown(target)) return null;
      if (someoneElse(target)) return { disabled: true, label: "Someone's at the windlass" };
      const out = Math.round(Number(value(target).rode) || 0);
      return out > 0 ? { label: `Raise anchor · ${out} m of chain out` } : {};
    },
    run(target) {
      const c = claim(target);
      if (!c) return undefined;
      return heldWeigh({
        rode: value(target).rode,
        clock: () => clock.t(),
        input: (f) => ctx.sim.input(target, f),
        commit: (f) => ctx.sim.commit(target, f),
        alive: () => !c.lost() && exists(target),
        done: () => c.release(),
      });
    },
  };

  const drop = {
    id: "drop",
    name: "Drop anchor",
    key: "f",
    // within the body's reach (the stage measures it from the eye)
    reach: true,
    show: ["use"],
    state(target, c) {
      if (!traitOf(c?.scene, target, ANCHOR) || isDown(target)) return null;
      return someoneElse(target) ? { disabled: true, label: "Someone's at the windlass" } : {};
    },
    // where it comes to rest is the simulator's to say and write (sim.js:
    // on the bottom, under the bow)
    run(target) {
      if (someoneElse(target)) return;
      ctx.sim.commit(target, { down: true, rode: RODE });
    },
  };

  // ─── out of reach: where to go ────────────────────────────────────────

  /** What kind of station a look at `target` is at, if any: "helm", "mainsheet", "sail" (the rig or its mast), "anchor". */
  function kindOf(sc, target) {
    if (traitOf(sc, target, HELM) || traitOf(sc, target, TILLER)) return "helm";
    if (traitOf(sc, target, MAINSHEET)) return "mainsheet";
    if (traitOf(sc, target, ANCHOR)) return "anchor";
    if (traitOf(sc, target, WINCH)) return "winch";
    return sailOf(sc, target) ? "sail" : null;
  }

  // Aboard, walking: a station looked at from beyond the body's reach (but
  // not past FAR) still answers, greyed, saying where to go (and the
  // station's own verbs show greyed after it, "too far": the stage's). Never at a station (you
  // work it from there), in the water, or before you're aboard.
  const far = {
    id: "far",
    name: "Walk closer",
    key: "f",
    show: ["use"],
    state(target, c) {
      const m = me();
      if (!m.playing || m.station || m.swimming) return null;
      const kind = kindOf(c?.scene, target);
      if (!kind) return null;
      // as the stage measures (from the body's eye: c.distance), else to the look or the origin
      const d = typeof c?.distance === "function" ? c.distance(target) : distanceTo(c, target);
      if (!(d > reachOf(c) && d <= FAR)) return null;
      const st = stationsOf(c.scene, target);
      const at = (id) => !!id && within(c?.from, originOf(id), NEAR);
      return { disabled: true, label: walkTo(kind, st, { helm: at(st.helm), mainsheet: at(st.mainsheet), mast: at(st.sail) }) };
    },
    run() {},
  };

  // ─── coming aboard ────────────────────────────────────────────────────

  // the way in, for the scene (the null target), until you're aboard: Enter,
  // and a button on the stage's bar of tools in every body (show "world":
  // scene/EDITOR.md, "A command"). The HUD draws no button of its own. Its
  // title names no key: the bar adds the key's hint itself ("… (Enter)").
  const aboard = {
    id: "aboard",
    name: "Come aboard",
    key: "Enter",
    show: ["world"],
    state: (target) => (target == null && !me().playing ? { title: "Walk the deck in first person" } : null),
    run: () => ctx.crew.start?.(),
  };

  // in the order the prompt shows them (at most three for one look): where
  // to go first, for a station beyond the body's reach (whose verbs the
  // stage then shows greyed, "too far", after it)
  return [far, helm, board, mainsheet, winch, halyard, sail, sheet("haul", "Haul in", "q", 0), sheet("ease", "Ease out", "e", 1), jibSheet("jibHaul", "Haul in the jib sheet", "q", 0), jibSheet("jibEase", "Ease the jib sheet", "e", 1), weigh, drop, aboard];
}
