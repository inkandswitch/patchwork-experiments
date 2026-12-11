# OpenSCAD

A `.scad` source editor and live 3D preview for Patchwork, powered by
[OpenSCAD](https://openscad.org) compiled to WebAssembly (OpenSCAD's own
nightly build, vendored). Everything runs client-side — there is no server
component and no CDN.

Ported from the spirit of [openscad-playground](https://github.com/openscad/openscad-playground),
scoped down to the essentials for a first version: a plain-text editor, a
render button (+ debounced auto-render), a 3D viewer, and an error/log
console. No bundled community libraries (BOSL2 etc.) yet, and a model's
parameters are set per placement in a scene, not in a panel beside the
editor — see "Possible follow-ups" below.

## How it works

- The `.scad` source lives in the document's `source` field and is edited
  collaboratively via CodeMirror + `@automerge/automerge-codemirror` (same
  approach as the `file` tool's text editor).
- **The engine ships with the package.** OpenSCAD 2026.11.20 (Manifold
  3.5.4), the official WebAssembly nightly, is vendored in
  `vendor/openscad-2026.11.20/` (`openscad.js` + an 11 MB `openscad.wasm`) and
  the build copies it, checksum-checked, into `dist/openscad-2026.11.20/`. The
  engine chunk resolves those files against its own URL
  (`src/render/engineFiles.ts`), so it loads wherever the package does, with
  no CDN. Why vendored, and how to update it: `vendor/README.md`.
- Rendering happens in a persistent Web Worker (`src/render/worker.ts`). One
  run of the engine (`src/render/run.ts`, shared with the export task) fetches
  and compiles the wasm once per thread, then for each run instantiates that
  compiled module afresh, writes the source to its in-memory filesystem, runs
  `callMain(["/input.scad", "--backend=manifold", "--export-format=off",
  "-o", "/model.off"])` (arguments built in `src/render/args.ts`), and parses
  the OFF there into triangles grouped by colour (`src/render/model.ts`).
- **Manifold.** Selected with `--backend=manifold`; CGAL is still OpenSCAD's
  default. On a plate with 64 holes and a row of spheres (`$fn = 48`), in
  Chrome against the vendored engine, CGAL takes ~52 s and Manifold ~0.26 s.
  (`--enable=manifold` is not a feature: OpenSCAD ignores it with a warning
  and renders with CGAL.)
- **One cache for the whole bundle.** `renderScad()` in `src/render/engine.ts`
  keeps the last 8 results, keyed by the source text plus each import's name,
  JSON and OpenSCAD source, and a request whose key is already rendering joins that render
  instead of starting another. The editor and the scene provider both call it,
  so with both open on a doc the source compiles once. Failures aren't cached
  (a crashed worker or failed engine download is worth retrying). A cache hit
  shows as "(cached)" in the editor's status line.
- The viewer draws the triangles as one three.js geometry with a group and a
  material per colour, under `OrbitControls`.

## Colours

`color()` shows in the viewer, in a scene, and in the 3MF download.

- The engine exports **OFF**, which carries an RGB(A) colour per face. (It
  can write 3MF too, but see below for why the tool writes its own.) On the
  Manifold backend colours survive CSG: the faces a coloured `difference()`
  cuts take the cutter's colour, as in OpenSCAD's own preview.
- OpenSCAD gives faces without `color()` its default colour, `#f9d72c`. Faces
  of exactly that opaque colour read as *uncoloured*, so a part with no colour
  keeps the viewer's grey (and the scene's default material) rather than going
  yellow. The cost: an explicit `color("#f9d72c")` reads as none too.
- **Download 3MF** is written by this tool (`to3MF` in `src/render/model.ts`):
  one closed mesh object (vertices shared across colours, so a slicer sees one
  solid), colours as core-spec `basematerials` with a `displaycolor` each, and
  a pid/p1 on every triangle. A model without colours has no materials; in one
  with some, uncoloured triangles get `#F9D72C`, as OpenSCAD's own 3MF export
  does, because the spec gives triangles of a coloured object no way to have
  none. lib3mf (OpenSCAD's `import()`) reads it back with the same triangles
  and colours.
- **Download STL** is the same triangles without colours.
- Both downloads are exports made as a task (see "Exports, as tasks" below).
- Alpha below 1 is kept: a translucent material in the viewer, `alphaMode:
  BLEND` in the scene's GLB, `#RRGGBBAA` in the 3MF.

## Exports, as tasks

**Download 3MF** and **Download STL** ask the person's pool (the Tasks
package, `tasks-next`) for an export: a task renders the document as it is
now, writes the file, keeps it as a file document (`@patchwork.type` `file`,
`name`, `extension`, `mimeType`, `content` bytes) and returns its url; the
editor then downloads that file. The agent's `openscad_export` tool (the `export` method of the package's `openscad-doc` interface) asks for
the same task under the same key, so a person and an agent exporting the same
version get the same file.

