import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { AT_BOTTOM, scrollKeeper, forgetScroll } from "./scroll.js"
import { renderTranscript } from "./transcript.js"

// jsdom lays nothing out, so a fake does: the container is 100px tall at the
// top of the page; its children stack down it, and their children stack down
// them. A leaf's height is its `h`; a parent's is the sum of its children's.
const VIEW = 100
const height = (element) =>
  element.children.length ? [...element.children].reduce((sum, child) => sum + height(child), 0) : (element.h ?? 20)

function topInContent(element, container) {
  if (element === container) return 0
  const parent = element.parentElement
  let top = topInContent(parent, container)
  for (const sibling of parent.children) {
    if (sibling === element) break
    top += height(sibling)
  }
  return top
}

let observers = []
let restoreRect

function fakeContainer() {
  const container = document.createElement("div")
  document.body.append(container)
  let scrollTop = 0
  const max = () => Math.max(0, height(container) - VIEW)
  Object.defineProperties(container, {
    scrollHeight: { get: () => Math.max(VIEW, height(container)) },
    clientHeight: { get: () => VIEW },
    scrollTop: { get: () => Math.min(scrollTop, max()), set: (v) => (scrollTop = Math.max(0, Math.min(v, max()))) },
  })
  container.getBoundingClientRect = () => ({ top: 0, bottom: VIEW })
  return container
}

beforeEach(() => {
  observers = []
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback
      observers.push(this)
    }
    observe() {}
    disconnect() {}
  }
  const original = Element.prototype.getBoundingClientRect
  restoreRect = () => (Element.prototype.getBoundingClientRect = original)
  Element.prototype.getBoundingClientRect = function () {
    const container = this.closest("[data-fake]")
    if (!container || container === this) return original.call(this)
    const top = topInContent(this, container) - container.scrollTop
    return { top, bottom: top + height(this) }
  }
})
afterEach(() => {
  restoreRect()
  delete globalThis.ResizeObserver
  document.body.replaceChildren()
})

/** A rebuild as the transcript does it: everything replaced, keyed by turn. */
function rebuild(container, keeper, turns) {
  keeper.before()
  container.replaceChildren()
  turns.forEach((parts, index) => {
    const turn = document.createElement("div")
    turn.dataset.key = `t${index}`
    for (const h of parts) {
      const part = document.createElement("div")
      part.h = h
      turn.append(part)
    }
    container.append(turn)
  })
  keeper.after()
}
const userScroll = (container, top) => {
  container.scrollTop = top
  container.dispatchEvent(new Event("scroll"))
}
const grow = () => observers.forEach((o) => o.callback([]))
const topOf = (container, key) => container.querySelector(`[data-key="${key}"]`).getBoundingClientRect().top

function setup(turns) {
  const container = fakeContainer()
  container.dataset.fake = ""
  const keeper = scrollKeeper(container)
  rebuild(container, keeper, turns)
  return { container, keeper }
}

describe("keeping the reading place", () => {
  it("at the end, follows what arrives", () => {
    const { container, keeper } = setup([[50], [50], [50]])
    expect(container.scrollTop).toBe(50)
    rebuild(container, keeper, [[50], [50], [50], [80]])
    expect(container.scrollTop).toBe(130)
    expect(keeper.pinned()).toBe(true)
  })

  it("at the end, follows a picture that grows after the rebuild", () => {
    const { container, keeper } = setup([[50], [50], [50]])
    container.lastElementChild.firstElementChild.h = 200
    grow()
    expect(container.scrollTop).toBe(height(container) - VIEW)
  })

  it("reading above, what arrives at the end moves nothing", () => {
    const { container, keeper } = setup([[50], [50], [50], [50]])
    userScroll(container, 60)
    const before = topOf(container, "t1")
    rebuild(container, keeper, [[50], [50], [50], [50], [300]])
    expect(container.scrollTop).toBe(60)
    expect(topOf(container, "t1")).toBe(before)
  })

  it("reading above, what grows above the reading place pushes nothing — at the rebuild and after it", () => {
    const { container, keeper } = setup([[50], [50], [30, 30, 30], [150]])
    userScroll(container, 135) // inside t2, its second part crossing the top edge
    const part = () => container.querySelector('[data-key="t2"]').children[1]
    const before = part().getBoundingClientRect().top

    rebuild(container, keeper, [[50, 40], [50], [30, 30, 30], [150]]) // t0 grew by 40
    expect(part().getBoundingClientRect().top).toBe(before)

    container.querySelector('[data-key="t2"]').children[0].h = 90 // a picture above it decoded
    grow()
    expect(part().getBoundingClientRect().top).toBe(before)
  })

  it(`a little way up (more than ${AT_BOTTOM}px) is reading, not the end`, () => {
    const { container, keeper } = setup([[50], [50], [50]])
    userScroll(container, 50 - AT_BOTTOM - 4)
    expect(keeper.pinned()).toBe(false)
    rebuild(container, keeper, [[50], [50], [50], [80]])
    expect(container.scrollTop).toBe(50 - AT_BOTTOM - 4)
  })

  it("scrolling back to the end follows again", () => {
    const { container, keeper } = setup([[50], [50], [50]])
    userScroll(container, 10)
    userScroll(container, 50)
    rebuild(container, keeper, [[50], [50], [50], [80]])
    expect(container.scrollTop).toBe(130)
  })

  it("sending goes to the end from wherever you were", () => {
    const { container, keeper } = setup([[50], [50], [50]])
    userScroll(container, 0)
    rebuild(container, keeper, [[50], [50], [50], [40]])
    expect(container.scrollTop).toBe(0)
    keeper.follow()
    expect(container.scrollTop).toBe(90)
    expect(keeper.pinned()).toBe(true)
  })
})

describe("the transcript keeps it", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
  const state = () => ({ open: new Set(), names: new Map(), subject: null, heads: {} })
  const doc = (more = []) => ({
    turns: [
      { role: "user", blocks: [{ type: "text", text: "look" }] },
      { role: "assistant", blocks: [{ type: "call", id: "c1", tool: "view_screenshot", input: {}, status: "done" }] },
      { role: "tool", blocks: [{ type: "result", callId: "c1", output: "ok", image: PNG }] },
      ...more,
    ],
  })

  it("keys every turn and reuses a picture already drawn", () => {
    const container = document.createElement("div")
    renderTranscript(container, doc(), state(), {})
    expect([...container.children].map((n) => n.dataset.key)).toEqual(["t0", "t1"])
    const shot = container.querySelector("figure.agent-shot")
    renderTranscript(container, doc([{ role: "assistant", blocks: [{ type: "text", text: "done" }] }]), state(), {})
    expect([...container.children].map((n) => n.dataset.key)).toEqual(["t0", "t1", "t3"])
    expect(container.querySelector("figure.agent-shot")).toBe(shot)
    forgetScroll(container)
  })

  it("lets a picture go once its call is gone", () => {
    const container = document.createElement("div")
    renderTranscript(container, doc(), state(), {})
    const shot = container.querySelector("figure.agent-shot")
    renderTranscript(container, { turns: [] }, state(), {})
    renderTranscript(container, doc(), state(), {})
    expect(container.querySelector("figure.agent-shot")).not.toBe(shot)
  })
})
