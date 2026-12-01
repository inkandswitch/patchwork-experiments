/**
 * Seeing what it is working on.
 *
 * The agent can read a document's data and read the DOM, and neither tells it
 * whether the thing *looks* right. A cube rendered at the wrong scale, text
 * overflowing its box, a canvas that is drawing nothing — all of those are
 * invisible in a DOM dump and obvious in a picture.
 *
 * Two capture paths, because they fail differently:
 *
 *   - a `<canvas>` is read directly with `toDataURL`, which is exact. WebGL
 *     canvases only keep their buffer when asked to, so a blank result gets an
 *     explanation rather than a blank image.
 *   - anything else is rasterized through SVG `foreignObject`, implemented here
 *     rather than pulled from a CDN: the obvious library produced a blank
 *     rectangle in headless Chrome while a minimal foreignObject rasterized the
 *     same content correctly. It cannot see cross-origin images, and it renders
 *     text with the page's own fonts.
 *
 * Images are downscaled and re-encoded as JPEG before they go anywhere: this
 * ends up in a document that syncs, and in a prompt on every subsequent turn,
 * so a full-resolution PNG would be expensive twice over.
 */

import { bytes } from "../documents/format.js"
import { fitWithin, MAX_IMAGE_SIDE } from "../documents/images.js"
import { viewShowing } from "./environment.js"

const VIEWPORT_WIDTH = 1280
const VIEWPORT_HEIGHT = 800

const DEFAULT_QUALITY = 0.7

const XHTML = "http://www.w3.org/1999/xhtml"
const SVG_NS = "http://www.w3.org/2000/svg"

/**
 * Copy an element's *computed* styles onto a clone, recursively.
 *
 * A clone inherits nothing: it is detached from the document, so no stylesheet
 * applies to it and it would rasterize as unstyled text. Every screenshot
 * library does some version of this; doing it here keeps a third party out of
 * the path and lets the canvas handling below be correct.
 */
function inlineComputedStyles(source, clone, view) {
  const computed = view.getComputedStyle(source)
  let css = ""
  for (const property of computed) {
    css += `${property}:${computed.getPropertyValue(property)};`
  }
  clone.setAttribute("style", css)

  const sourceChildren = source.children
  const cloneChildren = clone.children
  for (let i = 0; i < sourceChildren.length && i < cloneChildren.length; i++) {
    inlineComputedStyles(sourceChildren[i], cloneChildren[i], view)
  }
}

/** An element and its descendants of one tag, in document order — the same order in a clone. */
function selfAndAll(element, tag) {
  const all = [...(element.querySelectorAll?.(tag) ?? [])]
  return element.tagName?.toLowerCase() === tag ? [element, ...all] : all
}

/**
 * Give each image in the clone its pixels as a data URL, drawn from the loaded
 * original. One that is not loaded yet, or is cross-origin and so cannot be
 * read, is left as it was.
 */
export function inlineImages(element, clone, doc) {
  const sources = selfAndAll(element, "img")
  const copies = selfAndAll(clone, "img")
  for (let i = 0; i < sources.length && i < copies.length; i++) {
    const source = sources[i]
    const src = source.currentSrc || source.src || ""
    if (!src || src.startsWith("data:")) continue
    const width = source.naturalWidth
    const height = source.naturalHeight
    if (!source.complete || !width || !height) continue
    try {
      const canvas = doc.createElement("canvas")
      canvas.width = width
      canvas.height = height
      canvas.getContext("2d").drawImage(source, 0, 0)
      copies[i].setAttribute("src", canvas.toDataURL("image/png"))
      copies[i].removeAttribute("srcset")
    } catch {
      // Tainted by another origin: it stays missing, as the result says.
    }
  }
}

/** More elements than this, and a DOM picture is refused rather than attempted. */
export const MAX_ELEMENTS = 4000

/** More serialized markup than this, likewise. */
export const MAX_MARKUP = 32 * 1024 * 1024

/** How long an image may take to load or decode before the capture gives up. */
export const IMAGE_LOAD_MS = 15000

