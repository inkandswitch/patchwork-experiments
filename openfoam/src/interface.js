// The OpenFOAM case interface's code (src/index.js declares it, src/agent-meta.js
// holds the methods' metadata). Each method is a thin call on the executors in
// src/agent-tools.js, which take the case as `case`: a method on a document is
// handed its handle and passes its URL.

import { CASE_TYPE, RUN_TYPE } from "./protocol.js";
import { caseTool, setupTool, runTool, resultsTool, stopTool } from "./agent-tools.js";
import { documentation } from "./interface-docs.js";

const typeOf = (handle) => handle?.doc()?.["@patchwork"]?.type;

/** The handle's URL, which must be a case: methods that act on a case say so when handed a run. */
function caseOf(handle, method) {
  const type = typeOf(handle);
  if (type !== CASE_TYPE) throw new Error(`${handle.url} is ${type === RUN_TYPE ? "an OpenFOAM run" : "not an OpenFOAM case"}: ${method} works on a case. Pass the case's \`url\`.`);
  return handle.url;
}

const pick = (args, keys) => Object.fromEntries(keys.filter((k) => args?.[k] !== undefined).map((k) => [k, args[k]]));

export const methods = {
  case: async (args, ctx) => caseTool.execute(pick(args, ["folder", "title", "hull", "parts", "bow", "server"]), ctx),
  report: async (handle, args, ctx) => caseTool.execute({ case: caseOf(handle, "openfoam_report") }, ctx),
  link: async (handle, args, ctx) => caseTool.execute({ case: caseOf(handle, "openfoam_link"), ...pick(args, ["title", "hull", "parts", "bow", "server", "reread"]) }, ctx),
  setup: async (handle, args, ctx) => setupTool.execute({ ...args, case: caseOf(handle, "openfoam_setup") }, ctx),
  run: async (handle, args, ctx) => runTool.execute({ case: caseOf(handle, "openfoam_run"), ...pick(args, ["speeds"]) }, ctx),
  // On a run: that run, unless `runs` says which. On a case: its runs, unless `runs` says which.
  results: async (handle, args, ctx) =>
    resultsTool.execute(args?.runs !== undefined ? { runs: args.runs } : typeOf(handle) === RUN_TYPE ? { runs: [handle.url] } : { case: caseOf(handle, "openfoam_results") }, ctx),
  stop: async (handle, args, ctx) => stopTool.execute({ runs: args?.runs !== undefined ? args.runs : typeOf(handle) === RUN_TYPE ? [handle.url] : undefined, keep: args?.keep }, ctx),
};

export { documentation };
