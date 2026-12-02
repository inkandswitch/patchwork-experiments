import { expect, it, vi } from "vitest";

// What the map's deck.gl sees of the page's marks while it loads.
const seen: { deck?: unknown; luma?: unknown } = {};
vi.mock("./MapView.tsx", () => {
  const page = globalThis as any;
  seen.deck = page.deck;
  seen.luma = page.luma;
  // as deck.gl and luma.gl do when no other copy has marked the page
  page.deck = { VERSION: "ours" };
  page.luma = { VERSION: "ours" };
  return { MapView: () => null };
});

it("loads the map's deck.gl with another copy's marks set aside, then puts them back", async () => {
  const page = globalThis as any;
  page.deck = { VERSION: "theirs" };
  page.luma = { VERSION: "theirs" };
  const { loadMapView } = await import("./deck.ts");
  const loaded = await loadMapView();
  expect(typeof loaded.MapView).toBe("function");
  expect(seen).toEqual({ deck: undefined, luma: undefined });
  expect(page.deck).toEqual({ VERSION: "theirs" });
  expect(page.luma).toEqual({ VERSION: "theirs" });
  delete page.deck;
  delete page.luma;
});