const what = (element) => (element?.tagName ? `<${element.tagName.toLowerCase()}>` : "The element")

/**
 * Load an image, or fail saying so, within IMAGE_LOAD_MS. An image that never
 * fires `load` or `error` — a huge SVG, a page the browser has frozen — left
 * the call waiting forever.
 */
export function loadImage(view, src, label, ms = IMAGE_LOAD_MS) {
  const image = new (view.Image ?? globalThis.Image)()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      image.onload = image.onerror = null
      image.src = ""
      reject(new Error(`${label} did not load within ${Math.round(ms / 1000)} s.`))
    }, ms)
    image.onload = () => (clearTimeout(timer), resolve(image))
    image.onerror = () => (clearTimeout(timer), reject(new Error(`${label} could not be decoded as an image.`)))
    image.src = src
  })
}

/**
 * Rasterize an element by way of an SVG foreignObject.
 *
 * Measured working in headless Chrome, which matters: `modern-screenshot` from
 * a CDN produced a byte-identical blank rectangle every time, while a minimal
 * foreignObject rasterized the same content correctly. Rather than debug
 * somebody else's build, this does the small thing directly.
 *
 * Canvases get special handling the libraries generally get wrong: `cloneNode`
 * copies a canvas element but not its pixels, so each one is swapped for an
 * `<img>` of its current contents. That makes a mixed view — a chart beside its
 * controls — come out whole.
 */
export async function rasterize(element, { width, height, doc }) {
  const view = doc.defaultView ?? globalThis
  // Every element's computed style is copied, a few kilobytes each, so the
  // whole Patchwork page — the agent's own transcript in it, with every
  // picture taken so far — made hundreds of megabytes of markup, and the call
  // sat "running" while the page choked on it. Refused up front instead.
  const count = (element.getElementsByTagName?.("*").length ?? 0) + 1
  if (count > MAX_ELEMENTS) {
    throw new Error(
      `${what(element)} has ${count} elements, more than the ${MAX_ELEMENTS} a picture can be drawn from without stalling the page. Capture an open document (mountId), or pass a selector for the part you want to see.`
    )
  }
  const clone = element.cloneNode(true)
  inlineComputedStyles(element, clone, view)

  // The root must not carry its own off-screen offset into the SVG.
  clone.style.position = "static"
  clone.style.left = "0"
  clone.style.top = "0"
  clone.style.margin = "0"

  // An image inside the SVG is loaded by the SVG, which may fetch nothing: a
  // `blob:` or http source comes out as a broken-image icon. Images first,
  // because the canvas swap below adds images of its own to the clone.
  inlineImages(element, clone, doc)

  // Canvas pixels do not survive cloneNode; substitute an image of each.
  const sourceCanvases = [...element.querySelectorAll("canvas")]
  const clonedCanvases = [...clone.querySelectorAll("canvas")]
  for (let i = 0; i < sourceCanvases.length && i < clonedCanvases.length; i++) {
    try {
      const snapshot = doc.createElement("img")
      snapshot.src = sourceCanvases[i].toDataURL("image/png")
      snapshot.setAttribute("style", clonedCanvases[i].getAttribute("style") ?? "")
      clonedCanvases[i].replaceWith(snapshot)
    } catch {
      // A tainted canvas cannot be read; leave the blank one rather than fail.
    }
  }

  const wrapper = doc.createElementNS(XHTML, "div")
  wrapper.setAttribute("xmlns", XHTML)
  if (element === doc.body || element === doc.documentElement) {
    wrapper.style.transform = `translate(${-view.scrollX}px, ${-view.scrollY}px)`
  }
  wrapper.append(clone)

  const serialized = new view.XMLSerializer().serializeToString(wrapper)
  const svg =
    `<svg xmlns="${SVG_NS}" width="${width}" height="${height}">` +
    `<foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`

  if (svg.length > MAX_MARKUP) {
    throw new Error(
      `${what(element)} serializes to ${bytes(svg.length)} of markup, more than the ${bytes(MAX_MARKUP)} a picture can be drawn from. Pass a selector for a smaller part of it.`
    )
  }

  const image = await loadImage(view, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, "the view's markup")

  const canvas = doc.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  context.fillStyle = "#ffffff"
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0)
  return canvas.toDataURL("image/png")
}

