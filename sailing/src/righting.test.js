// A dinghy's sailor in the physics (physics.js): where whoever holds the
// tiller sits (`controls.crew`), righting her from her board or her upturned
// gunwale (`controls.board`, `boardSide`), and her rig meeting the water
// when she's knocked down (wetRig). The moments are pinned exactly, as a
// weight at its offset; the rest by what a sailor sees: she lies on her side
// for a while and then turns turtle, and from either a sailor rights her.
import { describe, it, expect } from "vitest";
import { BOARD_LEAN, BOARD_STAND, movedInertia } from "./physics.js";
import { contractShip, heelQuat } from "./test/agreement-harness.js";
import laser from "./test/rig-contract/laser-ilca7.json";
import j24 from "./test/rig-contract/j24.json";

const RAD = Math.PI / 180;
const G = 9.81; // physics.js's
const heeled = (deg, crew) => ({ position: [0, 0, 0], quaternion: heelQuat(deg), ...(crew == null ? null : { crew }) }); // + to port
const fromStarboard = { wind: { at: (x, z, t, out = [0, 0]) => ((out[0] = -8), (out[1] = 0), out) } };
/** How far her mast points up (1 upright, 0 flat, −1 turned turtle). */
const mastUp = (q) => 1 - 2 * (q[0] * q[0] + q[2] * q[2]);

// the Laser's crew and board in her body frame (rig-contract.js toBody: contract z is body y)
const crew = laser.loading.crew;
const W = crew.massKg * G;
const crewY = crew.stations[0].atM[2];
const keel = laser.appendages.find((a) => a.id === "keel");
const rootY = keel.cornersM.rootLE[2];
const deckY = Math.min(laser.hull.stemheadM[2], laser.hull.sternM[2]);
const halfBeam = laser.hull.beamM / 2;

/** Run her `s` seconds at 120 Hz from heeled `deg` (+ port), still, in calm water, with `controls`. */
function settle(ship, deg, controls, s) {
  let st = { ...ship.rest(), quaternion: heelQuat(deg) };
  const ups = [];
  for (let i = 0; i < s * 120; i++) {
    st = ship.step(st, controls, {}, 1 / 120);
    ups.push(mastUp(st.quaternion));
  }
  return { state: st, ups };
}

describe("whoever holds the tiller sits where they choose (controls.crew)", () => {
  const ship = contractShip(laser);

  it("their goal, not the wind's: held to leeward with the wind from starboard, they go there", () => {
    expect(ship.wrench(heeled(10), {}, { crew: -0.5 }, fromStarboard).crew).toBe(-0.5);
    expect(ship.wrench(heeled(10), {}, { crew: 3 }, fromStarboard).crew).toBe(1);
    // and without it, the wind's crew: all the way out to windward
    expect(ship.wrench(heeled(10), {}, {}, fromStarboard).crew).toBe(1);
  });

  it("their weight at crew·arm: the moment is m·g·arm·cos φ at their position", () => {
    for (const at of [-1, -0.4, 0.7]) {
      const a = ship.wrench(heeled(10, at), {}, { crew: at }, fromStarboard);
      const o = ship.wrench(heeled(10, 0), {}, { crew: 0 }, fromStarboard);
      expect(a.torque[2] - o.torque[2]).toBeCloseTo(-W * crew.armM * at * Math.cos(10 * RAD), 6);
    }
  });

  it("they cross at their arm a second, as the wind's crew does: from starboard to port in two seconds", () => {
    let s = { ...ship.rest(), crew: 1 };
    const go = (sec) => {
      for (let i = 0; i < sec * 30; i++) s = ship.step(s, { sail: 0, crew: -1 }, {}, 1 / 30);
    };
    go(1);
    expect(s.crew).toBeCloseTo(0, 9);
    go(1);
    expect(s.crew).toBeCloseTo(-1, 9);
  });
});