- **The task** is `src/export/task.ts`, built as `dist/export-task.js`, beside
  the engine in `dist/<ENGINE_DIR>/`. It runs the engine in its own thread
  (`src/render/run.ts`), with no DOM, so any of the person's pools can take it:
  a browser's worker fetches the engine, a Node machine reads it from its copy
  of the package. It takes `{docUrl, format: "stl" | "3mf", heads?,
  importHeads?}`; given heads (the document's, and each import's by its url),
  it waits up to 60 s for that version to reach its machine and renders
  exactly it. It returns `{url, name, format, bytes, triangles, heads,
  warnings}`.
- **The key** is `openscad-export:<doc url>:<format>:<hash of the heads>`
  (`src/export/client.ts`): asking again for a version whose export is under
  way waits for it, and an edit (to the document or an import) is a new export.
- It fails, and makes no file, when the render fails or the model is empty.
  A run taken again elsewhere makes a second file document, which nothing
  references.
- Without the Tasks package, the buttons write out the model already shown,
  in the page, as before.

### For agents

Call `openscad_export` with `{url, format: "stl" | "3mf"}` (`url` defaults to
the session's document; the method receives the document's handle). It exports the
document as it is now and returns the file document's url, which is in no
folder: link it where the person wants it. To ask from a tool you write, use
the Tasks client's `doWork` with `importUrl` the package's
`dist/export-task.js` and the input above.

## Importing data from other Automerge documents

Drag any Patchwork document onto the "Imports" bar above the editor to make
its data available inside your `.scad` source as JSON.

- Dropping a doc adds `{name, docUrl, label}` to `doc.imports`. `name` is a
  sanitized, deduped identifier derived from the doc's title (click it to
  rename).
- Each imported doc is resolved once via `element.repo.find()` and kept live
  (`src/importResolver.ts`). On every render it is reduced to plain JSON
  (dropping any `@`-prefixed Patchwork metadata keys) and written into the
  WASM engine's virtual filesystem as `/imports/<name>.json`.
- A render waits for imports that are still loading (up to 5 s, like the scene
  host), so opening a doc doesn't first compile with `{}`, flash an error, and
  compile again. An import that fails to load, or takes longer than that,
  binds to `{}`.
- A failed `repo.find()` is retried with backoff (1 s, 2 s, 4 s, … up to 30 s)
  for as long as the import is attached; when the doc arrives, the editor
  re-renders.