/**
 * Downscale and re-encode, so an image costs a sensible amount of context.
 *
 * This ends up in a document that syncs AND in the prompt on every subsequent
 * turn, so a full-resolution PNG would be expensive twice over.
 */
export async function shrink(dataUrl, options = {}) {
  return (await shrinkSized(dataUrl, options)).image
}

/**
 * `shrink`, saying how big the result is: `{ image, width, height }`, the
 * size null where nothing was decoded (no page to decode it in).
 */
export async function shrinkSized(dataUrl, { maxWidth, quality = DEFAULT_QUALITY, doc } = {}) {
  const ownerDocument = doc ?? globalThis.document
  if (!ownerDocument || !dataUrl?.startsWith("data:")) return { image: dataUrl, width: null, height: null }

  const view = ownerDocument.defaultView ?? globalThis
  const image = await loadImage(view, dataUrl, "the captured image")

  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  if (!width || !height) return { image: dataUrl, width: width || 0, height: height || 0 }

  const edge = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : VIEWPORT_WIDTH
  const size = fitWithin(width, height, { maxSide: Math.min(edge, MAX_IMAGE_SIDE) })
  const canvas = ownerDocument.createElement("canvas")
  canvas.width = size.width
  canvas.height = size.height

  const context = canvas.getContext("2d")
  // A white ground: JPEG has no alpha, and transparent pixels would otherwise
  // come out black and look like a rendering bug.
  context.fillStyle = "#ffffff"
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)

  return { image: canvas.toDataURL("image/jpeg", quality), width: size.width, height: size.height }
}

/** Is this element, or its only meaningful child, a canvas? */
export function canvasWithin(element) {
  if (!element) return null
  if (element.tagName === "CANVAS") return element
  const canvases = element.querySelectorAll?.("canvas") ?? []
  return canvases.length === 1 ? canvases[0] : null
}

/** Where a mount waits when no view of it is on screen: off-screen, but laid out. */
export const HOLDER_STYLE = `position:fixed;left:-10000px;top:0;width:${VIEWPORT_WIDTH}px;height:${VIEWPORT_HEIGHT}px;overflow:auto`

/**
 * The box a mount's container gets: the one `<patchwork-view>` gets from the
 * bootloader (core/bootloader/src/global.css), plus the 100%-by-100% content
 * div LegacyImpl renders a tool into, folded into one element.
 *
 * Inline, not a stylesheet rule, because the container moves between the
 * off-screen holder and the transcript, and neither carries Patchwork's rule.
 * Without it a mount was a bare div, sized by whatever its tool did: a tool
 * whose root is `position: absolute; inset: 0`, or `height: 100%`, collapsed
 * it to nothing (in Patchwork `contain: layout` makes the view the containing
 * block for those), and the screenshot came out 0 or 2 pixels tall.
 *
 * Not a real `<patchwork-view>`: setting its doc-url makes the element mount
 * the tool itself, a second time, from the registry, which has never heard of
 * a package the agent is still writing.
 */
export const VIEW_BOX_STYLE = "display:block;width:100%;height:100%;contain:layout;box-sizing:border-box"

/** Smaller than this on either side, a picture shows nothing worth looking at. */
export const MIN_SIDE = 16

/**
 * Taller than this many times its width, only the top is captured: a long
 * column shrunk to fit comes out as a sliver a few pixels wide.
 */
export const MAX_TALL = 4

/**
 * The size an element takes on screen, however its page styled it.
 *
 * `clientWidth` alone was 0 for an inline element, and for `display:
 * contents` — which is what a component `<patchwork-view>` is — so the live
 * page's first view measured 0×0. Here: the largest of the layout sizes and
 * the drawn rectangle, and for `display: contents` the union of its children,
 * which are what it draws.
 */
