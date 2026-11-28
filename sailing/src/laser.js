// The Laser (ILCA 7), as GLB bytes: her hull, her rig, her tiller and her
// centreboard. Pure: no DOM, no THREE, runs anywhere (as ship.js, whose mesh
// builders it uses).
//
// Every piece is drawn in her body frame (DESIGN.md: bow toward −Z,
// starboard +X, up +Y, the waterline at y = 0, midships the middle of her
// waterline), each with its origin where it pivots, from her rig contract
// (laserContract: naval's Laser fixture, laser-rig.js, in her body frame), so
// what is drawn is what the physics sails:
// - the hull is the canoe body the contract describes (hull-model.js
//   contractHullTriangles: the one she floats on) carried up to her sheer,
//   with a flat deck, her cockpit's footwell and the daggerboard trunk's slot;
// - the rig (mast, boom and the main, its `Sail` node the contract's sail
//   polygon as cloth.js cloth) swings about its own Y, the mast: its origin
//   is the gooseneck, the main's tack, its head straight up the mast;
// - the tiller turns about its own Y, the rudder stock (traits.js TILLER):
//   its origin on the stock at the tiller's height, the tiller and its
//   extension reaching forward along its −Z, the rudder blade (the contract's
//   rudder) hanging from its head aft and below;
// - the centreboard (traits.js BOARD) has its origin at the board's root
//   where it leaves her bottom (its quarter chord there), the board (the
//   contract's keel) reaching down its −Y and up through her trunk to a
//   handle over the deck.
// What the contract doesn't state (the cockpit, the tiller and its
// extension, the deck's fittings) is guessed at a Laser's size and says so.

import { computeBounds, encodeGLB } from "./glb.js";
import { contractHullTriangles } from "./hull-model.js";
import { bodyRig, toBody } from "./rig-contract.js";
import { clothOf } from "./cloth.js";
import { Shape, battenShape, box, clothShape, ellipsoid, foil, lathe, prim, rod, tube } from "./ship.js";
import KEPT from "./laser-rig.js";

const clone = (x) => JSON.parse(JSON.stringify(x));
const r9 = (v) => v.map((x) => Math.round(x * 1e9) / 1e9 + 0);
const lerp = (a, b, t) => a + (b - a) * t;

/** The family of hull GLBs her contract describes (parts.js fileKey: "sailing/laser-hull@n"). */
export const LASER_GLB_KEY = "sailing/laser-hull";

/**
 * Her rig contract (patchwork-rig v1, `extras.rig` on her rig GLB): naval's
 * Laser fixture (laser-rig.js, all of it but `predicted`) with her own frame
 * and source, and an empty `predicted` (as the stock sloop's). Her GLBs are drawn in her body frame (x starboard, y up, z aft,
 * about mid-LWL on the waterline), which is the contract's origin, so
 * glbToFrame is p ↦ (−z, −x, y) and rigFrame is the identity on her; her
 * synthetic hull names its family (`glbKey`), so the contract is taken on her
 * drawn hull, and only there (rig-contract.js contractOn).
 */
export function laserContract() {
  return {
    ...clone(KEPT),
    frame: {
      ...clone(KEPT.frame),
      originDescription: "The Laser part's hull: mid-LWL on her waterline (her body frame), x forward, y port, z up; she floats at z = 0.",
      // her hull GLB is her body frame (x starboard, y up, z aft): p ↦ (−z, −x, y)
      glbToFrame: [0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1],
      glbAxes: { bow: "-Z", up: "+Y" },
    },
    source: {
      ...clone(KEPT.source),
      hull: { ...clone(KEPT.source.hull), label: "the Laser's synthetic hull from her principal dimensions, as the Laser part draws it", glbKey: LASER_GLB_KEY },
    },
    // the schema requires one; sailing reads none, so its copy carries no table (as the stock sloop's)
    predicted: {
      status: "not-computed",
      why: "left out of sailing's runtime copy, which reads no prediction: naval's Laser fixture holds the rig aid's VPP table",
      conditions: { twsMs: [], twaDeg: [], reference: { twsMs: 6.17333333, twaDeg: 45 } },
      reference: null,
      helm: null,
      points: [],
      beat: [],
      run: [],
    },
  };
}

