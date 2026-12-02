// Static (not lazy): the only reference that makes esbuild emit dist/index.css
// as a build artifact.
import "./index.css";
import { type ToolImplementation } from "@inkandswitch/patchwork-plugins";
import type { FolderDoc } from "@inkandswitch/patchwork-filesystem";
import type { SideboardAccountDoc } from "./types.ts";

async function loadStyles() {
  const url = new URL("./index.css", import.meta.url);
  return (await fetch(url)).text();
}

function addStyles(textContent: string) {
  const id = "searchboard-styles";
  const el =
    document.head.querySelector(`#${id}`) ?? document.createElement("style");
  Object.assign(el, { textContent, id });
  document.head.append(el);
}

// The built-in indexers aren't registered here: they live in the search worker
// (see search/indexer-service.ts). Other packages can still add indexers as
// `patchwork:index` plugins, which the worker loads by import url.
export const plugins = [
  {
    id: "searchboard",
    type: "patchwork:tool" as const,
    tags: ["sidebar-account"],
    name: "Searchboard",
    supportedDatatypes: ["account", "folder"],
    icon: "Search",
    unlisted: true,
    async load(): Promise<ToolImplementation<SideboardAccountDoc | FolderDoc>> {
      const [{ renderSearchboard }, styles] = await Promise.all([
        import("./searchboard/searchboard.tsx"),
        loadStyles(),
      ]);
      return (handle, element) => {
        addStyles(styles);
        return renderSearchboard(handle, element);
      };
    },
  },
  {
    id: "graph-vis",
    type: "patchwork:tool" as const,
    tags: ["sidebar"],
    name: "Graph",
    supportedDatatypes: ["folder"],
    icon: "Network",
    async load(): Promise<ToolImplementation<FolderDoc>> {
      const { renderGraphVis } = await import("./graph-vis/graph-vis.tsx");
      return (handle, element) => renderGraphVis(handle, element);
    },
  },
];
