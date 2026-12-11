// Plugin metadata only. This module is evaluated in a worker and each entry is
// structuredClone'd, so: no functions except load(), and no imports but
// scene-params.js and agent-meta.js (plain data, themselves import-free).

import { SCENE_PARAMS } from "./scene-params.js";
import { METHODS } from "./agent-meta.js";

/**
 * Bump when the scene build makes different output from the same run and params.
 * 1: first.
 */
const SCENE_VERSION = 1;

export const plugins = [
  {
    type: "patchwork:datatype",
    id: "openfoam-case",
    name: "OpenFOAM case",
    description: "A CFD resistance analysis of a hull in OpenFOAM: link a hull, describe the case, have a machine with OpenFOAM run it, and read the forces and figures.",
    icon: "Waves",
    async load() {
      return (await import("./datatypes.js")).CaseDatatype;
    },
  },
  {
    type: "patchwork:tool",
    id: "openfoam-case",
    name: "OpenFOAM",
    icon: "Waves",
    supportedDatatypes: ["openfoam-case"],
    async load() {
      return (await import("./tool/case-tool.js")).default;
    },
  },
  {
    type: "patchwork:datatype",
    id: "openfoam-run",
    name: "OpenFOAM run",
    icon: "Activity",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).RunDatatype;
    },
  },
  {
    type: "patchwork:tool",
    id: "openfoam-run",
    name: "OpenFOAM run",
    icon: "Activity",
    supportedDatatypes: ["openfoam-run"],
    async load() {
      return (await import("./tool/run-tool.js")).default;
    },
  },
  {
    type: "patchwork:datatype",
    id: "openfoam-hull",
    name: "OpenFOAM hull (kept)",
    icon: "Sailboat",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).HullDatatype;
    },
  },
  {
    type: "scene:source",
    id: "openfoam-results",
    content: "built",
    name: "CFD results",
    icon: "Waves",
    supportedDatatypes: ["openfoam-case", "openfoam-run"],
    params: SCENE_PARAMS,
    // reads up to a few MB of layers and bakes colours: well under a second,
    // but not something to redo on every keystroke
    cost: "expensive",
    version: SCENE_VERSION,
    async load() {
      return (await import("./scene-source.js")).default;
    },
  },
  {
    // The datatypes' interface (agent/INTERFACES.md): the case for an agent, a
    // panel and code: make, report, link, set up, run, read results, stop.
    // Methods on a case take the case; results and stop also take a run.
    type: "patchwork:skill",
    id: "openfoam-case",
    name: "OpenFOAM case",
    description:
      "A CFD resistance analysis of a hull in OpenFOAM: a linked hull, the setup of its next run, and its runs. Reach for it to find a hull's resistance at a speed (or a sweep of speeds), double-body or with waves: link the hull, set the speed and how it floats, run it, read R_T and the forces. Runs (openfoam-run documents) are its results.",
    supportedDatatypes: ["openfoam-case", "openfoam-run"],
    toolPrefix: "openfoam",
    methods: METHODS,
    async load() {
      return await import("./interface.js");
    },
  },
];