// ─── her geometry, from the contract, in her body frame ─────────────────────

const RIG = bodyRig(laserContract());
const FORM = RIG.hull.form;
const KEEL = RIG.appendages.find((a) => a.id === "keel");
const RUDDER = RIG.appendages.find((a) => a.id === "rudder");
const MAIN = RIG.sails.find((s) => s.id === "main");

/** Her sheer's height over her waterline (m): the contract's stemhead and stern (0.28), her flat deck's. */
const FB = FORM.freeboard;
const MAST = { step: toBody(KEPT.rig.mast.stepM), head: toBody(KEPT.rig.mast.headM), section: KEPT.rig.mast.sectionM };
const GOOSENECK = toBody(KEPT.rig.boom.gooseneckM);
const BOOM_END = toBody(KEPT.rig.boom.endM);
const STOCK_Z = toBody(KEPT.hardpoints.rudderStock.deckM)[2];
const TRAVELLER = KEPT.hardpoints.mainsheet.travellerM.map((p) => toBody(p));

/** Her principal dimensions (m, kg): the contract's. Her draft is to the board's tip. */
export const LASER = Object.freeze({
  loa: KEPT.hull.loaM,
  beam: KEPT.hull.beamM,
  freeboard: FB,
  draft: -KEEL.cornersM.tipLE[1],
  displacement: KEPT.frame.design.displacementKg,
  stem: -KEPT.hull.stemheadM[0],
  stern: -KEPT.hull.sternM[0],
});

/**
 * Her cockpit's footwell (guessed: the contract states none): a Laser's is
 * about 1.3 m long and under half a metre across, some 18 cm deep, its floor
 * above her waterline (she drains through her bailer). It starts just aft of
 * the daggerboard trunk and ends forward of her aft deck, where the
 * mainsheet's traveller crosses (the contract's, at z 1.75); the tiller's head
 * reaches over its after end.
 */
export const LASER_COCKPIT = Object.freeze({ z0: 0, z1: 1.35, half: 0.23, floor: 0.1 });

/** The daggerboard trunk's slot in her deck: a little wider than the board (33 mm), a centimetre longer each end. */
const SLOT = Object.freeze({ half: 0.02, z0: KEEL.cornersM.rootLE[2] - 0.01, z1: KEEL.cornersM.rootTE[2] + 0.01 });

/**
 * The tiller (guessed: a Laser's aluminium tiller and its extension): the
 * tiller RISE over her deck at the rudder head, LENGTH forward of the stock,
 * so its head is over the cockpit's after end; the extension EXT long,
 * hinged at the tiller's head and lying forward and up at ANGLE.
 */
const TILLER = Object.freeze({ rise: 0.07, length: 0.95, ext: 0.9, angle: (25 * Math.PI) / 180 });
/** Where the helmsman stands, on the cockpit's floor: this far forward of the tiller's head (m). */
const STAND_AHEAD = 0.25;

/** Where each of her pieces goes on her hull (its origin, in her hull's frame, which is her body frame). */
export const LASER_FIT = Object.freeze({
  rig: Object.freeze({ position: Object.freeze(r9(GOOSENECK)), rotation: Object.freeze([0, 0, 0]) }),
  tiller: Object.freeze({ position: Object.freeze(r9([0, FB + TILLER.rise, STOCK_Z])), rotation: Object.freeze([0, 0, 0]) }),
  board: Object.freeze({ position: Object.freeze(r9([0, KEEL.cornersM.rootLE[1], KEEL.qcM[2]])), rotation: Object.freeze([0, 0, 0]) }),
});

/** Her stands (her hull's connectors, where the bin snaps a tiller or a board): each piece's foot, on her deck over its origin. */
export const LASER_STAND = Object.freeze({
  tiller: Object.freeze([0, FB, LASER_FIT.tiller.position[2]]),
  centreboard: Object.freeze([0, FB, LASER_FIT.board.position[2]]),
});
/** Each piece's origin over its foot (m): the tiller's rise over the deck; the board's root down at her bottom, under the deck it's put on. */
export const LASER_LIFT = Object.freeze({ tiller: TILLER.rise, board: r9([KEEL.cornersM.rootLE[1] - FB])[0] });
/** The connector tag each stand takes. */
export const LASER_TAGS = Object.freeze({ tiller: "sailing.tiller", board: "sailing.board", centreboard: "sailing.board" });
/** How near a part must be put to her stands to go to one (m): she is small. */
export const LASER_SNAP = 0.5;

