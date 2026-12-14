import type { AutomergeUrl } from "@automerge/automerge-repo";
import { useDocHandle, useDocument } from "@automerge/automerge-repo-react-hooks";
import type { HasPatchworkMetadata } from "@inkandswitch/patchwork-filesystem";
import {
  DatatypeDescription,
  DatatypeImplementation,
  getFallbackTool,
  getRegistry,
  getSupportedToolsForType,
  type ToolDescription,
} from "@inkandswitch/patchwork-plugins";
import { PluginRegistry } from "@inkandswitch/patchwork-plugins/dist/registry/registry";
import { useEffect, useMemo, useState } from "react";
import { datatypeDefaultTool, resolvePreferredTool } from "./toolMemory";
import type { ToolPreferences } from "./types";

/** A document's datatype id (`@patchwork.type`), once it has loaded. */
export function useDocType(url?: AutomergeUrl): string | undefined {
  const [doc] = useDocument<HasPatchworkMetadata>(url);
  return doc?.["@patchwork"]?.type;
}

/**
 * A function that renames a document, via its datatype's `setTitle`; null
 * while the datatype is loading, or if it can't set a title. (The folder's
 * link to the document follows on its own: the sidebar copies a document's
 * title into its folder entry.)
 */
export function useTitleSetter(
  url?: AutomergeUrl,
): ((title: string) => void) | null {
  const handle = useDocHandle<HasPatchworkMetadata>(url, { suspense: false });
  const type = useDocType(url);
  const [setTitle, setSetTitle] = useState<
    ((doc: unknown, title: string) => void) | null
  >(null);

  useEffect(() => {
    setSetTitle(null);
    if (!type) return;
    let cancelled = false;
    const registry = getRegistry("patchwork:datatype") as PluginRegistry<
      DatatypeDescription,
      DatatypeImplementation
    >;
    registry.load(type).then((datatype) => {
      const set = (
        datatype?.module as { setTitle?: (doc: unknown, title: string) => void }
      )?.setTitle;
      if (!cancelled && set) setSetTitle(() => set);
    });
    return () => {
      cancelled = true;
    };
  }, [type]);

  return useMemo(
    () =>
      handle && setTitle
        ? (title: string) => handle.change((doc) => setTitle(doc, title))
        : null,
    [handle, setTitle],
  );
}

/**
 * Resolve a human-readable title for a document by loading its datatype and
 * calling `getTitle`. Falls back to a short document id while loading.
 */
export function useDocTitle(url?: AutomergeUrl): string {
  const [doc] = useDocument<HasPatchworkMetadata>(url);
  const [title, setTitle] = useState<string>("");

  useEffect(() => {
    if (!url || !doc) {
      return;
    }
    const type = doc["@patchwork"]?.type;
    if (!type) {
      return;
    }

    let cancelled = false;
    const registry = getRegistry("patchwork:datatype") as PluginRegistry<
      DatatypeDescription,
      DatatypeImplementation
    >;
    registry.load(type).then((datatype) => {
      if (cancelled || !datatype) {
        return;
      }
      setTitle(datatype.module.getTitle(doc));
    });

    return () => {
      cancelled = true;
    };
  }, [url, doc]);

  if (title) return title;
  if (!url) return "";
  return url.replace(/^automerge:/, "").slice(0, 8);
}

export type SlotTool = {
  id: string;
  name: string;
  icon?: string;
};

/**
 * Live, registry-driven list of every `patchwork:component` carrying `tag`
 * (e.g. `"context-tool"` or `"system-tray"`), sorted by name. Replaces the old
 * model of a configured array of ids read from a shared config doc: a
 * component just declares its tag and shows up wherever that tag is
 * rendered, with no curation step and nothing to migrate. Mirrors threepane's
 * `useTaggedComponents` Solid hook.
 *
 * Reactive to the registry's `"changed"` event, so a late-registering or
 * hot-reloaded plugin appears without a remount.
 */
