import { describe, expect, it } from "vitest";
import { plugins } from "./index.js";
import { interfaceErrors, toolIdOf } from "./test/interface-contract.js";

const meta = plugins.find((p) => p.type === "patchwork:skill");

describe("the scene interface", () => {
  it("is a valid datatype interface for scene, with no agent:tool beside it", () => {
    expect(interfaceErrors(meta)).toEqual([]);
    expect(meta.supportedDatatypes).toEqual(["scene"]);
    expect(plugins.filter((p) => p.type === "agent:tool")).toEqual([]);
  });

  it("keeps the old tool id", () => {
    expect(Object.keys(meta.methods).map((name) => toolIdOf(meta, name))).toEqual(["scene_add_object"]);
  });

  it("is plain data apart from load()", () => {
    const { load, ...rest } = meta;
    expect(typeof load).toBe("function");
    expect(structuredClone(rest)).toEqual(rest);
  });

  it("load() implements every declared method and documents only tools that exist", async () => {
    const { documentation, methods } = await meta.load();
    for (const name of Object.keys(meta.methods)) expect(typeof methods[name], name).toBe("function");
    const ids = new Set(Object.keys(meta.methods).map((name) => toolIdOf(meta, name)));
    for (const [name] of documentation.matchAll(/\bscene_\w+/g)) expect(ids.has(name), name).toBe(true);
  });
});