/** The top of what's drawn at (x, z) inside her sheer: the cockpit's floor in its well, else her deck. */
export function laserDeckAt(x, z) {
  const c = LASER_COCKPIT;
  return z > c.z0 && z < c.z1 && Math.abs(x) < c.half ? c.floor : FB;
}

/**
 * Where the helmsman stands, in the tiller piece's frame: on the cockpit's
 * floor on her centreline, STAND_AHEAD forward of the tiller's head.
 */
export function tillerStandSpot() {
  const [, y, z] = LASER_FIT.tiller.position;
  const at = z - TILLER.length - STAND_AHEAD;
  return r9([0, laserDeckAt(0, at) - y, at - z]);
}

// ─── paint ────────────────────────────────────────────────────────────────

const PAINT = {
  hull: "#f1efe9",
  deck: "#dedbd2",
  well: "#e9e6de",
  slot: "#1d2328",
  spar: "#c3c8cd",
  black: "#26292d",
  sail: "#f4f1e8",
  batten: "#d8d2c3",
  rope: "#2f4f7a",
  board: "#ecebe5",
};

// ─── the hull ─────────────────────────────────────────────────────────────

/** A quad's two triangles, wound so its face looks along `n`. */
function quad(shape, a, b, c, d, n) {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const [p, q, r, s] = f[0] * n[0] + f[1] * n[1] + f[2] * n[2] >= 0 ? [a, b, c, d] : [a, d, c, b];
  const i = shape.count;
  for (const v of [p, q, r, s]) shape.v(...v);
  shape.tri(i, i + 1, i + 2);
  shape.tri(i, i + 2, i + 3);
}

/**
 * The canoe body the contract describes, up to her sheer, without the flat
 * strip that closes it across the deck (her deck is drawn on its own): its
 * skin (smooth: vertices shared) and its two ends (the transom, and the stem's
 * point), each face outward; and her deck's edge, half-breadth by z.
 */
function canoeBody() {
  const tri = contractHullTriangles(FORM).triangles;
  // wound outward: the closed mesh's signed volume is positive
  let v6 = 0;
  for (let i = 0; i < tri.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = tri.subarray(i, i + 9);
    v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  const flip = v6 < 0;
  const skin = new Shape();
  const ends = new Shape();
  const shared = new Map();
  const edge = new Map(); // z → her deck's half-breadth there
  const at = (s, i) => {
    const key = `${tri[i].toFixed(7)},${tri[i + 1].toFixed(7)},${tri[i + 2].toFixed(7)}`;
    let k = shared.get(key);
    if (k == null) shared.set(key, (k = s.v(tri[i], tri[i + 1], tri[i + 2])));
    return k;
  };
  for (let i = 0; i < tri.length; i += 9) {
    const ys = [tri[i + 1], tri[i + 4], tri[i + 7]];
    const zs = [tri[i + 2], tri[i + 5], tri[i + 8]];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(ys[k] - FB) < 1e-9) {
        const z = Math.round(zs[k] * 1e9) / 1e9;
        edge.set(z, Math.max(edge.get(z) ?? 0, Math.abs(tri[i + 3 * k])));
      }
    }
    if (ys.every((y) => Math.abs(y - FB) < 1e-9)) continue; // the strip across the deck
    const [a, b, c] = flip ? [i, i + 6, i + 3] : [i, i + 3, i + 6];
    if (Math.abs(zs[0] - zs[1]) < 1e-9 && Math.abs(zs[0] - zs[2]) < 1e-9) {
      const n = ends.count;
      for (const j of [a, b, c]) ends.v(tri[j], tri[j + 1], tri[j + 2]);
      ends.tri(n, n + 1, n + 2);
    } else skin.tri(at(skin, a), at(skin, b), at(skin, c));
  }
  const zs = [...edge.keys()].sort((p, q) => p - q);
  const halfAt = (z) => {
    if (z <= zs[0]) return edge.get(zs[0]);
    for (let k = 1; k < zs.length; k++) if (z <= zs[k]) return lerp(edge.get(zs[k - 1]), edge.get(zs[k]), (z - zs[k - 1]) / (zs[k] - zs[k - 1]));
    return edge.get(zs[zs.length - 1]);
  };
  return { skin, ends, stations: zs, halfAt };
}