- A generated binding — `<name> = import("imports/<name>.json");` for every
  active import — is joined onto the first line of your source before
  compiling, so `<name>` is just a normal variable by the time your code runs
  (see the
  [OpenSCAD JSON import docs](https://en.wikibooks.org/wiki/OpenSCAD_User_Manual/Importing_Geometry#Importing_JSON)
  for the resulting object/array shape and dot-access semantics). `import()` of a
  `.json` file is standard in this OpenSCAD; no feature flag.
- Imports are live: editing the source doc re-resolves and re-renders
  automatically, same as editing the `.scad` text itself.
- The bindings share your first line rather than getting one of their own, so
  reported error and warning line numbers are the lines in your source.

### Including a linked document: `include <x.scad>` and `use <x.scad>`

A linked document can also be OpenSCAD source. `include <register.scad>` and
`use <register.scad>` read the import named `register`, live, and a file
document named `parts.scad` is found by `include <parts.scad>` whatever its
import is called. Imports are the only place these paths resolve: an include
names an attached document, never a file in the folder.

A linked document's source is, in order:

1. what its datatype gives for `asSource(doc, "scad")`: the plugin registry is
   asked for the datatype named by the doc's `@patchwork.type`, and if its
   implementation has `asSource` and it returns a string, that is the source
   (anything else, or an error, moves on or is reported);
2. a file document's text;
3. otherwise nothing, and an include of it fails with a message naming the
   import and why it has no OpenSCAD source (for instance, its datatype has no
   `asSource`, or it is a binary file).

OpenSCAD documents give their own source this way, so one OpenSCAD document
linked into another is a library: `use <brackets.scad>` makes its modules and
functions available without running its top-level geometry, and `include`
runs it too.

Every import is still bound as JSON as above, whether or not it has source.

`asSource` is called as `asSource(doc, "scad", {for: <this document's URL>})`,
in the editor and in the scene build alike. A datatype that records the results
of models (an assumptions register) uses `for` to leave out the results this
document computes itself. So `include <register.scad>` is safe in a model whose
results the register records: the include does not redefine the model's own
results, which would make OpenSCAD evaluate them at the include's position and
leave them `undef`. An implementation that ignores the third argument still works.

An include that matches no attached document fails the render (OpenSCAD itself
only warns, and carries on with every name undefined) with a message that says
how to attach it: drag the document onto the Imports bar above the editor, and
name it for the include (`register` for `<register.scad>`).

An edit inside an included document re-renders, in the editor and in a scene.
The render cache key includes the included source, so a changed register never
shows a stale render.

#### For agents

To use a document's data as OpenSCAD source (the assumptions register, say):

1. Attach it: add `{name: "assumptions", docUrl: "<its automerge url>",
   label: "Assumptions"}` to the OpenSCAD doc's `imports` with doc_edit. The
   name is what the include uses: `<assumptions.scad>` reads the import
   `assumptions`.
2. Write `include <assumptions.scad>` (variables and modules in scope) or
   `use <assumptions.scad>` (modules and functions only) in the source. Don't
   paste the register's lines into the CAD file: the include is live.
3. Its values are also available as JSON, `assumptions.<key>`, with no include.

A render that says `matches no attached document` means step 1 is missing; one
that says `has no OpenSCAD source` means the document's datatype can't be
written as OpenSCAD, so use the JSON binding instead.

## From the model to its source

Hover over the model and it names the part under the pointer: the innermost
of **your** modules that placed it (`cell`), then the shape and line that made
that face (`cube, line 2`). Click it and:

- the part is washed in the accent, and the piece you clicked is outlined
  (one line of code inside a loop makes many pieces: six cells, say);
- the call that made it is selected and marked in the code;
- a trail of the calls that placed it shows under the view, outermost first
  (`battery_module 18 › cell 13 › cube 2`), each a link to its call, with a
  link to where the module is defined. Escape (or ×) clears it.

See-through surfaces are passed over for whatever opaque one is behind them,
as your eye does, so clicking a cell inside a translucent enclosure picks the
cell; Alt-click picks the surface in front. Going the other way, the code's
cursor lights the parts the call under it made.

Name your modules well and these are your labels: the scene's model names
each part's node after them, and the document's last run lists them. A shape
drawn directly in a module is labelled with that module (busbars drawn inline
in `module_detail()` are "module_detail"); wrap them in `module busbars()`
and they're "busbars".

**How.** OpenSCAD's render merges everything into one mesh with a colour per
face and no record of what made it, so the worker renders twice
(`src/render/sourceMap.ts`). The first render is the source as written: what
you see, download and print. Once it's out, a second render runs on a
*labelled* copy, in which:

- every call of one of your modules gets `let($_sm = <path + this call>)`
  in front, so the chain of calls rides down OpenSCAD's dynamic scope (and
  through `children()`);
- every shape (`cube`, `cylinder`, extrusions, `hull`, `minkowski`, mesh
  `import`, …) also echoes its path and is painted `color(<id of the path>)`;
- every `color()` becomes an empty `let()`, because the outermost colour wins
  and would paint over the ids.

Nothing else changes, and the helpers go on the first line, so geometry and
line numbers are the original's; linked libraries are labelled too. A colour
carries 24 bits through the Manifold render exactly, and the echoes say which
path each id stands for. The labelled faces are matched to the real render's
by their corners (all of them, in practice; a face that doesn't match takes
the label of the face its centre lies on). A call is found only where
OpenSCAD's grammar allows a module call (outside parentheses and brackets, not
in an assignment or function body), so a function call like
`import("x.json")` in an expression is never taken for one.

