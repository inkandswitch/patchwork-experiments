// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { inEdgeBand, routeDrop, viewTakesDrag } from "./dropTarget";

// A 400×300 panel at (100, 50): bands are 36px (15% would be 60 and 45).
const rect = { left: 100, top: 50, width: 400, height: 300 };
const middle = { x: 300, y: 200 };
// Inside every band, by one pixel.
const inBands = {
  left: { x: 135, y: 200 },
  right: { x: 465, y: 200 },
  top: { x: 300, y: 85 },
  bottom: { x: 300, y: 315 },
} as const;
// Past the band, but nearer that edge than any other.
const pastBands = {
  left: { x: 140, y: 200 },
  right: { x: 460, y: 200 },
  top: { x: 300, y: 90 },
  bottom: { x: 300, y: 310 },
} as const;

describe("inEdgeBand", () => {
  it("is the 36px along each edge of a big panel", () => {
    for (const p of Object.values(inBands)) expect(inEdgeBand(p.x, p.y, rect)).toBe(true);
    for (const p of Object.values(pastBands)) expect(inEdgeBand(p.x, p.y, rect)).toBe(false);
  });

  it("is 15% of a small panel, so its middle is never all band", () => {
    const small = { left: 0, top: 0, width: 100, height: 60 };
    expect(inEdgeBand(14, 30, small)).toBe(true);
    expect(inEdgeBand(16, 30, small)).toBe(false);
    expect(inEdgeBand(50, 30, small)).toBe(false);
  });
});

describe("routeDrop", () => {
  const route = (
    p: { x: number; y: number },
    opts: { viewTakes: boolean; frameOwnsBody?: boolean; canStack?: boolean },
  ) =>
    routeDrop({
      ...p,
      rect,
      canStack: opts.canStack ?? true,
      viewTakes: opts.viewTakes,
      frameOwnsBody: opts.frameOwnsBody ?? false,
    });

  // Every combination of where the pointer is and who wants the drop.
  it("gives the edge bands to the frame as splits, whatever the view takes", () => {
    for (const viewTakes of [true, false])
      for (const frameOwnsBody of [true, false])
        for (const [edge, p] of Object.entries(inBands))
          expect(route(p, { viewTakes, frameOwnsBody })).toBe(edge);
  });

  it("gives the rest to the view when it takes the drag", () => {
    expect(route(middle, { viewTakes: true })).toBe(null);
    for (const p of Object.values(pastBands)) expect(route(p, { viewTakes: true })).toBe(null);
  });

  it("keeps the old zones where the view doesn't take it", () => {
    expect(route(middle, { viewTakes: false })).toBe("center");
    expect(route(middle, { viewTakes: false, canStack: false })).not.toBe("center");
    for (const [edge, p] of Object.entries(pastBands))
      expect(route(p, { viewTakes: false })).toBe(edge);
  });

  it("never gives the view a drag of its own document", () => {
    expect(route(middle, { viewTakes: true, frameOwnsBody: true })).toBe("center");
    for (const [edge, p] of Object.entries(pastBands))
      expect(route(p, { viewTakes: true, frameOwnsBody: true })).toBe(edge);
  });
});

describe("viewTakesDrag", () => {
  const over = (el: Element, defaultPrevented = false) =>
    viewTakesDrag({ defaultPrevented, target: el, composedPath: () => [el] });

  it("is a cancelled dragover", () => {
    expect(over(document.createElement("div"), true)).toBe(true);
    expect(over(document.createElement("div"))).toBe(false);
  });

  it("is editable content, which takes drops uncancelled", () => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    const line = document.createElement("span");
    editor.append(line);
    expect(over(line)).toBe(true);

    const off = document.createElement("div");
    off.setAttribute("contenteditable", "false");
    expect(over(off)).toBe(false);

    expect(over(document.createElement("textarea"))).toBe(true);
    expect(over(document.createElement("input"))).toBe(true);
    const box = document.createElement("input");
    box.type = "checkbox";
    expect(over(box)).toBe(false);
    const locked = document.createElement("textarea");
    locked.readOnly = true;
    expect(over(locked)).toBe(false);
  });

  it("reads the innermost target through a shadow root", () => {
    const host = document.createElement("div");
    const inner = document.createElement("textarea");
    host.attachShadow({ mode: "open" }).append(inner);
    expect(viewTakesDrag({ defaultPrevented: false, target: host, composedPath: () => [inner, host] })).toBe(true);
  });
});
