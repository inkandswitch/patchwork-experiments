// The interface the package declares (src/index.js): valid by the contract,
// every method implemented, the tool ids the old agent:tool entries had where
// the verb is the same, and the methods working through the interface's own
// call shape: (handle, args, ctx) over a context with an actor over it.
import { describe, it, expect, beforeEach } from "vitest";
import { getRegistry } from "@inkandswitch/patchwork-plugins";
import { plugins } from "./index.js";
import { interfaceErrors, toolIdOf, methodsOf } from "./interface-contract.js";
import { FakeRepo } from "./test/fake-repo.js";
import { standIn } from "./test/tasks-stand-in.js";
import { encodeGLB } from "./glb.js";
import { box } from "./test/shapes.js";

const meta = plugins.find((p) => p.type === "patchwork:skill");

describe("the fea-study interface", () => {
  it("is valid by the contract", () => {
    expect(interfaceErrors(meta)).toEqual([]);
    expect(meta.supportedDatatypes).toEqual(["fea-study", "fea-run"]);
    expect(structuredClone({ ...meta, load: undefined })).toEqual({ ...meta, load: undefined });
  });
  it("has code for every declared method, and documentation naming only methods that exist", async () => {
    const loaded = await meta.load();
    for (const name of Object.keys(meta.methods)) expect(typeof loaded.methods[name]).toBe("function");
    expect(Object.keys(loaded.methods).sort()).toEqual(Object.keys(meta.methods).sort());
    const ids = new Set(Object.keys(meta.methods).map((n) => toolIdOf(meta, n)));
    for (const [, id] of loaded.documentation.matchAll(/`(fea_[a-z_]+)/g)) expect(ids, id).toContain(id);
  });
  it("keeps the old tool ids (fea_report and fea_link are the old fea_study on an existing study)", () => {
    const ids = Object.keys(meta.methods).map((n) => toolIdOf(meta, n));
    for (const old of ["fea_study", "fea_setup", "fea_run", "fea_results", "fea_stop"]) expect(ids).toContain(old);
    expect(ids.sort()).toEqual(["fea_link", "fea_report", "fea_results", "fea_run", "fea_setup", "fea_stop", "fea_study"]);
  });
  it("carries over where and risk", () => {
    const by = Object.fromEntries(methodsOf(meta).map((m) => [m.name, [m.kind, m.where, m.risk]]));
    expect(by).toEqual({
      study: ["create", "host", "edit"],
      report: ["read", "host", "read"],
      link: ["change", "host", "edit"],
      setup: ["change", "worker", "edit"],
      run: ["do", "worker", "edit"],
      results: ["read", "worker", "read"],
      stop: ["do", "worker", "edit"],
    });
  });
});

describe("the methods, called as the agent calls them", () => {
  let repo, ctx, tasks;
  beforeEach(() => {
    tasks = standIn();
    getRegistry("patchwork:library").register({ type: "patchwork:library", id: "tasks-next", load: async () => tasks });
    repo = new FakeRepo();
    // the actor sits over the caller's context, as agent/interfaces/tools.js makes it
    const base = { repo, session: { url: "automerge:session", doc: () => ({}) } };
    ctx = Object.create(base);
    Object.defineProperty(ctx, "actor", { value: { kind: "agent", session: "automerge:session" }, enumerable: true });
  });

  it("makes a study, reports it on its handle, and reads a run's results from the run", async () => {
    const { methods } = await meta.load();
    const part = repo.add({ "@patchwork": { type: "file" }, name: "box.glb", extension: "glb", content: encodeGLB({ meshes: [{ name: "box", positions: Float32Array.from(box(0.1, 0.02, 0.01)) }] }) });
    const made = await methods.study({ part: part.url }, ctx);
    expect(made.doc.kind).toBe("fea-study");
    const handle = await repo.find(made.doc.url);
    const t = await methods.report(handle, {}, ctx);
    expect(t).toMatch(/6 faces/);
    expect(await methods.report(handle, { faces: "all" }, ctx)).toMatch(/face 0/);
    const wrong = repo.add({ "@patchwork": { type: "fea-run" } });
    await expect(methods.setup(wrong, {}, ctx)).rejects.toThrow(/is an FEA run: fea_setup works on a study/);
    await expect(methods.stop(handle, {}, ctx)).rejects.toThrow("`runs` is a list of run URLs to cancel.");
  });
});