export function boxOf(element) {
  if (!element) return { width: 0, height: 0 }
  const view = element.ownerDocument?.defaultView ?? globalThis
  let display = ""
  try {
    display = view.getComputedStyle?.(element)?.display ?? ""
  } catch {
    /* not an element a style can be computed for */
  }
  if (display === "contents") {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const child of element.children ?? []) {
      const rect = child.getBoundingClientRect?.()
      const box = boxOf(child)
      if (!box.width || !box.height) continue
      const x = rect?.left ?? 0
      const y = rect?.top ?? 0
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + box.width)
      bottom = Math.max(bottom, y + box.height)
    }
    return right > left ? { width: Math.round(right - left), height: Math.round(bottom - top) } : { width: 0, height: 0 }
  }
  const rect = element.getBoundingClientRect?.() ?? {}
  return {
    width: Math.round(Math.max(element.offsetWidth || 0, element.clientWidth || 0, rect.width || 0)),
    height: Math.round(Math.max(element.offsetHeight || 0, element.clientHeight || 0, rect.height || 0)),
  }
}

/** Is a box big enough to be worth a picture? */
export const usable = (box) => box.width >= MIN_SIDE && box.height >= MIN_SIDE

/**
 * Why a picture this size would be useless, or null when it is fine. The
 * reason is said to the model, so it says what to do about it.
 */
export function tooSmall(box, what = "That element") {
  if (usable(box)) return null
  const size = `${box.width}×${box.height}`
  if (!box.width && !box.height) {
    return `${what} has no size (${size}): it is hidden (display: none, or inside something that is), not laid out yet, or draws everything outside its own box.`
  }
  return `${what} is ${size} pixels, under the ${MIN_SIDE}px a picture needs on each side, so a screenshot would show nothing. Its content may be positioned outside it, or it may be a sliver of a larger view: capture the view around it instead (a selector for the larger element, or no selector).`
}

/**
 * The part of a box to photograph: all of it, unless it is so tall that it
 * would shrink to a sliver, in which case the top of it.
 */
export function framing(box) {
  const cap = box.width * MAX_TALL
  return box.height > cap ? { width: box.width, height: cap, cropped: true } : { ...box, cropped: false }
}

/**
 * The canvas to read directly, when it IS the picture: a lone canvas that
 * fills most of what is being captured. A lone canvas in a corner — a
 * sparkline, an avatar, a measuring canvas left at 1×1 — was read as the
 * whole view, and the screenshot was that canvas.
 */
export function canvasFilling(target, box) {
  const canvas = canvasWithin(target)
  if (!canvas) return null
  if (canvas === target) return canvas
  const own = boxOf(canvas)
  return own.width * own.height >= 0.9 * box.width * box.height ? canvas : null
}

const frames = (doc) =>
  new Promise((resolve) => {
    const view = doc.defaultView ?? globalThis
    // A hidden tab never runs animation frames, so the wait is capped.
    const timer = setTimeout(resolve, 100)
    view.requestAnimationFrame?.(() => view.requestAnimationFrame?.(() => (clearTimeout(timer), resolve())))
    if (!view.requestAnimationFrame) clearTimeout(timer), resolve()
  })

/**
 * Lay a mount's container out so it has a size, until the returned function
 * puts it back.
 *
 * The transcript adopts a mount's container into the view beside the call
 * that opened it (ui/views.js), and that view is `display: none` whenever the
 * person has it collapsed — or has the panel closed, or has scrolled it out of
 * a virtual list. A container in there measures 0×0, and one in a narrow
 * sidebar can measure a few pixels. So a container too small to photograph is
 * moved to the off-screen holder, captured at its desktop size, and
 * returned to where it was. Moving it is what adopting it did, and the tool in
 * it keeps running.
 */
