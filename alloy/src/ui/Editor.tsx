import {createEffect, onCleanup, onMount} from "solid-js"
import {EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers} from "@codemirror/view"
import {EditorState} from "@codemirror/state"
import {bracketMatching, indentUnit} from "@codemirror/language"
import {defaultKeymap, history, historyKeymap, indentWithTab} from "@codemirror/commands"
import {lintGutter, setDiagnostics, type Diagnostic} from "@codemirror/lint"
import {automergeSyncPlugin} from "@automerge/automerge-codemirror"
import type {DocHandle} from "@automerge/automerge-repo"
import type {AlloyDoc} from "../datatype"
import {alloyHighlighting, alloyLanguage} from "./highlight"

export type EditorApi = {reveal(from: number, to: number): void}

export function Editor(props: {
	handle: DocHandle<AlloyDoc>
	problems: () => Diagnostic[]
	onRun: () => void
	onReady: (api: EditorApi) => void
}) {
	let host!: HTMLDivElement
	let view: EditorView | undefined

	onMount(() => {
		view = new EditorView({
			parent: host,
			doc: props.handle.doc()?.source ?? "",
			extensions: [
				lineNumbers(),
				highlightActiveLineGutter(),
				highlightActiveLine(),
				history(),
				bracketMatching(),
				indentUnit.of("  "),
				EditorState.tabSize.of(2),
				EditorView.lineWrapping,
				alloyLanguage,
				alloyHighlighting,
				lintGutter(),
				keymap.of([
					{
						key: "Mod-Enter",
						run: () => {
							props.onRun()
							return true
						},
					},
					indentWithTab,
					...historyKeymap,
					...defaultKeymap,
				]),
				EditorView.theme({
					"&": {height: "100%", fontSize: "13px", background: "transparent", color: "inherit"},
					".cm-scroller": {overflow: "auto", fontFamily: "var(--alloy-code-font)"},
					".cm-gutters": {background: "transparent", borderRight: "1px solid var(--alloy-rule)", color: "var(--alloy-muted)"},
					".cm-activeLine, .cm-activeLineGutter": {background: "var(--alloy-hover)"},
					".cm-content": {caretColor: "currentColor"},
					"&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {background: "var(--studio-selection-fill, rgba(120,140,255,0.25)) !important"},
				}),
				automergeSyncPlugin({handle: props.handle, path: ["source"]}),
			],
		})
		props.onReady({
			reveal(from, to) {
				if (!view) return
				const len = view.state.doc.length
				const a = Math.min(from, len)
				const b = Math.min(to, len)
				view.dispatch({selection: {anchor: a, head: b}, effects: EditorView.scrollIntoView(a, {y: "center"})})
			},
		})
	})

	createEffect(() => {
		const diags = props.problems()
		if (!view) return
		const len = view.state.doc.length
		const clamped = diags.map(d => ({...d, from: Math.min(d.from, len), to: Math.min(Math.max(d.to, d.from), len)}))
		view.dispatch(setDiagnostics(view.state, clamped))
	})

	onCleanup(() => view?.destroy())

	return <div class="alloy-editor" ref={host} />
}
