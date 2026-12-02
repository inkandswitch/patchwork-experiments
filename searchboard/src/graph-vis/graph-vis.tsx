/// <reference path="../patchwork-view.d.ts" />
import type { AutomergeUrl, DocHandle } from "@automerge/automerge-repo/slim";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";
import type { PatchworkViewElement } from "@inkandswitch/patchwork-elements";
import {
  createSignal,
  createEffect,
  onCleanup,
  untrack,
  For,
  Show,
} from "solid-js";
import { render } from "solid-js/web";
import { getSharedEngine } from "../search/engine-instance.ts";
import { IndexEngine } from "../search/engine.ts";
import type { GraphState } from "../indexers/graph.ts";
import { createOpenEvent } from "../searchboard/events.ts";
import cytoscape from "cytoscape";

// ── Colors ──

const TYPE_COLORS: Record<string, string> = {
  essay: "#4a90d9",
  markdown: "#6cb85c",
  tldraw: "#e8a838",
  folder: "#9b59b6",
  contact: "#e74c3c",
  file: "#95a5a6",
  chat: "#1abc9c",
  todo: "#f39c12",
};
const DEFAULT_COLOR = "#7f8c8d";

function colorForType(t: string): string {
  return TYPE_COLORS[t] ?? DEFAULT_COLOR;
}

function resolveType(engine: any, url: AutomergeUrl): string {
  const storedType = engine.stored("type", url);
  if (
    typeof storedType === "object" &&
    storedType !== null &&
    "val" in storedType
  )
    return String((storedType as any).val);
  if (typeof storedType === "string") return storedType;
  return "unknown";
}

// ── Component ──

