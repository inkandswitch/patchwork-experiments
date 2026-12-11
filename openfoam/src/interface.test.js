// The interface the package declares (src/index.js): valid by the contract,
// every method implemented, the tool ids the old agent:tool entries had where
// the verb is the same, and the methods working through the interface's own
// call shape: (handle, args, ctx) over a context with an actor over it.
import { describe, it, expect, beforeEach } from "vitest";
import { plugins } from "./index.js";
import { interfaceErrors, toolIdOf, methodsOf } from "./interface-contract.js";
import { FakeRepo } from "../probes/fake-repo.js";
import { installTasks, standInTasks } from "./test/tasks-stand-in.js";

const meta = plugins.find((p) => p.type === "patchwork:skill");

describe("the openfoam-case interface", () => {
  it("is valid by the contract", () => {
    expect(interfaceErrors(meta)).toEqual([]);
    expect(meta.supportedDatatypes).toEqual(["openfoam-case", "openfoam-run"]);
    expect(structuredClone({ ...meta, load: undefined })).toEqual({ ...meta, load: undefined });
  });
  it("has code for every declared method, and documentation naming only methods that exist", async () => {
    const loaded = await meta.load();
    for (const name of Object.keys(meta.methods)) expect(typeof loaded.methods[name]).toBe("function");
    expect(Object.keys(loaded.methods).sort()).toEqual(Object.keys(meta.methods).sort());
    const ids = new Set(Object.keys(meta.methods).map((n) => toolIdOf(meta, n)));
    for (const [, id] of loaded.documentation.matchAll(/`(openfoam_[a-z_]+)/g)) expect(ids, id).toContain(id);
  });
  it("keeps the old tool ids (openfoam_report and openfoam_link are the old openfoam_case on an existing case)", () => {
    const ids = Object.keys(meta.methods).map((n) => toolIdOf(meta, n));
    for (const old of ["openfoam_case", "openfoam_setup", "openfoam_run", "openfoam_results", "openfoam_stop"]) expect(ids).toContain(old);
    expect(ids.sort()).toEqual(["openfoam_case", "openfoam_link", "openfoam_report", "openfoam_results", "openfoam_run", "openfoam_setup", "openfoam_stop"]);
  });
  it("carries over where and risk", () => {
    const by = Object.fromEntries(methodsOf(meta).map((m) => [m.name, [m.kind, m.where, m.risk]]));
    expect(by).toEqual({
      case: ["create", "host", "edit"],
      report: ["read", "host", "read"],
      link: ["change", "host", "edit"],
      setup: ["change", "host", "edit"],
      run: ["do", "host", "edit"],
      results: ["read", "worker", "read"],
      stop: ["do", "worker", "edit"],
    });
  });
});

describe("the methods, called as the agent calls them", () => {
  let repo, ctx;
  beforeEach(() => {
    installTasks(standInTasks());
    repo = new FakeRepo();
    // the actor sits over the caller's context, as agent/interfaces/tools.js makes it
    const base = { repo, session: { url: "automerge:session", doc: () => ({}) } };
    ctx = Object.create(base);
    Object.defineProperty(ctx, "actor", { value: { kind: "agent", session: "automerge:session" }, enumerable: true });
  });

  it("makes a case, reports it on its handle, and refuses a run where a case is wanted", async () => {
    const { methods } = await meta.load();
    const made = await methods.case({ title: "Empty" }, ctx);
    expect(made.doc.kind).toBe("openfoam-case");
    const handle = await repo.find(made.doc.url);
    expect(await methods.report(handle, {}, ctx)).toMatch(/Hull: none linked\. Link one with openfoam_link/);
    const run = repo.add({ "@patchwork": { type: "openfoam-run" } });
    await expect(methods.setup(run, {}, ctx)).rejects.toThrow(/is an OpenFOAM run: openfoam_setup works on a case/);
    await expect(methods.stop(handle, { keep: false }, ctx)).rejects.toThrow("`runs` is a list of run URLs to stop.");
  });
});
