// Plugin metadata only. This module is evaluated in a worker and each entry is
// structuredClone'd, so: no functions except load(), and no imports but
// agent-meta.js (plain data, itself import-free).

import { AGENT_TOOLS } from "./agent-meta.js";

export const plugins = [
  {
    type: "patchwork:datatype",
    id: "lean",
    name: "Lean file",
    icon: "Sigma",
    async load() {
      return (await import("./datatypes.js")).LeanDatatype;
    },
  },
  {
    // a Lean file, or any text file (a .lean file synced by pushwork, say)
    type: "patchwork:tool",
    id: "lean",
    name: "Lean",
    icon: "Sigma",
    supportedDatatypes: ["lean", "file"],
    // Of file docs, the ones it is for. The host picks a tool by datatype
    // alone; the File tool reads this and hands a .lean file on to this tool.
    // Any other file still opens here through "Open with…".
    extensions: ["lean"],
    async load() {
      return (await import("./tool/lean-tool.js")).default;
    },
  },
  {
    type: "patchwork:datatype",
    id: "lean-check",
    name: "Lean check",
    icon: "ListChecks",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).CheckDatatype;
    },
  },
  {
    type: "patchwork:datatype",
    id: "lean-server",
    name: "Lean server",
    icon: "Server",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).ServerDatatype;
    },
  },
  {
    type: "patchwork:tool",
    id: "lean-server",
    name: "Lean server",
    icon: "Server",
    supportedDatatypes: ["lean-server"],
    async load() {
      return (await import("./tool/server-tool.js")).default;
    },
  },
  {
    type: "patchwork:datatype",
    id: "lean-project",
    name: "Lean project build",
    icon: "Boxes",
    unlisted: true,
    async load() {
      return (await import("./datatypes.js")).ProjectDatatype;
    },
  },
  {
    // a folder with a lakefile at its top, built as a Lean project
    type: "patchwork:tool",
    id: "lean-project",
    name: "Lean project",
    icon: "Sigma",
    supportedDatatypes: ["folder"],
    async load() {
      return (await import("./tool/project-tool.js")).default;
    },
  },
  // the same for an agent: write Lean, have it checked, read what Lean said (src/agent-tools.js)
  ...AGENT_TOOLS,
];
