// How long things take and how long ago they were, as the badge's popover
// and the queue's page say it.

/** A duration as a running clock: "8 s", "3 min", "2 h 5 min". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** How long something took: tenths of a second while it is short ("0.8 s"), else as a clock reads it. */
export function duration(ms: number): string {
  if (ms < 50) return 'under 0.1 s';
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : elapsed(ms);
}

/** How long ago, for people: "just now", "12 s ago", "3 min ago", "yesterday". */
export function ago(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return h < 48 ? 'yesterday' : `${Math.floor(h / 24)} days ago`;
}
