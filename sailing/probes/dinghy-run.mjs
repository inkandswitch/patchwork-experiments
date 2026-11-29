// The Laser, sailed by one person in headless Chrome: the real-browser check
// of a dinghy's sailor (DESIGN.md, "A dinghy's sailor"; README, "Sailing a
// dinghy").
//
//   (in scene/, walk/, water/, weather/ and sailing/) pnpm build
//   node probes/dinghy-run.mjs [--shots <dir>] [--show] [--swiftshader] [--seed N]
//
// Mounts the BUILT scene tool with the BUILT sailing plugins on an empty scene
// (sailing-probe.html, view A only; B never joins). A picks "Laser at sea" on
// the start screen. Then:
//  1. she's laid out, all her content loads, nothing warns; with nobody
//     in her (empty: no crew weight) and her sail down she lies quietly;
//  2. A comes aboard (a click on her) at her helmsman's spot, looks at her
//     tiller and F takes it: A's station is the tiller, the doc's station
//     claim names A, the hint names steering, hiking and Space cross; taking
//     her empty, A sits in the middle of her cockpit, and the view looks
//     forward over her; R raises her main, Q trims it until it draws, and a
//     balancing sailor (S / W on her heel and its rate: balance()) keeps her up;
//  3. D turns the tiller to port (her bow to starboard) as drawn, and she
//     turns to starboard; A the other way (a small push each way: at full
//     helm a Laser tacks in a second and a half);
//  4. W hikes: the hint says hiked, the tiller's live `crew` goes toward ±1
//     and her heel goes to windward; S sits in;
//  5. Space crosses: `crew` changes sign, and the eye goes across her in
//     about a second;
//  6. crossed to leeward with the main drawing, she goes over: past 65° A
//     is in the water (where, against her board), the tiller's claim gone;
//     empty (A in the water), she lies on her side: nobody hikes her turtle;
//  7. from the water by her board, the prompt offers to climb onto her
//     board; F takes it, W leans back, she comes up within about
//     10 s of world time and A is back at the tiller (climbed in once she'd
//     settled, into the middle of her cockpit: dinghy.js climbsIn), and stays up;
//     7b. over again, and righted from her side ("Climb onto the board");
//  8. nothing threw (walk's invariant asserted on every step: the page's
//     __WALK_ASSERT__), nothing warned.
// Headless Chrome refuses pointer lock, so A plays without it (drag to look),
// and the use prompt looks at what's under the pointer.
// Prints a JSON checklist; exits non-zero if any check fails.
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { browser, checklist, sleep } from "./cdp.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(PKG, "..");
for (const p of ["sailing/dist/index.js", "water/dist/index.js", "weather/dist/index.js", "scene/dist/index.js", "walk/dist/index.js"]) if (!existsSync(join(ROOT, p))) throw new Error(`no ${p}: build it first`);
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const SHOTS = resolve(arg("--shots") ?? join(process.env.TMPDIR || tmpdir(), "dinghy-shots"));
const SEED = Number(arg("--seed") ?? 1);
const b = await browser({ root: ROOT, port: 4762, cdp: 9762, page: `/sailing/probes/sailing-probe.html?held&seed=${SEED}`, width: 808, height: 530, show: process.argv.includes("--show"), gpu: !process.argv.includes("--swiftshader"), timeout: 900_000 });
const js = (expr, ms = 30_000) => Promise.race([b.js(expr), sleep(ms).then(() => { throw new Error(`no answer in ${ms} ms: ${expr.slice(0, 160)}`); })]);
const P = (e) => js(`window.__p.${e}`);
// the page's clock: waits on the world are its frames (b.rest, until), never the wall's
const FRAME = 1000 / 60;
const until = (expr, ms = 10_000) => b.soon(expr, { frames: Math.ceil(ms / FRAME) });
const loads = (expr, ms = 10_000) => b.waitFor(expr, ms, 60);
const list = checklist();
const { check } = list;
const report = { checks: list.checks, details: list.details, shots: [], measured: { seed: SEED } };
const EXPECTED = /KHR_parallel_shader_compile|pointer lock refused|GPU stall due to ReadPixels/;
const errorsNow = async () => (await P("errors")).filter((e) => !EXPECTED.test(e));
const shot = async (name) => {
  const r = await P("viewRect('a')");
  report.shots.push(await b.shot(join(SHOTS, `dinghy-${name}.png`), r));
};
const n2 = (v) => (v == null ? v : +(+v).toFixed(2));
const n3 = (v) => (v == null ? v : +(+v).toFixed(3));
const r3 = (p) => p?.map(n3);
const deg = (r) => (r == null ? r : +((r * 180) / Math.PI).toFixed(1));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const mean = (a) => a.reduce((s, v) => s + v, 0) / (a.length || 1);
const compassOf = (m) => Math.atan2(-m[8], m[10]); // 0 north (−Z), + toward east: + is a turn to starboard
const headingOf = (m) => Math.atan2(m[8], m[10]);
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
/** A world point in a matrix's frame (rotation and translation; no scale). */
const toLocal = (m, p) => { const d = [p[0] - m[12], p[1] - m[13], p[2] - m[14]]; return [dot(d, unit([m[0], m[1], m[2]])), dot(d, unit([m[4], m[5], m[6]])), dot(d, unit([m[8], m[9], m[10]]))]; };
const apply = (m, [x, y, z]) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
/** How far her mast points up (1 upright, 0 flat, −1 turned turtle). */
const upOf = (m) => m[5] / Math.hypot(m[4], m[5], m[6]);
const T0 = Date.now();
/** The view's camera: its eye in her frame, and its look's yaw off her bow (+ to port) and pitch, in degrees. */
const camLook = async () => {
  const m = await P(`worldOf('${report.ids.hull}', 'a')`);
  const c = await P("cam('a')");
  const yp = await P("yawPitch('a')");
  return { eyeLocal: r3(toLocal(m, c.position)), yawOffBowDeg: deg(wrap(yp.yaw - headingOf(m))), pitchDeg: deg(yp.pitch) };
};
const section = (name) => console.error(`---- ${name} at ${((Date.now() - T0) / 1000).toFixed(0)} s`);

