import { describe, it, expect } from "vitest"
import { initSession } from "../session/schema.js"
import { makeTurn, callBlock, resultBlock } from "../session/blocks.js"
import { toRequest, MAX_IMAGES_IN_REQUEST } from "../session/request.js"
import { toOpenAIMessages } from "../providers/openrouter.js"
import { runTool } from "../kernel/tool.js"
import { canvasWithin, canvasFilling, viewScreenshot, layOut, boxOf, tooSmall, framing, captureElement, loadImage, MIN_SIDE, MAX_TALL, MAX_ELEMENTS } from "./screenshot.js"

const IMAGE = "data:image/jpeg;base64,AAAA"

describe("a tool that answers with a picture", () => {
  it("separates the image from the text", async () => {
    const tool = { id: "view_screenshot", execute: async () => ({ image: IMAGE, text: "Captured 800×600" }) }
    const result = await runTool(tool, {}, {})
    expect(result.image).toBe(IMAGE)
    expect(result.output).toBe("Captured 800×600")
  })

  it("lets a tool report a failure without throwing", async () => {
    const tool = { id: "view_screenshot", execute: async () => ({ text: "Screenshot not taken. It is 0×0.", isError: true }) }
    const result = await runTool(tool, {}, {})
    expect(result).toMatchObject({ isError: true, image: null, output: "Screenshot not taken. It is 0×0.", summary: "view_screenshot failed" })
  })

  it("leaves ordinary string results alone", async () => {
    const result = await runTool({ id: "x", execute: async () => "just words" }, {}, {})
    expect(result.image).toBeNull()
    expect(result.output).toBe("just words")
  })
})

describe("images in the request", () => {
  const withScreenshots = (count) => {
    const doc = {}
    initSession(doc, {})
    for (let i = 0; i < count; i++) {
      doc.turns.push(makeTurn("assistant", [callBlock("view_screenshot", {}, { id: `c${i}` })]))
      doc.turns.push(
        makeTurn("tool", [resultBlock(`c${i}`, `shot ${i}`, { image: `${IMAGE}${i}`, id: `r${i}` })])
      )
    }
    return doc
  }

  it("carries a recent screenshot through", () => {
    const { messages } = toRequest(withScreenshots(1))
    const result = messages.flatMap((m) => m.content).find((p) => p.type === "result")
    expect(result.image).toBe(`${IMAGE}0`)
  })

  it("only carries the most recent few, because images cost every turn", () => {
    const { messages } = toRequest(withScreenshots(5))
    const results = messages.flatMap((m) => m.content).filter((p) => p.type === "result")

    const carried = results.filter((r) => r.image)
    expect(carried).toHaveLength(MAX_IMAGES_IN_REQUEST)
    // the newest ones survive
    expect(carried.at(-1).image).toBe(`${IMAGE}4`)
  })

  it("tells the model an older screenshot was dropped rather than hiding it", () => {
    const { messages } = toRequest(withScreenshots(5))
    const dropped = messages
      .flatMap((m) => m.content)
      .filter((p) => p.type === "result" && !p.image)
    expect(dropped[0].output).toMatch(/screenshot from earlier, not re-sent/)
  })

  it("respects an explicit limit", () => {
    const { messages } = toRequest(withScreenshots(3), { maxImages: 1 })
    const carried = messages.flatMap((m) => m.content).filter((p) => p.type === "result" && p.image)
    expect(carried).toHaveLength(1)
  })
})

describe("the provider sends images the way vision models expect", () => {
  it("follows the tool message with a user message carrying the image", () => {
    const out = toOpenAIMessages("", [
      { role: "tool", content: [{ type: "result", callId: "c1", output: "Captured", image: IMAGE }] },
    ])

    expect(out[0]).toEqual({ role: "tool", tool_call_id: "c1", content: "Captured" })
    expect(out[1].role).toBe("user")
    expect(out[1].content[1]).toEqual({ type: "image_url", image_url: { url: IMAGE } })
  })

  it("does not invent a user message when there is no image", () => {
    const out = toOpenAIMessages("", [
      { role: "tool", content: [{ type: "result", callId: "c1", output: "text only" }] },
    ])
    expect(out).toHaveLength(1)
  })
})

