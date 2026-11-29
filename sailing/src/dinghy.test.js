// A dinghy's sailor (dinghy.js), what the sim makes of them (sim.js
// controlsOf), and the tiller and centreboard stations (stations.js) on a
// stand-in Laser. Finite cases: each side, sitting in, on the side deck and
// hiked right out; crossing; going over the side past OVERBOARD; and on the
// board on her side, on her gunwale turned turtle, and righted.
import { describe, it, expect } from "vitest";
import { HIKED_DROP, HIKED_OUT, HIKE_RATE, KNOCKED_UP, LEANING_DROP, LEAN_RATE, OVERBOARD, RIGHTED_UP, RUDDER_TRAVEL, SETTLED_ROLL, SETTLED_WAIT, SEATED_EYE, SEAT_FORWARD, STANDING_EYE, boardFooting, climbsIn, crossed, dinghyOf, hikeOf, hikeStep, knockedDown, overboard, seatOn, seatedEye, sideOf } from "./dinghy.js";
import { BOARD_LEAN, BOARD_STAND, rightingFooting } from "./physics.js";
import { controlsOf } from "./sim.js";
import { stationCommands } from "./stations.js";
import { rigFrame } from "./rig-contract.js";
import { QUARTER, quarterFor } from "./traits.js";
import laser from "./test/rig-contract/laser-ilca7.json";
import j24 from "./test/rig-contract/j24.json";

const DEG = Math.PI / 180;
const d = dinghyOf(laser);

describe("dinghyOf: her sailor's numbers, from her contract, in her body frame", () => {
  it("the Laser's: the crew's arm, the side deck as a fraction of it, her deck, her board's root, the rudder's 30°", () => {
    expect(d.arm).toBe(laser.loading.crew.armM);
    expect(d.halfBeam).toBe(laser.hull.beamM / 2);
    expect(d.seat).toBeCloseTo(laser.hull.beamM / 2 / laser.loading.crew.armM, 12);
    expect(d.deckY).toBe(Math.min(laser.hull.stemheadM[2], laser.hull.sternM[2]));
    // contract z is body y
    expect(d.rootY).toBe(laser.appendages.find((a) => a.id === "keel").cornersM.rootLE[2]);
    expect(d.travel).toBeCloseTo(30 * DEG, 12);
  });

  it("a fin isn't a board (no root to stand on); no crew, no sailor", () => {
    expect(dinghyOf(j24).rootY).toBe(null);
    expect(dinghyOf({ ...laser, loading: { ...laser.loading, crew: null } })).toBe(null);
    expect(dinghyOf(null)).toBe(null);
    const noStock = { ...laser, appendages: laser.appendages.map((a) => (a.id === "rudder" ? { ...a, stock: null } : a)) };
    expect(dinghyOf(noStock).travel).toBe(RUDDER_TRAVEL);
  });
});

describe("sitting out: hiking, sitting in, crossing", () => {
  it("on the side deck on either side; across her is the other side deck", () => {
    expect(seatOn(d, 1)).toBe(d.seat);
    expect(seatOn(d, -1)).toBe(-d.seat);
    expect(crossed(d, 0.9)).toBe(-d.seat);
    expect(crossed(d, -0.2)).toBe(d.seat);
    // from the middle, across from the side they'd hike out on
    expect(crossed(d, 0, -1)).toBe(d.seat);
    expect(crossed(d, 0, 1)).toBe(-d.seat);
    expect(sideOf(0, -1)).toBe(-1);
    expect(sideOf(0)).toBe(1);
  });

  it("hiking out at HIKE_RATE to their arm, sitting in to the centreline, never across it", () => {
    expect(hikeStep(d.seat, 1, 0.25)).toBeCloseTo(d.seat + HIKE_RATE * 0.25, 12);
    expect(hikeStep(d.seat, 1, 10)).toBe(1);
    expect(hikeStep(-d.seat, 1, 10)).toBe(-1);
    expect(hikeStep(-d.seat, -1, 10)).toBe(-0);
    expect(hikeStep(0.1, -1, 10)).toBe(0);
    // at the centreline they stay on the side they say
    expect(hikeStep(0, 1, 0.25, -1)).toBeCloseTo(-HIKE_RATE * 0.25, 12);
  });

  it("how far hiked: none on the side deck or further in, all at their arm", () => {
    expect(hikeOf(d, d.seat)).toBe(0);
    expect(hikeOf(d, 0.1)).toBe(0);
    expect(hikeOf(d, -1)).toBe(1);
    expect(hikeOf(d, (1 + d.seat) / 2)).toBeCloseTo(0.5, 12);
  });

  it("the eye: over their weight on the deck, further out and lower hiked, mirrored to port", () => {
    expect(seatedEye(d, d.seat, 1.2)).toEqual([d.seat * d.arm, d.deckY + SEATED_EYE, 1.2]);
    const out = seatedEye(d, 1, 1.2);
    expect(out[0]).toBeCloseTo(d.arm + HIKED_OUT, 12);
    expect(out[1]).toBeCloseTo(d.deckY + SEATED_EYE - HIKED_DROP, 12);
    const port = seatedEye(d, -1, 1.2);
    expect(port[0]).toBeCloseTo(-out[0], 12);
    expect(port[1]).toBe(out[1]);
  });
});

