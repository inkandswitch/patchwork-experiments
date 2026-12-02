// Tests make a real Repo, so they need the wasm the shell normally loads at
// boot: under vitest's "browser" resolve condition nothing loads it for us.
// @ts-expect-error the d.ts omits wasm-bindgen's initSync
import { initSync } from "@automerge/automerge-subduction/slim";
// @ts-expect-error the base64 entry ships no types
import { wasmBase64 } from "@automerge/automerge-subduction/wasm-base64";
// automerge-repo brings its own Automerge; the indexers use ours (in the
// shell both are the importmap's one copy), so initialise ours too.
import { initializeBase64Wasm } from "@automerge/automerge/slim";
import { automergeWasmBase64 } from "@automerge/automerge/automerge.wasm.base64";

initSync({ module: Uint8Array.from(atob(wasmBase64), (c) => c.charCodeAt(0)) });
await initializeBase64Wasm(automergeWasmBase64);
