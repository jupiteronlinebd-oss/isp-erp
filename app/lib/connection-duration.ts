/** Duration since a verified online/offline transition, not last-seen or last-checked. */
export function formatConnectionDuration(transitionAt: string | null | undefined, nowMs: number): string | null {
  if (!transitionAt) return null;
  const normalized = transitionAt.trim();
  if (!normalized) return null;
  // SQLite UTC timestamps are typically "YYYY-MM-DD HH:mm:ss".
  const iso = /(?:Z|[+-]\d\d:\d\d)$/i.test(normalized)
    ? normalized.replace(" ", "T")
    : normalized.replace(" ", "T") + "Z";
  const start = Date.parse(iso);
  if (!Number.isFinite(start) || start > nowMs) return null;
  const seconds = Math.floor((nowMs - start) / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const secs = seconds % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${days}d.${two(hours)}.${two(minutes)}.${two(secs)}`;
}