/**
 * Her deck, flat at her sheer between its edges, open over the cockpit and
 * the trunk's slot; the cockpit's footwell (its walls and floor, facing in);
 * the trunk's walls down to her bottom, dark.
 */
function deckMeshes({ stations, halfAt }) {
  const c = LASER_COCKPIT;
  const must = [c.z0, c.z1, SLOT.z0, SLOT.z1];
  const zs = [...stations, ...must].sort((p, q) => p - q).filter((z, i, a) => i === 0 || z - a[i - 1] > 1e-6);
  const inner = [-0.45, -c.half, -SLOT.half, SLOT.half, c.half, 0.45];
  const cols = zs.map((z) => {
    const b = halfAt(z);
    return [-b, ...inner.map((x) => Math.max(-b, Math.min(b, x))), b];
  });
  const open = (x, z) => (z > c.z0 && z < c.z1 && Math.abs(x) < c.half) || (z > SLOT.z0 && z < SLOT.z1 && Math.abs(x) < SLOT.half);
  const deck = new Shape();
  const n = cols[0].length;
  const base = deck.count;
  zs.forEach((z, i) => cols[i].forEach((x) => deck.v(x, FB, z)));
  for (let i = 0; i < zs.length - 1; i++) {
    for (let j = 0; j < n - 1; j++) {
      const xm = (cols[i][j] + cols[i][j + 1] + cols[i + 1][j] + cols[i + 1][j + 1]) / 4;
      if (open(xm, (zs[i] + zs[i + 1]) / 2)) continue;
      const a = base + i * n + j, b = base + (i + 1) * n + j, cc = base + (i + 1) * n + j + 1, d = base + i * n + j + 1;
      deck.tri(a, b, cc);
      deck.tri(a, cc, d);
    }
  }
  const well = new Shape();
  for (const s of [-1, 1]) quad(well, [s * c.half, FB, c.z0], [s * c.half, FB, c.z1], [s * c.half, c.floor, c.z1], [s * c.half, c.floor, c.z0], [-s, 0, 0]);
  for (const [z, s] of [[c.z0, 1], [c.z1, -1]]) quad(well, [-c.half, FB, z], [c.half, FB, z], [c.half, c.floor, z], [-c.half, c.floor, z], [0, 0, s]);
  quad(well, [-c.half, c.floor, c.z0], [c.half, c.floor, c.z0], [c.half, c.floor, c.z1], [-c.half, c.floor, c.z1], [0, 1, 0]);
  // the trunk: from her deck down to her bottom there (the board's root), facing into the slot
  const trunk = new Shape();
  const low = KEEL.cornersM.rootLE[1];
  for (const s of [-1, 1]) quad(trunk, [s * SLOT.half, FB, SLOT.z0], [s * SLOT.half, FB, SLOT.z1], [s * SLOT.half, low, SLOT.z1], [s * SLOT.half, low, SLOT.z0], [-s, 0, 0]);
  for (const [z, s] of [[SLOT.z0, 1], [SLOT.z1, -1]]) quad(trunk, [-SLOT.half, FB, z], [SLOT.half, FB, z], [SLOT.half, low, z], [-SLOT.half, low, z], [0, 0, s]);
  return [prim(deck, PAINT.deck, { roughness: 0.9, flat: true }), prim(well, PAINT.well, { roughness: 0.8, flat: true }), prim(trunk, PAINT.slot, { roughness: 0.9, flat: true })];
}

