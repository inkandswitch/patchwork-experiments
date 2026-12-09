// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
vi.mock("@inkandswitch/patchwork-plugins", () => import("../test/plugins-mock.js"));
import { Box3, Vector3 } from "three";
import { mountStage, object, posesBy, settle } from "../test/stage-harness.js";
import halo from "./halo.js";
import { FakeRepo } from "../test/fake-repo.js";
import { getRegistry } from "../test/plugins-mock.js";
import handles, { handleLine, handlePlacement, dragValue, GRAB_PX } from "./handles.js";
import { handleSpecs } from "./param-handles.js";
import { encodeGLB } from "../glb.js";

const SLICE = {
  type: "scene:source",
  id: "slice-test",
  content: "built",
  name: "Slice",
  supportedDatatypes: ["slicey"],
  params: [{ key: "height", label: "Height", kind: "number", default: 0.2, min: -1, max: 1, step: 0.1, cost: "cheap" }],
  handles: [{ param: "height", axis: [0, 1, 0] }],
  load: async () => ({ build: async () => null }),
};

// A selection stand-in: local.selected, and a click on nothing deselects.
const clicks = [];
const fakeSelect = {
  meta: { id: "t.select" },
  module: { create: (api) => ({ input: { click: (ev) => (clicks.push(ev.x), api.local.swap((l) => ({ ...l, selected: null })), true) } }) },
};
const fakeTool = { meta: { id: "t.tool" }, module: { create: () => ({}) } };

// No WebGL in happy-dom: give the viewport an object "a" with content (a 2 m
// cube at the origin, in a 10 px/m orthographic view centred on (100, 100),
// looking down -z).
function stubViewport(s, { loaded = true } = {}) {
  const vp = s.debug.viewport;
  vp.contentOf = (id) => (id === "a" ? { loaded, box: { min: [-1, -1, -1], max: [1, 1, 1] }, extras: null, stats: null, root: null } : null);
  vp.objectBox = (id) => (id === "a" ? new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)) : null);
  vp.project = (p) => ({ x: 100 + p[0] * 10, y: 100 - p[1] * 10, visible: true });
  vp.ray = (x, y) => ({ origin: [(x - 100) / 10, (100 - y) / 10, 10], dir: [0, 0, -1] });
}

/** The knobs are Move's (the halo's tool): the halo, to pick it up as V does. */
const MOVE_TOOL = [{ meta: { id: "scene.halo" }, module: halo }, posesBy({ hold: () => true, release: () => {}, heldBy: () => null })];
async function pickUpMove(s) {
  s.debug.view.plugins.record("scene.halo").api.run({ ext: "scene.halo", command: "move", target: null });
  await settle();
}

async function setup({ view = {}, params = { height: 0.2 } } = {}) {
  clicks.length = 0;
  const repo = new FakeRepo();
  const render = repo.add({ params });
  const s = await mountStage({ editor: true, 
    repo,
    extensions: [fakeSelect, { meta: { id: "scene.handles", name: "Handles" }, module: handles }, fakeTool, ...MOVE_TOOL],
    doc: { objects: { a: object({ name: "Slice", providerId: "slice-test", renderUrl: render.url }), g: object({ kind: "group", providerId: null }) }, view },
  });
  await pickUpMove(s);
  getRegistry("scene:source").register(SLICE);
  stubViewport(s);
  return { s, render };
}

const select = async (s, id) => {
  s.local.swap((l) => ({ ...l, selected: id }));
  await settle();
};
const labelTexts = (s) => [...s.port.querySelectorAll(".handle-label")].map((el) => el.textContent);
const layerMeshes = (s) => {
  const out = [];
  for (const g of s.debug.viewport.layers.get("scene.handles") ?? []) g.traverse((o) => o.isMesh && out.push(o));
  return out;
};

let current = null;
afterEach(() => {
  current?.unmount();
  current = null;
});