describe("righting: where they stand is where the physics puts their weight", () => {
  it("boardFooting is the physics' rightingFooting on her numbers: on the board, and turned turtle on the gunwale", () => {
    for (const up of [1, 0, -0.5, -0.8, -1]) {
      for (const side of [-1, 1]) {
        for (const lean of [0, 0.5, 1]) expect(boardFooting(d, lean, side, up)).toEqual(rightingFooting({ rootY: d.rootY, halfBeam: d.halfBeam, deckY: d.deckY }, lean, side, up));
      }
    }
    expect(boardFooting(d, 1, 1, 0)).toEqual([0, d.rootY - BOARD_STAND - BOARD_LEAN]);
    expect(boardFooting(d, 0, -1, -1)).toEqual([-d.halfBeam, d.deckY]);
  });

  it("the thresholds: over the side past 65°, the board to climb on from 50°, righted under 25°", () => {
    expect(overboard(64 * DEG)).toBe(false);
    expect(overboard(-66 * DEG)).toBe(true);
    expect(OVERBOARD).toBeCloseTo(65 * DEG, 12);
    expect(knockedDown(Math.cos(51 * DEG))).toBe(true);
    expect(knockedDown(Math.cos(49 * DEG))).toBe(false);
    expect(knockedDown(-1)).toBe(true);
    expect(KNOCKED_UP).toBeCloseTo(Math.cos(50 * DEG), 12);
    expect(RIGHTED_UP).toBeCloseTo(Math.cos(25 * DEG), 12);
  });
});

describe("controlsOf: the sailor's live input is the physics' crew; nothing in the doc is", () => {
  const spec = { freeboard: 0.3 };
  it("a tiller's crew, clamped; someone on the board, leaning, on a side", () => {
    expect(controlsOf({ helm: { angle: 0.1, crew: -0.7 } }, null, spec).crew).toBe(-0.7);
    expect(controlsOf({ helm: { angle: 0, crew: 4 } }, null, spec).crew).toBe(1);
    const c = controlsOf({ board: { lean: 0.4, side: -1 } }, null, spec);
    expect(c.board).toBe(0.4);
    expect(c.boardSide).toBe(-1);
    expect(controlsOf({ board: { lean: 2, side: 7 } }, null, spec)).toMatchObject({ board: 1 });
    expect("boardSide" in controlsOf({ board: { lean: 0, side: 7 } }, null, spec)).toBe(false);
  });

  it("nobody in a dinghy (the trait's own fields only, and she has a board): no crew, no board, and she's empty", () => {
    const c = controlsOf({ helm: { angle: 0 }, board: {} }, null, spec);
    expect("crew" in c).toBe(false);
    expect("board" in c).toBe(false);
    expect(c.aboard).toBe(false);
    expect("aboard" in controlsOf({ helm: { angle: 0, crew: 0.2 }, board: {} }, null, spec)).toBe(false);
    expect("aboard" in controlsOf({ helm: { angle: 0 }, board: { lean: 0 } }, null, spec)).toBe(false);
  });

  it("nobody at a ship's helm with no board: the physics places her crew (not empty)", () => {
    expect("aboard" in controlsOf({ helm: { angle: 0 } }, null, spec)).toBe(false);
  });
});

