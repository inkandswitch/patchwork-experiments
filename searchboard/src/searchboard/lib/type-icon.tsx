import {
  getRegistry,
  type DatatypeDescription,
} from "@inkandswitch/patchwork-plugins";
import { createMemo, createRoot, createSignal, Show } from "solid-js";

// A datatype names its icon by Lucide name ("FileText", "Sailboat"). Lucide
// is a few hundred KB of path data, so it's its own chunk, fetched the first
// time a row wants an icon; rows render an empty slot of the same size until
// it lands, so nothing shifts.
type IconNode = [tag: string, attrs: Record<string, string>][];
type Lucide = Record<string, unknown>;

const [lucide, setLucide] = createSignal<Lucide | null>(null);
let loading: Promise<void> | undefined;
function loadLucide() {
  loading ??= import("lucide").then(
    (module) => {
      setLucide(() => module as unknown as Lucide);
    },
    (error) => console.error("sideboard: couldn't load icons", error)
  );
}

// One registry listener for every row, not one each: a tree can hold
// thousands of rows, and datatypes register (or load) after the tree mounts.
const registryVersion = createRoot(() => {
  const [version, setVersion] = createSignal(0);
  getRegistry<DatatypeDescription>("patchwork:datatype").on("changed", () => {
    setVersion((n) => n + 1);
  });
  return version;
});

/** "file-text", "fileText" and "FileText" all name Lucide's FileText */
export function lucideName(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}

export function iconNode(icons: Lucide, name: string | undefined): IconNode {
  const node = name && (icons[name] ?? icons[lucideName(name)]);
  return Array.isArray(node) ? (node as IconNode) : (icons.File as IconNode);
}

function datatypeIcon(type: string): string | undefined {
  registryVersion();
  const icon =
    getRegistry<DatatypeDescription>("patchwork:datatype").get(type)?.icon;
  return typeof icon === "string" ? icon : undefined;
}

const SVG = "http://www.w3.org/2000/svg";

function render(node: IconNode) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  })) {
    svg.setAttribute(key, value);
  }
  for (const [tag, attrs] of node) {
    const child = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) {
      child.setAttribute(key, String(value));
    }
    svg.append(child);
  }
  return svg;
}

/** The icon for a document of `type`. A folder shows open while expanded. */
export function TypeIcon(props: { type: string; open?: boolean }) {
  loadLucide();
  const name = () =>
    props.type === "folder"
      ? props.open
        ? "FolderOpen"
        : "Folder"
      : datatypeIcon(props.type);
  const svg = createMemo(() => {
    const icons = lucide();
    return icons ? render(iconNode(icons, name())) : null;
  });
  return (
    <span class="document-list-item__icon" data-icon={name()}>
      <Show when={svg()}>{svg()}</Show>
    </span>
  );
}
