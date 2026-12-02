import type { DropSide } from "./types";

/**
 * Where a drag over a panel's body lands. Every drag from the frame is a
 * document drag as well as a layout drag, so the view under the pointer gets
 * first say: if it takes the drop (a folder, a canvas, a text editor), the
 * drop is its and the layout is left alone. Otherwise the frame takes it, as
 * a split at the nearest edge or, in the middle, a stack.
 *
 * A band along each edge is always the frame's, whatever the view takes, so a
 * panel whose view takes everything can still be split.
 */

type Rect = { left: number; top: number; width: number; height: number };

/** The edge band: this many pixels, or this fraction of a small panel. */
export const EDGE_BAND_PX = 36;
export const EDGE_BAND_FRACTION = 0.15;

const bandFor = (size: number): number =>
  Math.min(EDGE_BAND_PX, size * EDGE_BAND_FRACTION);

/** Whether `(x, y)` is in the band along any edge of `rect`. */
export const inEdgeBand = (x: number, y: number, rect: Rect): boolean => {
  const dx = x - rect.left;
  const dy = y - rect.top;
  const bx = bandFor(rect.width);
  const by = bandFor(rect.height);
  return dx < bx || dx > rect.width - bx || dy < by || dy > rect.height - by;
};

/**
 * Where over `rect` the cursor is: the middle (stacking, when `canStack`), or
 * else the nearest edge (the 4 triangular drop zones). The middle is the
 * central 40% each way, so the edges stay easy targets.
 */
export const computeDropSide = (
  x: number,
  y: number,
  rect: Rect,
  canStack: boolean,
): DropSide => {
  const fx = rect.width ? (x - rect.left) / rect.width : 0.5;
  const fy = rect.height ? (y - rect.top) / rect.height : 0.5;
  if (canStack && Math.abs(fx - 0.5) < 0.2 && Math.abs(fy - 0.5) < 0.2)
    return "center";
  const dist = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  let side: DropSide = "right";
  let min = Infinity;
  (Object.keys(dist) as (keyof typeof dist)[]).forEach((k) => {
    if (dist[k] < min) {
      min = dist[k];
      side = k;
    }
  });
  return side;
};

/**
 * The frame's side for a drag at `(x, y)` over a panel body `rect`, or null
 * when the view takes it.
 *
 * - `viewTakes`: the view under the pointer accepted the drag (see
 *   {@link viewTakesDrag}).
 * - `frameOwnsBody`: the view mustn't take it (it's showing the very document
 *   being dragged), so the whole body is the frame's.
 */
export const routeDrop = ({
  x,
  y,
  rect,
  canStack,
  viewTakes,
  frameOwnsBody,
}: {
  x: number;
  y: number;
  rect: Rect;
  canStack: boolean;
  viewTakes: boolean;
  frameOwnsBody: boolean;
}): DropSide | null => {
  if (inEdgeBand(x, y, rect)) return computeDropSide(x, y, rect, false);
  if (viewTakes && !frameOwnsBody) return null;
  return computeDropSide(x, y, rect, canStack);
};

/**
 * Whether the view accepted a drag event that has bubbled back up to its
 * panel: it cancelled the event (the DOM's way to accept a drag), or the
 * pointer is over editable content, which the browser accepts drops into
 * without anyone cancelling dragover.
 */
export const viewTakesDrag = (event: {
  defaultPrevented: boolean;
  composedPath?: () => EventTarget[];
  target: EventTarget | null;
}): boolean => {
  if (event.defaultPrevented) return true;
  const target = event.composedPath?.()[0] ?? event.target;
  if (!target || typeof (target as Element).matches !== "function") return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  if (el.closest('[contenteditable]:not([contenteditable="false"])')) return true;
  if (el.matches("textarea:not([readonly]):not([disabled])")) return true;
  return (
    el.matches("input:not([readonly]):not([disabled])") &&
    TEXT_INPUTS.has((el as HTMLInputElement).type)
  );
};

const TEXT_INPUTS = new Set(["text", "search", "url", "email", ""]);
