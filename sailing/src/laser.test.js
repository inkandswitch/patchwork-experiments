// The Laser (laser.js): her rig contract is naval's Laser fixture in every
// part sailing reads, taken on her own hull and nowhere else; her pieces as
// GLBs, each drawn in her body frame where her contract puts what it states;
// her spec, from her part's own files as the sim reads them, floating level
// at her waterline; and sailing her on a reach, and on a stage.
import { describe, it, expect, vi } from "vitest";
import { parseGLB } from "./glb.js";
import KEPT from "./laser-rig.js";
import { LASER, LASER_COCKPIT, LASER_FIT, LASER_GLB_KEY, LASER_KINDS, LASER_LIFT, LASER_STAND, laserCloth, laserContract, laserDeckAt, laserGLB, laserMeshes, tillerStandSpot } from "./laser.js";
import { bodyRig, checkSource, contractOn, rigContract, rigFrame, toBody } from "./rig-contract.js";
import { meshVolumeBelow } from "./hull-model.js";
import { createShip } from "./physics.js";
import { createSim, specFor } from "./sim.js";
import { createSeaView } from "./sea-view.js";
import { layOutShip } from "./layout.js";
import { emptyScene, fakeDrop, fakeNode, fakeWorld } from "./test/fakes.js";
import { frameOf, placeIn } from "./body.js";
import { apply } from "./frames.js";
import { fileKey } from "./parts.js";
import { SAIL, SHIP, tillerTransform } from "./traits.js";
import { readGLB } from "./test/frame-hulls.js";
import { polygonAreaCentroid, validate, errorText } from "./test/rig-contract/validate.js";
import fixture from "./test/rig-contract/laser-ilca7.json";

const DEG = Math.PI / 180;
const near = (got, want, tol = 1e-9) => {
  expect(got).toHaveLength(want.length);
  got.forEach((v, i) => expect(Math.abs(v - want[i]), `[${i}] ${v} vs ${want[i]}`).toBeLessThanOrEqual(tol));
};
const c = laserContract();
const glbs = Object.fromEntries(LASER_KINDS.map((k) => [k, laserGLB(k)]));
const hull = readGLB(glbs["laser-hull"].bytes);
const rig = readGLB(glbs["laser-rig"].bytes).extras;
/** A piece's triangles (body frame: each piece in its own), as [a, b, c] points. */
const trianglesOf = (p) => {
  const P = p.positions;
  const I = p.indices ?? Array.from({ length: P.length / 3 }, (_, k) => k);
  const out = [];
  for (let t = 0; t < I.length; t += 3) out.push([I[t], I[t + 1], I[t + 2]].map((k) => [P[3 * k], P[3 * k + 1], P[3 * k + 2]]));
  return out;
};
const flat = (tris) => Float64Array.from(tris.flat(2));

describe("her contract is naval's Laser fixture, in her own frame", () => {
  it("the runtime copy (laser-rig.js) is the fixture, all of it but its prediction", () => {
    const { predicted, ...rest } = fixture;
    expect(predicted.status).toBe("computed");
    expect(KEPT).toEqual(rest);
  });

  it("every part sailing reads is the fixture's; only her frame (her body's), her source (naming her hull) and the prediction (none) differ", () => {
    for (const k of ["format", "version", "name", "hull", "loading", "appendages", "sails", "sailModel", "sets", "rig", "resistance", "hardpoints", "loads", "lumpedSail", "windage", "warnings", "rules"]) expect(c[k], k).toEqual(fixture[k]);
    expect(Object.keys(c).sort()).toEqual(Object.keys(fixture).sort());
    expect(c.frame.design).toEqual(fixture.frame.design);
    expect([c.frame.axes, c.frame.units]).toEqual([fixture.frame.axes, fixture.frame.units]);
    // her GLBs are her body frame (x starboard, y up, z aft): p ↦ (−z, −x, y), about the fixture's own origin (mid-LWL on the waterplane)
    expect(c.frame.glbToFrame).toEqual([0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1]);
    expect(c.frame.glbAxes).toEqual({ bow: "-Z", up: "+Y" });
    expect(c.source).toEqual({ ...fixture.source, hull: { ...fixture.source.hull, label: expect.any(String), glbKey: LASER_GLB_KEY } });
    expect(c.source.hull.kind).toBe("synthetic");
    expect(c.predicted).toMatchObject({ status: "not-computed", points: [], beat: [], run: [] });
    // and laserContract hands out a fresh copy: nothing it returns is the module's
    expect(laserContract()).toEqual(c);
    expect(laserContract().hull).not.toBe(c.hull);
  });

  it("is a valid patchwork-rig v1 contract (the specification's validator, structural and semantic), which sailing reads", () => {
    const r = validate(c);
    expect(r.ok, errorText(r)).toBe(true);
    expect(rigContract(c)).toBe(c);
  });

  it("puts her body frame at her hull's own (rigFrame the identity)", () => {
    const f = rigFrame(c);
    near(f.position, [0, 0, 0]);
    near(f.rotation, [0, 0, 0]);
  });

  it("is taken on her hull's family only, and says nothing there", () => {
    expect(contractOn(c, fileKey("laser-hull"))).toBe(c);
    expect(fileKey("laser-hull")).toBe("sailing/laser-hull@1");
    expect(contractOn(c, "sailing/laser-hull@7")).toBe(c);
    expect(contractOn(c, fileKey("hull"))).toBeNull();
    expect(contractOn(c, null)).toBeNull();
    expect(checkSource(c, "automerge:madeUpLaserHull", fileKey("laser-hull"))).toEqual([]);
    expect(checkSource(c, "automerge:madeUpLaserHull", null)).toEqual([expect.stringMatching(/synthetic hull/)]);
  });
});

