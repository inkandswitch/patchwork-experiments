// The FEA study interface's documentation: how to work these documents well.
// A plain string, so the interface loads with no bundler feature.
export const documentation = `# FEA studies

A fea-study document is a finite element analysis (CalculiX) of one solid part: how much it bends and how hard it is stressed under the loads you put on it, or how it vibrates. A fea-run document is one run of a study, frozen, with its figures. Methods on a study take the study; \`fea_results\` and \`fea_stop\` also take a run.

## The order of work

1. \`fea_study\` makes the study, linking \`part\` (an OpenSCAD or CAD model, a GLB or STL file, or an object's render from a scene) and a \`server\` (the queue link an FEA host printed when it started). Its report lists the part's size (in the part's frame, where y is up) and every FACE by number, with what it is (flat or round, its size, which way it faces, its area and centre).
2. \`fea_setup\` says how the part is held (supports) and loaded (loads), on those face numbers, and chooses the analysis (static: stress and deflection; modal: how it vibrates), material and mesh. Face numbers hold until the part is read again.
3. \`fea_run\` freezes the setup and the part into a run and asks the server's queue for it. A run is refused, not queued, while something blocks it (the report says what) or nobody is heard serving the queue.
4. Wait by watching the run's \`status\` field with doc_watch until it is done, failed or cancelled, then read \`fea_results\`. \`fea_stop\` cancels runs that have not finished.

## Working it well

- A quantity is a value with its unit, "250 N" or { "value": 250, "unit": "N" }; a bare number is refused. Directions are in the part's frame, where y is up. Out-of-range or unknown values are refused with what is allowed, never clamped.
- \`fea_setup\` takes several changes in one call; every one is checked first and they are written together, or not at all.
- A part with more than 60 faces lists its largest 60: ask \`fea_report\` with \`faces: "all"\`, or \`facing\` one way, for the rest.
- When the model changed (the report says so), \`fea_link { reread: true }\` reads it again; supports and loads move onto the faces still alike, and the report says which lost faces and need them given again.
- \`fea_link\` also chooses the run the study shows (\`select_run\`) and takes runs off its list (\`forget_runs\`); the run documents stay.
- Mesh \`order\` 2 (ten-node elements) is what stress should be read from; order 1 is stiff and rough, a quick look only.
- A run cancelled before it started, or whose machine never finished it, can stay "queued" in its status field; \`fea_results\` says what became of it.

## What a method may read from its context

\`fea_study\`, \`fea_report\` and \`fea_link\` run on the host (linking a part can take the page's geometry readers). All methods need the Tasks package (library \`tasks-next\`) and refuse, saying so, where it is not installed. A change's message names the agent session from \`ctx.session\` or \`ctx.actor.session\` when there is one; a person's call has neither.
`;
