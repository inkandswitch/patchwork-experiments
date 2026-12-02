import { createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { createFolderOpenState } from "./folder-open.ts";

// Effects in a root run synchronously when signals are set outside a batch,
// so every assertion below sees the settled state.
function setup(expandedBefore: boolean) {
  return createRoot((dispose) => {
    const [filter, setFilter] = createSignal("");
    const state = createFolderOpenState(filter);
    if (expandedBefore) state.toggle();
    return { state, setFilter, dispose };
  });
}

describe("createFolderOpenState", () => {
  it("opens every folder for a search", () => {
    for (const before of [false, true]) {
      const { state, setFilter, dispose } = setup(before);
      setFilter("notes");
      expect(state.open()).toBe(true);
      dispose();
    }
  });

  // The whole claim: for each starting state, and for whatever is done in the
  // search view (nothing, toggle, toggle twice, expand), clearing the filter
  // gives back the starting state.
  it("returns to the state before the search, whatever happened in it", () => {
    const actions: Record<string, (s: ReturnType<typeof setup>["state"]) => void> = {
      nothing: () => {},
      toggle: (s) => s.toggle(),
      "toggle twice": (s) => (s.toggle(), s.toggle()),
      "toggle, expand": (s) => (s.toggle(), s.expand()),
      expand: (s) => s.expand(),
    };
    for (const before of [false, true]) {
      for (const [name, act] of Object.entries(actions)) {
        const { state, setFilter, dispose } = setup(before);
        setFilter("a");
        act(state);
        setFilter("ab");
        setFilter("");
        expect(state.open(), `${before} / ${name}`).toBe(before);
        expect(state.expanded(), `${before} / ${name}`).toBe(before);
        dispose();
      }
    }
  });

  it("toggles only the search view while searching", () => {
    const { state, setFilter, dispose } = setup(false);
    setFilter("a");
    state.toggle();
    expect(state.open()).toBe(false);
    setFilter("ab"); // still the same search view
    expect(state.open()).toBe(false);
    setFilter("");
    setFilter("a"); // a fresh search starts open again
    expect(state.open()).toBe(true);
    dispose();
  });

  it("lets a reveal open the tree itself, even mid-search", () => {
    const { state, setFilter, dispose } = setup(false);
    setFilter("a");
    state.reveal();
    setFilter("");
    expect(state.open()).toBe(true);
    dispose();
  });
});
