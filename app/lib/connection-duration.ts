/** Duration since a verified online/offline transition, not last-seen or last-checked. */
export type ConnectionHistory = {
  state: "connected" | "never" | "unknown";
  // Positive connection evidence, which may be an observation during a session.
  // It is not the start time of the current active session.
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
};

export function connectionTimestamp(value: string | null | undefined): number {
  if (typeof value !== "string" || !value.trim()) return NaN;
  const normalized = value.trim().replace(" ", "T");
  const parsed = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(normalized) ? normalized : normalized + "Z");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
}

/** An offline observation alone is not evidence of an earlier connection. */
export function connectionDurationDisplay(
  status: string | null | undefined, transitionAt: string | null | undefined,
  history: ConnectionHistory | null | undefined, nowMs: number,
): { kind: "duration"; since: string } | { kind: "never" | "unknown" } {
  const valid = (value: string | null | undefined) => {
    const time = connectionTimestamp(value);
    return Number.isFinite(time) && time <= nowMs;
  };
  // Online uptime can start only at the caller's verified CURRENT session start.
  // A last-online observation or an older session cannot supply a missing start.
  if (status === "online") return valid(transitionAt) ? { kind: "duration", since: transitionAt! } : { kind: "unknown" };
  if (!history || history.state === "unknown") return { kind: "unknown" };
  // Historical absence does not change the separate live Online/Offline dot.
  // A stale check can still have successfully checked, empty connection history.
  if (history.state === "never") return { kind: "never" };
  if (status !== "offline") return { kind: "unknown" };
  if (!valid(history.lastConnectedAt)) return { kind: "unknown" };
  const connected = connectionTimestamp(history.lastConnectedAt);
  for (const since of [history.lastDisconnectedAt, transitionAt]) {
    if (valid(since) && connectionTimestamp(since) >= connected) return { kind: "duration", since: since! };
  }
  return { kind: "unknown" };
}

export function formatConnectionDuration(transitionAt: string | null | undefined, nowMs: number, format: "duration" | "clock" = "duration"): string | null {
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
  return `${format === "clock" ? two(days) : `${days}d`}.${two(hours)}.${two(minutes)}.${two(secs)}`;
}
