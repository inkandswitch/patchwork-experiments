/** The view's styles. Colours come from the Patchwork theme (--studio-*), with system colours when there is none. */
export const STYLE = `
.alloy-shell { container-type: size; height: 100%; width: 100%; }
.alloy-root {
	--alloy-bg: var(--studio-fill, Canvas);
	--alloy-fg: var(--studio-line, CanvasText);
	--alloy-accent: var(--studio-primary, #3b6fd8);
	--alloy-good: var(--studio-added, #2f9e55);
	--alloy-bad: var(--studio-danger, #d0453a);
	--alloy-warn: var(--studio-warning, #c58a12);
	--alloy-muted: color-mix(in oklab, var(--alloy-fg) 55%, var(--alloy-bg));
	--alloy-rule: color-mix(in oklab, var(--alloy-fg) 14%, var(--alloy-bg));
	--alloy-hover: color-mix(in oklab, var(--alloy-fg) 6%, var(--alloy-bg));
	--alloy-code-font: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
	display: grid;
	grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
	height: 100%;
	background: var(--alloy-bg);
	color: var(--alloy-fg);
	font: 13px/1.4 system-ui, sans-serif;
	overflow: hidden;
}
@container (max-width: 760px) {
	.alloy-root { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(200px, 0.9fr) minmax(0, 1.1fr); }
	.alloy-right { border-left: none; border-top: 1px solid var(--alloy-rule); }
}
.alloy-left { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.alloy-editor { flex: 1; min-height: 0; overflow: hidden; }
.alloy-problem { padding: 6px 10px; color: var(--alloy-bad); border-top: 1px solid var(--alloy-rule); font-family: var(--alloy-code-font); font-size: 12px; }
.alloy-right { display: flex; flex-direction: column; min-height: 0; min-width: 0; border-left: 1px solid var(--alloy-rule); }
.alloy-commands { flex: 0 1 auto; max-height: 42%; overflow: auto; padding: 6px 0; border-bottom: 1px solid var(--alloy-rule); }
.alloy-section-head { display: flex; justify-content: space-between; align-items: center; padding: 2px 10px 6px; font-weight: 600; }
.alloy-group { padding: 2px 0 6px; }
.alloy-concept-name { padding: 2px 10px; font-family: var(--alloy-code-font); font-weight: 600; color: var(--alloy-accent); }
.alloy-purpose { padding: 0 10px 4px; color: var(--alloy-muted); font-style: italic; white-space: pre-wrap; }
.alloy-cmd { display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 3px 10px; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.alloy-cmd:hover { background: var(--alloy-hover); }
.alloy-cmd.selected { background: color-mix(in oklab, var(--alloy-accent) 14%, var(--alloy-bg)); }
.alloy-cmd-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.alloy-cmd-scope { color: var(--alloy-muted); font-size: 11px; white-space: nowrap; }
.alloy-mark { flex: none; min-width: 48px; text-align: center; font-size: 11px; padding: 0 5px; border-radius: 8px; border: 1px solid var(--alloy-rule); color: var(--alloy-muted); }
.alloy-mark.good { color: var(--alloy-good); border-color: var(--alloy-good); }
.alloy-mark.bad { color: var(--alloy-bad); border-color: var(--alloy-bad); }
.alloy-mark.warn { color: var(--alloy-warn); border-color: var(--alloy-warn); }
.alloy-mark.stale { opacity: 0.45; border-style: dashed; }
.alloy-all-line { padding: 0 10px 6px; color: var(--alloy-muted); font-size: 12px; }
.alloy-mark.running { color: var(--alloy-accent); border-color: var(--alloy-accent); }
.alloy-result { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.alloy-tabs { display: flex; gap: 2px; padding: 6px 8px 0; }
.alloy-tabs button { border: 0; background: none; color: var(--alloy-muted); font: inherit; padding: 3px 8px; border-radius: 5px 5px 0 0; cursor: pointer; }
.alloy-tabs button.on { color: var(--alloy-fg); background: var(--alloy-hover); font-weight: 600; }
.alloy-verdict { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 10px; font-weight: 600; border-bottom: 1px solid var(--alloy-rule); }
.alloy-verdict.good { color: var(--alloy-good); }
.alloy-verdict.bad { color: var(--alloy-bad); }
.alloy-verdict.warn { color: var(--alloy-warn); }
.alloy-verdict.running { color: var(--alloy-accent); }
.alloy-actions { display: flex; gap: 6px; }
.alloy-stale { padding: 4px 10px; color: var(--alloy-muted); font-size: 12px; }
.alloy-btn { border: 1px solid var(--alloy-rule); background: var(--alloy-hover); color: inherit; font: inherit; font-size: 12px; padding: 1px 9px; border-radius: 5px; cursor: pointer; }
.alloy-btn:disabled { opacity: 0.4; cursor: default; }
.alloy-link { border: 0; background: none; color: var(--alloy-accent); font: inherit; padding: 0; cursor: pointer; text-decoration: underline; }
.alloy-stepper { display: flex; align-items: center; justify-content: center; gap: 10px; padding: 6px; font-family: var(--alloy-code-font); font-size: 12px; }
.alloy-event { color: var(--alloy-accent); font-weight: 600; }
.alloy-graph-wrap { flex: 1; min-height: 140px; display: flex; }
.alloy-graph-box { flex: 1; position: relative; min-width: 0; }
.alloy-graph { position: absolute; inset: 0; width: 100%; height: 100%; color: var(--alloy-muted); user-select: none; }
.alloy-node { cursor: grab; }
.alloy-node-label { fill: var(--alloy-fg); font: 600 12px var(--alloy-code-font); }
.alloy-node-tag { fill: var(--alloy-muted); font: 10px var(--alloy-code-font); }
.alloy-edge-label { fill: var(--alloy-fg); font: 10px var(--alloy-code-font); paint-order: stroke; stroke: var(--alloy-bg); stroke-width: 3px; }
.alloy-pre { flex: 1; margin: 0; padding: 10px; overflow: auto; font: 12px/1.45 var(--alloy-code-font); white-space: pre; }
.alloy-trace { flex: 1; overflow: auto; margin: 0; padding: 8px 10px; list-style: none; font: 12px var(--alloy-code-font); }
.alloy-trace li { padding: 3px 6px; border-radius: 4px; cursor: pointer; }
.alloy-trace li:hover, .alloy-trace li.current { background: var(--alloy-hover); }
.alloy-trace-state { display: flex; flex-wrap: wrap; gap: 4px 14px; }
.alloy-trace-label { color: var(--alloy-muted); min-width: 1.5em; }
.alloy-trace-event { margin: 3px 0 0 1.5em; color: var(--alloy-accent); font-weight: 600; }
.alloy-trace-event::before { content: "↓ "; }
.alloy-eval { padding: 6px 8px; border-top: 1px solid var(--alloy-rule); }
.alloy-eval input { width: 100%; box-sizing: border-box; padding: 4px 7px; border: 1px solid var(--alloy-rule); border-radius: 5px; background: var(--alloy-bg); color: inherit; font: 12px var(--alloy-code-font); }
.alloy-evals { max-height: 110px; overflow: auto; padding: 0 10px 4px; font-size: 12px; }
.alloy-eval-row { display: flex; gap: 6px; align-items: baseline; }
.alloy-eval-row code { font-family: var(--alloy-code-font); }
.alloy-eval-row code.bad { color: var(--alloy-bad); }
.alloy-eval-arrow { color: var(--alloy-muted); }
.alloy-stats { padding: 3px 10px 6px; color: var(--alloy-muted); font-size: 11px; }
.alloy-empty { padding: 10px; color: var(--alloy-muted); }
`
