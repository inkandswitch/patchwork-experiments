# fea

Finite element analysis for parts in Patchwork, with
[CalculiX](https://www.calculix.de) as the solver and [gmsh](https://gmsh.info)
as the mesher. Link a part from any tool that makes geometry, say how it is
held and what pushes on it by pointing at its faces, send it to any machine
with gmsh and CalculiX, and see where it is stressed and how it moves: on the part
in the study, or in a scene.

```
pnpm install && pnpm build && pnpm test
```

## Quick start

1. **gmsh and CalculiX**, on the machine that will solve.
   - macOS: `brew install gmsh`, then `daemon/install-calculix.sh`, which
     builds `ccx` 2.23 from its published sources into
     `~/.patchwork-fea/calculix` (a few minutes; it needs `brew install gcc`
     for gfortran, and cmake).
   - Debian or Ubuntu: `apt install gmsh calculix-ccx`.
2. **The host**, on that machine: `daemon/start.sh --new-queue "FEA on my
   Mac"`, with `TASKS_HOST` naming the tasks package's Node host and
   `FEA_PACKAGE` this package's automerge url (below, *Where it runs*). It
   prints a **queue** link; start it again with `--queue <that link>`.
3. **A study.** New document → "FEA study". On the left its panel, on the
   right the part.
   - **Part**: drop a model on it or paste its link. It is measured and split
     into faces.
   - **Material**: one from the list, or your own numbers.
   - **Supports** and **Loads**: click a face on the part, then *Fix it* or
     *Push on it*; or add one and click the faces it is on.
   - **Server**: paste the queue link (the browser remembers the last one).
   - **Run**. The study turns to **Results**: the run's stages as they go,
     then its figures, and the part drawn moved and coloured by stress.
4. **In a scene.** Right-click any object while editing → *Analyse (FEA)*: a
   study of it appears beside it and opens there, its panel over the scene.
   Or drag a study into a scene: it draws the selected run's results.

## What it registers

| type | id | what |
|---|---|---|
| `patchwork:datatype` | `fea-study` | "FEA study": a part link, a setup, a server, the runs it has made |
| `patchwork:tool` | `fea-study` | the panel (setup, results) beside the part in 3D |
| `patchwork:datatype` | `fea-run` (unlisted) | one analysis, frozen when asked for; the run's code writes its progress and results |
| `patchwork:tool` | `fea-run` | how it went, what it found, what was asked |
| `patchwork:datatype` | `fea-part` (unlisted) | the part as a study keeps it: its surface and its faces |
| `scene:source` | `fea-results` | a study (or a run) as a GLB: the part moved and coloured, its supports and loads marked |
| `scene:view` | `fea-scene-edit` | *Analyse (FEA)* on an object, and a study's *Open*: its panel over the scene, the part in place |
| `patchwork:skill` | `fea-study` | the study's interface for an agent, a panel and code: `fea_study`, `fea_report`, `fea_link`, `fea_setup`, `fea_run`, `fea_results`, `fea_stop` (below, *For agents*) |

## The part

Link the solid itself: an OpenSCAD model, a CAD model, an STL or GLB file,
any document a geometry reader can build, or an object's render from a scene
(`src/part/acquire.js`). Geometry readers are registered as `scene:source`,
the scene package's name for them; nothing here needs a scene beyond that
name. A part is read in its render's frame: **y is up, lengths are metres**,
so results lie exactly on the part wherever it is drawn. The analysis is SI
throughout.

`src/part/faces.js` welds the triangles, winds them all outward, takes the
largest closed shell as the solid (saying so if there are others), and
refuses, in words, a surface that isn't closed.

**Faces** are what you point at. The rule:

1. Triangles lying in one plane are one flat (grown from the largest
   triangle against its plane, so a gentle curve can't creep in facet by
   facet).
2. Flats and lone triangles meeting at under 30° are joined, except a flat
   with something six times smaller. So a cylinder's many equal strips are
   one face, and a fillet's, while the flat a fillet runs into stays its own
   face though no edge parts them.

Faces are numbered by where they are, so the same part read twice numbers
them the same. A round face knows its radius.

**Kept with the study** (`src/part/kept.js`). A support says "faces 3 and
7", so what face 7 is must not move under it. The split is made once, when
the part is linked or read again, and kept as data in a `fea-part` doc: the
welded surface (binary STL, Float32) and each triangle's face. A study opens
from that alone; a run freezes a copy; the run meshes exactly those
triangles under exactly those numbers. A later version of the rule changes
nothing already kept.

When the model changes, the study says so, and **Read again** splits it
afresh and carries each support's and load's faces over to the faces that
are still alike (flat or not, facing within 10°, within a fiftieth of the
part's size of the same place, within a tenth of the same area). What has no
like is dropped, and named.

## The setup

`src/setup.js`. **Every quantity is one value with its unit**, as given:
`{ "value": 2, "unit": "kN" }`. Nothing stores one converted and nothing
reads a bare number as one; choosing another unit in the form converts the
value, so the quantity stays what it was.

- **Material**: Young's modulus, Poisson's ratio, density, and a yield
  strength (or none). Linear, elastic and the same in every direction: that
  is all this models. `src/materials.js` has a starting list.
- **Supports**: *fixed* (held every way) or *sliding* (held along its flat
  face's normal only: also a mirror plane of a symmetric part).
- **Loads**: a *force* (a total, in a direction, spread evenly over its
  faces), a *pressure* (square onto its faces everywhere, round a curve
  too), *gravity*.
- **Mesh**: coarse, medium, fine or a length. A preset follows the part:
  about its thinnest dimension, never coarser than a twelfth of its length.
  Round faces get elements small enough to follow them (12, 16 or 24 round a
  full circle). Ten-node tetrahedra unless asked otherwise.
- **Analysis**: *static* (stress and deflection under the loads) or *modal*
  (the ways it rings, and their frequencies).

Both the tool and the run's code read a setup through `normalizeSetup`;
`readiness` says what stands between a setup and a run, each a sentence
saying what to do.

## A run

`daemon/runner.mjs`, in five stages, each shown as it goes:

1. **Read the part** frozen in the run.
2. **Mesh it** (`src/solver/gmsh.js`). The part's surface goes to gmsh as a
   mesh whose triangles carry their face's number, and gmsh builds its
   geometry from exactly those faces, so the volume mesh's skin is split
   along the part's faces by construction: a load on face 7 lands on the
   mesh triangles of gmsh's surface 7, with nothing matched up afterwards.
   A face gmsh can't lay out that way (one that closes on itself with no
   edge: a ball) makes it split the surface its own way instead, and the
   skin is matched back to the faces by position; the run says which
   happened. gmsh's surface mesher gives a slightly different mesh each time
   it runs (measured: node counts within 2%, the stress at a hole within 5%
   on a medium mesh), so each machine keeps every mesh it makes, under a
   digest of the surface, the script and gmsh's version, and a run of the
   same part at the same size takes the kept one: two load cases on one part
   are compared on one mesh, and a study run twice gives the same figures.
3. **Supports, loads and the solver's input** (`src/solver/loads.js`,
   `deck.js`). Every face load becomes forces at nodes, integrated over each
   skin triangle (∫ Nᵢ t dA), so every kind of load takes one path and its
   total is exact: a force's nodal forces sum to the force asked for. A
   sliding support is a plain condition where its normal is an axis, else an
   equation n·u = 0 at each node.
4. **Solve** (CalculiX).
5. **Read the results** (`src/solver/frd.js`, `post.js`): the figures, and
   the mesh's skin with stress and displacement at its points, kept in a
   doc of its own (cut into segment docs above 4 MB, as openfoam's are).

### What the figures are

Highest von Mises stress and where; the stress all but the top 1% of nodes
are under (far below the highest: the peak is a small spot); the safety
factor (yield over the highest stress); the largest movement and where; what
each support carries; what each load applied, as it landed on the mesh; mass
and volume; the mesh; where and with what it ran. Each says how it was made
(`src/results.js` reads them for the agent's table too).

A support's reaction is everything it carries: CalculiX's total for its
nodes plus whatever load sits on those very nodes (a share of the weight),
which goes straight into the support and isn't in that total.

### Checks every static run makes

- **Forces balance**: the supports' forces against the loads.
- **Energy against work**: the strain energy CalculiX adds up from its
  stresses, against the work the loads did by its displacements. The same
  number two ways; a run where they differ by more than 0.1% **fails**
  rather than report figures. (They agree to 10⁻⁷ on every right answer
  measured.)

And it says, in the results, what a person should know before trusting
them: it moved more than a few percent of its size (the analysis assumes
small movements); it is past yield; the peak is at a support (where it
climbs without limit as the mesh refines); elements are badly shaped.

### Checked against theory

`node probes/validate.mjs`: through the real runner, gmsh and CalculiX
(2.23, this Mac, 2026-11-24), medium mesh:

| case | figure | got | theory | off |
|---|---|---|---|---|
| steel cantilever, 100 × 10 × 10 mm, 100 N across its tip | tip deflection | 200.63 µm | 201.53 µm (beam theory with shear) | 0.45% |
| | wall reaction | 100.0000 N | 100 N | 0 |
| plate with a hole, pulled | stress at the hole | 15.99 MPa | 15.67 MPa (Howland's finite-width factor) | 2.0% |
| block pressed on top, sliding on three faces | shortening, stress, floor reaction | exact | p H / E, p, p A | < 10⁻⁵ |
| the same block at an odd angle (sliding by equations) | the same | exact | the same | < 10⁻⁵ |
| bar hung under its own weight | stretch | 7.654 nm | ρ g L² / 2E = 7.698 nm | 0.57% |
| | support carries | 6.1586 N | its weight, 6.1586 N | 0 |
| cantilever, modal | first bending frequency | 812.97 Hz | 815.38 Hz (Euler–Bernoulli) | 0.30% |
| ball (one face with no edge) | meshed the second way; support carries its weight | 2.4673 N | 2.4673 N | 0 |

Timings, same machine, through the sync server: a 14,000-node plate in 2 s
from pressing Run to results on another peer; 71,000 nodes in 21 s; 89,000 in
23 s.

## The solver runs its equations on one thread

Measured here (`node probes/threads.mjs`, an M4): a ccx 2.23 built with
SPOOLES' multithreaded solver, as Homebrew's formula and CalculiX's own
`Makefile_MT` build it, gave **a wrong answer in 9 runs of 30** of one small
static job with the solver on 8 threads. Displacements were off by up to
98%, with no error. With the solver on one thread and the rest of ccx on 8:
0 of 30. So `daemon/install-calculix.sh` builds the serial solver only, the
runner sets `CCX_NPROC_EQUATION_SOLVER=1` whatever ccx it is given, and the
energy check above stands behind both. Assembling the matrix and working out
the stresses still use every core. Run the probe on a new machine before
trusting more.

## Where it runs

A run is a task asked of a task queue (the tasks package's system): the
study's **Server** field holds the queue's link, and a tasks host on a
machine with gmsh and CalculiX serves it, running `daemon/run-task.mjs` from
this package's directory for each run. Nothing listens on a port: the host
is an automerge peer on the same sync server Patchwork uses, so moving the
work to a bigger machine is a matter of starting the host there and pasting
its queue link.

```
TASKS_HOST=…/tasks/dist-node/host.mjs FEA_PACKAGE=automerge:<this package> \
  daemon/start.sh --new-queue "FEA on …" | --queue automerge:…
                  [--jobs N] [--cores N] [--max-nodes N] [--name "…"]
                  [--gmsh …] [--ccx …] [--state ~/.patchwork-fea] [--sync wss://…]
```

- **One host to a queue.** Each machine keeps its own meshes, so runs of one
  part at one size share a mesh only when one machine runs them all.
- **State** (`--state`): `host/` (the host's documents and its pool's id),
  `runs/<id>/`: each run's surface, mesh, solver input (`job.inp`) and
  CalculiX's own results (`job.frd`, which cgx and PrePoMax open), and
  `meshes/`, the meshes kept for reuse. About 10–30 MB a run; nothing
  clears either.
- **gmsh and CalculiX** are looked for at the start of every run
  (`daemon/tools.mjs` says where); a run on a machine without them fails at
  once, saying which is missing.
- **Largest mesh**: `--max-nodes` (250,000). CalculiX's direct solver holds
  the whole factorised matrix in memory. A run that would be far over is
  refused before meshing, with the size it would have been.
- **Runs at once**: `--jobs` (1), oldest first.
- **Run is refused** while nobody is heard serving the study's queue (each
  host says so on the queue every two seconds; the study shows who).
- **Cancel** records a stop in the run's task: a run that waits never
  starts; a running one has its program and every process under it killed
  at once, and its run doc says cancelled.
- **The host stopping** (SIGTERM, a restart) kills the program likewise; the
  run doc says the machine stopped. The task is taken up again when the
  host comes back, and its code then fails it without solving: a run is
  never solved twice without anyone asking. A run's code that finds an
  earlier run still open (another machine may be running it) doesn't solve
  either, and leaves the run doc to that run.
- It holds off idle sleep on macOS while a run is active, and only then.

### The protocol

`src/protocol.js`, shared by the tool and the run's code. Who writes what
never overlaps:

| doc | people write | the run's code writes |
|---|---|---|
| study | everything | nothing |
| part | whole, once, when it is read | nothing |
| run | `task` (once, when it is asked for) | status, stages, mesh, summary, layers, recipe, notes, error |

What becomes of a run's task (waiting, running, stopped, failed before its
code wrote anything) is read from the task, and the status a person sees is
`shownRun(run doc, task)`; nobody writes the run doc to say it.
The Tasks package's client asks, cancels and reads the queue, and makes the
run's task code around the runner. This package carries no copy of it: the
study tool, the run tool, the agent's tools and the scene source ask the
plugin registry for the library `tasks-next`, and so does a run's code, in a
pool, which always has it. Where the Tasks package isn't installed, the study
and run tools say so and carry on once it arrives; the agent's tools refuse,
saying so; a scene's build of an FEA source waits for it and says nothing,
since a build has no place to say why.

A run doc is made when you press Run, with the setup and the kept part
frozen into it, so every run records exactly what was analysed. It also
keeps the tool that asked, where and with what it ran (host, CalculiX and
gmsh versions, this package's git commit), and its recipe: the gmsh script and
the solver's input with its long lists cut short, plus a digest of the whole.

## In a scene

- **The source** (`src/scene-source.js`, `scene-build.js`). A run shows
  itself; a study shows its selected run if that has finished, else its
  newest finished run, else the part it keeps with its supports and loads
  marked. Params: colour by stress or displacement (or plain), drawn moved
  (exaggerated, as it really moves, or not), which mode of a modal run, the
  marks. The result's mesh carries the scene's `extras.legend`; the marks
  are on their own layers.
- **Analyse and Open** (`src/scene/edit.js`), both the editor's verbs.
  *Analyse (FEA)* on any object makes a study whose part is the object's
  own render (exactly what the scene shows), stands it beside the object and
  opens it. A study's *Open* puts a hand on the scene's stack, hides the
  study's built GLB from this viewer, lays the study's panel over the scene
  and draws the part in place with the scene's own three.js; a click on the
  part there is the panel's (a face picked), everything else passes to the
  scene. Escape puts it down.

The panel is one piece of code (`src/tool/study-panel.js`) talking to a 3D
view through a small interface; the study's own viewport and the scene's
stage both implement it, and both draw with `src/view/part-view.js`.

## For agents

The package registers one interface, a `patchwork:skill` for `fea-study` and
`fea-run` (agent/INTERFACES.md; `toolPrefix: "fea"`, so its methods are the
tools below). `src/agent-meta.js` holds the methods' descriptions and schemas,
`src/interface-docs.js` the documentation, `src/interface.js` the code over the
executors in `src/agent-tools.js`; `src/interface-contract.js` is a copy of the
agent's contract, which `src/interface.test.js` holds the declaration to. A
method on a document takes its `url` (the agent defaults it to the session's
document); `fea_results` and `fea_stop` also take a run. They
call the same model the study tool's controls call (`src/study-model.js`), so
an agent never drives the page, and what it can do a person can do in the
study, and the other way round. Inputs are things other tools produce:
automerge: URLs, quantities with their units (`"250 N"`,
`{ "value": 2, "unit": "MPa" }`; a bare number is refused), and the face
numbers and ids `fea_report` lists. Directions are in the part's frame, where y
is up. A value out of range or unknown is refused with what's allowed, never
clamped; a refused call writes nothing. Every write is a change whose message
names the agent session.

| tool | does | a person does it with |
|---|---|---|
| `fea_study` | *create*: makes a study (filed in `folder`), linking `part` and `server`, and reports it | the new-document menu, then the Part section (drop or paste a model) and the Server box |
| `fea_report` | *read*: the part's size, volume, mass in the material, whether it is a closed solid and whether the model changed; every face by number with what it is (flat or round, its size, which way it faces, its area and centre; the largest 60, or `faces: "all"`, or those `facing` one way); the material, supports and loads with their ids, the mesh and about how many nodes, the server, and what blocks a run | the study panel itself, pointing at a face |
| `fea_link` | *change*: links `part` (or unlinks it with null), `reread`s it, sets `server`, `select_run`, `forget_runs`, `title`; then reports as `fea_report` does | the Part section (Read again, Unlink), the Server box, the runs list (choose a run, ×) |
| `fea_setup` | `analysis`, `modes`, `material` (a list id or E, ν, density, yield with units), `mesh` (`size` a preset or a length, `order`), `add_support` / `update_support` / `remove_support`, `add_load` / `update_load` / `remove_load` on face numbers. Several changes in one call are checked first and written as one change, or not at all | the Material and Analysis sections, Supports and Loads (+ Fixed, + Sliding, + Force, + Pressure, + Gravity, Pick faces, Fix it / Push on it / Pressure on it, ×), the Mesh section |
| `fea_run` | freezes the setup and the part into a new run in the server's queue | Run |
| `fea_results` | one Markdown table of `runs`, or of the study's runs (the latest 40; called on a run, that run), then each finished run's figures and notes, and why any failed | the Results tab: the runs list, the figures and notes |
| `fea_stop` | cancels `runs` (or the run it is called on) that haven't finished | Cancel |

**Waiting.** A run's state is the small top-level field `status` of its
document: `queued` → `meshing` → `solving` → `post` → `done`, or `failed`, or
`cancelled`; only the machine running it writes it. A run cancelled before
it started, or whose machine never finished it, can stay `queued` there;
`fea_results` says what became of it. `fea_run` returns the run and the
exact watch, e.g. `doc_watch { url: "automerge:…", path: ["status"], match: "done|failed|cancelled" }`,
then `fea_results { runs: [...] }`. It says about how many nodes the mesh will
be; a run is refused, not queued, while nobody is heard serving the queue.

`fea_study`, `fea_report` and `fea_link` are `where: "host"` (linking a part
can take the page's geometry readers); the other four need only documents
(`where: "worker"`). `fea_study`, `fea_report` and `fea_link` are what one
`fea_study` tool was before the interface: it made a study and changed or
reported an existing one; a method is one kind, so that is now three.

## Tests and probes

`pnpm test` (vitest): the units; the part (welding, winding, faces on boxes,
cylinders, a plate with a hole, a filleted block, a ball); what is kept and
how faces carry over; gmsh's input and output; the mesh (its skin closed,
outward and on the right faces, for four- and ten-node tetrahedra); the
loads (totals exact, nothing on a ten-node triangle's corners); the solver's
input; CalculiX's output, from real files; the figures and their notes; the
setup; the protocol; the run's task code (its runner given this machine,
the echo, missing tools) and the runner told to stop, with its processes
gone; the drawing and the scene's GLB; the agent's tools over a
fake repo. Where they need the Tasks package's client they have a stand-in
(`src/test/tasks-stand-in.js`); the probes use its real build, the one
`TASKS_HOST` names or `../tasks`.

Probes (need gmsh and CalculiX, or Chrome):

- `node probes/validate.mjs`: the table above; exits 1 if any case is
  outside its tolerance.
- `node probes/threads.mjs`: is this ccx right on several threads.
- `node probes/local-run.mjs [--shape plate|beam|block|cylinder] [--analysis modal] [--dump run.json]`:
  one run through the real runner on an in-memory repo.
- `TASKS_HOST=… node probes/net-run.mjs`: a tasks host started on a new
  queue by `daemon/start.sh`, and studies run by the tool's own functions
  from a separate peer through the real sync server: one end to end, a
  cancel mid-solve that leaves no process, a run that fails once, the host
  stopped mid-solve and restarted without a second solve, and who is heard
  serving the queue.
- `pnpm build && node probes/ui-run.mjs --done run.json --modal modal.json`:
  the built tool in headless Chrome on a fake repo, saying it needs the Tasks
  package until that package's build arrives: link a part, click faces on
  it, run, a run mid-solve, results on the part, a modal run's
  modes, a changed model, a part that isn't closed; light, dark and phone
  width.
- `pnpm build && node probes/scene-run.mjs --with <a checkout holding a built scene/>`:
  in the real scene tool: Analyse from an object's menu, pick a face of the
  part where it stands, fix it, Escape.
- `pnpm build && node probes/cad-run.mjs --with <a checkout holding a built openscad/>`:
  an OpenSCAD model (an angle bracket) linked as a part through OpenSCAD's
  own reader, read at its real size and split into its ten faces; the model
  changed and read again; then the kept part meshed and solved for real.

## Not yet

- **Faces named by the model.** A CAD model knows its own faces; a GLB of it
  could carry them (a vertex attribute), and they would be used as they are.
  Today every part's faces are found from its triangles.
- **Curved elements.** The mesh follows the part's facets, so its ten-node
  tetrahedra have straight edges. Meshing the model's true surfaces (a STEP
  file through gmsh's own CAD kernel) would bend them to the curve.
- **More than one body**, and contact between bodies.
- **Bolts, bearings, remote forces, moved supports**; loads on edges and at
  points.
- **Past linear**: yielding, large movement, buckling, heat. CalculiX does
  all of them; the setup and the checks here don't yet.
- **Looking inside**: only the skin's results are kept. Sections through
  the volume need the volume kept (openfoam keeps its own in segment docs
  the same way).
- **Bigger jobs**: a build of CalculiX with PaStiX or Pardiso, whose
  threaded solvers are the supported ones.
- **In the browser.** CalculiX is Fortran; nobody has published a
  WebAssembly build of it. A small part could be solved in the page with no
  machine of its own at all.
- **Comparing runs** side by side, and sweeping a load or a dimension.
- **Results over the part itself in a scene.** A study stands beside its
  part; drawn in the part's place it would need the part hidden for
  everyone, which is the scene doc's to say.
