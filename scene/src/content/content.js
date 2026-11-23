// A stage's content (README.md, "Content"): how each object of its doc
// becomes something drawn. The stage tells it, object by object, what the
// doc and the display say (`place`) and what has gone (`forget`); it finds
// the source's provider, routes the object (providers.js routeOf), keeps a
// built object's render built and current (render-manager.js), shows a file
// as it is (glb-queue.js), draws a stand-in, and says each object's state.
// This is all the stage knows of content.

import { createRenderManager } from "./render-manager.js";
import { createGLBQueue } from "./glb-queue.js";
import { contentState, statusOf } from "./state.js";
import { isGroup } from "../shared/groups.js";
import { contentOf, routeOf, showsContent } from "./providers.js";
import { prepareObject } from "./prepare-object.js";
import { parseAutomergeUrl } from "../shared/dnd.js";
import { fileBytes } from "../shared/file-content.js";
import { CONTEXT_EVENT, REBUILD_EVENT } from "../shared/embed.js";

/** Load priority of the selected object: before anything else. */
const SELECTED_PRIORITY = 1e12;

/** An infoUrl / sourceUrl that is really an automerge URL, else null. */
function docUrl(v) {
  return typeof v === "string" && v.startsWith("automerge:") ? parseAutomergeUrl(v) : null;
}