describe("scene.handles: pure helpers", () => {
  it("handles come from a provider's declared number params, with their ranges, the value from the render doc", () => {
    const provider = {
      params: [
        { key: "height", label: "Height (m)", kind: "number", default: 0, min: -10, max: 10, step: 0.05 },
        { key: "resolution", kind: "integer", default: 110, min: 8, max: 160 },
        { key: "colorBy", kind: "enum", default: "cp" },
      ],
      handles: [
        { param: "height", axis: [0, 2, 0], label: "Slice height" },
        { param: "colorBy", axis: [1, 0, 0] }, // not a number
        { param: "missing", axis: [1, 0, 0] },
        { param: "resolution", axis: [0, 0, 0] }, // no direction
      ],
    };
    expect(handleSpecs(provider, { height: 1.5 })).toEqual([{ key: "height", label: "Slice height", axis: [0, 1, 0], value: 1.5, min: -10, max: 10, step: 0.05, integer: false }]);
    expect(handleSpecs(provider, {})[0].value).toBe(0); // the default
    expect(handleSpecs({ params: provider.params }, {})).toEqual([]);
  });
  it("takes the specs that hold for the object's source over the metadata's, and shows the value build() gets", () => {
    const provider = { params: [{ key: "height", kind: "number", default: 0, min: -10, max: 10, step: 0.05 }], handles: [{ param: "height", axis: [0, 1, 0] }] };
    const forDoc = [{ key: "height", kind: "number", default: 2, min: 2, max: 4, step: 0.05 }];
    expect(handleSpecs(provider, { height: 3 }, forDoc)[0]).toMatchObject({ value: 3, min: 2, max: 4 });
    // a value outside the source's range sits where build() holds it; none, at the source's default
    expect(handleSpecs(provider, { height: 9 }, forDoc)[0].value).toBe(4);
    expect(handleSpecs(provider, {}, forDoc)[0].value).toBe(2);
    // not resolved yet: the metadata's, and the same holding
    expect(handleSpecs(provider, { height: 9 }, null)[0]).toMatchObject({ value: 9, min: -10, max: 10 });
    expect(handleSpecs(provider, { height: 99 })[0].value).toBe(10);
    // a param the source's specs don't have has no handle
    expect(handleSpecs(provider, {}, [])).toEqual([]);
  });
  it("puts the line through the middle of the geometry, in the world, scaled", () => {
    const spec = { axis: [0, 1, 0], min: -1, max: 1 };
    // moved to (5, 0, 0), scaled 2; its box is off-centre in x
    const m = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 0, 0, 1];
    const line = handleLine(spec, m, { min: [0, -1, -1], max: [2, 1, 1] });
    expect(line.base).toEqual([7, 0, 0]);
    expect(line.unit).toEqual([0, 2, 0]);
    expect(line.size).toBeCloseTo(Math.hypot(2, 2, 2) * 2);
    const { at, track, radius } = handlePlacement(spec, line, 0.5);
    expect(at).toEqual([7, 1, 0]);
    expect(track[0][1]).toBeCloseTo(-2); // held to the param's range
    expect(track[1][1]).toBeCloseTo(2);
    expect(radius).toBeCloseTo(line.size * 0.015);
    expect(handleLine(spec, null, { min: [0, 0, 0], max: [1, 1, 1] })).toBe(null);
  });
  it("drags to the ray's closest point on the line, clamped and stepped", () => {
    const spec = { axis: [0, 1, 0], min: -1, max: 1, step: 0.1, integer: false };
    const line = { base: [0, 0, 0], unit: [0, 1, 0], size: 1 };
    expect(dragValue(spec, line, { origin: [0, 0.43, 10], dir: [0, 0, -1] })).toBe(0.4);
    expect(dragValue(spec, line, { origin: [0, 7, 10], dir: [0, 0, -1] })).toBe(1);
    expect(dragValue({ ...spec, min: 8, max: 160, step: undefined, integer: true }, line, { origin: [0, 9.6, 10], dir: [0, 0, -1] })).toBe(10);
    expect(dragValue(spec, line, { origin: [0, 0, 0], dir: [0, 1, 0] })).toBe(null); // along the line
    expect(dragValue(spec, line, null)).toBe(null);
  });
});