describe("canvasWithin", () => {
  it("finds a lone canvas, and declines an ambiguous one", () => {
    const holder = document.createElement("div")
    expect(canvasWithin(holder)).toBeNull()

    const canvas = document.createElement("canvas")
    holder.append(canvas)
    expect(canvasWithin(holder)).toBe(canvas)

    holder.append(document.createElement("canvas"))
    expect(canvasWithin(holder)).toBeNull() // two canvases: rasterize the DOM instead
  })

  it("recognises a canvas passed directly", () => {
    const canvas = document.createElement("canvas")
    expect(canvasWithin(canvas)).toBe(canvas)
  })
})

describe("view_screenshot", () => {
  it("needs a real mount when given a mountId", async () => {
    await expect(
      viewScreenshot.execute({ mountId: "nope" }, { getMount: () => null })
    ).rejects.toThrow(/No mount 'nope'/)
  })

  it("refuses an element with no size: a failed call that says why, with no picture", async () => {
    const element = document.createElement("div")
    document.body.append(element)
    const result = await runTool(viewScreenshot, { mountId: "m" }, { getMount: () => ({ container: element }) })
    expect(result.isError).toBe(true)
    expect(result.image).toBeNull()
    expect(result.output).toMatch(/^Screenshot not taken\. The view has no size \(0×0\)/)
    expect(result.summary).toBe("screenshot not taken")
  })

  it("refuses a sliver rather than sending a 2px-wide picture", async () => {
    const element = sized("div", 2, 400)
    document.body.append(element)
    const result = await runTool(viewScreenshot, { mountId: "m" }, { getMount: () => ({ container: element }) })
    expect(result.isError).toBe(true)
    expect(result.image).toBeNull()
    expect(result.output).toMatch(/is 2×400 pixels/)
  })

  it("on the live page, skips a <patchwork-view> with no box for the first one that has one", async () => {
    const page = document.createElement("div")
    const empty = document.createElement("patchwork-view") // a component view: display: contents, nothing drawn yet
    empty.style.display = "contents"
    const shown = sized("patchwork-view", 600, 400)
    const canvas = sized("canvas", 600, 400)
    let read = false
    canvas.toDataURL = () => ((read = true), "x")
    shown.append(canvas)
    page.append(empty, shown)
    document.body.append(page)
    try {
      const result = await viewScreenshot.execute({}, { element: page })
      expect(read).toBe(true) // it photographed the second view
      expect(result.isError).toBe(true) // "x" is no picture: refused, not thrown
      expect(result.text).toMatch(/canvas read back empty/)
    } finally {
      page.remove()
    }
  })
})

/** An element with a layout size, as a browser would give it. */
function sized(tag, width, height) {
  const element = document.createElement(tag)
  Object.defineProperties(element, { offsetWidth: { value: width }, offsetHeight: { value: height } })
  return element
}

describe("judging a picture's size", () => {
  it("passes anything at least MIN_SIDE on each side", () => {
    expect(tooSmall({ width: MIN_SIDE, height: MIN_SIDE })).toBeNull()
    expect(tooSmall({ width: 800, height: 20 })).toBeNull() // a toolbar is fine
  })

  it("names the two ways it fails: no size, and a sliver", () => {
    expect(tooSmall({ width: 0, height: 0 })).toMatch(/has no size \(0×0\): it is hidden/)
    expect(tooSmall({ width: 600, height: 0 })).toMatch(/600×0 pixels/)
    expect(tooSmall({ width: 1, height: 300 }, "'.chart'")).toMatch(/^'\.chart' is 1×300 pixels/)
    expect(tooSmall({ width: MIN_SIDE - 1, height: 500 })).not.toBeNull()
  })

  it("captures the top of something too tall to shrink into one picture", () => {
    expect(framing({ width: 400, height: 400 * MAX_TALL })).toEqual({ width: 400, height: 400 * MAX_TALL, cropped: false })
    expect(framing({ width: 400, height: 9000 })).toEqual({ width: 400, height: 400 * MAX_TALL, cropped: true })
    expect(framing({ width: 2000, height: 30 })).toEqual({ width: 2000, height: 30, cropped: false })
  })
})

