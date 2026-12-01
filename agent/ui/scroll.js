/**
 * Where a person is reading in the transcript, kept while it changes under them.
 *
 * The transcript is rebuilt whole on every change (ui/transcript.js), and what
 * is in it changes size after it is drawn: a picture decodes, a live view
 * mounts, a disclosure opens. Two things are promised:
 *
 *   - At the bottom, it stays at the bottom. "At the bottom" is what the
 *     person last did — scrolled to within AT_BOTTOM of the end — not what the
 *     geometry says at the moment of a change, which a picture that grew a
 *     moment ago has already made false.
 *   - Anywhere else, what was at the top of the panel stays where it was. The
 *     anchor is the finest keyed part crossing the top edge (a turn, or one of
 *     its parts), found again by key after a rebuild and put back at the same
 *     offset; again whenever anything in the transcript changes size, so what
 *     grows above the reading place pushes nothing.
 *
 * The browser's own scroll anchoring cannot do this: a rebuild replaces every
 * node it would anchor on, and Safari has none.
 */

/** Within this of the end counts as at the end: a rounding error, not a choice. */
export const AT_BOTTOM = 8

const keepers = new WeakMap()

/** The keeper for a transcript container, made on first use. */
export function scrollKeeperFor(container) {
  let keeper = keepers.get(container)
  if (!keeper) {
    keeper = scrollKeeper(container)
    keepers.set(container, keeper)
  }
  return keeper
}

/** Stop keeping a container's place (its view went away). */
export function forgetScroll(container) {
  keepers.get(container)?.dispose()
  keepers.delete(container)
}

/** A part's key: its own data-key, or its parent's and its place among siblings. */
function keyOf(element, container) {
  if (element.dataset?.key) return element.dataset.key
  const parent = element.parentElement
  if (!parent || parent === container) return null
  const base = keyOf(parent, container)
  return base == null ? null : `${base}/${[...parent.children].indexOf(element)}`
}

function find(container, key) {
  const [head, ...rest] = key.split("/")
  let element = [...container.children].find((child) => child.dataset?.key === head) ?? null
  for (const index of rest) element = element?.children[Number(index)] ?? null
  return element
}

export function scrollKeeper(container) {
  let pinned = true
  let anchor = null // { key, offset }
  const gap = () => container.scrollHeight - container.scrollTop - container.clientHeight
  const edge = () => container.getBoundingClientRect().top

  /** The finest keyed part crossing the top edge, and how far below it its top is. */
  function measure() {
    const top = edge()
    for (const turn of container.children) {
      if (turn.getBoundingClientRect().bottom <= top) continue
      let part = turn
      for (const child of turn.children) {
        if (child.getBoundingClientRect().bottom <= top) continue
        part = child
        break
      }
      const key = keyOf(part, container)
      if (key == null) return null
      return { key, offset: part.getBoundingClientRect().top - top }
    }
    return null
  }

  /** Put the reading place back: the end, or the anchor at its offset. */
  function restore() {
    if (pinned) {
      if (gap() > 0) container.scrollTop = container.scrollHeight
      return
    }
    if (!anchor) return
    const element = find(container, anchor.key)
    if (!element) return
    const drift = element.getBoundingClientRect().top - edge() - anchor.offset
    if (Math.abs(drift) >= 1) container.scrollTop += drift
  }

  // What the person did. A scroll this keeper made lands where the anchor
  // already says, so reading it back changes nothing.
  const onScroll = () => {
    pinned = gap() <= AT_BOTTOM
    anchor = pinned ? null : measure()
  }
  container.addEventListener("scroll", onScroll, { passive: true })

  // Anything in the transcript changing size, or the panel itself.
  const Observer = globalThis.ResizeObserver
  const observer = Observer ? new Observer(() => restore()) : null

  return {
    /** Before a rebuild: note the anchor if there is none yet. */
    before() {
      if (!pinned && !anchor) anchor = measure()
    },
    /** After a rebuild: put the place back, and watch the new parts. */
    after() {
      restore()
      if (!observer) return
      observer.disconnect()
      observer.observe(container)
      for (const child of container.children) observer.observe(child)
    },
    /** Go to the end and stay there (the person just sent something). */
    follow() {
      pinned = true
      anchor = null
      restore()
    },
    pinned: () => pinned,
    dispose() {
      container.removeEventListener("scroll", onScroll)
      observer?.disconnect()
    },
  }
}