export function GraphVis(props: {
  handle: DocHandle<FolderDoc>;
  element: PatchworkViewElement;
}) {
  const [scope, setScope] = createSignal<"folder" | "global">("folder");
  const [nodeCount, setNodeCount] = createSignal(0);
  const [edgeCount, setEdgeCount] = createSignal(0);

  let containerEl!: HTMLDivElement;
  let cy: cytoscape.Core | null = null;

  // Use the searchboard's engine when it's running; otherwise (sidebar closed,
  // or no searchboard at all) load this folder's indexes ourselves.
  const [ownEngine, setOwnEngine] = createSignal<IndexEngine | null>(null);
  const [loading, setLoading] = createSignal(false);
  const currentEngine = () => getSharedEngine() ?? ownEngine();

  createEffect(() => {
    if (getSharedEngine()) return;
    const own = new IndexEngine();
    setLoading(true);
    own.init(props.handle.url, props.element.repo).then(() => {
      setLoading(false);
      setOwnEngine(own);
    });
    onCleanup(() => {
      setOwnEngine(null);
      setLoading(false);
      own.destroy();
    });
  });

  // Builds race (state changes arrive in bursts while indexing); only the
  // latest one draws.
  let buildGeneration = 0;

  async function buildGraph() {
    const engine = untrack(currentEngine);
    if (!engine) return;

    const generation = ++buildGeneration;
    const [graph, titles] = await Promise.all([
      engine.getState<GraphState>("graph"),
      engine.getState<Map<AutomergeUrl, string>>("title"),
    ]);
    if (!graph || generation !== buildGeneration) return;

    let docUrls: Set<AutomergeUrl>;

    if (scope() === "folder") {
      const folderDoc = props.handle.doc();
      if (!folderDoc) return;
      docUrls = new Set(
        (folderDoc.docs ?? []).map((d: { url: AutomergeUrl }) => d.url)
      );
    } else {
      docUrls = new Set([...graph.outgoing.keys(), ...graph.incoming.keys()]);
    }

    const nodes: cytoscape.ElementDefinition[] = [];
    for (const url of docUrls) {
      const label = titles?.get(url) ?? url.slice(10, 18) + "…";
      const type = resolveType(engine, url);
      const deg =
        (graph.outgoing.get(url)?.size ?? 0) +
        (graph.incoming.get(url)?.size ?? 0);
      nodes.push({
        data: {
          id: url,
          label: label.length > 28 ? label.slice(0, 26) + "…" : label,
          type,
          color: colorForType(type),
          size: Math.max(12, Math.min(40, 10 + deg * 4)),
        },
      });
    }

    const edges: cytoscape.ElementDefinition[] = [];
    const edgeSet = new Set<string>();
    for (const url of docUrls) {
      const outgoing = graph.outgoing.get(url);
      if (!outgoing) continue;
      for (const target of outgoing) {
        if (!docUrls.has(target)) continue;
        const key = url < target ? `${url}|${target}` : `${target}|${url}`;
        if (edgeSet.has(key)) continue;
        edgeSet.add(key);
        edges.push({
          data: { source: url, target, id: `e-${key}` },
        });
      }
    }

    setNodeCount(nodes.length);
    setEdgeCount(edges.length);

    if (cy) {
      cy.destroy();
      cy = null;
    }

    if (nodes.length === 0) return;

    cy = cytoscape({
      container: containerEl,
      elements: [...nodes, ...edges],
      style: [
        {
          selector: "node",
          style: {
            "background-color": "data(color)",
            label: "data(label)",
            width: "data(size)",
            height: "data(size)",
            "font-size": "9px",
            color: "#ccc",
            "text-valign": "top",
            "text-halign": "center",
            "text-margin-y": -4,
            "text-outline-color": "#1a1a2e",
            "text-outline-width": 2,
            "min-zoomed-font-size": 8,
            "overlay-padding": 4,
          } as any,
        },
        {
          selector: "edge",
          style: {
            width: 1.5,
            "line-color": "#3a3a5a",
            "curve-style": "bezier",
            opacity: 0.5,
          },
        },
        {
          selector: "node:selected",
          style: {
            "border-width": 2,
            "border-color": "#fff",
          },
        },
        {
          selector: ".highlighted",
          style: {
            "background-color": "#fff",
            "line-color": "#fff",
            opacity: 1,
          },
        },
        {
          selector: ".neighbor",
          style: {
            opacity: 1,
          } as any,
        },
        {
          selector: ".dimmed",
          style: {
            opacity: 0.12,
          } as any,
        },
      ],
      layout: {
        name: "cose",
        animate: true,
        animationDuration: 800,
        nodeRepulsion: () => 8000,
        idealEdgeLength: () => 100,
        gravity: 0.3,
        numIter: 300,
        padding: 30,
      } as any,
      minZoom: 0.15,
      maxZoom: 4,
      wheelSensitivity: 0.3,
    });

    cy.on("mouseover", "node", (e) => {
      const node = e.target;
      const neighborhood = node.neighborhood().add(node);
      cy!.elements().addClass("dimmed");
      neighborhood.removeClass("dimmed").addClass("neighbor");
      node.addClass("highlighted");
      neighborhood.edges().addClass("highlighted");
    });

    cy.on("mouseout", "node", () => {
      cy!.elements().removeClass("dimmed neighbor highlighted");
    });

    cy.on("tap", "node", (e) => {
      const url = e.target.id() as AutomergeUrl;
      props.element.dispatchEvent(createOpenEvent({ url }));
    });
  }

  createEffect(() => {
    scope();
    currentEngine();
    buildGraph();
  });

  createEffect(() => {
    const engine = currentEngine();
    if (!engine) return;
    const handler = (id: string) => {
      if (id !== "graph" && id !== "title") return;
      // indexing changes state once per doc; redraw once it settles
      clearTimeout(rebuildTimer);
      rebuildTimer = setTimeout(buildGraph, 1000);
    };
    let rebuildTimer: ReturnType<typeof setTimeout> | undefined;
    engine.on("stateChanged", handler);
    onCleanup(() => {
      clearTimeout(rebuildTimer);
      engine.off("stateChanged", handler);
    });
  });

  onCleanup(() => {
    cy?.destroy();
    cy = null;
  });

  return (
    <div style="position:relative;display:flex;flex-direction:column;height:100%;background:#1a1a2e;color:#e0e0e0;font-family:system-ui,sans-serif;">
      <div style="display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid #2a2a4a;">
        <span style="font-weight:600;font-size:14px;">Graph</span>
        <button
          onClick={() => setScope(scope() === "folder" ? "global" : "folder")}
          style="padding:3px 10px;border-radius:4px;border:1px solid #4a4a6a;background:#2a2a4a;color:#e0e0e0;cursor:pointer;font-size:12px;"
        >
          {scope() === "folder" ? "Folder" : "Global"}
        </button>
        <span style="font-size:11px;color:#8888aa;">
          {nodeCount()} nodes · {edgeCount()} edges
        </span>
        <button
          onClick={() => buildGraph()}
          style="margin-left:auto;padding:3px 10px;border-radius:4px;border:1px solid #4a4a6a;background:#2a2a4a;color:#e0e0e0;cursor:pointer;font-size:12px;"
        >
          Refresh
        </button>
      </div>
      <div ref={containerEl} style="flex:1;overflow:hidden;" />
      <Show when={nodeCount() === 0}>
        <div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);text-align:center;color:#555;font-size:13px;">
          {loading()
            ? "Loading indexes…"
            : 'No graph data yet. Reindex with the "graph" indexer selected.'}
        </div>
      </Show>
      <div style="display:flex;flex-wrap:wrap;gap:8px;padding:6px 12px;border-top:1px solid #2a2a4a;font-size:11px;">
        <For each={Object.entries(TYPE_COLORS)}>
          {([type, color]) => (
            <span style="display:flex;align-items:center;gap:3px;">
              <span
                style={`display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};`}
              />
              {type}
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

// Kept here (rather than index.tsx) so the entry point never statically
// imports solid-js/web.
export function renderGraphVis(
  handle: DocHandle<FolderDoc>,
  element: PatchworkViewElement
) {
  return render(() => <GraphVis handle={handle} element={element} />, element);
}