// keys, each waited for until the page has seen it (cdp.mjs keySent's count), so no frame passes before it lands
const KEY = { " ": [" ", "Space", 32], r: ["r", "KeyR", 82], q: ["q", "KeyQ", 81], e: ["e", "KeyE", 69], f: ["f", "KeyF", 70], d: ["d", "KeyD", 68], a: ["a", "KeyA", 65], w: ["w", "KeyW", 87], s: ["s", "KeyS", 83], Enter: ["Enter", "Enter", 13] };
const KEYS_SEEN = "(window.__cdpKeys ??= (() => { const s = { n: 0 }; for (const t of ['keydown', 'keyup']) addEventListener(t, () => s.n++, true); return s; })()).n";
async function keySent(params) {
  const before = await js(KEYS_SEEN);
  await b.send("Input.dispatchKeyEvent", params);
  for (const t0 = Date.now(); (await js(KEYS_SEEN)) <= before; await sleep(1)) if (Date.now() - t0 > 1000) throw new Error(`the page never saw ${params.type} ${params.key}`);
}
const keyDown = (k) => keySent({ type: "keyDown", key: KEY[k][0], code: KEY[k][1], windowsVirtualKeyCode: KEY[k][2], ...(k.length === 1 ? { text: k } : {}) });
const keyUp = (k) => keySent({ type: "keyUp", key: KEY[k][0], code: KEY[k][1], windowsVirtualKeyCode: KEY[k][2] });
async function press(k, ms = 60) { await keyDown(k); await b.rest(ms); await keyUp(k); await b.rest(60); }

/** A key held down until another is wanted (one holder per hand). */
function holder() {
  let held = null;
  return {
    async to(k) { if (held === k) return; if (held) await keyUp(held); held = k; if (k) await keyDown(k); },
    get held() { return held; },
  };
}
/**
 * The sailor's balance at the tiller, one look: on her leeward side (she has come round since A sat down: the
 * apparent wind over 30° on the other side) → Space, across to windward, as a sailor would; else her heel half a
 * second on (from its rate) toward the side A sits on (to windward) past 2° → S (sit in); to leeward past 8° → W
 * (hike out); else neither.
 */
function balancer(ids) {
  let prev = null, crossedAt = -Infinity;
  return async (hand) => {
    const rd = await P(`read('${ids.hull}', 'a')`);
    const heel = rd.heel;
    const t = await P("clock('a')");
    const crew = (await P(`value('${ids.tiller}', 'a')`)).crew;
    const aw = rd.apparentWind?.angle ?? 0; // + the wind from starboard, as the crew's + is starboard
    if (crew && Math.sign(crew) !== Math.sign(aw) && Math.abs(aw) > (30 * Math.PI) / 180 && t - crossedAt > 2) {
      await hand.to(null);
      await press(" ");
      crossedAt = t;
      prev = null;
      return { heel, crew };
    }
    const rate = prev && t - prev.t > 1e-3 ? (heel - prev.heel) / (t - prev.t) : 0;
    prev = { t, heel };
    const ahead = (Math.sign(crew) || 1) * (heel + 0.5 * rate);
    await hand.to(ahead > (2 * Math.PI) / 180 ? "s" : ahead < (-8 * Math.PI) / 180 ? "w" : null);
    return { heel, crew };
  };
}
/**
 * A sailor keeping her up at the tiller for `ms` of the page's clock (balancer()). Stops if A leaves the
 * tiller. → { aboard, rows: [t, heel°, crew] every 0.4 s }
 */
async function balance(ids, ms) {
  const hand = holder();
  const look = balancer(ids);
  const rows = [];
  const t0 = await P("clock('a')");
  let aboard = true;
  try {
    for (let i = 0; i * 100 < ms; i++) {
      if ((await P("me('a')")).station !== ids.tiller) { aboard = false; break; }
      const { heel, crew } = await look(hand);
      if (i % 4 === 0) rows.push([n2((await P("clock('a')")) - t0), deg(heel), n2(crew)]);
      await b.rest(100);
    }
  } finally {
    await hand.to(null);
  }
  return { aboard, rows };
}

async function pointAt(id) {
  const at = await P(`aimAt('${id}', 'a')`);
  if (!at) return null;
  await b.move(at.x + 1, at.y);
  await b.move(at.x, at.y);
  await b.rest(120);
  return at;
}
async function pointNearest(id) {
  const at = await P(`aimNearest('${id}', 'a')`);
  if (!at) return null;
  await b.move(at.x + 1, at.y);
  await b.move(at.x, at.y);
  await b.rest(150);
  return at;
}
/**
 * Point at `id` where the view's look lands on it too: the pick (aimNearest's) sees through the sea, which the
 * look doesn't (from the water, part of her board is under it). Candidates from a grid of picks, nearest first,
 * each tried until the view's hovered is it.
 */
async function pointVisible(id) {
  const cands = await js(`(() => {
    const p = window.__p, v = p.A.viewport, r = v.canvas.getBoundingClientRect(), parents = p.A.scene().parents;
    const under = (h) => { for (let x = h, n = 0; x != null && n < 32; x = parents.get(x), n++) if (x === '${id}') return true; return false; };
    const out = [];
    for (let y = 4; y < r.height - 4; y += 6) for (let x = 4; x < r.width - 4; x += 6) { const hit = v.pick(x, y); if (hit && under(hit.id)) out.push({ x: r.left + x, y: r.top + y, distance: hit.distance }); }
    out.sort((a, c) => a.distance - c.distance);
    // spread out: every few, up the screen first (above the water)
    return out.filter((_, i) => i % Math.max(1, Math.floor(out.length / 10)) === 0).sort((a, c) => a.y - c.y).slice(0, 10).map((c) => ({ ...c, of: out.length }));
  })()`);
  for (const c of cands) {
    await b.move(c.x + 1, c.y);
    await b.move(c.x, c.y);
    await b.rest(50);
    if (await P(`lookIsAt('${id}', 'a')`)) return c;
  }
  return null;
}

