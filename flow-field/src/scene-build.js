// The scene:source SourceImpl for both providers. Reading the linked body
// stays here on the main thread (it needs the repo and the plugin registry);
// the rest of the build is a plain job (build-job.js) that build-runner.js
// runs in a worker, or on the main thread when no worker can be started.

import { flowFingerprint, flowDependencies } from "./fingerprint.js";
import { normalizeBodySpec } from "./body.js";
import { bodySectionFor } from "./section.js";
import { makeJob } from "./build-job.js";
import { runSuperseding, takeTicket } from "./build-runner.js";
import { normalizeDomain } from "./field.js";
import { STREAMLINE_PARAMS, SLICE_PARAMS, paramSpec } from "./params.js";

// each kind's param that is a height in the flow's domain: the one its handle drags (index.js)
const HEIGHT = { streamlines: [STREAMLINE_PARAMS, "seedHeight"], slice: [SLICE_PARAMS, "height"] };

/**
 * A kind's height param with the flow's own range, its domain's z (the
 * scene's `params(doc)`): a slice is held to the domain and a rake row
 * outside it seeds nothing, so the metadata's ±10 m offers heights a flow
 * doesn't have. The default is the metadata's held to the range, which is
 * what the default a new placement is given builds as.
 * @param {"slice"|"streamlines"} kind
 * @param {object} doc  the flow doc
 * @returns {object[]}  ParamSpecs
 */
export function heightSpecs(kind, doc) {
  const [specs, key] = HEIGHT[kind];
  const own = paramSpec(specs, key);
  const { min, max } = normalizeDomain(doc?.domain);
  return [{ ...own, min: min[2], max: max[2], default: Math.min(max[2], Math.max(min[2], own.default)) }];
}

/** @param {"slice"|"streamlines"} kind */
export function sceneSource(kind) {
  return {
    // reads the doc's domain, which the fingerprint covers
    params: (doc) => heightSpecs(kind, doc),
    async build({ doc, params, repo, url, signal }) {
      const ticket = takeTicket(); // before the body is read: orders builds by the doc they got
      const ctx = await bodySectionFor(doc, normalizeBodySpec(doc?.body), { repo, url });
      const job = makeJob(kind, doc, params, ctx);
      // what this build read: a build of the same url that read something else is superseded
      const identity = `${flowFingerprint(job.doc)}|${job.section?.key ?? "-"}`;
      const { glb, meta } = await runSuperseding(job, { url, identity, ticket, signal });
      return { kind: "glb", glb, meta };
    },
    fingerprint: flowFingerprint,
    dependencies: flowDependencies,
  };
}