/** How big an object's hint says it is (bigger loads first). */
function hintVolume(o) {
  const b = o?.hint?.bounds;
  if (!b || !Array.isArray(b.min) || !Array.isArray(b.max)) return 0;
  const v = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * @param {{
 *   repo: object,                      // the stage's (read-only for a read-only stage)
 *   time: object,                      // the stage's one time (stage/time.js)
 *   readOnly: boolean,                 // build nothing, write nothing
 *   announce: object | null,           // told which docs it shows live (stage/announce.js)
 *   root: HTMLElement,                 // where embedded build controls ask (embed.js)
 *   scope: object,                     // the viewport as the stage sees it: setGLB, setHint, contentOf, ok
 *   sources: object,                   // the scene:source registry
 *   registry: (type: string) => object | null,
 *   doc: () => object,
 *   selected: () => string | null,     // this stage's element of the viewer's selection: it loads first
 *   writable: () => boolean,
 *   change: (fn: Function) => void,  // guarded write to the live scene
 *   onStatus: () => void,              // an object's state changed
 *   onDrawn: () => void,               // something new is drawn (a GLB arrived)
 *   onSources: () => void,             // the sources changed: place every object again
 *   onProviders: () => void,           // which provider a render doc names is known, or changed
 * }} o
 */
export function createContent({ repo, time, readOnly, announce, root, scope, sources, registry, doc, selected, writable, change, onStatus, onDrawn, onSources, onProviders }) {
  let dead = false;
  const repairs = new Map(); // one attempt per object and source until it changes or is retried
  const routes = new Map(); // id → where its content was routed at the last place: "built", "file", "scene" or null
  // id → what is known of its content, by route: { content: "built", ...what the manager said },
  // { content: "file", file: the queue's word }, { content: null, missing: a provider id }
  const objState = new Map();
  const placed = new Map(); // id → the object as last placed
  const hintKeys = new Map(); // id → hint bounds last given to the viewport
  const drawn = new Map(); // id → the stand-in bytes drawn for it
  const createdHere = new Set(); // render docs made here and not yet tracked: nobody else knows of them, so the first build needn't wait
  // has the manager said which provider this object's render doc names? (not before the doc has loaded)
  const said = (st) => st?.content === "built" && st.loaded;
  /** An object's state (./state.js), from what is known of it. */
  /** The provider's ParamSpecs for an object's source (its params(doc)), or null before they are known. */
  const specsOf = (id) => objState.get(id)?.specs ?? null;

  function stateOf(id) {
    const s = objState.get(id);
    if (!s) return null;
    if (s.state) return s.state;
    return contentState({ route: s.content, file: s.file, missing: s.missing });
  }

  const listProviders = () => {
    try {
      return sources?.filter?.(() => true) ?? [];
    } catch {
      return [];
    }
  };
  /** The kind of content a registered provider makes (providers.js contentOf), else null. */
  const kindOf = (providerId) => contentOf(sources.get(providerId));
  const unusable = new Set(); // sources already warned about: they declare no content kind
  /** Say once of each registered source that declares no content kind: it is never used. */
  function warnUnusable() {
    for (const p of listProviders()) {
      if (!p?.id || contentOf(p) || unusable.has(p.id)) continue;
      unusable.add(p.id);
      console.warn(`[scene] source “${p.id}” declares no content kind ("file" or "built"), so it isn't used`);
    }
  }
  warnUnusable();
  const offSources = sources.on?.("changed", () => {
    manager.providersChanged();
    if (dead) return;
    warnUnusable();
    onSources();
  });

  async function loadProvider(id) {
    if (!sources.has(id)) return null;
    const p = await sources.load(id);
    if (!p?.module) return null;
    return { id, name: p.name ?? id, params: p.params ?? [], cost: p.cost, version: p.version, module: p.module };
  }

  function setState(id, s) {
    objState.set(id, s);
    onStatus();
  }
  function clearState(id) {
    if (objState.delete(id)) onStatus();
  }

  /** Give the viewport a placeholder box (only when it changed); true if there is one. */
  function applyHint(id, b) {
    const hk = b ? `${b.min}|${b.max}` : "";
    if (hintKeys.get(id) !== hk) {
      hintKeys.set(id, hk);
      scope.setHint(id, b ?? null);
    }
    return !!hk;
  }

  const manager = createRenderManager({
    repo,
    time,
    readOnly,
    announce,
    loadProvider,
    onState: (id, s) => {
      const was = objState.get(id);
      const before = was?.bounds;
      // the provider its render doc names is one the scene calls for (packages)
      const providerNews = said(was) !== said({ ...s, content: "built" }) || was?.providerId !== s.providerId;
      objState.set(id, { ...s, content: "built" });
      if (providerNews) onProviders();
      // its settings changed with its source (a provider's params(doc); the manager keeps the same
      // array while they don't): what reads them (the inspector) updates, as after a GLB arrives
      if (was && was.specs !== s.specs) onDrawn();
      // a render doc's own bounds stand in until its GLB loads (unless the scene has a hint)
      if (String(before?.min) + String(before?.max) !== String(s.bounds?.min) + String(s.bounds?.max)) {
        const o = placed.get(id);
        if (o && !o.hint?.bounds) applyHint(id, s.bounds);
      }
      tellAll();
      onStatus();
    },
    // (a GLB that can't be parsed is the manager's to say: it rejects)
    onGLB: async (id, bytes) => {
      try {
        await scope.setGLB(id, bytes);
      } catch (err) {
        console.warn("[scene] GLB failed to parse", err);
        throw err;
      } finally {
        if (!dead) onDrawn();
      }
    },
  });

  const queue = createGLBQueue({
    time,
    find: (url) => repo.find(url),
    read: (h) => fileBytes(h.doc()),
    parse: async (id, bytes) => {
      try {
        await scope.setGLB(id, bytes);
      } catch (err) {
        console.warn("[scene] GLB failed to parse", err);
        throw new Error(`GLB failed to load: ${err?.message ?? err}`);
      }
      if (!dead) onDrawn();
    },
    onState: (id, st) => setState(id, { content: "file", file: { phase: st.phase, error: st.error, retrying: st.retrying } }),
  });

  // what is shown loads biggest first, the selection first of all
  const priorityOf = (id, o) => (id === selected() ? SELECTED_PRIORITY : hintVolume(o));

  // Whoever asked after a render's object with CONTEXT_EVENT (below), the
  // embedded build controls, passing `tell`: told its state and fixed version
  // again whenever either changes, until it stops.
  const told = new Map(); // render url → Set of tell(state, at)
  const toldSeen = new Map(); // render url → what they were last told, as a string
  function tellAll() {
    for (const [url, fns] of told) {
      const id = [...placed].find(([, o]) => o?.renderUrl === url)?.[0];
      const now = id == null ? [null, null, null] : [stateOf(id), placed.get(id).at ?? null, specsOf(id)];
      const key = JSON.stringify(now);
      if (toldSeen.get(url) === key) continue;
      toldSeen.set(url, key);
      for (const fn of [...fns]) fn(...now);
    }
  }

  /** What the manager tracks an object with: its docs, whether this scene made the render, and its fixed version. */
  // (made here counts once: tracked again later, an undo or a stand-in let go, others may know of it by then)
  const trackSpec = (o) => ({ sourceUrl: o.sourceUrl, renderUrl: o.renderUrl, createdHere: createdHere.delete(o.renderUrl), at: o.at ?? null });

  /** Stop loading an object's own content (it shows something else, or nothing). */
  function unload(id) {
    manager.untrack(id);
    queue.remove(id);
  }

  function missingRender(id, o) {
    const fail = (error) => ({ state: "failed", in: "load", error, retrying: false });
    if (!writable() || !o.sourceUrl) {
      const error = o.sourceUrl ? "Missing render document. Open a writable view to repair this object." : "Missing source document for this built object.";
      if (objState.get(id)?.state?.error !== error) setState(id, { content: null, state: fail(error) });
      return;
    }
    const { sourceUrl, providerId } = o;
    const previous = repairs.get(id);
    if (previous?.sourceUrl === sourceUrl && previous.providerId === providerId) return;
    const attempt = { sourceUrl, providerId };
    repairs.set(id, attempt);
    setState(id, { content: null, state: { state: "loading" } });
    const current = (obj) => !dead && repairs.get(id) === attempt && obj?.sourceUrl === sourceUrl && obj.providerId === providerId && !obj.renderUrl;
    make(sourceUrl, { providerId, name: o.name }).then(({ renderUrl }) => {
      if (!renderUrl || !current(doc().objects?.[id])) return;
      change((d) => {
        if (current(d.objects?.[id])) d.objects[id].renderUrl = renderUrl;
      });
    }).catch((err) => {
      if (current(doc().objects?.[id])) setState(id, { content: null, state: fail(String(err?.message ?? err)) });
    });
  }

  /**
   * Draw object `id` as the doc and the display say: `o` as it is in the doc,
   * `shown` whether it's visible, `show` what an extension displays as its
   * content (a file doc's URL, or a stand-in's GLB bytes), `opened` whether a
   * stage is open under it. Only what is shown loads; once loaded it stays
   * loaded. → true when its route moved (what's shown changed).
   */
  function place(id, o, { shown, show = undefined, opened = false }) {
    placed.set(id, o);
    const route = typeof show === "string" ? "file" : routeOf(o, kindOf);
    const needsRender = route == null && o.providerId && kindOf(o.providerId) === "built";
    if (!needsRender) repairs.delete(id);
    const moved = routes.has(id) && routes.get(id) !== route;
    routes.set(id, route);
    // what was said about content of another kind no longer applies
    if (objState.has(id) && objState.get(id).content !== route) clearState(id);
    // a stand-in (the veil) is drawn through the GLB path, so box and picking go by it; nothing of the object's own loads
    if (show instanceof Uint8Array) {
      unload(id);
      applyHint(id, o.hint?.bounds ?? objState.get(id)?.bounds);
      if (drawn.get(id) !== show) {
        drawn.set(id, show);
        clearState(id);
        Promise.resolve(scope.setGLB(id, show))
          .catch((err) => console.warn("[scene] a stand-in failed to draw", err))
          .then(() => dead || onDrawn());
      }
      return moved;
    }
    // (its own content loads again below, and the stand-in stays up until that has)
    drawn.delete(id);
    if (route === "built") {
      queue.remove(id);
      applyHint(id, o.hint?.bounds ?? objState.get(id)?.bounds);
      if (o.sourceUrl && (shown || manager.has(id))) manager.track(id, trackSpec(o));
      if (told.has(o.renderUrl)) tellAll();
      return moved;
    }
    if (route === "file") {
      // what this viewer sees: a displayed source, or the object's own
      const src = docUrl(show ?? o.sourceUrl);
      if (!src) return moved;
      manager.untrack(id);
      applyHint(id, o.hint?.bounds);
      if (shown) queue.ensure(id, src, priorityOf(id, o));
      // dropped before it loaded: "not asked for" again, not loading or failing
      else if (queue.cancel(id)) clearState(id);
      return moved;
    }
    if (route === "scene") {
      // its content is a stage (a link's doc, opened by a view plugin): with
      // one open under it, that is what's drawn; else its hint, the room the host gives it
      unload(id);
      applyHint(id, opened ? null : o.hint?.bounds);
      clearState(id);
      return moved;
    }
    // Nothing to load (no provider here says what it is): drawn as its
    // hint, as anything is while its content hasn't arrived; "no provider"
    // while the registry lacks the one it names (the packages prompt offers it).
    unload(id);
    applyHint(id, o.hint?.bounds);
    const want = typeof o.providerId === "string" && o.providerId && !sources.has(o.providerId) ? o.providerId : null;
    if (needsRender) missingRender(id, o);
    else if (!want) clearState(id);
    else if (objState.get(id)?.missing !== want) setState(id, { content: null, missing: want });
    return moved;
  }

  /** Object `id` is gone, or is a group: nothing of it loads or is said. */
  function forget(id) {
    repairs.delete(id);
    unload(id);
    routes.delete(id);
    placed.delete(id);
    hintKeys.delete(id);
    drawn.delete(id);
    clearState(id);
  }

  /** The ids content holds anything for. */
  const ids = () => new Set([...manager.ids(), ...queue.ids(), ...routes.keys()]);

  /** Has the content shown loaded (or failed)? Without WebGL nothing loads: yes. */
  function allIn() {
    if (!scope.ok) return true;
    const objects = doc().objects ?? {};
    for (const [oid, o] of Object.entries(objects)) {
      // (an object with nothing to load, its shape its traits' data, is in)
      if (!showsContent(o) || o.visible === false) continue;
      // a link's content is its doc's, whose stage answers for it
      if (routes.get(oid) === "scene") continue;
      if (scope.contentOf(oid)?.loaded) continue;
      const st = stateOf(oid)?.state;
      if (st === "failed" || st === "no-provider") continue;
      return false;
    }
    return true;
  }

  async function make(input, opts) {
    function check() {
      if (dead) throw new Error("The scene was closed.");
      if (!writable()) throw new Error("This scene is read-only here.");
    }
    const made = await prepareObject({ repo, registry, check }, input, opts);
    if (made.renderUrl) createdHere.add(made.renderUrl);
    return made;
  }

  /** Build an object's render doc now (loading it first if it's hidden). @returns {boolean} whether there was one */
  function rebuild(id) {
    const o = doc().objects?.[id];
    if (o?.providerId && !o.renderUrl && writable() && kindOf(o.providerId) === "built") {
      repairs.delete(id);
      missingRender(id, o);
      return true;
    }
    if (!o?.renderUrl) return false;
    if (manager.has(id)) {
      manager.rebuild(id);
      return true;
    }
    // Hidden, so not loaded yet (README.md, "Using it": only what is shown
    // loads): an explicit rebuild loads it first. It then stays tracked,
    // like anything that has loaded.
    if (!o.sourceUrl) return false;
    const url = o.renderUrl;
    Promise.resolve(manager.track(id, trackSpec(o)))
      .then(() => {
        if (!dead && doc().objects?.[id]?.renderUrl === url) manager.rebuild(id);
      })
      .catch((err) => console.warn("[scene] rebuild failed to start", err));
    return true;
  }

  /**
   * The `at` that would fix an object at exactly what its render was last
   * built from, or null (not built here yet, not tracked, or not built content).
   * Writing it is the caller's: `ops.setField(scene, id, "at", point)`.
   */
  function fixPoint(id) {
    const o = doc().objects?.[id];
    if (!o?.renderUrl || !manager.has(id)) return null;
    const point = manager.fixPoint(id);
    if (!point) return null;
    // fresh arrays: automerge won't take a value that is already in a document
    const out = { heads: [...point.heads] };
    const deps = Object.entries(point.deps ?? {});
    if (deps.length) out.deps = Object.fromEntries(deps.map(([u, h]) => [u, [...h]]));
    return out;
  }

  /**
   * What object `id` shows and how it got there (API.md, `content(id)`): what
   * is drawn (`loaded`, `box`, `extras`, `stats`, `root`: the viewport's),
   * where its content was routed (`route`), its `state` (./state.js), for
   * built content what is known of its render (`render`: providerId,
   * providerName, pinned, builtAt, builtHeads, bounds, at, notes) and `fix`,
   * the `at` that fixes it at what it shows; null when there is none of it.
   */
  function of(id) {
    const drawn = scope.contentOf(id);
    const s = objState.get(id);
    if (!drawn && !s && !routes.has(id)) return null;
    const built = s?.content === "built";
    const { content: _c, loaded: _l, state: _s, ...render } = built ? s : {};
    return Object.freeze({
      loaded: drawn?.loaded ?? false,
      box: drawn?.box ?? null,
      extras: drawn?.extras ?? null,
      stats: drawn?.stats ?? null,
      root: drawn?.root ?? null,
      route: routes.get(id) ?? null,
      state: stateOf(id),
      render: built ? Object.freeze(render) : null,
      get fix() {
        return fixPoint(id);
      },
    });
  }

  // rebuild requests from embedded controls (../shared/embed.js)
  const onRebuild = (e) => {
    const url = e.detail?.renderUrl;
    const entry = Object.entries(doc().objects ?? {}).find(([, o]) => o?.renderUrl === url);
    if (!entry) return;
    e.preventDefault();
    rebuild(entry[0]);
  };
  // embedded controls asking after their render's object: its state and fixed version now, and later through `tell`
  const onContext = (e) => {
    const url = e.detail?.renderUrl;
    if (!url) return;
    const entry = Object.entries(doc().objects ?? {}).find(([, x]) => x?.renderUrl === url);
    if (!entry) return;
    e.detail.at = entry[1].at ?? null;
    e.detail.state = stateOf(entry[0]);
    e.detail.specs = specsOf(entry[0]);
    const tell = e.detail.tell;
    if (typeof tell !== "function") return;
    if (!told.has(url)) told.set(url, new Set());
    told.get(url).add(tell);
    e.detail.stop = () => told.get(url)?.delete(tell);
  };
  root.addEventListener(REBUILD_EVENT, onRebuild);
  root.addEventListener(CONTEXT_EVENT, onContext);

  return Object.freeze({
    place,
    forget,
    ids,
    allIn,
    of,
    /** the providers named by the render docs it has heard from */
    providerIds: () => [...objState.values()].map((s) => s?.providerId),
    /** has every shown built object with a source said which provider its render doc names? */
    rendersKnown() {
      const objects = doc().objects ?? {};
      for (const [id, route] of routes) if (route === "built" && objects[id]?.sourceUrl && !said(objState.get(id))) return false;
      return true;
    },
    /** What each object's state says to people (local.status), of `objects` (the doc's; a group says nothing): { [id]: frozen status }. */
    statuses({ objects, writable }) {
      const out = {};
      for (const id of ids()) {
        const st = objects[id] && !isGroup(objects[id]) ? statusOf(of(id)?.state, { writable }) : null;
        if (st) out[id] = Object.freeze(st);
      }
      return out;
    },
    make,
    rebuild,
    /** for probes and tests (the stage's __sceneDebug): its render manager and GLB queue */
    debug: Object.freeze({ manager, queue }),
    dispose() {
      dead = true;
      if (typeof offSources === "function") offSources();
      root.removeEventListener(REBUILD_EVENT, onRebuild);
      root.removeEventListener(CONTEXT_EVENT, onContext);
      queue.dispose();
      manager.dispose();
    },
  });
}