try {
  check("page set up", await loads("window.__ready === true", 20_000), await P("errors"));

  // ─── 1. the template ──────────────────────────────────────────────────────
  section("template");
  const startBtn = `.add-template[data-template="laser-at-sea"]`;
  check("the empty scene's start screen offers Laser at sea", await loads(`!!window.__p.hostA.querySelector('${startBtn}')`));
  await b.rest(400);
  const sb = await P(`rect('${startBtn}', 'a')`);
  await b.click(sb.x, sb.y);
  await loads("window.__p.objects().length >= 4", 20_000);
  const allLoaded = await loads("(() => { const a = window.__p.loaded('a'); return a.total >= 4 && a.loaded === a.total; })()", 40_000);
  await loads("!!window.__p.ctx('a')", 10_000);
  const ids = await js(`(() => { const o = window.__p.doc().objects; const by = (t) => Object.keys(o).find((id) => o[id]?.traits?.[t]) ?? null; return { hull: by("sailing.ship"), tiller: by("sailing.tiller"), board: by("sailing.board"), rig: by("sailing.sail"), sea: by("sailing.sea") }; })()`);
  report.ids = ids;
  const objs = await js(`Object.entries(window.__p.doc().objects).map(([id, o]) => ({ id, name: o.name, parent: o.parent ?? null, traits: Object.keys(o.traits ?? {}) }))`);
  report.measured.objects = objs;
  check("she's laid out: a hull (sailing.ship) with her rig, tiller and board under it; every piece's content loads", allLoaded && ids.hull && ids.tiller && ids.board && ids.rig && [ids.tiller, ids.board, ids.rig].every((id) => objs.find((x) => x.id === id)?.parent === ids.hull), { loaded: await P("loaded('a')"), ids, objs });
  const { hull, tiller, board, rig } = ids;
  report.measured.resumedAt = await P("resume()");
  await b.rest(1500);
  // with nobody in her and her sail down: empty, she drifts and lies quietly (with her sail up, nobody
  // sitting her out, she'd go over before anyone got aboard)
  const alone = [];
  const t0 = await P("clock('a')");
  for (let i = 0; i < 40; i++) {
    const rd = await P(`read('${hull}', 'a')`);
    if (rd) alone.push([n2((await P("clock('a')")) - t0), n3(rd.speed), deg(rd.heel)]);
    await b.rest(250);
  }
  const heels = alone.map((x) => x[2]), speeds = alone.map((x) => x[1]);
  const span = alone.length ? alone.at(-1)[0] - alone[0][0] : 0;
  report.measured.alone = { worldSeconds: n2(span), speed: { min: Math.min(...speeds), max: Math.max(...speeds) }, heelDeg: { min: Math.min(...heels), max: Math.max(...heels), mean: n2(mean(heels)) }, readCrew: (await P(`read('${hull}', 'a')`))?.crew ?? "absent" };
  // (empty, half her weight gone, she rolls in the waves: 20° measured 2026-11-28; well short of going over)
  check("with nobody in her and her sail down she lies quietly: over 10 s of world time her heel never past 30°", alone.length > 20 && span > 9 && Math.max(...heels.map(Math.abs)) < 30, report.measured.alone);
  check("the view opens in Look", (await P("bodyLabel('a')")) === "Look", await P("bodyLabel('a')"));
  await shot("1-quarter");

  // ─── 2. aboard, to the tiller ───────────────────────────────────────────
  section("aboard");
  const onHer = await P(`aimAt('${hull}', 'a')`);
  await b.click(onHer?.x ?? 400, onHer?.y ?? 260);
  await b.rest(150);
  let boarded = await until("window.__p.me('a')?.playing === true && window.__p.me('a')?.on != null", 3000);
  if (!boarded) { await press("Enter"); boarded = await until("window.__p.me('a')?.playing === true && window.__p.me('a')?.on != null", 3000); }
  report.measured.boardedBy = onHer ? "click" : "Enter";
  const meAboard = await P("me('a')");
  // where she put A: her helmsman's spot (the tiller's walk.stand, in the tiller's frame)
  const stand = (await P("doc()")).objects[tiller].traits["walk.stand"];
  const mT0 = await P(`worldOf('${tiller}', 'a')`);
  const mH0 = await P(`worldOf('${hull}', 'a')`);
  const standW = apply(mT0, stand.at);
  const standL = toLocal(mH0, standW);
  const feetL = meAboard.position; // walk's feet, aboard: in her frame
  report.measured.aboard = { stand, standLocal: r3(standL), feetLocal: r3(feetL), me: meAboard };
  check("a click on her comes aboard, standing at her helmsman's spot (the tiller's stand spot, on her cockpit floor)", !!boarded && meAboard.on === hull && feetL && Math.hypot(feetL[0] - standL[0], feetL[2] - standL[2]) < 0.4, report.measured.aboard);
  // look at the tiller: from her helmsman's spot, down at it (a few looks, the first whose prompt offers the helm)
  let aimT = null, verbsT = [];
  const looks = [[0, -1.2], [Math.PI, -0.9], [Math.PI, -0.6], [0, -0.9], [Math.PI / 2, -1.0], [-Math.PI / 2, -1.0]];
  for (const [yaw, pitch] of looks) {
    await P(`place('a', '${hull}', ${JSON.stringify(standL)}, ${yaw}, ${pitch})`);
    await b.rest(400);
    aimT = await pointNearest(tiller);
    verbsT = await P("verbs('a')");
    if (verbsT.some((v) => v.command === "helm" && !v.disabled)) { report.measured.tillerLook = { yaw: n2(yaw), pitch, aim: aimT }; break; }
  }
  check("looking at her tiller, the prompt offers to take the helm (F)", verbsT.some((v) => v.command === "helm" && !v.disabled), { aimT, verbsT, hovered: await P("hovered('a')") });
  // where her own crew sat, sailing herself (the physics' crew, −1..1 of the arm: her last step's state)
  const crewOf = () => js(`window.__p.ctx('a').sim.stepped('${hull}')?.state?.crew ?? null`);
  const autoCrew = await crewOf();
  await press("f");
  await b.rest(300);
  const atTiller = await P("me('a')");
  const claimT = (await P("doc()")).objects[tiller].claims?.station ?? null;
  const sessA = await P("session('a')");
  const hintT = (await P("text('[data-k=\"hint\"]', 'a')"))[0] ?? "";
  report.measured.atTiller = { me: atTiller, claim: claimT, hint: hintT, value: await P(`value('${tiller}', 'a')`) };
  check("F takes the tiller: A's station is the tiller, and the doc's station claim names A", atTiller.station === tiller && claimT?.session === sessA, { station: atTiller.station, claimT, sessA });
  check("the HUD's hint names steering, hiking and Space cross", /steer/.test(hintT) && /hike/.test(hintT) && /Space cross/.test(hintT), hintT);
  const cv0 = (await P(`value('${tiller}', 'a')`)).crew;
  const rd0 = await P(`read('${hull}', 'a')`);
  const windSide = (rd0?.apparentWind?.angle ?? 1) >= 0 ? 1 : -1; // +1 the wind from starboard
  report.measured.windSide = windSide > 0 ? "starboard" : "port";
  check("taking her empty, A sits in the middle of her cockpit (the live crew within 0.15 of 0)", Number.isFinite(cv0) && Math.abs(cv0) < 0.15, { crew: cv0, apparentWind: rd0?.apparentWind });
  // where the seat's eye is (her frame) and which way it looks (yaw from her bow, + to port; pitch)
  report.measured.seatLook = await camLook();
  check("at the tiller the view looks forward over her (within 100° of her bow), not out astern", Math.abs(report.measured.seatLook.yawOffBowDeg) < 100, report.measured.seatLook);
  report.measured.seat = { autoCrewBefore: n3(autoCrew), crewTaken: n3(cv0), physicsCrewAfter: n3(await crewOf()), main: (await P("text('[data-k=\"main\"]', 'a')"))[0] ?? null };
  await shot("2-seat");
  // the template leaves her sail down: hold R at the tiller to raise it (sitting in or hiking to keep her up as it fills)
  const mainRow = async () => (await P("text('[data-k=\"main\"]', 'a')"))[0] ?? "";
  const trim = { raisedBefore: n3((await P(`value('${rig}', 'a')`)).raised) };
  await keyDown("r");
  trim.raising = await balance(ids, 4500);
  await keyUp("r");
  trim.raised = n3((await P(`value('${rig}', 'a')`)).raised);
  check("R at the tiller raises her main (all the way in 4 s), A kept at the tiller", trim.raisedBefore < 0.05 && trim.raised > 0.99 && trim.raising.aboard, trim);
  // its sheet at 50%: on a Laser that drifted nearly to a stop, the HUD calls it stalled (the air across her), or
  // luffing once she has way on. A sailor trims to it (E eases a stalled main, Q sheets in a luffing one) until the
  // HUD's main row says drawing (or soft) for a second, as she gathers way, sitting in or hiking all the while to keep
  // her up (balancer(); then balance())
  trim.before = await mainRow();
  trim.heelBefore = deg((await P(`read('${hull}', 'a')`)).heel);
  trim.rows = [];
  {
    let held = null, drawingSince = null;
    const hand = holder(), look = balancer(ids);
    const t0 = await P("clock('a')");
    const hold = async (k) => { if (held === k) return; if (held) await keyUp(held); if (k) await keyDown(k); held = k; };
    try {
      for (let i = 0; i < 80; i++) {
        if ((await P("me('a')")).station !== tiller) break;
        await look(hand);
        const row = await mainRow(), t = (await P("clock('a')")) - t0;
        const want = /stall/.test(row) ? "e" : /luff/.test(row) ? "q" : null;
        await hold(want);
        if (i % 3 === 0) trim.rows.push([n2(t), row, want]);
        drawingSince = want ? null : drawingSince ?? t;
        if (drawingSince != null && t - drawingSince > 1) break;
        if (t > 10) break;
        await b.rest(100);
      }
    } finally {
      await hold(null);
      await hand.to(null);
    }
  }
  trim.after = await mainRow();
  trim.sheet = n3((await P(`value('${rig}', 'a')`)).sheet);
  trim.balanced = await balance(ids, 6000);
  report.measured.trim = trim;
  check("trimmed (E / Q) until the main draws, and kept up by sitting in / hiking (S / W) for 6 s: still at the tiller, heel within ±30°", trim.balanced.aboard && /drawing|soft/.test(trim.after) && trim.balanced.rows.every(([, h]) => Math.abs(h) < 30), trim);

  // ─── 3. steering ──────────────────────────────────────────────────────────
  section("steer");
  /** the tiller as drawn: where its forward arm points, across her (+ starboard), and the tiller's angle */
  const tillerAcross = async () => {
    const mT = await P(`worldOf('${tiller}', 'a')`), mH = await P(`worldOf('${hull}', 'a')`);
    const fwd = [-mT[8], -mT[9], -mT[10]]; // the tiller reaches along its −Z
    return n3(dot(unit(fwd), unit([mH[0], mH[1], mH[2]])));
  };
  /** Push the tiller with k to `to` (−1..1), read it there, bring it straight back amidships, then 1 s, kept up all the while (balancer()): the tiller as drawn, and how far she turned. */
  const steerTo = async (k, to, name) => {
    const back = k === "d" ? "a" : "d";
    const h0 = compassOf(await P(`worldOf('${hull}', 'a')`));
    const t0 = await P("clock('a')");
    const across0 = await tillerAcross();
    const helm = holder(), hand = holder(), look = balancer(ids);
    let phase = 0, at = null, settled = null;
    try {
      for (let i = 0; i < 100; i++) {
        if ((await P("me('a')")).station !== tiller) break;
        await look(hand);
        const angle = (await P(`value('${tiller}', 'a')`)).angle;
        if (phase === 0) { await helm.to(k); if (to > 0 ? angle >= to : angle <= to) phase = 1; }
        if (phase === 1) {
          await helm.to(null);
          at = { angle: n3(angle), across: await tillerAcross(), blade: await rudderAcross(), hint: (await P("me('a')")).hint?.match(/tiller \S+ \d+%/)?.[0] ?? null };
          if (name) await shot(name);
          phase = 2;
        }
        if (phase === 2) { await helm.to(back); if (to > 0 ? angle <= 0.02 : angle >= -0.02) { await helm.to(null); phase = 3; settled = await P("clock('a')"); } }
        if (phase === 3 && (await P("clock('a')")) - settled > 1) break;
        await b.rest(100);
      }
    } finally {
      await helm.to(null);
      await hand.to(null);
    }
    const h1 = compassOf(await P(`worldOf('${hull}', 'a')`));
    return { key: k, angle: at?.angle ?? null, hint: at?.hint ?? null, tillerArmAcross0: across0, tillerArmAcross: at?.across ?? null, bladeAcross: at?.blade ?? null, turnedDeg: deg(wrap(h1 - h0)), overSeconds: n2((await P("clock('a')")) - t0), angleAfter: n3((await P(`value('${tiller}', 'a')`))?.angle), station: (await P("me('a')")).station === tiller };
  };
  /** The blade, aft of the stock: the tiller piece's +Z, across her (+ starboard). */
  const rudderAcross = async () => {
    const mT = await P(`worldOf('${tiller}', 'a')`), mH = await P(`worldOf('${hull}', 'a')`);
    return n3(dot(unit([mT[8], mT[9], mT[10]]), unit([mH[0], mH[1], mH[2]])));
  };
  // (a dinghy answers fast: 1.5 s at full helm tacks her, so a small push each way)
  const steerD = await steerTo("d", 0.4, "3-tiller-to-port");
  await balance(ids, 2000);
  const steerA = await steerTo("a", -0.4, null);
  report.measured.steer = { d: steerD, a: steerA };
  check("D: the tiller goes to port (its arm to port, the blade to starboard, the hint ◀) and she turns to starboard", steerD.angle >= 0.4 && steerD.tillerArmAcross < -0.1 && steerD.bladeAcross > 0.1 && /◀/.test(steerD.hint ?? "") && steerD.turnedDeg > 2 && steerD.station, steerD);
  check("A: the tiller goes to starboard (the hint ▶) and she turns to port", steerA.angle <= -0.4 && steerA.tillerArmAcross > 0.1 && steerA.bladeAcross < -0.1 && /▶/.test(steerA.hint ?? "") && steerA.turnedDeg < -2 && steerA.station, steerA);

  // ─── 4. hiking ────────────────────────────────────────────────────────────
  section("hike");
  // her heel every 0.2 s for `ms`, or until it passes `stop` (rad, + toward `side`): hiked right out on a slow Laser,
  // a sailor comes in before she's over to windward
  const heelOver = async (ms, side = 0, stop = Infinity) => { const hs = []; for (let t = 0; t < ms; t += 200) { const h = (await P(`read('${hull}', 'a')`)).heel; hs.push(h); if (side * h > stop) break; await b.rest(200); } return hs; };
  // sitting on the side deck (S down to it from wherever: S sits in toward the centreline, so stop at the seat)
  const crewNow = async () => (await P(`value('${tiller}', 'a')`)).crew;
  report.measured.beforeHike = await balance(ids, 3000);
  const sitting = await heelOver(1500);
  const crewSit = await crewNow();
  // hiked part way (to 0.85 of the arm, from the side deck's 0.56): in this breeze she's over to windward in a few
  // seconds hiked right out with the main barely drawing (README, "Sailing a dinghy": hiked out with no wind to hold you)
  await keyDown("w");
  // (out past her side deck, 0.63 of the arm on a Laser, wherever A was sitting: in the middle, since A took her empty)
  await until(`Math.abs(window.__p.value('${tiller}', 'a').crew) >= Math.min(1, Math.max(${Math.abs(crewSit)} + 0.35, 0.85))`, 2500);
  await keyUp("w");
  const hintHiking = (await P("text('[data-k=\"hint\"]', 'a')"))[0] ?? "";
  const crewHiked = await crewNow();
  const side = Math.sign(crewSit) || windSide;
  const hiked = await heelOver(1500, side, (15 * Math.PI) / 180);
  await shot("4-hiked");
  const eyeHiked = await P("me('a')");
  await keyDown("s");
  await until(`Math.abs(window.__p.value('${tiller}', 'a').crew) <= ${Math.abs(crewHiked) - 0.45}`, 2000);
  await keyUp("s");
  const crewIn = await crewNow();
  const hintIn = (await P("text('[data-k=\"hint\"]', 'a')"))[0] ?? "";
  // heel + to starboard: toward the side A sits on is to windward
  const toWindward = { sitting: deg(side * mean(sitting)), hiked: deg(side * mean(hiked)) };
  report.measured.hike = { crewSit: n3(crewSit), crewHiked: n3(crewHiked), crewIn: n3(crewIn), hintHiking, hintIn, heelToWindwardDeg: toWindward, sittingRangeDeg: [deg(Math.min(...sitting)), deg(Math.max(...sitting))], hikedRangeDeg: [deg(Math.min(...hiked)), deg(Math.max(...hiked))], eyeLocal: r3(toLocal(await P(`worldOf('${hull}', 'a')`), eyeHiked.eye)) };
  check("W hikes out: the hint says hiked, and the live crew goes out toward ±1 on her windward side", /hiked \d+%/.test(hintHiking) && Math.sign(crewHiked) === side && Math.abs(crewHiked) > Math.abs(crewSit) + 0.3 && Math.abs(crewHiked) > 0.6, report.measured.hike);
  check("hiked, her heel goes to windward against where she was (mean over 1.5 s each)", toWindward.hiked > toWindward.sitting + 0.5, report.measured.hike);
  check("S sits in: the crew comes in", Math.abs(crewIn) < Math.abs(crewHiked) - 0.3, report.measured.hike);

  // ─── 5. crossing ──────────────────────────────────────────────────────────
  section("cross");
  // kept up a while first; then to leeward, with the main drawing: this is how she goes over (step 6 carries on from it)
  report.measured.beforeCross = await balance(ids, 4000);
  const before = await crewNow();
  const eyeTrace = [];
  const tc0 = await P("clock('a')");
  await press(" ", 30);
  const crossed = await crewNow();
  for (let i = 0; i < 30; i++) {
    const me = await P("me('a')");
    if (me.station !== tiller) break;
    const m = await P(`worldOf('${hull}', 'a')`);
    eyeTrace.push([n2((await P("clock('a')")) - tc0), n3(toLocal(m, me.eye)[0]), deg((await P(`read('${hull}', 'a')`)).heel)]);
    if (i === 5) await shot("5-crossing");
    await b.rest(100);
  }
  const x0 = eyeTrace[0]?.[1], x1 = eyeTrace.at(-1)?.[1];
  // where the eye comes to rest on the other side (dinghy.js seatedEye: over the weight, crossed to the seat)
  const goal = x1;
  const at90 = eyeTrace.find(([, x]) => Math.abs(x - goal) <= 0.1 * Math.abs(goal - x0));
  report.measured.cross = { before: n3(before), crossed: n3(crossed), eyeX: { from: x0, last: x1, goal: n3(goal) }, seconds90: at90?.[0] ?? null, trace: eyeTrace, rows: "[t, eye x in her frame (+ starboard), heel°]" };
  check("Space crosses: the live crew changes sign", Math.sign(crossed) === -Math.sign(before) && Math.abs(crossed) > 0.4, report.measured.cross);
  const rested = eyeTrace.length > 3 && Math.abs(eyeTrace.at(-1)[1] - eyeTrace.at(-2)[1]) < 0.01;
  check("and the eye goes across her (from where A sat to the other side deck, over 0.6 m: A starts where her crew were, maybe sitting in), 90% of the way in 0.6–2 s of world time", rested && Math.sign(x1) === Math.sign(crossed) && Math.abs(x1 - x0) > 0.6 && at90 && at90[0] >= 0.6 && at90[0] <= 2, report.measured.cross);

  // ─── 6. capsize ───────────────────────────────────────────────────────────
  section("capsize");
  // A is to leeward now: hike out there (W), haul the sheet in (Q) and head up (her bow toward the wind)
  const headUp = windSide > 0 ? "d" : "a";
  const cap = { how: `crossed to leeward with the main drawing, then W (hike out to leeward) and Q (sheet in) held; after 8 s also ${headUp} (head up)`, trace: [], fromCross: null };
  const tcap = await P("clock('a')");
  cap.fromCross = n2(tcap - tc0);
  const stillAt = (await P("me('a')")).station === tiller;
  if (stillAt) { await keyDown("w"); await keyDown("q"); }
  let headingUp = !stillAt, over = null;
  for (let i = 0; i < 400; i++) {
    const t = (await P("clock('a')")) - tcap;
    if (!headingUp && t > 8) { await keyDown(headUp); headingUp = true; }
    if (headingUp === true && Math.abs((await P(`value('${tiller}', 'a')`))?.angle ?? 0) > 0.5) { await keyUp(headUp); headingUp = "held"; }
    const rd = await P(`read('${hull}', 'a')`);
    const m = await P("me('a')");
    if (i % 4 === 0) cap.trace.push([n2(t), deg(rd.heel), n2(rd.speed), m.station === tiller ? "tiller" : m.swimming ? "swim" : m.station ?? "walk"]);
    // her and her board read in the same tick as A's eye: she keeps moving after she goes over
    if (m.swimming || m.station !== tiller) { over = { t: n2(t), clock: await P("clock('a')"), sinceCross: n2(t + cap.fromCross), heelDeg: deg(rd.heel), me: m, mH: await P(`worldOf('${hull}', 'a')`), mB: await P(`worldOf('${board}', 'a')`) }; break; }
    if (t > 45) break;
    await b.rest(100);
  }
  for (const k of ["w", "q", headUp]) await keyUp(k).catch(() => {});
  report.measured.capsize = cap;
  cap.over = over;
  const claimGone = !(await P("doc()")).objects[tiller].claims?.station;
  check(`she goes over (${cap.how}): past 65° A is in the water, swimming, off the tiller`, !!over && over.me.swimming === true && over.me.station == null && Math.abs(over.heelDeg) > 60, { over, trace: cap.trace.slice(-12) });
  check("and the tiller's station claim is gone", claimGone, (await P("doc()")).objects[tiller].claims);
  if (over) {
    const { mH } = over;
    const e = over.me.eye;
    const water = await js(`window.__p.ctx('a').sea.oceanAt([${e[0]}, null, ${e[2]}], '${hull}')?.heightAt(${e[0]}, ${e[2]}, window.__p.clock('a'))`);
    const { mB } = over;
    cap.inWater = { eyeOverWater: n3(e[1] - (water ?? 0)), toBoardRoot: n2(Math.hypot(e[0] - mB[12], e[2] - mB[14])), eyeLocal: r3(toLocal(mH, e)), boardRootLocal: r3(toLocal(mH, [mB[12], mB[13], mB[14]])) };
    check("over the side, A's eye is at the water (within 0.5 m over it) by her board (within 2.5 m of its root)", Math.abs(cap.inWater.eyeOverWater) < 0.5 && cap.inWater.toBoardRoot < 2.5, cap.inWater);
  }
  // from where A came up, without swimming: looking at the board, is it in reach (the prompt's Climb)?
  if (over) {
    const aimLand = await pointVisible(board);
    const hov = await P("hovered('a')");
    cap.fromLanding = { aim: aimLand, verbs: await P("verbs('a')"), hovered: hov, hoveredIs: hov === tiller ? "tiller" : hov === board ? "board" : hov === hull ? "hull" : hov === rig ? "rig" : hov, pointer: aimLand ? "on the board" : "where it was left (looking at the tiller from her cockpit)", look: await camLook(), up: n3(upOf(await P(`worldOf('${hull}', 'a')`))) };
    check("where A comes up, the board is in reach: looking at it, the prompt offers to climb onto it", cap.fromLanding.verbs.some((v) => v.command === "board"), cap.fromLanding);
  }
  await shot("6-capsized");
  // how she lies, empty, A in the water: from going over, when she's down to 80° (flat: her mast within 10° of the
  // water) and whether she goes past 135° (turtle), each in world time since A went over
  const tOver = over?.clock ?? (await P("clock('a')"));
  const lying = [];
  let flat = null, turtle = null, nearFlat = 0, last = null;
  for (let i = 0; i < 400; i++) {
    const m = await P(`worldOf('${hull}', 'a')`);
    const t = (await P("clock('a')")) - tOver;
    const up = upOf(m);
    if (last && Math.abs(up) < Math.sin((15 * Math.PI) / 180)) nearFlat += t - last;
    last = t;
    if (i % 3 === 0) lying.push([n2(t), n3(up), n2((await P(`read('${hull}', 'a')`)).speed)]);
    if (flat == null && up <= Math.cos((80 * Math.PI) / 180)) flat = n2(t);
    if (up < -Math.SQRT1_2) { turtle = n2(t); break; }
    if (t > 15) break;
    await b.rest(100);
  }
  cap.lying = { rows: "[t since overboard, mast up (1 upright, 0 flat, −1 turtle), speed m/s]", trace: lying, flatAt: flat, turtleAt: turtle, onSide: flat != null && turtle != null ? n2(turtle - flat) : null, within15degOfFlat: n2(nearFlat) };
  report.measured.capsize = cap;
  check("left alone, empty (A in the water), she lies on her side: past 80° of heel within 5 s, and not turtle (past 135°) 10 s after", cap.lying.flatAt != null && cap.lying.flatAt < 5 && cap.lying.turtleAt == null, cap.lying);
  await shot("6-turtle");

  // ─── 7. righting ──────────────────────────────────────────────────────────
  section("right");
  // to her board: in the water beside her, at the board's root, on the side A went over (her bottom's side)
  const goToBoard = async () => {
    const mH = await P(`worldOf('${hull}', 'a')`);
    const mB = await P(`worldOf('${board}', 'a')`);
    const e = (await P("me('a')")).eye;
    // across her (her X), on the side A's in, 1.2 m out from her centreline, level with the board
    const s = Math.sign(toLocal(mH, e)[0]) || 1;
    const X = unit([mH[0], 0, mH[2]]);
    let p = [mB[12] + s * 1.2 * X[0], 0, mB[14] + s * 1.2 * X[2]];
    // turned turtle or on her side, her X lies along the water: beside her bottom is along her down (−Y) flattened
    const down = [-mH[4], 0, -mH[6]];
    // (and on her side, 0.6 m aft of the board along her, clear of it: it lies along the water there)
    if (Math.hypot(down[0], down[2]) > 0.5) { const u = unit(down); const Z = unit([mH[8], 0, mH[10]]); p = [mB[12] + 1.2 * u[0] + 0.6 * Z[0], 0, mB[14] + 1.2 * u[2] + 0.6 * Z[2]]; }
    const look = Math.atan2(-(mB[12] - p[0]), -(mB[14] - p[2]));
    const placed = await P(`place('a', null, ${JSON.stringify(p)}, ${look}, 0.2)`);
    await b.rest(100);
    const mB2 = await P(`worldOf('${board}', 'a')`);
    const me = await P("me('a')");
    return { placed, at: r3(p), root: r3([mB[12], mB[13], mB[14]]), down: r3(down), rootNow: r3([mB2[12], mB2[13], mB2[14]]), eyeNow: r3(me.eye), swimming: me.swimming };
  };
  /** Swim to her board (goToBoard) and look at it, again until the prompt offers the board's verb (she drifts and rolls meanwhile). */
  const reachBoard = async () => {
    const tries = [];
    // (she carries her way on her side, a couple of m/s: placed beside her board, she may be past it by the look)
    for (let i = 0; i < 16; i++) {
      const went = await goToBoard();
      const aim = await pointVisible(board);
      const verbs = await P("verbs('a')");
      const up = upOf(await P(`worldOf('${hull}', 'a')`));
      const hov = await P("hovered('a')");
      tries.push({ went, aim, up: n3(up), verbs, hovered: hov === board ? "board" : hov === hull ? "hull" : hov === rig ? "rig" : hov === tiller ? "tiller" : hov, swimming: (await P("me('a')")).swimming });
      if (verbs.some((v) => v.command === "board" && !v.disabled)) return { aim, verbs, up, tries: tries.length, last: tries.at(-1) };
    }
    return { aim: null, verbs: tries.at(-1)?.verbs ?? [], up: tries.at(-1)?.up ?? null, tries: tries.length, all: tries };
  };
  const reached = await reachBoard();
  const upAtBoard = reached.up, verbsB = reached.verbs, aimB = reached.aim;
  const boardVerb = verbsB.find((v) => v.command === "board");
  const want = upAtBoard < -Math.SQRT1_2 ? "Climb onto her and right her" : "Climb onto the board";
  report.measured.right = { upAtBoard: n3(upAtBoard), verbs: verbsB, aim: aimB, tries: reached.tries, me: await P("me('a')") };
  check(`swimming by her board, the prompt offers "${want}" (F)`, !!boardVerb && !boardVerb.disabled && boardVerb.name === want, report.measured.right);
  await shot("7-at-board");
  await press("f");
  await b.rest(300);
  const onBoard = await P("me('a')");
  const claimB = (await P("doc()")).objects[board].claims?.station ?? null;
  report.measured.right.onBoard = { me: onBoard, claim: claimB, value: await P(`value('${board}', 'a')`) };
  check("F climbs on: A's station is the board, its claim A's, the hint says lean back", onBoard.station === board && claimB?.session === sessA && /lean back/.test(onBoard.hint ?? ""), report.measured.right.onBoard);
  const tr0 = await P("clock('a')");
  const righting = [];
  let leanShot = false, up25 = null, back = null;
  await keyDown("w");
  for (let i = 0; i < 300; i++) {
    const t = (await P("clock('a')")) - tr0;
    const m = await P(`worldOf('${hull}', 'a')`);
    const me = await P("me('a')");
    const v = me.station === board ? await P(`value('${board}', 'a')`) : null;
    {
      const c = (await P("cam('a')")).position;
      const wh = await js(`window.__p.ctx('a').sea.oceanAt([${c[0]}, null, ${c[2]}], '${hull}')?.heightAt(${c[0]}, ${c[2]}, window.__p.clock('a'))`);
      righting.push([n2(t), n3(upOf(m)), v ? n2(v.lean) : null, me.station === board ? "board" : me.station === tiller ? "tiller" : me.swimming ? "swim" : me.station, n2(c[1] - (wh ?? 0))]);
    }
    if (!leanShot && t > 1.5) { leanShot = true; await shot("7-leaning"); }
    if (up25 == null && upOf(m) >= Math.cos((25 * Math.PI) / 180)) up25 = n2(t);
    if (me.station !== board) {
      // the moment A climbs in: where they sit (the tiller's live crew), and how fast she was rolling (her published read)
      const rd = await P(`read('${hull}', 'a')`);
      back = { t: n2(t), me, crew: me.station === tiller ? n3((await P(`value('${tiller}', 'a')`)).crew) : null, rollDegS: deg(rd?.roll), heelDeg: deg(rd?.heel) };
      break;
    }
    if (t > 25) break;
    await b.rest(100);
  }
  await keyUp("w");
  await b.rest(300);
  const after = await P("me('a')");
  const claimT2 = (await P("doc()")).objects[tiller].claims?.station ?? null;
  report.measured.right.trace = righting;
  report.measured.right.upIn = up25;
  report.measured.right.back = back;
  report.measured.right.after = { station: after.station, swimming: after.swimming, hint: after.hint, claimT2, heelDeg: deg((await P(`read('${hull}', 'a')`)).heel), crew: (await P(`value('${tiller}', 'a')`)).crew };
  check("leaning back (W held), she comes up within 10 s of world time", up25 != null && up25 <= 10, { up25, righting: righting.slice(-10) });
  check("righted, A is back at the tiller (station and claim)", after.station === tiller && claimT2?.session === sessA, report.measured.right.after);
  // (the rule climbs in under SETTLED_ROLL, 15°/s; the probe reads her a poll later, as A's weight comes into her: 20°/s)
  check("A climbed in once she'd settled (rolling under 20°/s by the probe's next look), and came in to the middle of her cockpit (crew within 0.15 of 0)", back?.rollDegS != null && Math.abs(back.rollDegS) < 20 && back?.crew != null && Math.abs(back.crew) < 0.15, back);
  report.measured.right.lookOnBoard = righting.length ? "rows: [t, up, lean, station, camera over water m]" : null;
  await shot("7-righted");
  // and then: A sails her as at the start (sits in or hikes to keep her up: balance()), 8 s of world time: does she stay up?
  const afterRight = await balance(ids, 8000);
  report.measured.right.afterwards = { aboard: afterRight.aboard, rows: "[t, heel°, crew]", trace: afterRight.rows, me: await P("me('a')") };
  await shot("7-after-righting");
  check("righted, A sitting in / hiking to keep her up, she stays up 8 s with A at the tiller", afterRight.aboard, report.measured.right.afterwards);

  // ─── 7b. over again, and righted from her side before she turns turtle ──
  section("again");
  {
    const again = { how: "Space (to leeward, the main drawing), then W and Q held if she's still up after 1 s" };
    await press(" ", 30);
    const t0 = await P("clock('a')");
    let pressed = false;
    for (let i = 0; i < 80; i++) {
      if ((await P("me('a')")).swimming) break;
      if (!pressed && (await P("clock('a')")) - t0 > 1) { await keyDown("w"); await keyDown("q"); pressed = true; }
      await b.rest(100);
    }
    if (pressed) { await keyUp("w"); await keyUp("q"); }
    again.overAfter = n2((await P("clock('a')")) - t0);
    again.swimming = (await P("me('a')")).swimming;
    again.upAtOverboard = n3(upOf(await P(`worldOf('${hull}', 'a')`)));
    const r = await reachBoard();
    again.up = n3(r.up);
    again.sinceOverboard = n2((await P("clock('a')")) - t0 - again.overAfter);
    again.aim = r.aim;
    again.tries = r.tries;
    if (r.all) again.all = r.all.map((x) => ({ ...x, verbs: x.verbs.map((v) => `${v.command}${v.disabled ? " (greyed)" : ""}`) }));
    again.verbs = r.verbs;
    const verb = again.verbs.find((v) => v.command === "board");
    check("over again (Space to leeward): swimming by her board, the prompt offers \"Climb onto the board\" if she's still on her side (else turned turtle, \"Climb onto her and right her\")", again.swimming && verb?.name === (again.up > -Math.SQRT1_2 ? "Climb onto the board" : "Climb onto her and right her") && !verb.disabled, again);
    again.label = verb?.name ?? null;
    await shot("8-board-on-her-side");
    await press("f");
    await b.rest(200);
    again.onBoard = { station: (await P("me('a')")).station === board, hint: (await P("me('a')")).hint };
    const tr = await P("clock('a')");
    const rows = [];
    await keyDown("w");
    let up25 = null;
    for (let i = 0; i < 200; i++) {
      const t = (await P("clock('a')")) - tr;
      const m = await P(`worldOf('${hull}', 'a')`);
      const me = await P("me('a')");
      if (i % 2 === 0) rows.push([n2(t), n3(upOf(m)), me.station === board ? "board" : me.station === tiller ? "tiller" : me.swimming ? "swim" : me.station]);
      if (i === 10) await shot("8-leaning-on-board");
      if (up25 == null && upOf(m) >= Math.cos((25 * Math.PI) / 180)) up25 = n2(t);
      if (me.station !== board) break;
      if (t > 20) break;
      await b.rest(100);
    }
    await keyUp("w");
    again.trace = rows;
    again.upIn = up25;
    again.after = (await P("me('a')")).station === tiller ? "tiller" : (await P("me('a')")).swimming ? "swimming" : (await P("me('a')")).station;
    again.kept = await balance(ids, 6000);
    report.measured.again = again;
    check("on the board (F), W held: she comes up within 10 s, A back at the tiller, and kept up 6 s more", again.onBoard.station && up25 != null && up25 <= 10 && again.after === "tiller" && again.kept.aboard, again);
  }

  // ─── 8. errors ────────────────────────────────────────────────────────────
  check("nothing threw or warned (walk's invariant asserted on every step)", (await errorsNow()).length === 0, (await errorsNow()).slice(0, 10));
} catch (err) {
  check("ran", false, String(err?.stack || err));
  try { report.measured.errorsAtFailure = (await errorsNow()).slice(0, 10); } catch {}
  try { await shot("failure"); } catch {}
}
report.logs = b.logs.filter((l) => !/^(debug|log)/.test(l) && !EXPECTED.test(l)).slice(0, 40);
console.log(JSON.stringify(report, null, 2));
b.stop(list.failed ? 1 : 0);
