// Plugin metadata only. This module is evaluated in a worker and each entry is
// structuredClone'd, so: no functions except load(), and no imports but
// scene-params.js and agent-meta.js (plain data, themselves import-free).

import { SCENE_PARAMS } from "./scene-params.js";
import { METHODS } from "./agent-meta.js";

/**
 * Bump when the scene build makes different output from the same study and params.
 * 1: first.
 */
const SCENE_VERSION = 1;

export const plugins = [
  {
    type: "patchwork:datatype",
    id: "fea-study",
    name: "FEA study",
    icon: "Hammer",
    async load() {
      return (await import("./datatypes.js")).StudyDatatype;
    },
  },
  {
    type: "patchwork:tool",
    id: "fea-study",
    name: "FEA",
    icon: "Hammer",
    supportedDatatypes: ["fea-study"],
    async load() {
      return (await import("./tool/study-tool.js")).default;
    },
  },
  {
    type: "patchwork:datatype",
    id: "fea-run",
    name: "FEA run",
    icon: "Activity",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).RunDatatype;
    },
  },
  {
    type: "patchwork:tool",
    id: "fea-run",
    name: "FEA run",
    icon: "Activity",
    supportedDatatypes: ["fea-run"],
    async load() {
      return (await import("./tool/run-tool.js")).default;
    },
  },
  {
    type: "patchwork:datatype",
    id: "fea-part",
    name: "FEA part (kept)",
    icon: "Box",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).PartDatatype;
    },
  },
  {
    type: "scene:source",
    id: "fea-results",
    content: "built",
    name: "FEA results",
    icon: "Hammer",
    supportedDatatypes: ["fea-study", "fea-run"],
    params: SCENE_PARAMS,
    // reads the part and the results once and bakes colours: well under a second
    cost: "expensive",
    version: SCENE_VERSION,
    async load() {
      return (await import("./scene-source.js")).default;
    },
  },
  {
    // A study where it stands in a scene: "Analyse" on any object makes a study
    // of it, and a study's Open lays its panel over the scene with the part in
    // place to pick faces on (src/scene/edit.js).
    type: "scene:view",
    id: "fea-scene-edit",
    name: "FEA in a scene",
    async load() {
      return (await import("./scene/edit.js")).default;
    },
  },
  {
    // The datatypes' interface (agent/INTERFACES.md): the study for an agent, a
    // panel and code: make, report, link, set up, run, read results, stop.
    // Methods on a study take the study; results and stop also take a run.
    type: "patchwork:skill",
    id: "fea-study",
    name: "FEA study",
    description:
      "A finite element analysis (CalculiX) of one solid part: how much it bends and how hard it is stressed under the loads you put on it, or how it vibrates. Reach for it to check a part you can link: say how it is held and loaded, run it, read the figures. Runs (fea-run documents) are its results.",
    supportedDatatypes: ["fea-study", "fea-run"],
    toolPrefix: "fea",
    methods: METHODS,
    async load() {
      return await import("./interface.js");
    },
  },
];