describe("her pieces are GLBs", () => {
  it.each(LASER_KINDS)("%s parses, with normals and a material on every primitive, its hint's bounds its own", (kind) => {
    const { bytes, name, triangles, bounds } = glbs[kind];
    const { json, bin } = parseGLB(bytes);
    expect(json.asset.extras.units).toBe("m");
    expect(json.meshes[0].name).toBe(name);
    expect(triangles).toBeGreaterThan(0);
    for (const p of json.meshes.flatMap((m) => m.primitives)) {
      expect(p.attributes.NORMAL).toBeTypeOf("number");
      expect(p.material).toBeTypeOf("number");
    }
    for (const v of json.bufferViews) expect(v.byteOffset + v.byteLength).toBeLessThanOrEqual(bin.byteLength);
    const b = readGLB(bytes).box;
    near(bounds.min, b.min, 1e-4);
    near(bounds.max, b.max, 1e-4);
  });

  it("draws the same bytes every time, modestly", () => {
    expect(laserGLB("laser-hull").bytes).toEqual(glbs["laser-hull"].bytes);
    expect(laserGLB("laser-rig").bytes).toEqual(glbs["laser-rig"].bytes);
    expect(LASER_KINDS.reduce((n, k) => n + glbs[k].triangles, 0)).toBeLessThan(8000);
    expect(() => laserMeshes("bowsprit")).toThrow(/no part/);
  });

  // a ray from just off each face, along its normal and against it: a face whose front is
  // blocked and whose back is open faces into the piece (as ship.test.js asks of the sloop's)
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const blocked = (o, d, tris) => {
    for (const [a, b, cc] of tris) {
      const e1 = sub(b, a), e2 = sub(cc, a), p = cross(d, e2), det = dot(e1, p);
      if (Math.abs(det) < 1e-12) continue;
      const s = sub(o, a), u = dot(s, p) / det;
      if (u < 0 || u > 1) continue;
      const q = cross(s, e1), v = dot(d, q) / det;
      if (v < 0 || u + v > 1) continue;
      if (dot(e2, q) / det > 1e-6) return true;
    }
    return false;
  };
  it.each(LASER_KINDS)("%s: no face points into the piece", (kind) => {
    const meshes = laserMeshes(kind);
    const all = meshes.flatMap((m) => m.primitives.flatMap(trianglesOf));
    const inward = [];
    for (const m of meshes) {
      m.primitives.forEach((p, i) => {
        if (m.name === "Sail" && i === 0) return; // the cloth: a sheet, seen from both sides
        for (const t of trianglesOf(p)) {
          const f = cross(sub(t[1], t[0]), sub(t[2], t[0]));
          const l = Math.hypot(...f);
          if (l < 1e-10) continue;
          const n = f.map((v) => v / l);
          const ctr = [0, 1, 2].map((k) => (t[0][k] + t[1][k] + t[2][k]) / 3);
          const out = !blocked(ctr.map((v, k) => v + n[k] * 1e-4), n, all);
          const back = !blocked(ctr.map((v, k) => v - n[k] * 1e-4), n.map((v) => -v), all);
          if (back && !out) inward.push(`${m.name} ${i} at ${ctr.map((v) => v.toFixed(3))}`);
        }
      });
    }
    expect(inward).toEqual([]);
  });
});