export function useTaggedComponents(tag: string): SlotTool[] {
  const [registryVersion, setRegistryVersion] = useState(0);

  useEffect(() => {
    const registry = getRegistry("patchwork:component");
    return registry.on("changed", () => setRegistryVersion((v) => v + 1));
  }, []);

  return useMemo(() => {
    const registry = getRegistry<ToolDescription>("patchwork:component");
    return (registry.all?.() ?? [])
      .filter((description) => (description.tags ?? []).includes(tag))
      .map((description) => ({
        id: description.id,
        name: description.name || description.id,
        icon: description.icon,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // registryVersion drives recomputation as plugins register/unregister.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tag, registryVersion]);
}

export type SupportedTools = {
  /** Listed tools that can render this document, sorted by relevance. */
  tools: ToolDescription[];
  /**
   * Id of the tool used when no explicit tool is chosen; undefined when only a
   * `*` tool opens this type, so the view offers the doc's suggested package.
   */
  fallbackId: string | undefined;
  /** The document's `@patchwork.type`, used to key per-datatype preferences. */
  type: string | undefined;
};

/**
 * Resolve the tools that can render a document, refreshing as plugins register
 * or the document's type changes.
 */
export function useSupportedTools(url?: AutomergeUrl): SupportedTools {
  const [doc] = useDocument<HasPatchworkMetadata>(url);
  const type = doc?.["@patchwork"]?.type;
  const [registryVersion, setRegistryVersion] = useState(0);

  useEffect(() => {
    const registry = getRegistry("patchwork:tool");
    return registry.on("changed", () => setRegistryVersion((v) => v + 1));
  }, []);

  const tools = useMemo(() => {
    if (!type) return [];
    return getSupportedToolsForType(type).filter(
      (tool) => !(tool as ToolDescription).unlisted,
    ) as unknown as ToolDescription[];
    // registryVersion intentionally re-triggers resolution on registry changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, registryVersion]);

  const fallbackId = useMemo(() => {
    if (!doc || !type) return undefined;
    try {
      return datatypeDefaultTool(getFallbackTool(doc), type);
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, type, registryVersion]);

  return { tools, fallbackId, type };
}

export type EffectiveTool = SupportedTools & {
  /**
   * The tool the panel should actually render, applying the preference chain
   * (explicit choice → last-for-doc → last-for-type → datatype default).
   */
  toolId: string | undefined;
};

/**
 * Resolve the effective tool for a panel: the explicit per-panel choice if set,
 * otherwise the remembered preference for this document, then this datatype,
 * then the datatype's default. Also returns the supported tools / fallback /
 * type so callers can render a picker without re-querying.
 */
export function useEffectiveTool(
  url: AutomergeUrl | undefined,
  explicitToolId: string | undefined,
  preferences: ToolPreferences | undefined,
): EffectiveTool {
  const supported = useSupportedTools(url);
  const { tools, fallbackId, type } = supported;

  const toolId = useMemo(() => {
    if (!url) return explicitToolId;
    const supportedIds = new Set(tools.map((tool) => tool.id));
    return resolvePreferredTool({
      explicitToolId,
      url,
      type,
      supportedIds,
      fallbackId,
      preferences,
    });
  }, [url, explicitToolId, tools, fallbackId, type, preferences]);

  return { ...supported, toolId };
}

/**
 * The Lucide icon name a datatype declares (`icon` on its plugin), tracking
 * the registry so a late-registering datatype picks up its icon.
 */
export function useDatatypeIcon(type: string | undefined): string | undefined {
  const [registryVersion, setRegistryVersion] = useState(0);

  useEffect(() => {
    const registry = getRegistry("patchwork:datatype");
    return registry.on("changed", () => setRegistryVersion((v) => v + 1));
  }, []);

  return useMemo(() => {
    if (!type) return undefined;
    const description = getRegistry("patchwork:datatype").get(type) as
      | { icon?: string }
      | undefined;
    return description?.icon;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, registryVersion]);
}