describe("righting her (controls.board): their weight where they stand, leaning back", () => {
  const ship = contractShip(laser);
  /** The righting crew's moment about +z (body = world but for the heel), against the same pose with them in the middle: held up out of the water, all their weight. */
  const dry = (deg) => ({ ...heeled(deg, 0), position: [0, 10, 0] });
  const momentZ = (deg, controls) => ship.wrench(dry(deg), {}, controls, {}).torque[2] - ship.wrench(dry(deg), {}, { crew: 0 }, {}).torque[2];

  it("on her side, on her board: BOARD_STAND down it, leaning up to BOARD_LEAN further, at that reach across", () => {
    for (const deg of [60, 90, 120]) {
      for (const lean of [0, 0.5, 1]) {
        const oy = rootY - BOARD_STAND - lean * BOARD_LEAN - crewY;
        // a weight w at body (0, oy) heeled φ: its world x is −sin φ·oy, its moment −x·w
        expect(momentZ(deg, { board: lean })).toBeCloseTo(Math.sin(deg * RAD) * oy * W, 6);
      }
    }
  });

  it("the board pulls her up: heeled to port, its moment heels her to starboard (−z), more the further they lean", () => {
    const m0 = momentZ(90, { board: 0 }), m1 = momentZ(90, { board: 1 });
    expect(m0).toBeLessThan(0);
    expect(m1).toBeLessThan(m0);
    // mirrored: heeled to starboard, it heels her back to port
    expect(-momentZ(-90, { board: 1 })).toBeCloseTo(m1, 6);
  });

  it("turned past 135°, the board points up: they stand on their gunwale and lean out from it", () => {
    for (const side of [-1, 1]) {
      for (const lean of [0, 1]) {
        const ox = side * (halfBeam + lean * BOARD_LEAN), oy = deckY - crewY;
        const deg = 170;
        // world x of body (ox, oy) heeled φ: cos φ·ox − sin φ·oy
        expect(momentZ(deg, { board: lean, boardSide: side })).toBeCloseTo(-(Math.cos(deg * RAD) * ox - Math.sin(deg * RAD) * oy) * W, 6);
      }
    }
  });

  it("a keel that isn't a board isn't stood on: a J/24's fin does nothing", () => {
    const j = contractShip(j24);
    const pose = heeled(90, 0);
    expect(j.wrench(pose, {}, { crew: 0, board: 1 }, {}).torque).toEqual(j.wrench(pose, {}, { crew: 0 }, {}).torque);
  });
});

describe("a sailor in the water (SAILOR_*): what of them is under weighs nothing, and drags", () => {
  const ship = contractShip(laser);
  /** Her pose heeled `deg`, sunk well under: every sailor all under. */
  const sunk = (deg) => ({ ...heeled(deg, 0), position: [0, -10, 0] });
  const torque = (pose, controls, motion = {}) => ship.wrench(pose, motion, controls, {}).torque;

  it("all under, where they are makes no difference: on her board leaning or not, on either gunwale, at the tiller anywhere", () => {
    for (const deg of [30, 90, 160]) {
      const pose = sunk(deg);
      const base = torque(pose, { crew: 0 });
      for (const c of [{ board: 0 }, { board: 1 }, { board: 1, boardSide: -1 }, { board: 0.5, boardSide: 1 }, { crew: 1 }, { crew: -0.6 }]) {
        const t = torque(pose, c);
        for (let k = 0; k < 3; k++) expect(t[k]).toBeCloseTo(base[k], 6);
      }
    }
  });

  it("dragged through it, they resist her roll: under, out on her board, more than sitting in her middle", () => {
    const pose = sunk(40);
    for (const spin of [0.8, -0.8]) {
      const motion = { velocity: [0, 0, 0], spin: [0, 0, spin] };
      const onBoard = torque(pose, { board: 1 }, motion)[2] - torque(pose, { board: 1 })[2];
      const inMiddle = torque(pose, { crew: 0 }, motion)[2] - torque(pose, { crew: 0 })[2];
      expect(Math.sign(onBoard - inMiddle)).toBe(-Math.sign(spin));
    }
  });

  it("their moving shifts her inertia as the masses do: movedInertia against the sum over point masses about each centre", () => {
    // her as point masses (body x, y, z), the last the crew
    const pts = [[40, [0.2, -0.3, 1.1]], [25, [-0.5, 0.4, -0.8]], [15, [0, 2.5, 0.3]], [80, [0, 0.11, 0.9]]];
    const inertia = (ps) => {
      const M = ps.reduce((a, [mk]) => a + mk, 0);
      const g = [0, 1, 2].map((k) => ps.reduce((a, [mk, p]) => a + mk * p[k], 0) / M);
      const I = [0, 0, 0];
      for (const [mk, p] of ps) {
        const d = p.map((v, k) => v - g[k]);
        I[0] += mk * (d[1] * d[1] + d[2] * d[2]);
        I[1] += mk * (d[0] * d[0] + d[2] * d[2]);
        I[2] += mk * (d[0] * d[0] + d[1] * d[1]);
      }
      return { M, g, I };
    };
    const before = inertia(pts);
    for (const [ox, oy] of [[1.1, 0], [-0.7, 0.2], [0.3, -1.6], [0, 0]]) {
      const c = pts[3][1];
      const after = inertia([...pts.slice(0, 3), [80, [c[0] + ox, c[1] + oy, c[2]]]]);
      const c0 = c.map((v, k) => v - before.g[k]);
      const d = movedInertia(before.M, 80, c0, ox, oy);
      for (let k = 0; k < 3; k++) expect(before.I[k] + d[k]).toBeCloseTo(after.I[k], 9);
    }
  });
});