describe("her hull, in her body frame", () => {
  const tris = laserMeshes("laser-hull")[0].primitives.flatMap(trianglesOf);
  const form = bodyRig(c).hull.form;

  it("is her length bow (−Z) to stern, her beam across, symmetric, up to her flat sheer at the contract's 0.28 m", () => {
    const { min, max } = hull.box;
    near([min[2], max[2]], [-fixture.hull.stemheadM[0], -fixture.hull.sternM[0]], 1e-6);
    expect(max[2] - min[2]).toBeCloseTo(fixture.hull.loaM, 6);
    expect(max[0] - min[0]).toBeCloseTo(fixture.hull.beamM, 6);
    expect(max[0]).toBeCloseTo(-min[0], 9);
    expect(LASER.freeboard).toBe(0.28);
    expect(form.freeboard).toBe(0.28);
  });

  it("below her waterline is the canoe body she floats on: it displaces the contract's ∇", () => {
    expect(meshVolumeBelow(flat(tris)) / fixture.hull.volumeM3 - 1).toBeCloseTo(0, 6);
  });

  it("says her principal dimensions and displacement (extras.ship), and has a stand for a tiller and a centreboard", () => {
    expect(hull.extras.ship).toEqual({ length: 4.23, beam: 1.37, draft: LASER.draft, freeboard: 0.28, displacement: 160 });
    expect(LASER.draft).toBeCloseTo(0.0816047711 + 0.68, 9); // the board's tip
    expect(hull.extras.connectors).toEqual([
      { position: [...LASER_STAND.tiller], rotation: [0, 0, 0], tags: ["sailing.tiller"] },
      { position: [...LASER_STAND.centreboard], rotation: [0, 0, 0], tags: ["sailing.board"] },
    ]);
  });

  it("has a deck at her sheer, open over her cockpit's footwell (its floor above her waterline) and the trunk's slot", () => {
    const up = (t) => {
      const n = cross3(t);
      return n[1] / Math.hypot(...n);
    };
    const cockpit = LASER_COCKPIT;
    const onFloor = tris.filter((t) => t.every((p) => Math.abs(p[1] - cockpit.floor) < 1e-6) && up(t) > 0.99);
    expect(onFloor.length).toBeGreaterThan(0);
    // every upward face at the sheer lies outside the well and outside the slot
    const deck = tris.filter((t) => t.every((p) => Math.abs(p[1] - 0.28) < 1e-6) && up(t) > 0.99);
    expect(deck.length).toBeGreaterThan(100);
    for (const t of deck) {
      const ctr = [0, 1, 2].map((k) => (t[0][k] + t[1][k] + t[2][k]) / 3);
      expect(ctr[2] > cockpit.z0 && ctr[2] < cockpit.z1 && Math.abs(ctr[0]) < cockpit.half).toBe(false);
    }
    expect(cockpit.floor).toBeGreaterThan(0);
    expect(laserDeckAt(0, 0.5)).toBe(cockpit.floor);
    expect(laserDeckAt(0.4, 0.5)).toBe(0.28);
    // the well starts aft of the trunk (the board's trailing edge) and ends forward of the traveller
    expect(cockpit.z0).toBeGreaterThan(toBody(fixture.appendages[0].cornersM.rootTE)[2]);
    expect(cockpit.z1).toBeLessThan(toBody(fixture.hardpoints.mainsheet.travellerM[0])[2]);
  });
});
const cross3 = ([a, b, cc]) => {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]];
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
};