export async function layOut(container, doc) {
  if (usable(boxOf(container))) return () => {}
  const parent = container.parentNode
  const next = container.nextSibling
  let holder = doc.querySelector(".agent-mount-holder")
  const made = !holder
  if (made) {
    holder = doc.createElement("div")
    holder.className = "agent-mount-holder"
    holder.style.cssText = HOLDER_STYLE
    doc.body.append(holder)
  }
  holder.append(container)
  await frames(doc)
  return () => {
    // Back where it was; if that is gone, it stays parked in the holder.
    if (parent?.isConnected) parent.insertBefore(container, next?.parentNode === parent ? next : null)
    if (made && !holder.childElementCount) holder.remove()
  }
}

/**
 * Photograph an element, or say why not.
 *
 * `{ image, width, height, method, cropped }` — the size is what was
 * captured, before downscaling — or `{ rejected }`, a sentence for the model.
 * Never throws: a picture that cannot be taken, or would be useless, is a
 * finding, and a sliver of an image presented as a screenshot is worse than
 * none.
 */
export async function captureElement(target, { doc, maxWidth, what } = {}) {
  // A canvas may update its drawing buffer in a ResizeObserver after the
  // mount moves. Give the view a paint at its current size before reading it.
  await frames(doc)
  // The whole page is photographed at the window's size, however long it is.
  const page = target === doc.body || target === doc.documentElement
  const box = page ? boxOf(doc.documentElement) : boxOf(target)
  const small = tooSmall(box, what)
  if (small) return { rejected: small, ...box }
  const frame = framing(box)

  let raw
  let method
  try {
    const canvas = page ? null : canvasFilling(target, box)
    if (canvas) {
      method = "canvas"
      try {
        raw = canvas.toDataURL("image/png")
      } catch (err) {
        return { rejected: `Could not read the canvas: ${err?.message ?? err}. A cross-origin texture taints it.`, ...box }
      }
      // A WebGL context clears its drawing buffer after compositing unless it
      // was created with preserveDrawingBuffer, so this legitimately comes
      // back blank sometimes. Say so rather than returning an empty picture.
      if (!raw || raw.length < 200) {
        return {
          rejected:
            "The canvas read back empty. A WebGL canvas only keeps its pixels when created with { preserveDrawingBuffer: true }; capture right after a draw, or screenshot the surrounding element instead.",
          ...box,
        }
      }
    } else {
      method = "dom"
      raw = await rasterize(target, { width: frame.width, height: frame.height, doc })
    }
  } catch (err) {
    return { rejected: `The capture failed: ${err?.message ?? err}`, ...box }
  }

  let shrunk
  try {
    shrunk = await shrinkSized(raw, { maxWidth, doc })
  } catch (err) {
    return { rejected: `The capture failed: ${err?.message ?? err}`, ...box }
  }
  // What is actually sent. A canvas's pixels need not match its box, and
  // maxWidth may have been set tiny.
  if (shrunk.width != null && !usable(shrunk)) {
    return { rejected: `The picture came out ${shrunk.width}×${shrunk.height}, too small to show anything${method === "canvas" ? " (the canvas's own pixel size, not its size on screen)" : ""}.`, ...box }
  }
  return { image: shrunk.image, width: frame.width, height: frame.height, fullHeight: box.height, cropped: frame.cropped, method }
}

/** A screenshot not taken: a failed call, with the reason, and no picture. */
function rejection(reason) {
  return { text: `Screenshot not taken. ${reason}`, isError: true, facts: { screenshot: "rejected" } }
}

/**
 * The first of some candidates with a size worth photographing, else the
 * first of them: the live page's `<patchwork-view>`s, or a selector's
 * matches. The first one used to be taken as found, and it can be a
 * `display: contents` component view or a 1px hidden copy.
 */
function firstUsable(candidates) {
  return candidates.find((element) => usable(boxOf(element))) ?? candidates[0] ?? null
}

