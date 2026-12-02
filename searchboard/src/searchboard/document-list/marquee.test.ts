import { describe, expect, it } from "vitest";
import { itemFromRow } from "./marquee.ts";

describe("itemFromRow", () => {
  it("carries the row's folder and index, so a move takes that link", () => {
    const row = document.createElement("div");
    row.setAttribute("data-dnd-item", "row-1");
    row.setAttribute("data-dnd-parent", "automerge:folderB");
    row.setAttribute("data-dnd-index", "3");
    row.setAttribute("data-doc-url", "automerge:doc");
    row.setAttribute("data-doc-type", "essay");
    row.textContent = "  Notes ";
    expect(itemFromRow(row, "sideboard")).toEqual({
      id: "row-1",
      url: "automerge:doc",
      type: "essay",
      name: "Notes",
      source: "sideboard",
      parentUrl: "automerge:folderB",
      index: 3,
    });
  });
});
