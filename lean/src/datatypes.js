// The datatypes. A Lean file is made from the "new document" menu; its check
// and a daemon's inbox are made by the tool and the daemon (unlisted).
import { initLean } from "./protocol.js";

const titled = (fallback) => ({
  init(doc) {
    doc.title = fallback;
  },
  getTitle(doc) {
    return doc.title || fallback;
  },
  setTitle(doc, title) {
    doc.title = title;
  },
});

// Shaped like a `file` doc (name, extension, mimeType, content), so the
// file tool, pushwork and anything else that reads text files read it too.
export const LeanDatatype = {
  init(doc) {
    initLean(doc);
  },
  getTitle(doc) {
    return doc.name || "Untitled.lean";
  },
  setTitle(doc, title) {
    doc.name = title;
  },
  markCopy(doc) {
    doc.name = `Copy of ${doc.name || "Untitled.lean"}`;
    // a copy is checked afresh: the check belongs to the original
    if (doc.lean) delete doc.lean.check;
  },
};

export const CheckDatatype = titled("Lean check");
export const ServerDatatype = titled("Lean server");
export const ProjectDatatype = titled("Lean project");
