// The OpenFOAM case interface's documentation: how to work these documents well.
// A plain string, so the interface loads with no bundler feature.
export const documentation = `# OpenFOAM cases

An openfoam-case document is a CFD resistance analysis of a hull in OpenFOAM: a linked hull, the setup of its next run, and the list of its runs. An openfoam-run document is one run, frozen with its figures. Methods on a case take the case; \`openfoam_results\` and \`openfoam_stop\` also take a run.

## The order of work

1. \`openfoam_case\` makes the case, linking \`hull\` (a 3D file such as a Rhino .3dm or GLB, or any hull document) and a \`server\` (the task queue an OpenFOAM host printed). Its report lists every part of the model with its extent and whether it is a closed shell, the hull as floated (displacement, draft, waterline, wetted area) and how sinkage is measured.
2. Choose which parts are the hull with \`openfoam_link { parts }\` by the names the report lists, and which way the bow points with \`bow\`. \`reread\` reads the original model again after it changed.
3. \`openfoam_setup\` sets the next run: analysis, speed (always with its unit), how the hull floats, water, mesh and solver.
4. \`openfoam_run\` asks the server for a run at the setup's speed, or a sweep (\`speeds\`, each with its unit, at most 20).
5. Wait by watching each run's \`status\` field with doc_watch until it is done, failed or cancelled, then read \`openfoam_results\`. \`openfoam_stop\` finishes a solving run now (\`keep: true\`) or cancels runs (\`keep: false\`).

## Working it well

- A double-body run (no waves; viscous and form drag) takes about a minute once it starts; a free-surface run (waves and their drag) tens of minutes. A queue is run oldest first.
- \`float\` solves the sinkage that floats the hull at a mass, at the trim and heel the same call ends with: set trim and heel in the same \`openfoam_setup\` call, or they stay as they are, and float again after changing them. Sinkage is where the hull floats, measured at the middle of its length, not a change from the last value; floating twice at one mass gives one sinkage.
- Out-of-range or unknown values are refused with what is allowed, never clamped; a refused call writes nothing.
- A run cancelled before it started has nobody to write its document, so its status stays "queued"; \`openfoam_results\` shows it cancelled.
- In the results, a free surface's F_z against the weight the hull floats at (and their ratio) says whether the hull floats where it was set; a double body's F_z is squat suction.
- A run is refused while something blocks it (the report says what); runs asked while nobody serves the queue wait in it.

## What a method may read from its context

All methods run on the host except \`openfoam_results\` and \`openfoam_stop\` (reading a model can take the page's geometry readers). All of them need the Tasks package (library \`tasks-next\`) and refuse, saying so, where it is not installed. A change's message names the agent session from \`ctx.session\` or \`ctx.actor.session\` when there is one; a person's call has neither.
`;
