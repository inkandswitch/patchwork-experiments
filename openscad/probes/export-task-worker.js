// The built export task (dist/export-task.js) in a module worker, as a
// browser pool runs it: no DOM, the engine fetched beside the task. A stand-in
// repo holds the OpenSCAD document and keeps the file document it makes.
const SOURCE = `color("red") cube(10);
translate([15,0,0]) cylinder(h=5, r=3, $fn=32);`;
self.onmessage = async () => {
  try {
    const task = (await import("../dist/export-task.js")).default;
    const made = [];
    const handle = { doc: () => ({ title: "Probe", source: SOURCE }), heads: () => ["h"], on() {}, off() {} };
    const ctx = {
      repo: { find: async () => handle, create2: async (v) => (made.push(v), { url: `automerge:made${made.length}` }) },
      log: () => {},
    };
    const runs = [];
    for (const format of ["stl", "3mf"]) {
      const result = await task({ docUrl: "automerge:probe", format }, ctx);
      const file = made.at(-1);
      runs.push({ result, file: { name: file.name, mimeType: file.mimeType, isBytes: file.content instanceof Uint8Array, bytes: file.content.byteLength } });
    }
    self.postMessage({ ok: true, noDom: typeof document === "undefined", runs });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err?.stack || err) });
  }
};