/** Her deck's fittings: the mast's collar, the mainsheet's traveller (the contract's, a rope across her aft deck) and its fairleads. */
function fittingMeshes() {
  const metal = new Shape();
  // each 5 mm down into the deck, not on it
  lathe(metal, [[0, FB - 0.005], [0.04, FB - 0.005], [0.04, FB + 0.02], [MAST.section / 2 + 0.004, FB + 0.025], [0, FB + 0.025]], 16, [MAST.step[0], 0, MAST.step[2]]);
  for (const p of TRAVELLER) box(metal, [p[0] - 0.02, FB - 0.005, p[2] - 0.02], [p[0] + 0.02, FB + 0.03, p[2] + 0.02]);
  const rope = new Shape();
  rod(rope, [TRAVELLER[0][0], FB + 0.02, TRAVELLER[0][2]], [TRAVELLER[1][0], FB + 0.02, TRAVELLER[1][2]], 0.005, { sides: 5, caps: true });
  return [prim(metal, "#cfd3d6", { roughness: 0.3, metallic: 0.8 }), prim(rope, PAINT.rope, { roughness: 0.8 })];
}

function hullMeshes() {
  const body = canoeBody();
  return [{ name: "Laser", primitives: [prim(body.skin, PAINT.hull, { roughness: 0.35 }), prim(body.ends, PAINT.hull, { roughness: 0.35, flat: true }), ...deckMeshes(body), ...fittingMeshes()] }];
}

/** Her hull's connectors (glTF extras, as the hand reads them): a stand for her tiller and her centreboard. */
function connectors() {
  return [
    { position: [...LASER_STAND.tiller], rotation: [0, 0, 0], tags: [LASER_TAGS.tiller] },
    { position: [...LASER_STAND.centreboard], rotation: [0, 0, 0], tags: [LASER_TAGS.board] },
  ];
}

// ─── the rig ──────────────────────────────────────────────────────────────

