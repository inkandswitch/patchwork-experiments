import {render} from "solid-js/web"
import {createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch} from "solid-js"
import type {DocHandle} from "@automerge/automerge-repo"
import type {Diagnostic} from "@codemirror/lint"
import type {AlloyDoc} from "./datatype"
import {load, type EvalResult, type Outcome, type Problem} from "./engine/session"
import {commandTitle, scopeText, type Resolved} from "./lang/resolve"
import type {CommandDecl} from "./lang/ast"
import {printModule} from "./lang/print"
import {conceptView, instanceText, traceOf, type ConceptView} from "./concept/trace"
import {Solver} from "./client"
import {Editor, type EditorApi} from "./ui/Editor"
import {InstanceGraph} from "./ui/Graph"
import {verdict} from "./report"
import {STYLE} from "./ui/style"
import {commandKey as keyOf, hashSource, recordOf, runAllKey, sameVerdict, type Recorded} from "./results"
import {getRegistry} from "@inkandswitch/patchwork-plugins"

export function AlloyTool(handle: DocHandle<AlloyDoc>, element: HTMLElement & {repo?: unknown}) {
	const dispose = render(() => <AlloyView handle={handle} element={element} />, element)
	return () => dispose()
}

/** the task system's client, as the Tasks package hands it out (tasks/README.md) */
type TaskView = {state: string; progress?: unknown; logs: {message: string}[]}
type TasksClient = {
	doWork(repo: unknown, ask: {importUrl: string; input: unknown; key: string}, opts: {onProgress?: (v: TaskView) => void; signal?: AbortSignal}): Promise<unknown>
	watchWork(repo: unknown, key: string, onChange: (v: TaskView) => void): () => void
	stopWork(repo: unknown, key: string): Promise<boolean>
	inSamePackage(here: string, path: string): string | null
}

const underWay = (state: string) => state === "waiting" || state === "running" || state === "stalled" || state === "stopping"

/** where "run all"'s task code is: this package's own file, when loaded from a package in automerge */
function runAllTaskUrl(tasks: TasksClient): string | null {
	return import.meta.env.PROD ? tasks.inSamePackage(import.meta.url, "dist/run-all-task.js") : null
}

type RunState = {
	key: string
	title: string
	status: "running" | "done" | "error"
	outcome?: Outcome
	error?: Problem
	/** the source the result belongs to */
	source: string
	ms?: number
}

type Tab = "graph" | "trace" | "text" | "alloy"

/** how a concept's command reads in the list */
function friendlyTitle(c: CommandDecl, concepts: ConceptView[]): string {
	if (!c.from) return commandTitle(c)
	const cv = concepts.find(x => x.name === c.from)
	if ("name" in c.target) {
		const name = c.target.name
		const p = cv?.principles.find(x => x.assert === name) ?? cv?.invariants.find(x => x.assert === name)
		if (p) return p.text.replace(/\s+/g, " ")
	}
	const happens = c.label?.match(/^.+?_(.+)_happens$/)
	if (happens) return `${happens[1]} can happen`
	return commandTitle(c)
}