describe("scene.handles on the stage", () => {
  it("shows the selected object's handles at its render doc's values, and none for nothing selected", async () => {
    const { s, render } = await setup();
    current = s;
    const inst = s.instance("scene.handles");
    expect(inst.handles()).toEqual([]);
    const before = render.listenerCount("change");
    await select(s, "a");
    expect(inst.handles()).toEqual([{ key: "height", label: "Height", axis: [0, 1, 0], value: 0.2, min: -1, max: 1, step: 0.1, integer: false }]);
    expect(labelTexts(s)).toEqual(["Height: 0.2"]);
    expect(layerMeshes(s)).toHaveLength(1);
    expect(render.listenerCount("change")).toBe(before + 1);
    // the render doc changes (a peer, the inspector): the knob follows
    render.change((d) => (d.params.height = -0.5));
    expect(inst.handles()[0].value).toBe(-0.5);
    expect(labelTexts(s)).toEqual(["Height: -0.5"]);
    await select(s, null);
    expect(inst.handles()).toEqual([]);
    expect(labelTexts(s)).toEqual([]);
    expect(layerMeshes(s)).toHaveLength(0);
    expect(render.listenerCount("change")).toBe(before);
    // a group has none
    await select(s, "g");
    expect(labelTexts(s)).toEqual([]);
    // nor a ref (a selected dimension)
    await select(s, "dimension:d1");
    expect(inst.handles()).toEqual([]);
    expect(labelTexts(s)).toEqual([]);
  });

  it("draws nothing before the object's content arrives", async () => {
    const { s } = await setup();
    current = s;
    stubViewport(s, { loaded: false });
    await select(s, "a");
    expect(s.instance("scene.handles").handles()).toHaveLength(1);
    expect(labelTexts(s)).toEqual([]);
    stubViewport(s);
    s.local.swap((l) => ({ ...l, status: { a: { state: "ready" } } })); // what content arriving looks like to update()
    await settle();
    expect(labelTexts(s)).toEqual(["Height: 0.2"]);
  });

  it("stands down while another extension's pointing tool is held, and only then (one that doesn't point leaves it be)", async () => {
    const { s } = await setup();
    current = s;
    await select(s, "a");
    expect(labelTexts(s)).toHaveLength(1);
    const putLooker = s.api("t.tool").hold({ name: "Looker" }, {});
    await settle();
    expect(labelTexts(s)).toHaveLength(1);
    putLooker();
    const putDown = s.api("t.tool").hold({ name: "Tool", pointer: true }, {});
    await settle();
    expect(s.local.get().held).toMatchObject([{ ext: "scene.halo", command: "move" }, { ext: "t.tool", command: null, name: "Tool", pointer: true }]);
    expect(labelTexts(s)).toEqual([]);
    expect(s.instance("scene.handles").input.widgetAt({ x: 100, y: 98 })).toBe(null);
    putDown();
    await settle();
    expect(labelTexts(s)).toHaveLength(1);
  });

  it("a knob within reach of the pointer is its widget, on top", async () => {
    const { s } = await setup();
    current = s;
    await select(s, "a");
    const input = s.instance("scene.handles").input;
    // the knob is at (0, 0.2, 0): port (100, 98)
    expect(input.widgetAt({ x: 100, y: 98 })).toEqual({ onTop: true, key: "height" });
    expect(input.widgetAt({ x: 100 + GRAB_PX - 1, y: 98 })).toEqual({ onTop: true, key: "height" });
    expect(input.widgetAt({ x: 100 + GRAB_PX + 1, y: 98 })).toBe(null);
  });

  it("dragging a knob moves it along its axis, and letting go writes the param to the render doc", async () => {
    const { s, render } = await setup();
    current = s;
    await select(s, "a");
    s.pointer("pointerdown", 100, 98);
    s.pointer("pointermove", 100, 93); // 0.7 up
    expect(labelTexts(s)).toEqual(["Height: 0.7"]);
    expect(render.doc().params.height).toBe(0.2); // nothing written mid-drag
    s.pointer("pointermove", 100, 0); // past the top: held to max
    expect(labelTexts(s)).toEqual(["Height: 1"]);
    s.pointer("pointermove", 100, 93);
    s.pointer("pointerup", 100, 93);
    await settle();
    expect(render.doc().params.height).toBe(0.7);
    expect(s.instance("scene.handles").handles()[0].value).toBe(0.7);
    expect(labelTexts(s)).toEqual(["Height: 0.7"]);
    expect(clicks).toEqual([]); // the press was the knob's
    expect(s.local.get().selected).toBe("a");
  });

  it("a tap on a knob is consumed: no click, so nothing deselects", async () => {
    const { s } = await setup();
    current = s;
    await select(s, "a");
    s.click(100, 98);
    await settle();
    expect(clicks).toEqual([]);
    expect(s.local.get().selected).toBe("a");
    // elsewhere it's Edit's click: it deselects (ahead of the chain, so nothing else hears it) ...
    s.click(30, 30);
    await settle();
    expect(clicks).toEqual([]);
    expect(s.local.get().selected).toBe(null);
    // ... and with nothing selected, an ordinary click down the chain
    s.click(30, 30);
    await settle();
    expect(clicks).toEqual([30]);
  });

  it("a cancelled drag writes nothing and puts the knob back", async () => {
    const { s, render } = await setup();
    current = s;
    await select(s, "a");
    s.pointer("pointerdown", 100, 98);
    s.pointer("pointermove", 100, 90);
    expect(labelTexts(s)).toEqual(["Height: 1"]);
    s.pointer("pointercancel", 100, 90);
    await settle();
    expect(render.doc().params.height).toBe(0.2);
    expect(labelTexts(s)).toEqual(["Height: 0.2"]);
  });

  it("shows the value let go of until the render doc echoes it, without touching shared specs", async () => {
    const { s, render } = await setup();
    current = s;
    await select(s, "a");
    // hold the render doc's change events back, as a slow repo would
    const queued = [];
    const emit = render.emit.bind(render);
    render.emit = (ev, p) => queued.push(() => emit(ev, p));
    const shared = structuredClone(SLICE.params); // the provider's specs, every scene's
    s.pointer("pointerdown", 100, 98);
    s.pointer("pointermove", 100, 93);
    s.pointer("pointermove", 100, 95);
    s.pointer("pointerup", 100, 95);
    await settle();
    expect(render.doc().params.height).toBe(0.5);
    expect(labelTexts(s)).toEqual(["Height: 0.5"]);
    expect(s.instance("scene.handles").handles()[0].value).toBe(0.5);
    expect(SLICE.params).toEqual(shared);
    render.emit = emit;
    for (const f of queued) f();
    expect(labelTexts(s)).toEqual(["Height: 0.5"]);
    // and later changes from elsewhere still show
    render.change((d) => (d.params.height = -0.3));
    expect(labelTexts(s)).toEqual(["Height: -0.3"]);
  });

  it("a provider registered after the object is selected shows up on the next update", async () => {
    const repo = new FakeRepo();
    const render = repo.add({ params: { height: 0.2 } });
    const s = await mountStage({ editor: true, 
      repo,
      extensions: [{ meta: { id: "scene.handles" }, module: handles }, ...MOVE_TOOL],
      doc: { objects: { a: object({ providerId: "slice-later", renderUrl: render.url }) } },
    });
    await pickUpMove(s);
    current = s;
    stubViewport(s);
    await select(s, "a");
    expect(labelTexts(s)).toEqual([]);
    getRegistry("scene:source").register({ ...SLICE, id: "slice-later" });
    s.change((d) => (d.objects.a.name = "renamed"));
    await settle();
    expect(labelTexts(s)).toEqual(["Height: 0.2"]);
  });

  it("a knob's range is its source's own (the provider's params(doc), through the content state) and follows the source", async () => {
    const repo = new FakeRepo();
    const src = repo.add({ "@patchwork": { type: "slicey" }, top: 0.6 });
    const render = repo.add({ "@patchwork": { type: "scene-render" }, title: "x", parent: src.url, providerId: "slice-doc", params: { height: 0.2 }, pinned: false });
    const s = await mountStage({
      editor: true,
      repo,
      extensions: [fakeSelect, { meta: { id: "scene.handles" }, module: handles }, ...MOVE_TOOL],
      doc: { objects: { a: object({ name: "Slice", providerId: "slice-doc", sourceUrl: src.url, renderUrl: render.url }) } },
    });
    await pickUpMove(s);
    current = s;
    // the slice can go as high as its source says
    const forDoc = (doc) => [{ ...SLICE.params[0], max: doc.top }];
    getRegistry("scene:source").register({ ...SLICE, id: "slice-doc", load: async () => ({ params: forDoc, build: async () => ({ kind: "glb", glb: encodeGLB({ meshes: [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] }) }) }) });
    stubViewport(s);
    await select(s, "a");
    await settle();
    const inst = s.instance("scene.handles");
    expect(inst.handles()[0]).toMatchObject({ value: 0.2, min: -1, max: 0.6 });
    // dragged past the source's top, it stops there: (100, 80) is 2 up, the metadata's range would stop it at 1
    s.pointer("pointerdown", 100, 98);
    s.pointer("pointermove", 100, 80);
    s.pointer("pointerup", 100, 80);
    await settle();
    expect(render.doc().params.height).toBe(0.6);
    // the source lowers its top: the knob's range follows, and the knob sits where build() now holds the value
    src.change((d) => (d.top = 0.4));
    await settle();
    expect(inst.handles()[0]).toMatchObject({ value: 0.4, max: 0.4 });
    expect(render.doc().params.height).toBe(0.6); // what was chosen stays as chosen
    expect(labelTexts(s)).toEqual(["Height: 0.4"]);
  });
});
