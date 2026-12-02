import { createSignal } from "solid-js";
import type { IndexEngine } from "./engine.ts";

// The searchboard's live engine, for tools (like the graph) that read index
// state without running an engine of their own. A signal, because the engine
// comes and goes with the searchboard and can take a while to initialise.
const [sharedEngine, setSharedEngineSignal] = createSignal<IndexEngine | null>(
  null
);

export const getSharedEngine = sharedEngine;

export function setSharedEngine(engine: IndexEngine | null): void {
  setSharedEngineSignal(() => engine);
}

/** Clear the shared engine, but only if it's still `engine`. */
export function releaseSharedEngine(engine: IndexEngine): void {
  if (sharedEngine() === engine) setSharedEngine(null);
}
