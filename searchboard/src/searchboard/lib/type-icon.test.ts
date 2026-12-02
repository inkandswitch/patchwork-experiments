import { describe, expect, it } from "vitest";
import * as lucide from "lucide";
import { iconNode, lucideName } from "./type-icon.tsx";

const icons = lucide as unknown as Record<string, unknown>;

describe("lucideName", () => {
  it.each([
    ["FileText", "FileText"],
    ["file-text", "FileText"],
    ["fileText", "FileText"],
    ["eye", "Eye"],
    ["grid-3x3", "Grid3x3"],
  ])("%s → %s", (given, wanted) => expect(lucideName(given)).toBe(wanted));
});

describe("iconNode", () => {
  it("finds a datatype's Lucide icon, by any spelling", () => {
    expect(iconNode(icons, "Sailboat")).toBe(lucide.Sailboat);
    expect(iconNode(icons, "move")).toBe(lucide.Move);
    expect(iconNode(icons, "Edit")).toBe(lucide.Edit); // an alias
  });

  it("falls back to a plain file for no icon, or one Lucide lacks", () => {
    expect(iconNode(icons, undefined)).toBe(lucide.File);
    expect(iconNode(icons, "")).toBe(lucide.File);
    expect(iconNode(icons, "Tree")).toBe(lucide.File);
    // a non-icon export must never be drawn as one
    expect(iconNode(icons, "createElement")).toBe(lucide.File);
  });
});