The second render never holds up the model, never fails it (its map is
simply missing), and is skipped when a newer render is waiting, so typing
isn't slowed. On the battery-pack model it takes as long as the first
(~170 ms) and matching takes ~10 ms.

## The last run, kept in the document

After each render the editor keeps the run in the document as `lastRun`
(`src/lastRun.ts`): when it ran, the document's heads it rendered, whether it
worked, how long it took, and OpenSCAD's console (ECHO, WARNING and ERROR
lines; the engine's start-up noise left out; at most 2000 lines). Other tools
read it instead of running OpenSCAD: an assumptions register reads
`echo(name = value);` (or `echo("name", value);`) lines as the model's results,
and knows from `heads` which version of the code gave them.

Its `parts` list what made the model (see "From the model to its source"):
per part, its label, its chain of calls as `name:line` (outermost first; a
library's with `file:` in front), its triangles and its bounding box in the
model's units, biggest first, at most 200. It's what a click shows, for
agents and other tools.

It is written only when what was rendered, whether it worked, what it
printed or its parts changed, so several open editors rendering the same thing write once,
and saving it doesn't trigger another render. Scenes render without writing;
open the editor (or a scene's Edit, on a placement that sets none of the
model's parameters) to run it.

## In a 3D scene

The package also registers a `scene:source` provider, `openscad-model`, so an
OpenSCAD doc can be dropped into a Patchwork scene (the `scene` package). It
lives in `src/scene/`:

- The plugin entry in `src/index.ts` is plain data apart from `load()`,
  because the scene host reads the `plugins` array in a worker. `build()`
  itself runs on the main thread, and the render engine it calls starts its
  own worker for OpenSCAD.
- `build()` runs the same engine as the editor (same worker, same cache, same
  import binding: each `doc.imports` entry is fetched with `repo.find()` and
  bound as JSON and, when it has OpenSCAD source, made includable (see
  above); an unavailable one binds to `{}` with no source, and the host
  retries dependencies that haven't loaded) and encodes a GLB with flat per-face
  normals: one mesh, one primitive per colour, uncoloured triangles without a
  material. OpenSCAD is Z-up and unitless; the `unit` param
  (default millimetres) scales to metres and `(x, y, z)` becomes `(x, z, -y)`
  for glTF's Y-up.
- The provider keeps no cache of its own; the engine's shared cache means
  changing `unit` re-encodes without running OpenSCAD again, and a render the
  editor already did is reused.
- `cost: "expensive"` (a source edit re-runs OpenSCAD), while the `unit` param
  is `cheap`. The host clamps params to their spec before `build()`.
- `params(doc)` adds the model's own parameters to `unit` (see below).
- `fingerprint()` hashes the source and the import bindings (name, doc url),
  not the title, so renaming never rebuilds. It describes the inputs only.
- `version` (4) is bumped whenever `build()` would make different output
  from the same doc and params. Renders built by another version (or by none)
  go stale once; don't change the `scad1:` fingerprint prefix for that.
- `dependencies()` lists the imported docs (once each, not transitively,
  since imports are bound as plain JSON or as one source file each), included
  ones among them. The scene host records their heads
  next to the source's, so an edit *inside* an imported doc rebuilds too.
- `src/scene/glb.js` is a copy of the scene package's encoder. Don't edit it
  here; copy a newer one over it.

The worker URL is resolved against the engine chunk (`import.meta.url`), not
the page, so it works when the scene loads this provider. If the bundle is on
a different origin from the page (a dev server), the engine fetches the
worker and starts it from a blob URL, since `new Worker()` refuses
cross-origin scripts.

### A model's parameters, per placement

A model's top-level variables are settings of each placement of it, the way
OpenSCAD's Customizer reads them (`src/parameters.ts`). The scene's inspector
shows them under the model's own names, and two placements of one document
can be two sizes of the same part without the source changing.

```scad
width = 40;        // [10:100]
wall = 1.6;        // [0.8:0.4:4]
style = "plain";   // [plain, fancy:With a rim]
lid = true;
label = "Lid";

/* [Hidden] */
eps = 0.01;

module box() { … }   // nothing after the first { is a parameter
```

- A parameter is a top-level `name = value;` whose value is a number, `true`
  or `false`, or a string without escapes, before the first `{`. A computed
  value isn't one, nor is a name the source sets twice.
- A comment after it on its line says what it takes: `// [min:max]` or
  `// [min:step:max]` (a slider's range), or choices, `// [a, b, c]`, each
  optionally `value:Label`. One the value itself doesn't fit is ignored.
  Without one a number is free, stepped by the precision it is written to.
- `/* [Hidden] */` hides what follows it, until the next `/* [Section] */`.
- Vectors, descriptions and section names are not read.

They are the provider's `params(doc)`, under the keys `var.<name>` (so a
variable called `unit` is not the provider's `unit`), with the source's values
as their defaults. `build()` hands the engine a `-D name=value` for each one a
placement sets to something else (`definesFor`), and none otherwise: an
unchanged placement is exactly the editor's render, and shares its cache.
Every definition is of one of the source's own parameters and is written out
from a value of that parameter's kind, so no text from a placement's params
reaches the engine as source. The build's notes say what was set
(`set here: width=62`).

The source stays the default: change `width = 40` to `50` and every placement
that hadn't set it follows; one that had keeps its own. Remove a variable and
what placements stored for it does nothing.

Editing in place (below) draws the placement being edited, with its settings.
A render so set is the placement's, not the document's own run, so it isn't
kept as the document's last run; and Download is of the document as written.

### Editing it in place

The package also registers a `scene:view`, `openscad-scene-edit`
(`src/scene/editTool.tsx`): the model's **Open** (the scene's `open: true`
convention: the inspector's header button, the object's menu, a double-click
or Enter, in Edit). It puts a hand on the scene's stack, hides the object's
built GLB from this viewer, lays this package's editor over the scene
(`OpenscadEditor` with `hosted`: toolbar, imports, code and console, no 3D
view of its own) and draws each of its renders in the object's place with
the scene's own three.js, a mesh per colour part as the built GLB has them
(none: the body grey), in the object's frame and its build's `unit`
(`src/scene/hosted.ts` `modelFrame`, the GLB's own turn, from `axes.ts`). Every write goes
on the scene's undo through its `edits` service (`hostedHandle`), leaving
Patchwork's `@` keys out; without the service it writes directly. Escape
leaves (a focused code field takes its own Escape first).

Clicking the drawn model picks a part as in the editor's own view: the trail
shows above the console, the call is marked in the code, and the part is
washed in the accent in the scene. The hand hit-tests the meshes it draws
itself, so this needs nothing from the scene's kernel; a click that misses
the model goes on to the scene.

The built GLB has a mesh and node per part, the node named by the part's
label with `extras.source = {label, chain, at}` (`at`: the call in the
document's own source, `{line, col, from, to}`); triangles no part claims go
in a last node named `OpenSCAD`. Without a source map it is one mesh.

## Possible follow-ups

- A parameters panel beside the editor, and exports with a placement's
  settings (parameters are read, and set per placement in a scene; see "A
  model's parameters, per placement"). Vector parameters, descriptions and
  `/* [Section] */` names as groups.
- Basic `.scad` syntax highlighting in the editor.
- Bundled community libraries (BOSL2, MCAD, ...).
- Fonts, so `text()` works: the engine bundles none ("Can't get font").
- Export to STEP/OFF too.

## Develop

```bash
pnpm install
pnpm build            # build dist/
pnpm test             # OFF -> model -> GLB/3MF/STL, fingerprint, dependencies, render cache, import retries, the export task on the real engine
pnpm build && node probes/probe-server.mjs . 4456   # then open /probes/export-task-probe.html: the built task in a module worker
node probes/real-export.mjs <openscad package url> <tasks package url>   # published packages in real Patchwork: agent + Download exports through a pool
pnpm typecheck
npx vite build -c probes/harness/vite.config.ts && node probes/source-map.mjs  # hover, click, trail, in Chrome
```

## Sync to Patchwork

```bash
pushwork init .       # first time only
pnpm sync             # vite build + pushwork sync (`pnpm push` is an alias)
pnpm register         # register module (needs $MODULE_SETTINGS_DOC_URL)
```
