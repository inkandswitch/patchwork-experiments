// The FEA study interface's code (src/index.js declares it, src/agent-meta.js
// holds the methods' metadata). Each method is a thin call on the executors in
// src/agent-tools.js, which take the study as `study`: a method on a document
// is handed its handle and passes its URL.

import { STUDY_TYPE, RUN_TYPE } from "./protocol.js";
import { studyTool, setupTool, runTool, resultsTool, stopTool } from "./agent-tools.js";
import { documentation } from "./interface-docs.js";

const typeOf = (handle) => handle?.doc()?.["@patchwork"]?.type;

/** The handle, which must be a study: methods that act on a study say so when handed a run. */
function studyOf(handle, method) {
  const type = typeOf(handle);
  if (type !== STUDY_TYPE) throw new Error(`${handle.url} is ${type === RUN_TYPE ? "an FEA run" : "not an FEA study"}: ${method} works on a study. Pass the study's \`url\`.`);
  return handle.url;
}

const pick = (args, keys) => Object.fromEntries(keys.filter((k) => args?.[k] !== undefined).map((k) => [k, args[k]]));

export const methods = {
  study: async (args, ctx) => studyTool.execute(pick(args, ["folder", "title", "part", "server", "faces", "facing"]), ctx),
  report: async (handle, args, ctx) => studyTool.execute({ study: studyOf(handle, "fea_report"), ...pick(args, ["faces", "facing"]) }, ctx),
  link: async (handle, args, ctx) => studyTool.execute({ study: studyOf(handle, "fea_link"), ...pick(args, ["title", "part", "reread", "server", "select_run", "forget_runs", "faces", "facing"]) }, ctx),
  setup: async (handle, args, ctx) => setupTool.execute({ ...args, study: studyOf(handle, "fea_setup") }, ctx),
  run: async (handle, args, ctx) => runTool.execute({ study: studyOf(handle, "fea_run") }, ctx),
  // On a run: that run, unless `runs` says which. On a study: its runs, unless `runs` says which.
  results: async (handle, args, ctx) =>
    resultsTool.execute(args?.runs !== undefined ? { runs: args.runs } : typeOf(handle) === RUN_TYPE ? { runs: [handle.url] } : { study: studyOf(handle, "fea_results") }, ctx),
  stop: async (handle, args, ctx) => stopTool.execute({ runs: args?.runs !== undefined ? args.runs : typeOf(handle) === RUN_TYPE ? [handle.url] : undefined }, ctx),
};

export { documentation };