/** Photograph a laid-out element (or the part of it `input.selector` names). */
async function capture(input, root, ownerDocument) {
  const target = input.selector ? firstUsable([...root.querySelectorAll(input.selector)]) : root
  if (!target) throw new Error(`Nothing matches '${input.selector}' in the target.`)

  const shot = await captureElement(target, {
    doc: ownerDocument,
    maxWidth: input.maxWidth,
    what: input.selector ? `'${input.selector}'` : "The view",
  })
  if (shot.rejected) return rejection(shot.rejected)

  return {
    image: shot.image,
    text: [
      `Captured ${shot.width}×${shot.height} via ${shot.method}${input.selector ? ` (${input.selector})` : ""}.`,
      ...(shot.cropped ? [`Only the top: the element is ${shot.width}×${shot.fullHeight}, too tall to fit in one picture. Pass a selector for the part you want.`] : []),
      `Image attached, ${bytes(shot.image.length)} as sent.`,
      ...(ownerDocument.visibilityState === "hidden"
        ? ["The page is in a background tab, where the browser draws no animation frames: a canvas that redraws each frame may still show an older frame than what the view now holds."]
        : []),
      shot.method === "dom"
        ? "Rasterized from the DOM: cross-origin images will be missing."
        : "Read straight off the canvas, so this is exactly what was drawn.",
    ].join("\n"),
  }
}

export const viewScreenshot = {
  id: "view_screenshot",
  present: { verb: "screenshot", detail: (i) => i.selector ?? null },
  name: "Look at what it renders",
  description: [
    "Capture a picture of what a view is actually drawing, and look at it.",
    "",
    "Use it when the question is visual: does this look right, is anything overlapping, is the canvas drawing at all, did my change land where I meant it to. Reading the DOM and reading the document tell you what is *there*; only this tells you what it *looks like*.",
    "",
    "Pass a mountId from view_mount to capture that view, a url to capture the view showing that document on the live page (the session's own document when neither is given and it is open), or a selector to capture part of either. The image comes back attached to the result, so you can see it directly. When the thing has no useful size (hidden, or a few pixels across) the call fails and says so, rather than handing back an empty picture.",
  ].join("\n"),
  where: "host",
  risk: "read",
  input_schema: {
    type: "object",
    properties: {
      mountId: { type: "string", description: "A mount from view_mount. Omit to capture the live page." },
      url: { type: "string", description: "A document's URL: capture the view showing it on the live page. Defaults to this session's document, if a view of it is open." },
      selector: { type: "string", description: "CSS selector within the target. Defaults to the whole thing." },
      maxWidth: { type: "number", description: `Fit the screenshot within this many pixels on each side. Default ${VIEWPORT_WIDTH}.` },
    },
  },

  async execute(input, ctx) {
    const ownerDocument = ctx.element?.ownerDocument ?? globalThis.document
    if (!ownerDocument) throw new Error("view_screenshot needs a page.")

    // Resolve what to photograph: a mounted view, or the live one.
    let root
    let putBack = () => {}
    if (input.mountId) {
      const mount = ctx.getMount?.(input.mountId)
      if (!mount) {
        throw new Error(`No mount '${input.mountId}'. Open one with view_mount, or omit mountId to capture the page.`)
      }
      root = mount.container
      // In a collapsed transcript view it has no size; see layOut.
      putBack = await layOut(root, ownerDocument)
    } else {
      // The view of the document asked about, else of the session's own,
      // when one is open: the whole page is mostly the agent's own panel,
      // and too big to draw.
      const url = input.url ?? ctx.subject ?? null
      const shown = url ? viewShowing(ownerDocument, url) : null
      if (input.url && !shown) throw new Error(`${input.url} is not open on the page. Open it with view_open, or mount it with view_mount.`)
      root = shown && usable(boxOf(shown)) ? shown : firstUsable([...ownerDocument.querySelectorAll("patchwork-view")]) ?? ownerDocument.body
      if (!usable(boxOf(root))) root = ownerDocument.body
    }
    try {
      return await capture(input, root, ownerDocument)
    } finally {
      putBack()
    }
  },

  summarize(input, output) {
    if (String(output ?? "").startsWith("Screenshot not taken")) return "screenshot not taken"
    const size = String(output ?? "").match(/Captured (\d+×\d+)/)
    return `screenshot${size ? ` ${size[1]}` : ""}`
  },
}

export default [viewScreenshot]
