// Righting a Laser end to end (DESIGN.md, "A dinghy's sailor"): from her
// side and turned turtle, in a light and a moderate breeze from every
// quarter, a sailor rights her from her board (leaning right back, or only
// a little), climbs in when dinghy.js says to (climbsIn: righted and
// settled, or settled a while), sits in the middle of her cockpit for as
// long as they take to react, and then hikes as her crew would. She stays
// up: righted, she doesn't go straight over the other way.
import { describe, it, expect } from "vitest";
import { contractShip, heelQuat, windFrom } from "./test/agreement-harness.js";
import laser from "./test/rig-contract/laser-ilca7.json";
import { KNOCKED_UP, SETTLED_ROLL, climbsIn } from "./dinghy.js";

const mastUp = (q) => 1 - 2 * (q[0] * q[0] + q[2] * q[2]);
const DT = 1 / 30;

/** Right her from `heel0` (deg) in `speed` m/s from `from` (deg), leaning `lean`; then `react` s sitting in, then her crew's. Her worst heel after they climb in (deg), or null if they never do. */
function rightAndSail({ heel0, speed, from, lean, react }) {
  const ship = contractShip(laser);
  const env = { wind: windFrom(speed, from) };
  let s = { ...ship.rest(), quaternion: heelQuat(heel0) };
  let inAt = null, calm = 0, worst = 0;
  for (let i = 0; i < 25 / DT; i++) {
    const t = i * DT;
    const c = inAt == null ? { sail: 1, sheet: 0.5, board: lean, boardSide: 1 } : t - inAt < react ? { sail: 1, sheet: 0.5, crew: 0 } : { sail: 1, sheet: 0.5 };
    s = ship.step(s, c, env, DT);
    const up = mastUp(s.quaternion);
    if (inAt == null) {
      const roll = ship.read(s, c, env).roll;
      calm = Math.abs(roll) < SETTLED_ROLL && up > KNOCKED_UP ? calm + DT : 0;
      if (climbsIn(up, roll, calm)) {
        inAt = t;
        s = { ...s, crew: 0 };
      }
    } else worst = Math.max(worst, Math.acos(Math.min(1, up)) * (180 / Math.PI));
  }
  return inAt == null ? null : worst;
}

describe("righting a Laser and climbing in: she stays up", () => {
  for (const heel0 of [90, 179]) {
    it(`from ${heel0 === 90 ? "her side" : "turned turtle"}, in 3 and 5 m/s from every quarter, leaning right back or a little, reacting in half a second or a second`, () => {
      const bad = [];
      for (const speed of [3, 5]) for (let from = 0; from < 360; from += 45) for (const lean of [1, 0.3]) for (const react of [0.5, 1]) {
        const worst = rightAndSail({ heel0, speed, from, lean, react });
        if (worst == null || worst > 60) bad.push({ speed, from, lean, react, worst });
      }
      expect(bad).toEqual([]);
    }, 120000);
  }
});