describe("measuring an element however its page styled it", () => {
  it("an inline element, which has no clientWidth, by its drawn rectangle", () => {
    const span = document.createElement("span")
    span.getBoundingClientRect = () => ({ left: 0, top: 0, width: 120.4, height: 18 })
    expect(boxOf(span)).toEqual({ width: 120, height: 18 })
  })

  it("a display: contents element by what its children draw", () => {
    const view = document.createElement("patchwork-view")
    view.style.display = "contents"
    const a = sized("div", 300, 100)
    a.getBoundingClientRect = () => ({ left: 10, top: 20, width: 300, height: 100 })
    const b = sized("div", 200, 50)
    b.getBoundingClientRect = () => ({ left: 10, top: 120, width: 200, height: 50 })
    view.append(a, b, document.createElement("div")) // a child with no box adds nothing
    document.body.append(view)
    expect(boxOf(view)).toEqual({ width: 300, height: 150 })
    view.remove()
  })

  it("a display: contents element with nothing drawn yet as 0×0", () => {
    const view = document.createElement("patchwork-view")
    view.style.display = "contents"
    document.body.append(view)
    expect(boxOf(view)).toEqual({ width: 0, height: 0 })
    view.remove()
  })
})

describe("canvasFilling", () => {
  it("reads a lone canvas only when it is the picture, not a 1px one in a corner", () => {
    const view = sized("div", 600, 400)
    const tiny = sized("canvas", 1, 1)
    view.append(tiny)
    expect(canvasWithin(view)).toBe(tiny)
    expect(canvasFilling(view, boxOf(view))).toBeNull()

    const full = sized("canvas", 600, 380)
    const other = sized("div", 600, 400)
    other.append(full)
    expect(canvasFilling(other, boxOf(other))).toBe(full)
  })

  it("a canvas that is too small is refused before it is read", async () => {
    const canvas = sized("canvas", 2, 2)
    canvas.toDataURL = () => { throw new Error("must not be read") }
    const shot = await captureElement(canvas, { doc: document })
    expect(shot.rejected).toMatch(/2×2 pixels/)
  })
})

describe("a mount whose transcript view is collapsed", () => {
  /** A container that has a size only where a browser would give it one: in the off-screen holder. */
  function collapsed() {
    const hidden = document.createElement("div") // the transcript's display:none body
    const after = document.createElement("span")
    const container = document.createElement("div")
    hidden.append(container, after)
    document.body.append(hidden)
    const laidOut = () => container.parentElement?.classList.contains("agent-mount-holder")
    Object.defineProperties(container, {
      clientWidth: { get: () => (laidOut() ? 600 : 0) },
      clientHeight: { get: () => (laidOut() ? 400 : 0) },
    })
    return { hidden, container, after, laidOut }
  }

  it("is laid out for the capture and put back exactly where it was", async () => {
    const { hidden, container, after, laidOut } = collapsed()
    const putBack = await layOut(container, document)
    expect(laidOut()).toBe(true)
    putBack()
    expect([...hidden.children]).toEqual([container, after])
    expect(document.querySelector(".agent-mount-holder")).toBeNull()
  })

  it("view_screenshot measures it laid out instead of failing with 0×0", async () => {
    const { hidden, container, laidOut } = collapsed()
    let measuredLaidOut = null
    const canvas = document.createElement("canvas")
    canvas.toDataURL = () => (measuredLaidOut = laidOut(), "x") // too short to be a picture: stops after the size check
    // It fills the container, so it is read directly.
    Object.defineProperties(canvas, { clientWidth: { get: () => (laidOut() ? 600 : 0) }, clientHeight: { get: () => (laidOut() ? 400 : 0) } })
    container.append(canvas)
    const result = await viewScreenshot.execute({ mountId: "m" }, { getMount: () => ({ container }) })
    expect(result.isError).toBe(true)
    expect(result.text).toMatch(/canvas read back empty/)
    expect(measuredLaidOut).toBe(true)
    expect(container.parentElement).toBe(hidden)
  })

  it("leaves a container that already has a size where it is", async () => {
    const container = document.createElement("div")
    Object.defineProperties(container, { clientWidth: { value: 300 }, clientHeight: { value: 200 } })
    document.body.append(container)
    const putBack = await layOut(container, document)
    expect(container.parentElement).toBe(document.body)
    putBack()
    expect(container.parentElement).toBe(document.body)
  })
})

