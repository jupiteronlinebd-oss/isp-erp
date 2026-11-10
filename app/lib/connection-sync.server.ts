/**
 * Router-side desired-state reconciliation primitives.
 * This module does not modify billing or customer lifecycle records.
 * A router adapter must authenticate, map the exact PPPoE username and
 * confirm the observed RouterOS state before calling acknowledgeSync.
 */
export type ConnectionState = "on" | "off";
export type PendingConnection = {
  customer_id: number;
  desired_state: ConnectionState;
  version: number;
  pppoe_username: string;
};
export type SyncResult = { applied: boolean; observed_state?: ConnectionState; error?: string };

export function confirmedApplied(request: PendingConnection, result: SyncResult): boolean {
  return result.applied === true && result.observed_state === request.desired_state;
}

export async function acknowledgeSync(
  db: D1Database,
  request: PendingConnection,
  result: SyncResult
): Promise<"synced" | "failed" | "stale"> {
  if (!Number.isSafeInteger(request.customer_id) || request.customer_id <= 0 ||
      !Number.isSafeInteger(request.version) || request.version < 1 ||
      !request.pppoe_username.trim() || !["on", "off"].includes(request.desired_state)) {
    throw new Error("Invalid connection sync request");
  }
  const ok = confirmedApplied(request, result);
  const error = ok ? null : (result.error || "Router state not confirmed").slice(0, 500);
  const update = await db.prepare(
    "UPDATE customer_connection_control SET sync_state=?, last_attempt_at=datetime('now'), " +
    "last_synced_state=CASE WHEN ? THEN ? ELSE last_synced_state END, " +
    "last_synced_at=CASE WHEN ? THEN datetime('now') ELSE last_synced_at END, last_error=? " +
    "WHERE customer_id=? AND version=? AND desired_state=? AND sync_state IN ('pending','failed')"
  ).bind(ok ? "synced" : "failed", ok ? 1 : 0, request.desired_state,
         ok ? 1 : 0, error, request.customer_id, request.version, request.desired_state).run();
  if (!update.meta.changes) return "stale";
  return ok ? "synced" : "failed";
}