describe("the orbit's quarter view, brought to her length", () => {
  it("the sloop's for 12 m and longer (and for a ship with no box yet); a dinghy's in by her length, no closer than 0.4", () => {
    expect(quarterFor(12)).toEqual({ position: [...QUARTER.position], target: [...QUARTER.target] });
    expect(quarterFor(30)).toEqual(quarterFor(12));
    expect(quarterFor(NaN)).toEqual(quarterFor(12));
    expect(quarterFor(6).position).toEqual(QUARTER.position.map((v) => v / 2));
    expect(quarterFor(4.23).position).toEqual(QUARTER.position.map((v) => v * 0.4));
  });
});

// ─── the stations on a stand-in Laser ──────────────────────────────────────

const at = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
/** Turned about Z by `deg` (+ heels her to port), at the origin. */
const heeledM = (deg) => {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
// her contract with its frame her body frame (as the stock sloop's: rigFrame the identity)
const contract = { ...laser, frame: { ...laser.frame, glbToFrame: [0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1] } };

function stage() {
  const scene = {
    objects: {
      hull: { traits: { "sailing.ship": {} } },
      rig: { traits: { "sailing.sail": { raised: 1, sheet: 0.5 } } },
      tiller: { traits: { "sailing.tiller": { angle: 0 } } },
      board: { traits: { "sailing.board": {} } },
    },
    parents: new Map([["rig", "hull"], ["tiller", "hull"], ["board", "hull"]]),
    ids: ["hull", "rig", "tiller", "board"],
  };
  const s = {
    scene,
    claims: {},
    values: { tiller: { angle: 0 }, rig: { raised: 1, sheet: 0.5 }, board: {} },
    read: { heel: 0, roll: 0, apparentWind: { angle: 0.6 } }, // the wind from starboard, and she isn't rolling
    inputs: [],
    commits: [],
    me: { playing: true, swimming: false, station: null, eye: [0.9, 0.2, -0.3] },
    taken: null,
    left: [], // the exits each leave was given
    holds: {},
    t: 0,
    worlds: { hull: at(0, 0, 0), rig: at(0, 0.85, -0.85), tiller: at(0, 0.3, 1.9), board: at(0, d.rootY, -0.3) },
  };
  /** Heel her (and everything aboard, rigidly) by `deg`, + to port. */
  s.heel = (deg) => {
    const R = heeledM(deg);
    for (const [id, p] of [["hull", [0, 0, 0]], ["rig", [0, 0.85, -0.85]], ["tiller", [0, 0.3, 1.9]], ["board", [0, d.rootY, -0.3]]]) {
      const m = [...R];
      m[12] = R[0] * p[0] + R[4] * p[1];
      m[13] = R[1] * p[0] + R[5] * p[1];
      m[14] = p[2];
      s.worlds[id] = m;
    }
  };
  const slot = (id, kind) => (kind === "station" ? id : `${id}:${kind}`);
  const services = {
    clock: { t: () => s.t },
    poses: { hold: (id, t) => (s.holds[id] = t), release: () => {} },
    claims: {
      claim(id, kind, { onLost } = {}) {
        const k = slot(id, kind);
        if (s.claims[k] && !s.claims[k].mine) return null;
        s.claims[k] = { mine: true, onLost };
        return () => s.claims[k]?.mine && delete s.claims[k];
      },
      claimedBy: (id, kind) => (s.claims[slot(id, kind)] ? { mine: s.claims[slot(id, kind)].mine } : null),
    },
  };
  s.api = {
    use: (name) => services[name] ?? null,
    scene: () => s.scene,
    worldOf: (id) => s.worlds[id] ?? null,
    content: (id) => (id === "rig" ? { extras: { rig: contract } } : id === "hull" ? { box: { min: [-0.7, -0.1, -2.1], max: [0.7, 0.3, 2.1] } } : null),
  };
  s.ctx = {
    sea: { oceanAt: () => ({ heightAt: () => 0 }) },
    sim: {
      value: (id) => s.values[id],
      input: (id, f) => s.inputs.push([id, f]),
      commit: (id, f) => s.commits.push([id, f]),
      stationsOf: () => ({ helm: "tiller", tiller: true, sail: "rig", board: "board", winches: [] }),
      read: () => s.read,
      sailModels: () => ({}),
    },
    crew: {
      me: () => s.me,
      take(id, held) {
        const handlers = { ...held, tick: (dt) => ((s.t += dt), held.tick(dt)) };
        const mine = { id, handlers };
        s.taken = mine;
        s.me.station = id;
        return (exit) => {
          if (s.taken !== mine) return;
          s.left.push(exit ?? null);
          s.taken = null;
          s.me.station = null;
          handlers.left?.();
        };
      },
      start: () => {},
    },
  };
  s.commands = stationCommands(s.api, s.ctx);
  s.cmd = (id) => s.commands.find((c) => c.id === id);
  s.input = (id) => s.inputs.filter(([i]) => i === id).at(-1)?.[1];
  s.run = (sec, dt = 1 / 60) => {
    for (let i = 0; i < Math.round(sec / dt); i++) s.taken?.handlers.tick(dt);
  };
  return s;
}

describe("the tiller", () => {
  it("is the helm: F takes it, A / D turn it about its stock by the rudder's travel, the tiller the other way from the bow", () => {
    const s = stage();
    expect(rigFrame(contract)).toEqual({ position: [0, 0, 0], rotation: [0, 0, 0] });
    expect(s.cmd("helm").state("tiller", { scene: s.scene })).toEqual({});
    s.cmd("helm").run("tiller");
    expect(s.taken.id).toBe("tiller");
    const h = s.taken.handlers;
    h.key({ code: "KeyD", key: "d" });
    s.run(0.5);
    const angle = s.input("tiller").angle;
    expect(angle).toBeGreaterThan(0.2);
    // + bow to starboard: turned + about Y, angle × 30°
    expect(s.holds.tiller.rotation[1]).toBeCloseTo(angle * 30 * DEG, 9);
    expect(h.hint()).toMatch(/tiller ◀/);
    h.keyup({ code: "KeyD", key: "d" });
    expect(s.commits.at(-1)).toEqual(["tiller", { angle: expect.closeTo(angle, 9) }]);
  });

  it("taking her over from her own crew, they start where her crew are (her published read)", () => {
    const s = stage();
    s.read.crew = -0.3;
    s.cmd("helm").run("tiller");
    expect(s.input("tiller").crew).toBe(-0.3);
    expect(s.taken.handlers.hint()).toMatch(/port, sitting in/);
  });

  it("a swimmer isn't offered the helm: from the water you climb aboard first", () => {
    const s = stage();
    s.me.swimming = true;
    expect(s.cmd("helm").state("tiller", { scene: s.scene })).toBe(null);
  });

  it("at the tiller they face forward: the eye turns to a point ahead of the seat", () => {
    const s = stage();
    s.cmd("helm").run("tiller");
    const ahead = s.taken.handlers.look();
    const eye = s.taken.handlers.eye();
    expect(ahead[2]).toBeLessThan(eye[2] - 3);
  });

  it("they sit on the windward side deck, and say so: the physics' crew is theirs", () => {
    const s = stage();
    s.cmd("helm").run("tiller");
    expect(s.input("tiller").crew).toBe(d.seat);
    expect(s.taken.handlers.hint()).toMatch(/starboard, on the side deck/);
    // from port, to port
    const p = stage();
    p.read.apparentWind.angle = -0.6;
    p.cmd("helm").run("tiller");
    expect(p.input("tiller").crew).toBe(-d.seat);
  });

  it("W hikes out at HIKE_RATE by the world's time, S sits in; the keys say what they do", () => {
    const s = stage();
    s.cmd("helm").run("tiller");
    const h = s.taken.handlers;
    expect(h.keys.map((k) => k.label)).toEqual(expect.arrayContaining(["Hike out", "Sit in", "Cross the boat"]));
    h.key({ code: "KeyW", key: "w" });
    s.run(0.25);
    expect(s.input("tiller").crew).toBeCloseTo(d.seat + HIKE_RATE * 0.25, 6);
    s.run(2);
    expect(s.input("tiller").crew).toBe(1);
    expect(h.hint()).toMatch(/hiked 100%/);
    h.keyup({ code: "KeyW", key: "w" });
    h.key({ code: "KeyS", key: "s" });
    s.run(5);
    expect(s.input("tiller").crew).toBe(0);
    expect(h.hint()).toMatch(/sitting in/);
    // letting go of W/S commits nothing (it's never in the doc)
    expect(s.commits).toEqual([]);
  });

  it("Space crosses to the other side deck; the eye follows their weight across at their arm a second", () => {
    const s = stage();
    s.cmd("helm").run("tiller");
    const h = s.taken.handlers;
    const z = 1.9 - SEAT_FORWARD;
    expect(h.eye()).toEqual(seatedEye(d, d.seat, z));
    h.key({ code: "Space", key: " " });
    expect(s.input("tiller").crew).toBe(-d.seat);
    expect(h.hint()).toMatch(/port, on the side deck/);
    s.run(0.5);
    // half a second on, half an arm across
    expect(h.eye()[0]).toBeCloseTo(seatedEye(d, d.seat - 0.5, z)[0], 6);
    s.run(1);
    expect(h.eye()).toEqual(seatedEye(d, -d.seat, z));
  });

  it("she goes over past 65°: over the side, into the water by her board; the physics' crew is hers again", () => {
    const s = stage();
    s.cmd("helm").run("tiller");
    s.read.heel = 70 * DEG;
    s.heel(70);
    s.run(1 / 60);
    expect(s.taken).toBe(null);
    const exit = s.left.at(-1);
    // at the water's surface (0 here) less nothing: the eye 0.3 over it, abreast of her board
    expect(exit[1]).toBeCloseTo(0.3, 9);
    expect(exit[2]).toBeCloseTo(-0.3, 9);
    expect(s.inputs.at(-1)).toEqual(["tiller", null]);
    expect(s.claims.tiller).toBe(undefined);
  });

  it("a wheel's helmsman has no seat: no crew, no hike keys", () => {
    const s = stage();
    s.scene.objects.tiller = { traits: { "sailing.helm": { angle: 0 } } };
    s.cmd("helm").run("tiller");
    expect("crew" in s.input("tiller")).toBe(false);
    expect(s.taken.handlers.keys.map((k) => k.label)).not.toContain("Hike out");
    expect(s.taken.handlers.eye).toBe(undefined);
  });
});

describe("the centreboard", () => {
  it("is climbed onto only from the water: upright, it's the way aboard; knocked down, onto the board; turned turtle it says so", () => {
    const s = stage();
    const board = s.cmd("board");
    expect(board.state("board", { scene: s.scene })).toBe(null); // upright, aboard
    s.me.swimming = true;
    // upright, from the water: it's her way aboard (no ladder)
    expect(board.state("board", { scene: s.scene })).toEqual({ label: "Climb aboard" });
    s.heel(80);
    expect(board.state("board", { scene: s.scene })).toEqual({});
    s.heel(170);
    expect(board.state("board", { scene: s.scene })).toEqual({ label: "Climb onto her and right her" });
    s.claims.board = { mine: false };
    expect(board.state("board", { scene: s.scene })).toEqual({ disabled: true, label: "Someone's on the board" });
    expect(board.state("tiller", { scene: s.scene })).toBe(null);
  });

  it("on her side: on the board, W leans back at LEAN_RATE, the eye over their weight; the physics hears lean and side", () => {
    const s = stage();
    s.me.swimming = true;
    s.heel(90);
    s.cmd("board").run("board");
    expect(s.taken.id).toBe("board");
    const h = s.taken.handlers;
    expect(s.input("board")).toEqual({ lean: 0, side: 1 }); // came to her from starboard (body x 0.9)
    h.key({ code: "KeyW", key: "w" });
    s.run(0.5);
    const lean = s.input("board").lean;
    expect(lean).toBeCloseTo(LEAN_RATE * 0.5, 6);
    // her body frame is heeled 90° to port: body (x, y) is world (−y, x)
    const [x, y] = boardFooting(d, lean, 1, 0);
    const eye = h.eye();
    expect(eye[0]).toBeCloseTo(-y, 6);
    expect(eye[1]).toBeCloseTo(x + STANDING_EYE - LEANING_DROP * lean, 6);
    expect(h.hint()).toMatch(/on the board, leaning 30%/);
  });

  it("righted: they scramble back in, to the tiller", () => {
    const s = stage();
    s.me.swimming = true;
    s.heel(90);
    s.cmd("board").run("board");
    s.heel(20);
    s.run(1 / 60);
    expect(s.inputs.some(([id, f]) => id === "board" && f === null)).toBe(true);
    expect(s.taken.id).toBe("tiller");
    expect(s.claims.board).toBe(undefined);
  });

  it("upright, climbing aboard by it goes straight to the tiller", () => {
    const s = stage();
    s.me.swimming = true;
    s.cmd("board").run("board");
    s.run(1 / 60);
    expect(s.taken.id).toBe("tiller");
  });

  it("climbed in, they sit in the middle of her cockpit, not where her crew were, to hike out to windward from", () => {
    const s = stage();
    s.me.swimming = true;
    s.read.crew = 0.9; // her crew (the wind's) right out to starboard
    s.cmd("board").run("board");
    s.run(1 / 60);
    expect(s.taken.id).toBe("tiller");
    expect(s.input("tiller").crew).toBe(0);
    // the wind from starboard: W hikes them out that way
    expect(s.taken.handlers.hint()).toMatch(/starboard, sitting in/);
  });

  it("she comes up still swinging: they hang on in the water, and climb in only once she's settled (SETTLED_ROLL)", () => {
    const s = stage();
    s.me.swimming = true;
    s.heel(90);
    s.cmd("board").run("board");
    s.heel(15);
    s.read.roll = 1.5 * SETTLED_ROLL;
    s.run(0.5);
    expect(s.taken.id).toBe("board");
    expect(s.taken.handlers.hint()).toMatch(/hold on till she settles/);
    s.read.roll = -1.5 * SETTLED_ROLL;
    s.run(0.5);
    expect(s.taken.id).toBe("board");
    s.read.roll = 0.5 * SETTLED_ROLL;
    s.run(1 / 60);
    expect(s.taken.id).toBe("tiller");
  });

  it("lying settled on her other side, short of righted but not knocked down, they climb in after SETTLED_WAIT", () => {
    const s = stage();
    s.me.swimming = true;
    s.heel(90);
    s.cmd("board").run("board");
    s.heel(-40);
    s.run(SETTLED_WAIT - 0.1);
    expect(s.taken.id).toBe("board");
    // she rolls: the wait starts again
    s.read.roll = 2 * SETTLED_ROLL;
    s.run(0.2);
    s.read.roll = 0;
    s.run(SETTLED_WAIT - 0.1);
    expect(s.taken.id).toBe("board");
    s.run(0.2);
    expect(s.taken.id).toBe("tiller");
  });

  it("climbsIn: righted and settled; or settled, not knocked down, for SETTLED_WAIT; never while she swings", () => {
    const up = (deg) => Math.cos(deg * DEG);
    expect(climbsIn(up(10), 0, 0)).toBe(true);
    expect(climbsIn(RIGHTED_UP, 0.99 * SETTLED_ROLL, 0)).toBe(true);
    expect(climbsIn(up(10), SETTLED_ROLL, 0)).toBe(false);
    expect(climbsIn(up(10), -SETTLED_ROLL, 99)).toBe(false);
    expect(climbsIn(up(40), 0, SETTLED_WAIT - 1e-9)).toBe(false);
    expect(climbsIn(up(40), 0, SETTLED_WAIT)).toBe(true);
    expect(climbsIn(KNOCKED_UP, 0, 99)).toBe(false);
    expect(climbsIn(up(120), 0, 99)).toBe(false);
  });

  it("their eye stays above the water leaning back off her upturned gunwale, and climbs (EYE_SPEED), not jumps, as their footing changes", () => {
    const s = stage();
    s.me.swimming = true;
    s.heel(170);
    s.ctx.sea.oceanAt = () => ({ heightAt: () => 0.5 }); // the surface well up her
    s.cmd("board").run("board");
    const h = s.taken.handlers;
    expect(h.eye()[1]).toBeGreaterThanOrEqual(0.5 + 0.4 - 1e-9);
    // she comes past 135°: the footing goes from her gunwale to her board
    const from = h.eye();
    s.heel(120);
    s.t += 0.1;
    const to = h.eye();
    expect(Math.hypot(...to.map((v, i) => v - from[i]))).toBeLessThanOrEqual(2 * 0.1 + 1e-9);
  });

  it("F lets go, into the water where they were", () => {
    const s = stage();
    s.me.swimming = true;
    s.heel(90);
    s.cmd("board").run("board");
    const eye = s.taken.handlers.eye();
    s.taken.handlers.key({ code: "KeyF", key: "f" });
    expect(s.taken).toBe(null);
    expect(s.left.at(-1)).toEqual(eye);
  });
});
