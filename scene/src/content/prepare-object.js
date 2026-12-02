import { contentOf, describeForHumans, describeSource, matchProviders } from "./providers.js";
import { newRenderDoc, seededRenderDoc } from "../shared/datatype.js";
import { defaultParams } from "../shared/params.js";
import { parseAutomergeLink } from "../shared/dnd.js";
import { placeObject } from "../shared/ops.js";

async function titleOf(registry, sourceDoc, datatype) {
  try {
    const reg = datatype ? await registry("patchwork:datatype") : null;
    const dt = reg ? await reg.load(datatype) : null;
    const t = dt?.module?.getTitle?.(sourceDoc);
    if (t) return String(t);
  } catch {
    // fall back below
  }
  return String(sourceDoc?.title || sourceDoc?.name || datatype || "Object");
}

/** Resolve a source and allocate the per-object render its provider requires. */
export async function prepareObject({ repo, registry, check }, input, opts = {}) {
  check();
  const link = parseAutomergeLink(input);
  if (!link) throw new Error("That doesn't look like an automerge URL.");
  const url = link.url;
  const heads = opts.heads?.length ? opts.heads : link.heads;
  let source;
  try {
    source = await repo.find(url);
  } catch (err) {
    throw new Error(`Couldn't open that document: ${err?.message ?? err}`);
  }
  const sourceDoc = source.doc();
  const info = describeSource(sourceDoc);
  check();
  const providers = matchProviders(registry("scene:source").filter(() => true), info);
  const provider = opts.providerId ? (providers.find((p) => p.id === opts.providerId) ?? null) : (providers[0] ?? null);
  if (!provider) {
    if (opts.providerId) throw new Error(`The provider “${opts.providerId}” can't show ${describeForHumans(info)}.`);
    throw new Error(`No scene provider is installed for ${describeForHumans(info)}.`);
  }
  const name = opts.name || (await titleOf(registry, sourceDoc, info.datatype));
  // A "file" provider's source already is a GLB: no render doc, no copy (README.md, "`scene` — the composition").
  check();
  const renderHandle = contentOf(provider) !== "built" ? null : await repo.create2(seededRenderDoc(newRenderDoc({ title: name, parent: url, providerId: provider.id, params: defaultParams(provider.params) }), opts.render));
  check();
  // A URL with heads names a version: show that one. (A file object is
  // shown straight from its file, so it has nothing to fix.) A link with
  // heads is a pinned value of that scene (native/links.js).
  const at = heads?.length && (renderHandle || contentOf(provider) === "scene") ? { heads: [...heads] } : null;
  return { name, sourceUrl: url, providerId: provider.id, renderUrl: renderHandle?.url ?? null, at };
}

/** The same placement plan for a drop in the editor and a document action. */
export async function planObject(make, doc, input, opts = {}) {
  const id = opts.id || ("o" + Math.random().toString(36).slice(2, 10));
  if (doc().objects?.[id]) throw new Error("This scene already has an object “" + id + "”.");
  const made = await make(input, opts);
  return placeObject({ ...opts, ...made, id });
}