describe("her rig: mast, boom and main, swinging about the mast", () => {
  const main = fixture.sails[0];

  it("stands at the gooseneck, the main's tack, its head straight up the rig's Y; extras.sail says where it goes, and carries her contract", () => {
    near([...LASER_FIT.rig.position], toBody(fixture.rig.boom.gooseneckM));
    near([...LASER_FIT.rig.position], toBody(main.tackM));
    expect(rig.sail.at).toEqual({ position: [...LASER_FIT.rig.position], rotation: [0, 0, 0] });
    near(rig.sail.head, [0, main.headM[2] - main.tackM[2], 0]);
    near(rig.sail.clew, [0, 0, main.tackM[0] - main.clewM[0]]);
    expect(rig.rig).toEqual(JSON.parse(JSON.stringify(c)));
  });

  it("its plan is the contract's lumped sail (§6.8), in the rig's frame", () => {
    const ls = fixture.lumpedSail;
    near(rig.sail.plan.tack, toBody(ls.tackM).map((v, i) => v - LASER_FIT.rig.position[i]));
    expect([rig.sail.plan.luff, rig.sail.plan.foot, rig.sail.plan.area]).toEqual([ls.luffM, ls.footM, ls.areaM2]);
  });

  it("its cloth is the contract's sail: its luff the mast from the gooseneck to the head, its leech the polygon's, its area and centre of effort the contract's", () => {
    const cloth = laserCloth();
    expect(rig.sail.cloth).toEqual(JSON.parse(JSON.stringify(cloth)));
    const n = cloth.rows + 1;
    near(cloth.luff.slice(0, 3), [0, 0, 0]);
    near(cloth.luff.slice(-3), [0, 5.13, 0], 1e-9);
    near(cloth.leech.slice(0, 3), [0, 0, 2.74], 1e-9);
    for (let r = 0; r < n; r++) expect(cloth.luff[3 * r + 2]).toBe(0);
    // its outline, in the contract's frame (x forward, z up), against the contract's polygon
    const poly = [];
    for (let r = 0; r < n; r++) poly.push([0.852 - cloth.luff[3 * r + 2], 0, 0.85 + cloth.luff[3 * r + 1]]);
    for (let r = n - 1; r >= 0; r--) poly.push([0.852 - cloth.leech[3 * r + 2], 0, 0.85 + cloth.leech[3 * r + 1]]);
    const { area, centroid } = polygonAreaCentroid(poly);
    // to the leech's resampling: measured 0.001% and 0.01 mm
    expect(Math.abs(area / main.areaM2 - 1)).toBeLessThan(1e-4);
    near(centroid, main.ceM, 1e-4);
  });

  it("blocks walking where it's drawn and is the ship's sail: its part's piece carries those (parts.js)", () => {
    expect(readGLB(glbs["laser-rig"].bytes).box.max[1]).toBeCloseTo(fixture.rig.mast.headM[2] - fixture.rig.boom.gooseneckM[2], 6);
  });
});

describe("her tiller and rudder, turning about the stock", () => {
  const rudder = fixture.appendages.find((a) => a.id === "rudder");
  const blade = laserMeshes("tiller")[0].primitives[0];
  const at = LASER_FIT.tiller.position;
  const inPiece = (p) => toBody(p).map((v, i) => v - at[i]);

  it("has its origin on the contract's rudder stock, the tiller's height over her deck", () => {
    const axis = fixture.hardpoints.rudderStock.axisM.map((p) => toBody(p));
    expect(at[0]).toBe(axis[0][0]);
    expect(at[2]).toBeCloseTo(axis[0][2], 12);
    expect(at[1]).toBeCloseTo(0.28 + LASER_LIFT.tiller, 12);
    near(LASER_STAND.tiller, [at[0], 0.28, at[2]]);
  });

  it("draws the contract's rudder blade: its leading and trailing edges, root and tip, where the contract has them", () => {
    const pts = trianglesOf(blade).flat();
    const lo = Math.min(...pts.map((p) => p[1]));
    expect(lo).toBeCloseTo(inPiece(rudder.cornersM.tipLE)[1], 6);
    const tipRow = pts.filter((p) => Math.abs(p[1] - lo) < 1e-6);
    expect(Math.min(...tipRow.map((p) => p[2]))).toBeCloseTo(inPiece(rudder.cornersM.tipLE)[2], 6);
    expect(Math.max(...tipRow.map((p) => p[2]))).toBeCloseTo(inPiece(rudder.cornersM.tipTE)[2], 6);
  });

  it("turned by tillerTransform, + steering her bow to starboard swings the blade's trailing edge to starboard and the tiller to port", () => {
    const t = tillerTransform({ position: [...at], rotation: [0, 0, 0] }, 1, 30 * DEG);
    const doc = { objects: { h: { traits: { [SHIP]: {} } }, t: { parent: "h", transform: t } } };
    const m = placeIn(doc, "t", "h");
    expect(apply(m, inPiece(rudder.cornersM.tipTE))[0]).toBeGreaterThan(0.08);
    expect(apply(m, [0, 0, -0.9])[0]).toBeLessThan(-0.4);
  });

  it("whoever steers stands on her cockpit's floor, forward of the tiller's head, in the well", () => {
    const s = tillerStandSpot().map((v, i) => v + at[i]);
    expect(s[1]).toBeCloseTo(LASER_COCKPIT.floor, 9);
    expect(s[2]).toBeGreaterThan(LASER_COCKPIT.z0);
    expect(s[2]).toBeLessThan(LASER_COCKPIT.z1);
    expect(s[2]).toBeLessThan(at[2] - 0.95); // forward of the tiller's head
  });
});