describe("nobody in her (controls.aboard false): she's empty, her crew's weight gone from where cgM has them", () => {
  const ship = contractShip(laser);
  // where cgM has the crew, above her centre of gravity (body y; contract z)
  const cy = crewY - laser.loading.cgM[2];

  it("their weight comes off at their point: W less down, and the moment of W up there, at any heel", () => {
    for (const deg of [0, 10, 40, 90, 150]) {
      // out of the water, so the sailor aboard is dry (in it, what of them is under weighs nothing)
      const pose = { ...heeled(deg, 0), position: [0, 10, 0] };
      const crewed = ship.wrench(pose, {}, { crew: 0 }, {});
      const empty = ship.wrench(pose, {}, { aboard: false }, {});
      expect(empty.force[1] - crewed.force[1]).toBeCloseTo(W, 6);
      // a weight up there, heeled to port, heels her further: taken off, it heels her back to starboard (−z)
      expect(empty.torque[2] - crewed.torque[2]).toBeCloseTo(-W * cy * Math.sin(deg * RAD), 6);
    }
  });

  it("her crew (the physics' crew, read and stepped) go to the middle while she's empty, from wherever they were or from nothing", () => {
    for (const from of [undefined, 0.9, -0.6]) {
      let st = { ...ship.rest(), ...(from == null ? null : { crew: from }) };
      for (let i = 0; i < 2 * 120; i++) st = ship.step(st, { aboard: false }, {}, 1 / 120);
      expect(st.crew).toBeCloseTo(0, 6);
      expect(ship.read(st, { aboard: false }, {}).crew).toBeCloseTo(0, 6);
    }
  });

  it("in calm water she floats higher than with them aboard, and sits upright", () => {
    const crewed = settle(ship, 0, { crew: 0 }, 10);
    const empty = settle(ship, 0, { aboard: false }, 10);
    expect(empty.state.position[1]).toBeGreaterThan(crewed.state.position[1] + 0.02);
    expect(Math.min(...empty.ups.slice(5 * 120))).toBeGreaterThan(Math.cos(5 * RAD));
  });

  it("left on her side, nobody hikes her over: she lies there, where her crew's weight, left aboard, turns her turtle", () => {
    const empty = settle(ship, 90, { sail: 1, aboard: false }, 12);
    const crewed = settle(ship, 90, { sail: 1 }, 12);
    expect(Math.min(...empty.ups)).toBeGreaterThan(-0.5);
    expect(crewed.ups.at(-1)).toBeLessThan(-0.95);
  });
});

