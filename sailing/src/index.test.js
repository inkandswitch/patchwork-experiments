// The plugin metadata: plain data that survives the worker's structuredClone,
// every trait described for "Add behaviour…", and modules that load.
import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi } from "vitest";
import { plugins } from "./index.js";
import { emptyScene, fakeWorld } from "./test/fakes.js";

const byId = (id) => plugins.find((p) => p.id === id);
const TRAITS = ["sailing.ship", "sailing.helm", "sailing.tiller", "sailing.sail", "sailing.jib", "sailing.winch", "sailing.anchor", "sailing.mainsheet", "sailing.board", "sailing.hook", "sailing.ladder", "sailing.float"];

describe("sailing's plugins", () => {
  it("are two scene extensions (the sea, the ships), parts for the bin and three templates, and nothing else: the weather is the weather package's", () => {
    expect(plugins.map((p) => [p.type, p.id])).toEqual([
      ["scene:extension", "sailing.sea"],
      ["scene:extension", "sailing"],
      ...["sea", "sloop", "mast", "wheel", "windlass", "ladder", "mainsheet", "winches", "companionway", "laser", "tiller", "centreboard", "redBuoy", "greenBuoy", "islet"].map((id) => ["scene:part", `sailing.${id}`]),
      ["scene:template", "ship-at-sea"],
      ["scene:template", "ship-at-anchor"],
      ["scene:template", "laser-at-sea"],
    ]);
  });

  it("the ships' part holds no scene trait, so a click reaches her only through something of hers (her hull, a fitting, what's aboard), never the world's sea, sky or shore (WATER.md Decisions 24)", () => {
    const ships = byId("sailing");
    expect(ships.traits.length).toBeGreaterThan(0);
    for (const t of ships.traits) expect([t, ships.describes[t]?.on]).toEqual([t, "object"]);
    // the sea is a behaviour on a water object, its own part's alone
    expect(byId("sailing.sea").traits).toEqual(["sailing.sea"]);
    expect(byId("sailing.sea").describes["sailing.sea"].on).toBe("object");
  });

  it("offers its parts under Sailing, each saying what it does, the rig's pieces with their connector tags", () => {
    const parts = plugins.filter((p) => p.type === "scene:part");
    for (const p of parts) {
      expect(p.category).toBe("Sailing");
      expect(p.name).toBeTruthy();
      expect(p.description).toBeTruthy();
      // its own traits, the sea's, and the other packages' its parts carry (an exit, a slide, water under a sea, the weather over it)
      for (const t of p.traits ?? []) expect([...TRAITS, "sailing.sea", "traversal.exit", "joints.slide", "water", "weather"]).toContain(t);
    }
    expect(byId("sailing.mast").tags).toEqual(["sailing.mast"]);
    expect(byId("sailing.wheel").tags).toEqual(["sailing.helm"]);
    expect(byId("sailing.windlass").tags).toEqual(["sailing.windlass"]);
    expect(byId("sailing.ladder").tags).toEqual(["sailing.ladder"]);
    expect(byId("sailing.mainsheet").tags).toEqual(["sailing.mainsheet"]);
    expect(byId("sailing.winches").tags).toEqual(["sailing.winch"]);
    expect(byId("sailing.companionway").tags).toEqual(["sailing.companionway"]);
    expect(byId("sailing.companionway").traits).toEqual(["traversal.exit", "joints.slide"]);
    expect(byId("sailing.tiller").tags).toEqual(["sailing.tiller"]);
    expect(byId("sailing.centreboard").tags).toEqual(["sailing.board"]);
    expect(byId("sailing.laser").traits).toEqual(["sailing.ship", "water", "sailing.sea", "weather"]);
    // the Sea and the Sloop bring the weather package's trait, by its key: data, not an import
    expect(byId("sailing.sloop").traits).toEqual(["sailing.ship", "water", "sailing.sea", "weather"]);
    expect(plugins.find((p) => p.type === "scene:part" && p.id === "sailing.sea").traits).toEqual(["water", "sailing.sea", "weather"]);
  });

  it("are plain data apart from load()", () => {
    for (const p of plugins) {
      const { load, ...meta } = p;
      expect(typeof load).toBe("function");
      expect(structuredClone(meta)).toEqual(meta);
      const fns = [];
      JSON.stringify(meta, (k, v) => (typeof v === "function" ? fns.push(k) : v));
      expect(fns).toEqual([]);
    }
  });

  it("runs by its traits alone: nothing about who's looking (no activities, nothing required)", () => {
    expect(byId("sailing").traits).toEqual(TRAITS);
    // the sea is its own extension on its own trait alone: a harbour's sea runs no ships
    expect(byId("sailing.sea").traits).toEqual(["sailing.sea"]);
    for (const id of ["sailing", "sailing.sea"]) for (const k of ["activities", "requires", "always", "general"]) expect(k in byId(id)).toBe(false);
  });

  it("describes every trait each runs on, all on objects: no scene trait, the weather being the weather package's", () => {
    const d = byId("sailing").describes;
    expect(Object.keys(d).sort()).toEqual([...TRAITS].sort());
    for (const k of TRAITS) expect(d[k].on).toBe("object");
    const sea = byId("sailing.sea").describes;
    expect(Object.keys(sea)).toEqual(["sailing.sea"]);
    expect(sea["sailing.sea"].on).toBe("object");
    expect(sea["sailing.sea"].fields.map((f) => f.key)).toEqual(["seed", "scale"]);
    const all = plugins.flatMap((p) => Object.entries(p.describes ?? {}));
    expect(all.filter(([, d]) => d.on === "scene")).toEqual([]);
    expect(all.map(([k]) => k)).not.toContain("weather");
    const fields = (k) => Object.fromEntries(d[k].fields.map((f) => [f.key, f]));
    expect(fields("sailing.helm").angle).toMatchObject({ kind: "number", default: 0, min: -1, max: 1 });
    expect(fields("sailing.tiller").angle).toMatchObject({ kind: "number", default: 0, min: -1, max: 1 });
    // the centreboard is a station with nothing to set
    expect(d["sailing.board"]).toMatchObject({ name: "Centreboard", on: "object" });
    expect(d["sailing.board"].fields).toBeUndefined();
    expect(fields("sailing.sail").raised.default).toBe(1);
    expect(fields("sailing.sail").sheet.default).toBe(0.5);
    expect(fields("sailing.anchor").down).toMatchObject({ kind: "boolean", default: true });
    expect(fields("sailing.jib").sheet.default).toBe(0.5);
    expect(fields("sailing.jib").furl.default).toBe(0);
    expect(fields("sailing.jib").held.options.map((o) => o.value)).toEqual(["", "port", "starboard"]);
    // the ship's spec is optional: no default, so adding the trait writes nothing to override its box
    expect(fields("sailing.ship").spec.default).toBeUndefined();
    // her frame: one field, a transform (unset: as her model says)
    expect(fields("sailing.ship").frame.kind).toBe("json");
    expect(fields("sailing.ship").frame.default).toBeUndefined();
    expect(fields("sailing.ship").bow).toBeUndefined();
  });

  it("a ship's way as last saved is runtime (a copy starts at rest), and she needs nothing of the scene: she floats on whatever water she is in, or rests", () => {
    const ship = byId("sailing").describes["sailing.ship"];
    expect(ship.runtime).toEqual(["motion"]);
    expect(ship.needs).toBeUndefined();
    // the mainsheet's a station with nothing to set: who works it is a claim
    expect(byId("sailing").describes["sailing.mainsheet"]).toMatchObject({ name: "Mainsheet", on: "object" });
    expect(byId("sailing").describes["sailing.mainsheet"].fields).toBeUndefined();
  });

  it("offers no ambient: the sea's extension, created on a world with the weather in it, has no ambient() (the world's wind and sky are the weather package's; the ships' extension is checked the same way in aboard.slow.test.js, which builds the stage it needs), and no weather.js is left", async () => {
    const src = dirname(fileURLToPath(import.meta.url));
    expect(readdirSync(src)).not.toContain("weather.js");
    expect(plugins.filter((p) => p.type === "scene:extension").map((p) => p.id)).toEqual(["sailing.sea", "sailing"]);
    try {
      const doc = { ...emptyScene(), traits: { weather: { wind: 7, from: 45, seed: 3 } } };
      const x = (await byId("sailing.sea").load()).create(fakeWorld(doc).join("A"));
      expect([typeof x, "ambient" in x]).toEqual(["object", false]);
      x.dispose?.();
    } finally {
      vi.useRealTimers();
    }
  });
});
