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
//     aboard she sails (over 1 m/s) and steadily (her heel's range over 10 s
//     of world time small);
//  2. A comes aboard (a click on her) at her helmsman's spot, looks at her
//     tiller and F takes it: A's station is the tiller, the doc's station
//     claim names A, the hint names steering, hiking and Space cross;
//  3. D turns the tiller to port (her bow to starboard) as drawn, and she
//     turns to starboard; A the other way;
//  4. W hikes: the hint says hiked, the tiller's live `crew` goes toward ±1
//     and her heel goes to windward against sitting on the side deck; S sits
//     in;
//  5. Space crosses: `crew` changes sign, and the eye goes across her in
//     about a second;
//  6. she's capsized (crossed to leeward and hiked out there, the sheet
//     hauled in, heading up): past 65° A is in the water, the tiller's claim
//     gone; how long she lies on her side before she turns turtle;
//  7. from the water by her board, the prompt offers to climb onto it (or
//     onto her, turned turtle); F takes it, W leans back, she comes up within
//     about 10 s of world time and A is back at the tiller;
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
  // with nobody aboard: sailing, and steady (her automatic crew sits out)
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
  check("with nobody aboard she sails: over 1 m/s throughout", alone.length > 20 && Math.min(...speeds) > 1, report.measured.alone);
  check("and steadily: her heel's range over 10 s of world time under 10°, never past 25°", span > 9 && Math.max(...heels) - Math.min(...heels) < 10 && Math.max(...heels.map(Math.abs)) < 25, report.measured.alone);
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
  const feetL = meAboard.position ? toLocal(mH0, meAboard.position) : null;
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
  check("taking it, A sits on her windward side deck: the live crew on the windward side, at the seat", Number.isFinite(cv0) && Math.sign(cv0) === windSide && Math.abs(cv0) > 0.4, { crew: cv0, apparentWind: rd0?.apparentWind });
  // look forward from the seat for the picture
  await shot("2-seat");

  // ─── 3. steering ──────────────────────────────────────────────────────────
  section("steer");
  /** the tiller as drawn: where its forward arm points, across her (+ starboard), and the tiller's angle */
  const tillerAcross = async () => {
    const mT = await P(`worldOf('${tiller}', 'a')`), mH = await P(`worldOf('${hull}', 'a')`);
    const fwd = [-mT[8], -mT[9], -mT[10]]; // the tiller reaches along its −Z
    return n3(dot(unit(fwd), unit([mH[0], mH[1], mH[2]])));
  };
  const steerWay = async (k) => {
    const h0 = compassOf(await P(`worldOf('${hull}', 'a')`));
    const across0 = await tillerAcross();
    await keyDown(k);
    await b.rest(1200);
    const live = await P(`value('${tiller}', 'a')`);
    const across = await tillerAcross();
    await shotMaybe(k);
    await b.rest(1300);
    await keyUp(k);
    const h1 = compassOf(await P(`worldOf('${hull}', 'a')`));
    return { angle: n3(live.angle), across0, across, turned: deg(wrap(h1 - h0)) };
  };
  let shotTaken = false;
  const shotMaybe = async (k) => { if (!shotTaken && k === "d") { shotTaken = true; await shot("3-tiller-to-port"); } };
  // look down aft at the tiller for that picture
  await b.rest(100);
  const steerD = await steerWay("d");
  // back amidships and the other way
  const backA = await steerWay("a");
  report.measured.steer = { d: steerD, a: backA };
  check("D: the tiller goes to port (its arm points to port, as drawn) for her bow to starboard, and she turns to starboard", steerD.angle > 0.3 && steerD.across < -0.1 && steerD.turned > 3, steerD);
  check("A: the tiller back over to starboard, and she turns to port", backA.angle < steerD.angle - 0.3 && backA.turned < -3, backA);
  // tiller amidships again (A was held as long as D)
  {
    const a = (await P(`value('${tiller}', 'a')`)).angle;
    if (Math.abs(a) > 0.05) { await keyDown(a > 0 ? "a" : "d"); await until(`Math.abs(window.__p.value('${tiller}', 'a').angle) < 0.05`, 3000); await keyUp(a > 0 ? "a" : "d"); }
    report.measured.steer.after = n3((await P(`value('${tiller}', 'a')`)).angle);
  }

  // ─── 4. hiking ────────────────────────────────────────────────────────────
  section("hike");
  const heelOver = async (ms) => { const hs = []; for (let t = 0; t < ms; t += 200) { hs.push((await P(`read('${hull}', 'a')`)).heel); await b.rest(200); } return hs; };
  // sitting on the side deck (S down to it from wherever: S sits in toward the centreline, so stop at the seat)
  const crewNow = async () => (await P(`value('${tiller}', 'a')`)).crew;
  await b.rest(2000);
  const sitting = await heelOver(3000);
  const crewSit = await crewNow();
  await keyDown("w");
  await b.rest(1200);
  const hintHiking = (await P("text('[data-k=\"hint\"]', 'a')"))[0] ?? "";
  await b.rest(800);
  const crewHiked = await crewNow();
  const hiked = await heelOver(3000);
  await keyUp("w");
  await shot("4-hiked");
  const eyeHiked = await P("me('a')");
  await keyDown("s");
  await b.rest(1000);
  await keyUp("s");
  const crewIn = await crewNow();
  const hintIn = (await P("text('[data-k=\"hint\"]', 'a')"))[0] ?? "";
  const side = Math.sign(crewSit) || windSide;
  // heel + to starboard: toward the side A sits on is to windward
  const toWindward = { sitting: deg(side * mean(sitting)), hiked: deg(side * mean(hiked)) };
  report.measured.hike = { crewSit: n3(crewSit), crewHiked: n3(crewHiked), crewIn: n3(crewIn), hintHiking, hintIn, heelToWindwardDeg: toWindward, sittingRangeDeg: [deg(Math.min(...sitting)), deg(Math.max(...sitting))], hikedRangeDeg: [deg(Math.min(...hiked)), deg(Math.max(...hiked))], eyeLocal: r3(toLocal(await P(`worldOf('${hull}', 'a')`), eyeHiked.eye)) };
  check("W hikes out: the hint says hiked, and the live crew goes out toward ±1 on her windward side", /hiked \d+%/.test(hintHiking) && Math.sign(crewHiked) === side && Math.abs(crewHiked) > Math.abs(crewSit) + 0.3, report.measured.hike);
  check("hiked, her heel goes to windward against sitting on the side deck (mean over 3 s)", toWindward.hiked > toWindward.sitting + 0.5, report.measured.hike);
  check("S sits in: the crew comes in", Math.abs(crewIn) < Math.abs(crewHiked) - 0.3, report.measured.hike);

  // ─── 5. crossing ──────────────────────────────────────────────────────────
  section("cross");
  // the sheet eased right out first, so the cross to leeward doesn't put her over before it's measured
  await keyDown("e");
  await b.rest(2500);
  await keyUp("e");
  const sheetOut = (await P(`value('${rig}', 'a')`)).sheet;
  // back to the side deck (W, a little)
  await keyDown("w");
  await until(`Math.abs(window.__p.value('${tiller}', 'a').crew) >= 0.55`, 2000);
  await keyUp("w");
  const before = await crewNow();
  const eyeTrace = [];
  const tc0 = await P("clock('a')");
  await press(" ", 30);
  const crossed = await crewNow();
  for (let i = 0; i < 30; i++) {
    const m = await P(`worldOf('${hull}', 'a')`);
    const e = (await P("me('a')")).eye;
    eyeTrace.push([n2((await P("clock('a')")) - tc0), n3(toLocal(m, e)[0])]);
    await b.rest(100);
  }
  const x0 = eyeTrace[0][1], x1 = eyeTrace.at(-1)[1];
  const at90 = eyeTrace.find(([, x]) => Math.abs(x - x1) <= 0.1 * Math.abs(x1 - x0));
  report.measured.cross = { sheetOut: n3(sheetOut), before: n3(before), crossed: n3(crossed), eyeX: { from: x0, to: x1 }, seconds90: at90?.[0] ?? null, trace: eyeTrace.filter((_, i) => i % 3 === 0), heelDeg: deg((await P(`read('${hull}', 'a')`)).heel) };
  check("Space crosses: the live crew changes sign", Math.sign(crossed) === -Math.sign(before) && Math.abs(crossed) > 0.4, report.measured.cross);
  check("and the eye goes across her (over a metre), 90% of the way in 0.6–2 s of world time", Math.sign(x1) === Math.sign(crossed) && Math.abs(x1 - x0) > 1 && at90 && at90[0] >= 0.6 && at90[0] <= 2, report.measured.cross);
  await shot("5-crossed");

  // ─── 6. capsize ───────────────────────────────────────────────────────────
  section("capsize");
  // A is to leeward now: hike out there (W), haul the sheet in (Q) and head up (her bow toward the wind)
  const headUp = windSide > 0 ? "d" : "a";
  const cap = { how: `crossed to leeward, W (hike out to leeward), Q (sheet in) held; after 8 s also ${headUp} (head up)`, trace: [] };
  const tcap = await P("clock('a')");
  await keyDown("w");
  await keyDown("q");
  let headingUp = false, over = null;
  for (let i = 0; i < 400; i++) {
    const t = (await P("clock('a')")) - tcap;
    if (!headingUp && t > 8) { await keyDown(headUp); headingUp = true; }
    if (headingUp === true && Math.abs((await P(`value('${tiller}', 'a')`))?.angle ?? 0) > 0.5) { await keyUp(headUp); headingUp = "held"; }
    const rd = await P(`read('${hull}', 'a')`);
    const m = await P("me('a')");
    if (i % 4 === 0) cap.trace.push([n2(t), deg(rd.heel), n2(rd.speed), m.station === tiller ? "tiller" : m.swimming ? "swim" : m.station ?? "walk"]);
    if (m.swimming || m.station !== tiller) { over = { t: n2(t), heelDeg: deg(rd.heel), me: m }; break; }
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
    const mH = await P(`worldOf('${hull}', 'a')`);
    const e = over.me.eye;
    const water = await js(`window.__p.ctx('a').sea.oceanAt([${e[0]}, null, ${e[2]}], '${hull}')?.heightAt(${e[0]}, ${e[2]}, window.__p.clock('a'))`);
    const mB = await P(`worldOf('${board}', 'a')`);
    cap.inWater = { eyeOverWater: n3(e[1] - (water ?? 0)), toBoardRoot: n2(Math.hypot(e[0] - mB[12], e[2] - mB[14])), eyeLocal: r3(toLocal(mH, e)) };
    check("over the side, A's eye is at the water (within 0.5 m over it) by her board (within 2.5 m of its root)", Math.abs(cap.inWater.eyeOverWater) < 0.5 && cap.inWater.toBoardRoot < 2.5, cap.inWater);
  }
  await b.rest(200);
  await shot("6-capsized");
  // how long she lies on her side before she turns turtle
  const side0 = await P("clock('a')");
  const lying = [];
  let turtle = null;
  for (let i = 0; i < 300; i++) {
    const m = await P(`worldOf('${hull}', 'a')`);
    const t = (await P("clock('a')")) - side0;
    const up = upOf(m);
    if (i % 5 === 0) lying.push([n2(t), n3(up)]);
    if (up < -Math.SQRT1_2) { turtle = n2(t); break; }
    if (t > 40) break;
    await b.rest(100);
  }
  cap.lying = lying;
  cap.turtleAfter = turtle;
  report.measured.capsize = cap;
  check("left alone she lies on her side a few seconds (2–30 s of world time) and then turns turtle", turtle != null && turtle >= 2 && turtle <= 30, { turtleAfter: turtle, lying });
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
    if (Math.hypot(down[0], down[2]) > 0.5) { const u = unit(down); p = [mB[12] + 1.2 * u[0], 0, mB[14] + 1.2 * u[2]]; }
    const look = Math.atan2(-(mB[12] - p[0]), -(mB[14] - p[2]));
    await P(`place('a', null, ${JSON.stringify(p)}, ${look}, 0.2)`);
    await b.rest(300);
  };
  await goToBoard();
  const upAtBoard = upOf(await P(`worldOf('${hull}', 'a')`));
  let aimB = await pointNearest(board);
  let verbsB = await P("verbs('a')");
  if (!verbsB.some((v) => v.command === "board")) { await goToBoard(); aimB = (await pointNearest(board)) ?? (await pointAt(board)); verbsB = await P("verbs('a')"); }
  const boardVerb = verbsB.find((v) => v.command === "board");
  const want = upAtBoard < -Math.SQRT1_2 ? "Climb onto her and right her" : "Climb onto the board";
  report.measured.right = { upAtBoard: n3(upAtBoard), verbs: verbsB, aim: aimB, me: await P("me('a')") };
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
    if (i % 3 === 0) righting.push([n2(t), n3(upOf(m)), v ? n2(v.lean) : null, me.station === board ? "board" : me.station === tiller ? "tiller" : me.swimming ? "swim" : me.station]);
    if (!leanShot && t > 1.5) { leanShot = true; await shot("7-leaning"); }
    if (up25 == null && upOf(m) >= Math.cos((25 * Math.PI) / 180)) up25 = n2(t);
    if (me.station !== board) { back = { t: n2(t), me }; break; }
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
  await b.rest(1500);
  await shot("7-righted");
  report.measured.right.settled = { heelDeg: deg((await P(`read('${hull}', 'a')`)).heel), speed: n2((await P(`read('${hull}', 'a')`)).speed), up: n3(upOf(await P(`worldOf('${hull}', 'a')`))) };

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
