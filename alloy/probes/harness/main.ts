// A page with the Alloy view on a local document, for probes/*.mjs.
// No network: an in-memory repo. ?dark puts a dark Patchwork theme on.
import "@automerge/automerge"
import {Repo, initSubduction} from "@automerge/automerge-repo"
import {AlloyTool} from "../../src/tool"
import {EXAMPLE, type AlloyDoc} from "../../src/datatype"

if (new URLSearchParams(location.search).has("dark")) document.body.classList.add("dark")
await initSubduction()
const repo = new Repo({network: []})
const handle = repo.create<AlloyDoc>({title: "harness", source: EXAMPLE})
AlloyTool(handle, document.getElementById("app")!)

;(window as any).__harness = {
	doc: () => handle.doc(),
	/** replace the first occurrence of `from` in the source, as an edit would */
	edit(from: string, to: string) {
		handle.change(d => {
			d.source = d.source.replace(from, to)
		})
	},
}