describe("a dinghy knocked down: her rig in the water, and a sailor righting her", () => {
  const ship = contractShip(laser);

  it("still, her rig's drag is nothing: sail up or down, the same wrench on her side", () => {
    const pose = heeled(90, 0);
    const up = ship.wrench(pose, {}, { sail: 1, crew: 0 }, {});
    const down = ship.wrench(pose, {}, { sail: 0, crew: 0 }, {});
    for (let k = 0; k < 3; k++) expect(up.torque[k]).toBeCloseTo(down.torque[k], 6);
  });

  it("rolling, the sail in the water resists it: a moment against her roll", () => {
    const pose = heeled(100, 0);
    const motion = { velocity: [0, 0, 0], spin: [0, 0, 1] }; // rolling further to port
    const up = ship.wrench(pose, motion, { sail: 1, crew: 0 }, {});
    const down = ship.wrench(pose, motion, { sail: 0, crew: 0 }, {});
    expect(up.torque[2] - down.torque[2]).toBeLessThan(0);
  });

  it("a sail under the water is no sail: the air drives only what of her main is out of it (mainDry)", () => {
    const breeze = { wind: { at: (x, z, t, out = [0, 0]) => ((out[0] = 0), (out[1] = 5), out) } };
    const c = { sail: 1, sheet: 0.5, crew: 0 };
    // heeled to 60°, all of it in the air: it flies; turned past 100° in still water, all of it under: nothing
    expect(ship.read(heeled(60, 0), c, breeze).sailForce).toBeGreaterThan(20);
    for (const deg of [100, 120, 150]) expect(ship.read(heeled(deg, 0), c, breeze).sailForce).toBe(0);
  });

  it("her boom hangs downhill: in still air, heeled either way (or turned turtle), it lies toward her low side at her sheet's limit", () => {
    const limit = 0.5 * laser.sails.find((x) => x.id === "main").model.sheet[1] * RAD; // sheet 0.5 of its 0–85°
    for (const deg of [5, 30, 90, -30, -90, 150]) {
      const boom = ship.read(heeled(deg, 0), { sail: 1, sheet: 0.5, crew: 0 }, {}).boom;
      // heeled to port (+), her port side (−x) is low
      expect(Math.sign(boom)).toBe(-Math.sign(Math.sin(deg * RAD)));
      expect(Math.abs(boom)).toBeCloseTo(limit, 9);
    }
  });

  it("on her side, a beam wind pushes her bottom: horizontally downwind, with ORC's heeled side area at 90°", () => {
    const hull = laser.windage.elements.find((e) => e.id === "hull");
    const rho = laser.sailModel.rhoAirKgM3;
    const u = 6;
    const beam = { wind: { at: (x, z, t, out = [0, 0]) => ((out[0] = -u), (out[1] = 0), out) } }; // blowing to −x, across her
    const pose = { ...heeled(90, 0), position: [0, 10, 0] }; // in the air: only the wind differs
    const c = { sail: 0, aboard: false };
    const blown = ship.wrench(pose, {}, c, beam).force, still = ship.wrench(pose, {}, c, {}).force;
    const want = 0.5 * rho * hull.cdSide * (hull.areaSideM2 + hull.sidePerSinHeelM2) * u * u;
    expect(still[0] - blown[0]).toBeCloseTo(want, 6);
    expect(blown[1] - still[1]).toBeCloseTo(0, 6);
    expect(blown[2] - still[2]).toBeCloseTo(0, 6);
  });

  it("on her side, sliding broadside, the water holds her: against the slide, as its square", () => {
    const pose = heeled(90, 0);
    const c = { sail: 0, aboard: false };
    const at = (v) => ship.wrench(pose, { velocity: [v, 0, 0], spin: [0, 0, 0] }, c, {}).force[0] - ship.wrench(pose, {}, c, {}).force[0];
    const slow = at(0.5), fast = at(1);
    expect(slow).toBeLessThan(0);
    // the cross-flow drag's square, with her resistance table's (along her flow at her LCB, near square itself)
    expect(Math.abs(fast / slow - 4)).toBeLessThan(0.05);
    expect(at(-1)).toBeCloseTo(-fast, 6);
  });

  it("left alone on her side, she lies there a while and then turns turtle", () => {
    const { ups } = settle(ship, 90, { sail: 1 }, 12);
    // still well short of upside down a second and a half in
    expect(ups[180]).toBeGreaterThan(-0.5);
    expect(ups.at(-1)).toBeLessThan(-0.95);
  });

  it("on her side, a sailor on her board brings her up: upright within five seconds, and stays", () => {
    for (const lean of [0, 1]) {
      const { ups } = settle(ship, 90, { sail: 1, board: lean }, 8);
      expect(ups[5 * 120]).toBeGreaterThan(0.95);
      expect(Math.min(...ups.slice(6 * 120))).toBeGreaterThan(0.95);
    }
  });

  it("turned turtle, a sailor on either gunwale brings her up, and then upright", () => {
    for (const side of [-1, 1]) {
      const { state, ups } = settle(ship, 179, { sail: 1, board: 1, boardSide: side }, 12);
      expect(ups.at(-1)).toBeGreaterThan(0.95);
      expect(state.quaternion.every(Number.isFinite)).toBe(true);
    }
  });

  it("swung hard through the water (righted from 150°, on the gunwale the far way), she stays finite: the drag can't overshoot a step", () => {
    for (const side of [-1, 1]) {
      const { state, ups } = settle(ship, 150, { sail: 1, board: 1, boardSide: side }, 10);
      expect([...state.position, ...state.quaternion, ...state.velocity, ...state.spin].every(Number.isFinite)).toBe(true);
      expect(ups.at(-1)).toBeGreaterThan(0.95);
    }
  });
});
