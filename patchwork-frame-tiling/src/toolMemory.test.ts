import type { AutomergeUrl } from "@automerge/automerge-repo";
import { describe, expect, it } from "vitest";
import { datatypeDefaultTool, resolvePreferredTool } from "./toolMemory";

describe("datatypeDefaultTool", () => {
  it("is the fallback when it names the type", () => {
    expect(
      datatypeDefaultTool({ id: "map", supportedDatatypes: ["map"] }, "map"),
    ).toBe("map");
    expect(
      datatypeDefaultTool({ id: "x", supportedDatatypes: ["map", "*"] }, "map"),
    ).toBe("x");
  });

  it("is nothing when the fallback takes the type only through *", () => {
    expect(
      datatypeDefaultTool({ id: "raw", supportedDatatypes: "*" }, "map"),
    ).toBeUndefined();
    expect(
      datatypeDefaultTool({ id: "raw", supportedDatatypes: ["*"] }, "map"),
    ).toBeUndefined();
  });

  it("is nothing with no fallback or no type", () => {
    expect(datatypeDefaultTool(undefined, "map")).toBeUndefined();
    expect(
      datatypeDefaultTool({ id: "map", supportedDatatypes: ["map"] }, undefined),
    ).toBeUndefined();
  });
});

describe("resolvePreferredTool with no datatype default", () => {
  const url = "automerge:notARealDoc" as AutomergeUrl;

  it("leaves the view to choose (and offer the suggested package)", () => {
    expect(
      resolvePreferredTool({
        explicitToolId: undefined,
        url,
        type: "map",
        supportedIds: new Set(["raw"]),
        fallbackId: undefined,
        preferences: undefined,
      }),
    ).toBeUndefined();
  });

  it("still honours a tool the person chose", () => {
    expect(
      resolvePreferredTool({
        explicitToolId: undefined,
        url,
        type: "map",
        supportedIds: new Set(["raw"]),
        fallbackId: undefined,
        preferences: { byDoc: { [url]: "raw" } },
      }),
    ).toBe("raw");
  });
});