/** A body point in the rig's frame (origin the gooseneck, unturned). */
const onRig = (p) => r9([p[0] - GOOSENECK[0], p[1] - GOOSENECK[1], p[2] - GOOSENECK[2]]);
const HEAD = onRig(MAIN.headM);
const CLEW = onRig(MAIN.clewM);
/** The main's leech, clew to head, in the rig's frame: the contract polygon's after edge. */
const LEECH = (() => {
  const poly = MAIN.polygonM.map(onRig);
  const head = poly.findIndex((p) => Math.abs(p[1] - HEAD[1]) < 1e-9 && Math.abs(p[2] - HEAD[2]) < 1e-9);
  const clew = poly.findIndex((p) => Math.abs(p[1] - CLEW[1]) < 1e-9 && Math.abs(p[2] - CLEW[2]) < 1e-9);
  const path = [];
  for (let k = clew; ; k = (k - 1 + poly.length) % poly.length) {
    path.push(poly[k]);
    if (k === head) break;
  }
  return path;
})();
/** The leech's point at height y (rig frame). */
function leechAt(y) {
  for (let k = 1; k < LEECH.length; k++) {
    const a = LEECH[k - 1], b = LEECH[k];
    if (y <= b[1] || k === LEECH.length - 1) {
      const t = b[1] > a[1] ? Math.max(0, Math.min(1, (y - a[1]) / (b[1] - a[1]))) : 0;
      return [0, lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    }
  }
  return [...LEECH[LEECH.length - 1]];
}

/**
 * Her main's cloth (cloth.js; her rig GLB's extras.sail.cloth), in the rig's
 * frame: rows level from the luff, straight up the mast from the gooseneck to
 * the head, to the leech, the contract's polygon (its roach), so the cloth the
 * physics flies is the cloth drawn; cambered to starboard at neutral, three
 * battens in its leech, loose-footed (flat only at the very foot).
 */
export function laserCloth() {
  const P = HEAD[1];
  return clothOf({
    kind: "main",
    rows: 20,
    cols: 10,
    rowAt: (h) => ({ lu: [0, P * h, 0], le: leechAt(P * h) }),
    foot: 0.06,
    twist: 0.2,
    battens: { rows: [5, 10, 15], from: 6, width: 0.035, off: 0.008 },
    reef: { tack: [0, 0, 0], head: [0, P, 0] },
  });
}

function rigMeshes() {
  const spars = new Shape();
  // the mast, the contract's section, from 5 cm into her deck to the head; thinner up its top section
  const foot = [0, FB - GOOSENECK[1] - 0.05, 0];
  const top = onRig(MAST.head);
  const r = MAST.section / 2;
  rod(spars, foot, [0, 2.3, 0], r, { sides: 12, caps: true });
  rod(spars, [0, 2.3, 0], top, r, { r2: r * 0.65, sides: 12, caps: true });
  // the boom, aft from the gooseneck
  const end = onRig(BOOM_END);
  rod(spars, [0, 0, 0.02], end, 0.024, { sides: 10, caps: true });
  const fittings = new Shape();
  box(fittings, [-0.03, -0.03, -0.03], [0.03, 0.03, 0.05]);
  // the vang: from low on the mast to the boom
  rod(fittings, [0, -0.38, 0.02], [0, -0.03, 0.55], 0.008, { sides: 5, caps: true });
  // the cloth, its own node, so a view can rewrite it
  const cloth = laserCloth();
  const { shape, pos } = clothShape(cloth);
  return [
    { name: "Mast and sail", primitives: [prim(spars, PAINT.spar, { roughness: 0.35, metallic: 0.7 }), prim(fittings, PAINT.black, { roughness: 0.6 })] },
    // a one-sided sheet seen from both sides casts but takes no shadows (as ship.js's)
    { name: "Sail", primitives: [prim(shape, PAINT.sail, { roughness: 0.9 }), prim(battenShape(cloth, pos), PAINT.batten, { roughness: 0.8 })], extras: { receiveShadow: false } },
  ];
}

/**
 * Her sail, in the rig's frame: as drawn (tack, clew and head, luff and foot,
 * its area) and `plan`, the contract's lumped sail (§6.8), which a hull that
 * doesn't take her contract flies; `at`, where the rig belongs on her hull.
 */
function sailFacts() {
  const ls = RIG.lumpedSail;
  return {
    tack: [0, 0, 0],
    clew: [...CLEW],
    head: [...HEAD],
    luff: MAIN.luffM,
    foot: MAIN.footM,
    main: MAIN.areaM2,
    plan: { tack: onRig(ls.tackM), luff: ls.luffM, foot: ls.footM, area: ls.areaM2 },
    at: { position: [...LASER_FIT.rig.position], rotation: [0, 0, 0] },
    cloth: laserCloth(),
  };
}

// ─── the tiller and the rudder ────────────────────────────────────────────

/** A rudder stock's point (body) in the tiller piece's frame. */
const onTiller = (p) => r9([p[0] - LASER_FIT.tiller.position[0], p[1] - LASER_FIT.tiller.position[1], p[2] - LASER_FIT.tiller.position[2]]);

function tillerMeshes() {
  const c = RUDDER.cornersM;
  const root = onTiller(c.rootLE), tip = onTiller(c.tipLE);
  const blade = new Shape();
  foil(blade, { root: { y: root[1], lead: root[2], chord: RUDDER.rootChordM }, tip: { y: tip[1], lead: tip[2], chord: RUDDER.tipChordM }, thick: RUDDER.tc });
  // the rudder head: a box round the stock from just under her waterline to the tiller, the blade's root inside it
  box(blade, [-0.025, root[1] - 0.04, root[2] - 0.03], [0.025, 0.03, root[2] + RUDDER.rootChordM * 0.85]);
  const tiller = new Shape();
  const head = [0, 0, -TILLER.length];
  rod(tiller, [0, 0, 0.02], head, 0.017, { r2: 0.013, sides: 8, caps: true });
  const ext = new Shape();
  const far = [0, head[1] + TILLER.ext * Math.sin(TILLER.angle), head[2] - TILLER.ext * Math.cos(TILLER.angle)];
  ellipsoid(ext, head, [0.018, 0.018, 0.018], 6, 8);
  rod(ext, head, far, 0.01, { sides: 6, caps: true });
  ellipsoid(ext, far, [0.016, 0.03, 0.016], 6, 8);
  return [{ name: "Tiller", primitives: [prim(blade, PAINT.black, { roughness: 0.5 }), prim(tiller, PAINT.spar, { roughness: 0.35, metallic: 0.7 }), prim(ext, PAINT.black, { roughness: 0.7 })] }];
}

// ─── the centreboard ──────────────────────────────────────────────────────

/** A board point (body) in the board piece's frame. */
const onBoard = (p) => r9([p[0] - LASER_FIT.board.position[0], p[1] - LASER_FIT.board.position[1], p[2] - LASER_FIT.board.position[2]]);

function boardMeshes() {
  const c = KEEL.cornersM;
  const root = onBoard(c.rootLE), tip = onBoard(c.tipLE);
  const board = new Shape();
  foil(board, { root: { y: root[1], lead: root[2], chord: KEEL.rootChordM }, tip: { y: tip[1], lead: tip[2], chord: KEEL.tipChordM }, thick: KEEL.tc });
  // up through her trunk to a handle over the deck: the board's own thickness, square-edged
  const half = (KEEL.tc * KEEL.rootChordM) / 2;
  const top = FB - LASER_FIT.board.position[1] + 0.1;
  const upper = new Shape();
  box(upper, [-half, root[1] - 0.005, root[2] + 0.01], [half, top, root[2] + KEEL.rootChordM - 0.01]);
  const handle = new Shape();
  rod(handle, [0, top + 0.02, root[2] + 0.06], [0, top + 0.02, root[2] + KEEL.rootChordM - 0.06], 0.012, { sides: 6, caps: true });
  rod(handle, [0, top - 0.01, root[2] + 0.06], [0, top + 0.02, root[2] + 0.06], 0.01, { sides: 6 });
  rod(handle, [0, top - 0.01, root[2] + KEEL.rootChordM - 0.06], [0, top + 0.02, root[2] + KEEL.rootChordM - 0.06], 0.01, { sides: 6 });
  return [{ name: "Centreboard", primitives: [prim(board, PAINT.board, { roughness: 0.45 }), prim(upper, PAINT.board, { roughness: 0.45 }), prim(handle, PAINT.black, { roughness: 0.6 })] }];
}

// ─── her pieces, as GLBs ──────────────────────────────────────────────────

const PARTS = {
  "laser-hull": {
    name: "Laser",
    meshes: hullMeshes,
    extras: () => ({ ship: { length: LASER.loa, beam: LASER.beam, draft: LASER.draft, freeboard: LASER.freeboard, displacement: LASER.displacement }, connectors: connectors(), snapRadius: LASER_SNAP }),
  },
  "laser-rig": { name: "Mast and sail", meshes: rigMeshes, extras: () => ({ sail: sailFacts(), rig: laserContract() }) },
  tiller: { name: "Tiller", meshes: tillerMeshes },
  board: { name: "Centreboard", meshes: boardMeshes },
};

/** The kinds of piece she is made of. */
export const LASER_KINDS = Object.freeze(Object.keys(PARTS));

/** A piece's meshes (glb.js meshes: name and primitives). */
export function laserMeshes(kind) {
  const part = PARTS[kind];
  if (!part) throw new Error(`laser: no part "${kind}"`);
  return part.meshes();
}

/**
 * A piece as a GLB, with what an importer writes as the object's hint (as
 * ship.js partGLB).
 * @returns {{ name: string, bytes: Uint8Array, bounds: { min: number[], max: number[] }, triangles: number }}
 */
export function laserGLB(kind) {
  const part = PARTS[kind];
  const meshes = laserMeshes(kind);
  let triangles = 0;
  const all = [];
  for (const m of meshes) {
    for (const p of m.primitives) {
      triangles += (p.indices ? p.indices.length : p.positions.length / 3) / 3;
      all.push(p.positions);
    }
  }
  const flat = new Float32Array(all.reduce((n, a) => n + a.length, 0));
  let off = 0;
  for (const a of all) {
    flat.set(a, off);
    off += a.length;
  }
  const bytes = encodeGLB({ generator: "patchwork sailing", meshes, ...(part.extras ? { extras: part.extras() } : {}) });
  return { name: part.name, bytes, bounds: computeBounds(flat), triangles };
}