describe("her centreboard, down from her bottom", () => {
  const keel = fixture.appendages.find((a) => a.id === "keel");
  const at = LASER_FIT.board.position;

  it("has its origin at the board's root where it leaves her bottom (its quarter chord there), the board reaching down its −Y", () => {
    near([...at], [0, toBody(keel.cornersM.rootLE)[1], toBody(keel.qcM)[2]], 1e-9);
    const { min } = readGLB(glbs.board.bytes).box;
    expect(min[1]).toBeCloseTo(-keel.spanM, 6);
    near(LASER_STAND.centreboard, [0, 0.28, at[2]]);
    expect(LASER_LIFT.board).toBeCloseTo(at[1] - 0.28, 9);
  });

  it("draws the contract's board between its leading and trailing edges, up through her trunk to over her deck", () => {
    const pts = laserMeshes("board")[0].primitives.flatMap(trianglesOf).flat();
    const zs = pts.map((p) => p[2] + at[2]);
    expect(Math.min(...zs)).toBeCloseTo(toBody(keel.cornersM.rootLE)[2], 6);
    expect(Math.max(...zs)).toBeCloseTo(toBody(keel.cornersM.rootTE)[2], 6);
    expect(Math.max(...pts.map((p) => p[1] + at[1]))).toBeGreaterThan(0.28);
  });
});

describe("her spec, from her part's own files as the sim reads them", () => {
  /** Her rig at its place on her hull, as sim.js reads it (placeIn). */
  const placed = placeIn({ objects: { h: { traits: { [SHIP]: {} } }, r: { parent: "h", transform: { position: [...LASER_FIT.rig.position] }, traits: { [SAIL]: {} } } } }, "r", "h");
  const spec = specFor(hull, undefined, 1, { frame: frameOf({}, hull, contractOn(rig.rig, fileKey("laser-hull"))), rig: { matrix: placed, sail: rig.sail, contract: rig.rig }, hullUrl: "automerge:madeUpLaserHull", hullKey: fileKey("laser-hull") });

  it("is her contract's, with nothing to warn of: her rig is where it belongs, on the hull it describes", () => {
    expect(spec.rig).toBeTruthy();
    expect(spec.rig.warnings).toEqual([]);
    expect(spec.mass).toBeCloseTo(160, 9);
    expect(spec.rudder.maxDeg).toBe(30);
    expect(spec.rig.crew).toMatchObject({ count: 1, mode: "hiking" });
    expect(spec.rig.mesh).toBeNull(); // she floats on the canoe body her contract describes, which is the one drawn
  });

  it("floats level at her waterline at rest: after 20 s in still water and still air, within 5 mm of her lines (her board and rudder float her a touch), upright and trimmed to within half a degree", () => {
    const ship = createShip(spec);
    const env = { water: { heightAt: () => 0, normalAt: () => [0, 1, 0], velocityAt: () => [0, 0, 0] }, wind: { at: () => [0, 0] } };
    let s = ship.rest();
    for (let i = 0; i < 20 * 30; i++) s = ship.step(s, { sail: 1, sheet: 0.5, rudder: 0 }, env, 1 / 30);
    const d = ship.read(s, { sail: 1, sheet: 0.5, rudder: 0 }, env);
    expect(Math.abs(s.position[1])).toBeLessThan(0.005);
    expect(Math.abs(d.heel)).toBeLessThan(0.5 * DEG);
    expect(Math.abs(d.pitch)).toBeLessThan(0.5 * DEG);
    expect(Math.hypot(...s.velocity)).toBeLessThan(0.01);
  });
});