function AlloyView(props: {handle: DocHandle<AlloyDoc>; element: {repo?: unknown}}) {
	const handle = props.handle
	const [source, setSource] = createSignal(handle.doc()?.source ?? "")
	const [recorded, setRecorded] = createSignal<Record<string, Recorded>>({...(handle.doc()?.results ?? {})})
	const onChange = () => {
		setSource(handle.doc()?.source ?? "")
		setRecorded({...(handle.doc()?.results ?? {})})
	}
	handle.on("change", onChange)
	onCleanup(() => handle.off("change", onChange))
	const hash = createMemo(() => hashSource(source()))
	const repoOf = () => (handle as unknown as {repo?: unknown}).repo ?? props.element.repo ?? (globalThis as {repo?: unknown}).repo

	// the task client, once the Tasks package is here; without it, Run all runs in this page
	const [tasks, setTasks] = createSignal<TasksClient | null>(null)
	let dead = false
	onCleanup(() => (dead = true))
	try {
		getRegistry("patchwork:library")
			.loadWhenReady("tasks-next")
			.then(({module}: {module: TasksClient}) => !dead && setTasks(() => module))
			.catch(() => {})
	} catch {
		// no registry (the harness page): Run all runs here
	}

	// parse and resolve a moment after typing stops
	const [loaded, setLoaded] = createSignal(load(source()))
	let timer: ReturnType<typeof setTimeout> | undefined
	createEffect(
		on(source, s => {
			clearTimeout(timer)
			timer = setTimeout(() => setLoaded(load(s)), 200)
		}, {defer: true}),
	)
	onCleanup(() => clearTimeout(timer))

	// while the text does not parse, keep showing the last commands that did
	const [lastGood, setLastGood] = createSignal<Resolved | undefined>(loaded().resolved)
	createEffect(() => {
		const r = loaded().resolved
		if (r) setLastGood(r)
	})
	const resolved = () => lastGood()
	const commands = () => resolved()?.commands ?? []
	const concepts = createMemo(() => (resolved()?.concepts ?? []).map(conceptView))

	const solver = new Solver()
	onCleanup(() => solver.dispose())
	let editor: EditorApi | undefined

	const [run, setRun] = createSignal<RunState | null>(null)
	/** commands this page is solving now, by key */
	const [solving, setSolving] = createSignal(new Set<string>())
	const [tab, setTab] = createSignal<Tab>("graph")
	const [step, setStep] = createSignal(0)
	const [evals, setEvals] = createSignal<{text: string; result?: EvalResult; error?: string}[]>([])
	let runSeq = 0

	const markSolving = (key: string, on: boolean) =>
		setSolving(s => {
			const n = new Set(s)
			if (on) n.add(key)
			else n.delete(key)
			return n
		})

	/** keep a verdict in the document, if it is for the text there now and says something new */
	function keep(key: string, rec: Recorded) {
		if (rec.hash !== hashSource(handle.doc()?.source ?? "")) return
		if (sameVerdict(handle.doc()?.results?.[key], rec)) return
		handle.change(d => {
			d.results ??= {}
			d.results[key] = rec
		})
	}

	async function runIndex(i: number, opts: {reveal?: boolean} = {}) {
		const cmds = commands()
		if (!cmds[i]) return
		const key = keyOf(cmds, i)
		const title = commandTitle(cmds[i])
		const verb = cmds[i].verb
		const src = source()
		const seq = ++runSeq
		const prev = run()
		if (prev?.status === "running") {
			solver.stop()
			markSolving(prev.key, false)
		}
		setRun({key, title, status: "running", source: src})
		markSolving(key, true)
		if (opts.reveal) editor?.reveal(cmds[i].pos.from, cmds[i].pos.from)
		const t0 = performance.now()
		const reply = await solver.run(src, i)
		if (seq !== runSeq) return
		markSolving(key, false)
		const ms = performance.now() - t0
		if (reply.error) {
			setRun({key, title, status: "error", error: reply.error, source: src, ms})
			if (reply.error.message !== "stopped") keep(key, recordOf(undefined, reply.error.message, hashSource(src), verb, ms))
			return
		}
		setRun({key, title, status: "done", outcome: reply.outcome, source: src, ms})
		keep(key, recordOf(reply.outcome, undefined, hashSource(src), verb, ms))
		setStep(0)
		setEvals([])
		if (tab() === "alloy") setTab("graph")
	}

	async function nextInstance() {
		const r = run()
		if (!r || r.status !== "done") return
		const seq = ++runSeq
		setRun({...r, status: "running"})
		const reply = await solver.next()
		if (seq !== runSeq) return
		if (reply.error) setRun({...r, status: "error", error: reply.error})
		else {
			setRun({...r, status: "done", outcome: reply.outcome})
			setStep(0)
		}
	}

	function stop() {
		solver.stop()
		runSeq++
		const r = run()
		if (r) {
			setRun({...r, status: "error", error: {message: "Stopped."}})
			markSolving(r.key, false)
		}
	}

	/* ---- Run all: work on the person's own machines, through the task system ---- */

	/** Run all under way for this text: asked here, or seen asked elsewhere */
	const [allWork, setAllWork] = createSignal<{key: string; view?: TaskView; mine?: AbortController; local?: boolean} | null>(null)
	const [allNote, setAllNote] = createSignal("")

	async function runAll() {
		if (allWork()) return
		const t = tasks()
		const importUrl = t ? runAllTaskUrl(t) : null
		const key = runAllKey(handle.url, hash())
		setAllNote("")
		if (!t || !importUrl) return runAllHere(key)
		const controller = new AbortController()
		setAllWork({key, mine: controller})
		try {
			const result = (await t.doWork(repoOf(), {importUrl, input: {doc: handle.url}, key}, {
				signal: controller.signal,
				onProgress: view => allWork()?.key === key && setAllWork({key, view, mine: controller}),
			})) as {message?: string} | undefined
			if (!dead && result?.message) setAllNote(result.message)
		} catch (err) {
			if (!dead) setAllNote(controller.signal.aborted ? "Stopped." : String((err as Error)?.message ?? err))
		} finally {
			if (!dead && allWork()?.key === key) setAllWork(null)
		}
	}

	/** without the Tasks package (or unbuilt), Run all solves in a second worker of this page */
	async function runAllHere(key: string) {
		const local = new Solver()
		const controller = new AbortController()
		controller.signal.addEventListener("abort", () => local.stop())
		setAllWork({key, mine: controller, local: true})
		const src = source()
		const cmds = commands()
		try {
			for (let i = 0; i < cmds.length && !controller.signal.aborted && src === source(); i++) {
				const k = keyOf(cmds, i)
				markSolving(k, true)
				const t0 = performance.now()
				const reply = await local.run(src, i)
				markSolving(k, false)
				if (controller.signal.aborted) break
				keep(k, recordOf(reply.outcome, reply.error?.message, hashSource(src), cmds[i].verb, performance.now() - t0))
			}
		} finally {
			local.dispose()
			for (const c of cmds.keys()) markSolving(keyOf(cmds, c), false)
			if (!dead) setAllWork(null)
		}
	}

	function stopAll() {
		const w = allWork()
		if (!w) return
		if (w.mine) w.mine.abort()
		else void tasks()?.stopWork(repoOf(), w.key)
	}

	// a Run all asked from another tab or device, or before a reload, for this text: show it rather than offer it again
	createEffect(() => {
		const t = tasks()
		const key = runAllKey(handle.url, hash())
		if (!t) return
		const stopWatching = t.watchWork(repoOf(), key, view => {
			if (dead) return
			const w = allWork()
			if (w?.mine) return
			if (underWay(view.state)) setAllWork({key, view})
			else if (w?.key === key) setAllWork(null)
		})
		onCleanup(() => {
			stopWatching()
			const w = allWork()
			if (w && !w.mine && w.key === key) setAllWork(null)
		})
	})

	const allLine = () => {
		const w = allWork()
		if (!w) return ""
		if (w.local) return "Running every command in this page…"
		const v = w.view
		const p = v?.progress as {done?: number; of?: number; now?: string} | undefined
		if (!v || v.state === "waiting" || v.state === "stalled") return "Waiting for one of your machines to take this up…"
		if (v.state === "stopping") return "Stopping…"
		const at = p?.of ? `${p.done ?? 0} of ${p.of}${p.now ? `: ${p.now}` : ""}` : "starting"
		return `Running every command on your machines (${at}). Closing this does not stop it.`
	}

	// keep a quick result live: when the text changes, run the same command again
	createEffect(
		on(loaded, l => {
			const r = run()
			if (!r || !l.resolved || r.status === "running" || r.source === source()) return
			if ((r.ms ?? Infinity) > 1500) return
			const cmds = l.resolved.commands
			const i = cmds.findIndex((_, j) => keyOf(cmds, j) === r.key)
			if (i >= 0) void runIndex(i)
		}, {defer: true}),
	)

	const problems = createMemo<Diagnostic[]>(() => {
		const out: Diagnostic[] = []
		const p = loaded().problem
		if (p?.pos) out.push({from: p.pos.from, to: Math.max(p.pos.to, p.pos.from + 1), severity: "error", message: p.message})
		const r = run()
		if (r?.status === "error" && r.error?.pos && r.source === source()) out.push({from: r.error.pos.from, to: Math.max(r.error.pos.to, r.error.pos.from + 1), severity: "error", message: r.error.message})
		return out
	})

	const instance = () => run()?.outcome?.instance
	const conceptOfInstance = createMemo(() => {
		const inst = instance()
		if (!inst) return undefined
		return concepts().find(c => inst.orderings.some(o => o.sig === c.stateSig))
	})
	const ordering = createMemo(() => {
		const inst = instance()
		if (!inst?.orderings.length) return undefined
		const c = conceptOfInstance()
		return inst.orderings.find(o => o.sig === c?.stateSig) ?? inst.orderings[0]
	})
	const trace = createMemo(() => {
		const inst = instance()
		const c = conceptOfInstance()
		return inst && c ? traceOf(inst, c) : []
	})
	const hidden = createMemo(() => {
		const out = new Set<string>()
		for (const c of concepts()) for (const a of c.actions) out.add("field" in a.event ? `${c.stateSig}.${a.event.field}` : a.event.sig)
		return out
	})
	const projection = () => {
		const o = ordering()
		if (!o || !o.atoms.length) return null
		return {sig: o.sig, atom: o.atoms[Math.min(step(), o.atoms.length - 1)]}
	}
	const allProjections = () => {
		const o = ordering()
		return o ? o.atoms.map(atom => ({sig: o.sig, atom})) : [null]
	}

	async function evaluate(text: string) {
		if (!text.trim()) return
		const reply = await solver.evaluate(text)
		setEvals(list => [{text, result: reply.result, error: reply.error?.message}, ...list].slice(0, 30))
	}

	const groups = createMemo(() => {
		const cmds = commands()
		const byConcept = new Map<string, number[]>()
		const plain: number[] = []
		cmds.forEach((c, i) => {
			if (c.from) byConcept.set(c.from, [...(byConcept.get(c.from) ?? []), i])
			else plain.push(i)
		})
		return {byConcept, plain}
	})

	const CommandRow = (rp: {i: number}) => {
		const c = () => commands()[rp.i]
		const key = () => keyOf(commands(), rp.i)
		const mark = () => {
			if (solving().has(key())) return {cls: "running", text: "…", stale: false}
			const s = recorded()[key()]
			if (!s) return {cls: "idle", text: c().verb === "check" ? "check" : "run", stale: false}
			// a verdict for other text is shown faintly, as what it was
			const stale = s.hash !== hash()
			if (s.status === "error") return {cls: "bad", text: "error", stale}
			if (s.status === "unknown") return {cls: "warn", text: "gave up", stale}
			if (c().verb === "check") return s.status === "none" ? {cls: "good", text: "holds", stale} : {cls: "bad", text: "fails", stale}
			return s.status === "found" ? {cls: "good", text: "found", stale} : {cls: "warn", text: "none", stale}
		}
		const tip = () => {
			const s = recorded()[key()]
			const base = `${commandTitle(c())} ${scopeText(c())}`
			if (!s) return base
			const when = new Date(s.at).toLocaleString()
			return `${base}\n${s.hash === hash() ? "Found" : "Found for an earlier version of the text"} ${when}${s.message ? `: ${s.message}` : ""}`
		}
		return (
			<button
				class="alloy-cmd"
				classList={{selected: run()?.key === key()}}
				onClick={() => runIndex(rp.i, {reveal: true})}
				title={tip()}
			>
				<span class={`alloy-mark ${mark().cls}`} classList={{stale: mark().stale}}>{mark().text}</span>
				<span class="alloy-cmd-title">{friendlyTitle(c(), concepts())}</span>
				<span class="alloy-cmd-scope">{scopeText(c())}</span>
			</button>
		)
	}

	const header = () => {
		const r = run()
		if (!r) return null
		if (r.status === "running") return {cls: "running", text: `Solving ${r.title}…`}
		if (r.status === "error") return {cls: "bad", text: r.error?.message ?? "error"}
		const o = r.outcome!
		const good = o.verb === "check" ? o.status === "none" : o.status === "found"
		const nth = o.status === "found" && o.index > 1 ? ` (#${o.index})` : o.status === "none" && o.index > 0 ? " (no more instances)" : ""
		return {cls: o.status === "unknown" ? "warn" : good ? "good" : o.verb === "check" ? "bad" : "warn", text: `${r.title}: ${verdict(o)}${nth}`}
	}

	const generated = createMemo(() => (resolved()?.concepts.length ? printModule(resolved()!.paragraphs) : ""))
	let evalInput!: HTMLInputElement

	return (
		<div class="alloy-shell">
		<div class="alloy-root">
			<style>{STYLE}</style>
			<div class="alloy-left">
				<Editor
					handle={handle}
					problems={problems}
					onRun={() => {
						const r = run()
						const cmds = commands()
						const i = r ? cmds.findIndex((_, j) => keyOf(cmds, j) === r.key) : 0
						void runIndex(Math.max(0, i))
					}}
					onReady={api => (editor = api)}
				/>
				<Show when={loaded().problem}>
					<div class="alloy-problem">{loaded().problem!.message}</div>
				</Show>
			</div>
			<div class="alloy-right">
				<div class="alloy-commands">
					<div class="alloy-section-head">
						<span>Commands</span>
						<Show
							when={allWork()}
							fallback={
								<button class="alloy-btn" onClick={runAll} disabled={!commands().length || !!loaded().problem}>
									Run all
								</button>
							}
						>
							<button class="alloy-btn" onClick={stopAll}>
								Stop
							</button>
						</Show>
					</div>
					<Show when={allLine() || allNote()}>
						<div class="alloy-all-line">{allLine() || allNote()}</div>
					</Show>
					<For each={[...groups().byConcept.entries()]}>
						{([name, idx]) => {
							const cv = () => concepts().find(c => c.name === name)
							return (
								<div class="alloy-group">
									<div class="alloy-concept-name">concept {name}</div>
									<Show when={cv()?.purpose}>
										<div class="alloy-purpose">{cv()!.purpose}</div>
									</Show>
									<For each={idx}>{i => <CommandRow i={i} />}</For>
								</div>
							)
						}}
					</For>
					<Show when={groups().plain.length}>
						<div class="alloy-group">
							<Show when={groups().byConcept.size}>
								<div class="alloy-concept-name">model</div>
							</Show>
							<For each={groups().plain}>{i => <CommandRow i={i} />}</For>
						</div>
					</Show>
					<Show when={!commands().length}>
						<div class="alloy-empty">No commands yet. Add a run or check, or a concept.</div>
					</Show>
				</div>

				<div class="alloy-result">
					<div class="alloy-tabs">
						<Show when={instance()}>
							<button classList={{on: tab() === "graph"}} onClick={() => setTab("graph")}>Graph</button>
							<Show when={trace().length}>
								<button classList={{on: tab() === "trace"}} onClick={() => setTab("trace")}>Trace</button>
							</Show>
							<button classList={{on: tab() === "text"}} onClick={() => setTab("text")}>Text</button>
						</Show>
						<Show when={generated()}>
							<button classList={{on: tab() === "alloy"}} onClick={() => setTab("alloy")}>Generated Alloy</button>
						</Show>
					</div>
					<Show when={header()}>
						<div class={`alloy-verdict ${header()!.cls}`}>
							<span>{header()!.text}</span>
							<span class="alloy-actions">
								<Show when={run()?.status === "running"}>
									<button class="alloy-btn" onClick={stop}>Stop</button>
								</Show>
								<Show when={run()?.status === "done" && run()?.outcome?.status === "found"}>
									<button class="alloy-btn" onClick={nextInstance}>Next</button>
								</Show>
							</span>
						</div>
						<Show when={run()?.outcome?.expectMismatch}>
							<div class="alloy-verdict warn">{run()!.outcome!.expectMismatch}</div>
						</Show>
						<Show when={run()?.status === "done" && run()!.source !== source()}>
							<div class="alloy-stale">
								The model has changed since this ran.{" "}
								<button class="alloy-link" onClick={() => {
									const cmds = commands()
									const i = cmds.findIndex((_, j) => keyOf(cmds, j) === run()!.key)
									if (i >= 0) void runIndex(i)
								}}>Run it again</button>
							</div>
						</Show>
					</Show>

					<Switch>
						<Match when={tab() === "alloy" && generated()}>
							<pre class="alloy-pre">{generated()}</pre>
						</Match>
						<Match when={instance() && tab() === "graph"}>
							<Show when={ordering()}>
								<div class="alloy-stepper">
									<button class="alloy-btn" disabled={step() === 0} onClick={() => setStep(s => s - 1)}>◀</button>
									<span>
										{ordering()!.sig} {Math.min(step(), ordering()!.atoms.length - 1)} of {ordering()!.atoms.length - 1}
										<Show when={trace()[step()]?.event}>
											<span class="alloy-event"> → {trace()[step()]!.event}</span>
										</Show>
									</span>
									<button class="alloy-btn" disabled={step() >= ordering()!.atoms.length - 1} onClick={() => setStep(s => s + 1)}>▶</button>
								</div>
							</Show>
							<div class="alloy-graph-wrap">
								<InstanceGraph instance={instance()!} projection={projection()} layoutProjections={allProjections()} hidden={hidden()} />
							</div>
						</Match>
						<Match when={instance() && tab() === "trace"}>
							<ol class="alloy-trace">
								<For each={trace()}>
									{(st, i) => (
										<li classList={{current: i() === step()}} onClick={() => {
											setStep(i())
											setTab("graph")
										}}>
											<div class="alloy-trace-state">
												<span class="alloy-trace-label">{i()}</span>
												<For each={st.values}>
													{v => (
														<span class="alloy-trace-val">
															{v.field} = {"{"}
															{v.tuples.map(t => t.join("→")).join(", ")}
															{"}"}
														</span>
													)}
												</For>
											</div>
											<Show when={st.event}>
												<div class="alloy-trace-event">{st.event}</div>
											</Show>
										</li>
									)}
								</For>
							</ol>
						</Match>
						<Match when={instance() && tab() === "text"}>
							<pre class="alloy-pre">{instanceText(instance()!, concepts())}</pre>
						</Match>
						<Match when={!run()}>
							<div class="alloy-empty">Pick a command to run it. Checks look for counterexamples; runs look for instances. ⌘↵ runs the last one again.</div>
						</Match>
					</Switch>

					<Show when={instance()}>
						<form
							class="alloy-eval"
							onSubmit={e => {
								e.preventDefault()
								void evaluate(evalInput.value)
								evalInput.value = ""
							}}
						>
							<input ref={evalInput} placeholder="Evaluate in this instance, e.g. #Item or all i: Item | some i.upvotes" spellcheck={false} />
						</form>
						<div class="alloy-evals">
							<For each={evals()}>
								{ev => (
									<div class="alloy-eval-row">
										<code>{ev.text}</code>
										<span class="alloy-eval-arrow">⟹</span>
										<code classList={{bad: !!ev.error}}>
											{ev.error ??
												(ev.result!.kind === "tuples"
													? `{${ev.result!.tuples.map(t => t.join("→")).join(", ")}}`
													: String(ev.result!.value))}
										</code>
									</div>
								)}
							</For>
						</div>
					</Show>
					<Show when={run()?.outcome}>
						<div class="alloy-stats">
							{run()!.outcome!.stats.primaries} relation bits · {run()!.outcome!.stats.vars} variables · {run()!.outcome!.stats.clauses} clauses · {Math.round(run()!.ms ?? 0)} ms
						</div>
					</Show>
				</div>
			</div>
		</div>
		</div>
	)
}
