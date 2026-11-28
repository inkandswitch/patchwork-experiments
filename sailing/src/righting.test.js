// A dinghy's sailor in the physics (physics.js): where whoever holds the
// tiller sits (`controls.crew`), righting her from her board or her upturned
// gunwale (`controls.board`, `boardSide`), and her rig meeting the water
// when she's knocked down (wetRig). The moments are pinned exactly, as a
// weight at its offset; the rest by what a sailor sees: she lies on her side
// for a while and then turns turtle, and from either a sailor rights her.
import { describe, it, expect } from "vitest";
import { BOARD_LEAN, BOARD_STAND } from "./physics.js";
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
  /** The righting crew's moment about +z (body = world but for the heel), against the same pose with them in the middle. */
  const momentZ = (deg, controls) => ship.wrench(heeled(deg, 0), {}, controls, {}).torque[2] - ship.wrench(heeled(deg, 0), {}, { crew: 0 }, {}).torque[2];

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