describe("a picture of a view with images in it", () => {
  /** A document whose canvases draw by recording, since happy-dom has no 2D context. */
  function drawingDoc() {
    const drawn = []
    const doc = {
      createElement(tag) {
        const node = document.createElement(tag)
        if (tag === "canvas") {
          node.getContext = () => ({ drawImage: (img) => drawn.push(img.getAttribute("src")) })
          node.toDataURL = () => `data:image/png;base64,PIXELS${drawn.length}`
        }
        return node
      },
    }
    return { doc, drawn }
  }

  const loadedImage = (src, { complete = true } = {}) => {
    const img = document.createElement("img")
    img.setAttribute("src", src)
    Object.defineProperties(img, {
      complete: { value: complete },
      naturalWidth: { value: complete ? 40 : 0 },
      naturalHeight: { value: complete ? 30 : 0 },
    })
    return img
  }

  it("carries each loaded image's pixels, which the SVG could not fetch from a blob: URL", async () => {
    const { inlineImages } = await import("./screenshot.js")
    const view = document.createElement("div")
    view.append(loadedImage("blob:https://patchwork/abc"), loadedImage("data:image/png;base64,KEPT"), loadedImage("blob:https://patchwork/late", { complete: false }))
    const clone = view.cloneNode(true)
    const { doc, drawn } = drawingDoc()
    inlineImages(view, clone, doc)
    expect([...clone.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
      "data:image/png;base64,PIXELS1",
      "data:image/png;base64,KEPT",
      "blob:https://patchwork/late",
    ])
    expect(drawn).toEqual(["blob:https://patchwork/abc"])
  })

  it("and when the element photographed is itself the image", async () => {
    const { inlineImages } = await import("./screenshot.js")
    const img = loadedImage("blob:https://patchwork/only")
    const clone = img.cloneNode(true)
    inlineImages(img, clone, drawingDoc().doc)
    expect(clone.getAttribute("src")).toBe("data:image/png;base64,PIXELS1")
  })
})

describe("a capture that would stall the page", () => {
  it("refuses a view with more elements than a picture can be drawn from, before copying any", async () => {
    const view = sized("div", 800, 600)
    for (let i = 0; i < MAX_ELEMENTS; i++) view.append(document.createElement("span"))
    view.cloneNode = () => { throw new Error("must not be copied") }
    const shot = await captureElement(view, { doc: document })
    expect(shot.rejected).toMatch(new RegExp(`has ${MAX_ELEMENTS + 1} elements`))
    expect(shot.rejected).toMatch(/mountId|selector/)
  })

  it("gives up on an image that never loads, saying so", async () => {
    class Never { set src(_) {} }
    await expect(loadImage({ Image: Never }, "data:,", "the view's markup", 20)).rejects.toThrow(/the view's markup did not load within/)
  })

  it("an image that fails says it could not be decoded", async () => {
    class Broken { set src(_) { queueMicrotask(() => this.onerror?.()) } }
    await expect(loadImage({ Image: Broken }, "data:,", "the captured image")).rejects.toThrow(/could not be decoded/)
  })
})

describe("the live page's default view", () => {
  it("is the view of the session's own document when one is open, not the whole page", async () => {
    const page = document.createElement("div")
    const frame = sized("patchwork-view", 1200, 800) // the frame, first in the page
    const subjectView = sized("patchwork-view", 600, 400)
    subjectView.setAttribute("doc-url", "automerge:subject")
    const canvas = sized("canvas", 600, 400)
    let read = false
    canvas.toDataURL = () => ((read = true), "x")
    subjectView.append(canvas)
    frame.append(subjectView)
    page.append(frame)
    document.body.append(page)
    try {
      const result = await viewScreenshot.execute({}, { element: page, subject: "automerge:subject" })
      expect(read).toBe(true)
      expect(result.text).toMatch(/canvas read back empty/)
    } finally {
      page.remove()
    }
  })

  it("a url that is not open is an error that says how to open it", async () => {
    await expect(viewScreenshot.execute({ url: "automerge:elsewhere" }, { element: document.body })).rejects.toThrow(/not open on the page/)
  })
})