describe("sailing her", () => {
  const placed = placeIn({ objects: { h: { traits: { [SHIP]: {} } }, r: { parent: "h", transform: { position: [...LASER_FIT.rig.position] }, traits: { [SAIL]: {} } } } }, "r", "h");
  const spec = specFor(hull, undefined, 1, { frame: frameOf({}, hull, contractOn(rig.rig, fileKey("laser-hull"))), rig: { matrix: placed, sail: rig.sail, contract: rig.rig }, hullUrl: "automerge:madeUpLaserHull", hullKey: fileKey("laser-hull") });

  // The template's air and course (LASER_AIR: 5 m/s; REACH: 85° off it) on flat water, her
  // automatic crew hiking (physics.js: to windward, out as her heel asks), a helmsman holding
  // her course, the main at the contract's trimmed sheet for the nearest predicted point
  // (10 kn true, 90°: 40.0° of 85°), from the template's way (3 m/s), 90 s.
  // Measured 2026-11-28: the last 30 s average 2.88 m/s and 0.1° of heel (the prediction at
  // 10 kn, 90°: 3.11 m/s upright), but she rolls ±17° on a 2.7 s period as her crew chase her
  // heel, all the way out and back in (a limit cycle of physics.js's crew, whose lag her small
  // roll inertia can't ride out; at 14 kn, out all the time, she is steady). So this holds
  // only what the template promises: she sails, on her course, at about the predicted speed,
  // and never goes over.
  it("on a reach in the template's breeze, her crew hiking, she sails her course at about the predicted speed and never heels past 30°", async () => {
    const { LASER_AIR, REACH, WAY } = await import("./layout.js");
    const twa = REACH;
    const ship = createShip(spec);
    const env = { water: { heightAt: () => 0, normalAt: () => [0, 1, 0], velocityAt: () => [0, 0, 0] }, wind: { at: (x, z, t, out = [0, 0]) => ((out[0] = 0), (out[1] = LASER_AIR.speed), out) } };
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    let s = ship.rest({ yaw: -twa });
    s.velocity = [Math.sin(twa) * WAY, 0, -Math.cos(twa) * WAY];
    const c = { sail: 1, sheet: 39.9941001 / 85, rudder: 0 };
    let worst = 0, speed = 0, heel = 0, off = 0, n = 0;
    for (let i = 0; i < 90 * 30; i++) {
      const d = ship.read(s, c, env);
      c.rudder = Math.max(-1, Math.min(1, 2 * wrap(twa - d.heading) + 4 * s.spin[1]));
      s = ship.step(s, c, env, 1 / 30);
      worst = Math.max(worst, Math.abs(d.heel));
      if (i >= 60 * 30) (speed += d.speed), (heel += d.heel), (off = Math.max(off, Math.abs(wrap(twa - d.heading)))), n++;
    }
    expect(worst).toBeLessThan(30 * DEG);
    expect(off).toBeLessThan(3 * DEG);
    expect(speed / n / 3.11231101 - 1).toBeGreaterThan(-0.15);
    expect(speed / n / 3.11231101 - 1).toBeLessThan(0.15);
    expect(Math.abs(heel / n)).toBeLessThan(5 * DEG);
  });

  it("the Laser at sea on a stage: her contract taken on her hull (her rig's one main, no jib), nothing to warn of, and she sails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const doc = emptyScene();
      const id = await layOutShip(fakeDrop(doc).ctx, { boat: "laser", wind: { speed: 5, from: 45 }, seed: 3 });
      const rigId = Object.keys(doc.objects).find((k) => doc.objects[k].name === "Mast and sail");
      const content = {
        [id]: { loaded: true, box: hull.box, extras: hull.extras, root: fakeNode() },
        [rigId]: { loaded: true, box: null, extras: rig, root: fakeNode({ Sail: fakeNode() }) },
      };
      const w = fakeWorld(doc, { content });
      const api = w.join("A");
      const ctx = {};
      ctx.sea = createSeaView(api);
      ctx.sim = createSim(api, ctx);
      api.loop(() => {
        ctx.sea.tick();
        ctx.sim.tick();
      });
      w.tick(1 / 60, 120);
      const r = ctx.sim.read(id);
      expect(r).not.toBeNull();
      expect(r.jib).toBeUndefined();
      expect(Object.keys(ctx.sim.sailModels(id))).toEqual(["main"]);
      expect(r.speed).toBeGreaterThan(1);
      expect(warn).not.toHaveBeenCalled();
      w.done();
    } finally {
      warn.mockRestore();
    }
  });
});
