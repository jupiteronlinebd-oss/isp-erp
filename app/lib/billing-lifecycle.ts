/** Pure billing lifecycle decisions. No network or database side effects.
 * Network suspension/restoration must only occur after a durable, audited job
 * records the original PPPoE profile and has verified authorization.
 */
export type BillingLifecycle = "ACTIVE" | "GRACE_PERIOD" | "EXPIRED" | "SUSPENDED";
export interface BillingLifecycleInput {
  dueAt: string;
  now: string;
  graceDays: number;
  isVip: boolean;
  outstandingAmount: number;
  networkSuspended: boolean;
}
export function getBillingLifecycle(input: BillingLifecycleInput): BillingLifecycle {
  if (!Number.isInteger(input.graceDays) || input.graceDays < 0 || input.graceDays > 90)
    throw new RangeError("Grace period must be an integer between 0 and 90 days");
  if (!Number.isFinite(input.outstandingAmount) || input.outstandingAmount < 0)
    throw new RangeError("Invalid outstanding amount");
  const due = Date.parse(input.dueAt);
  const now = Date.parse(input.now);
  if (!Number.isFinite(due) || !Number.isFinite(now))
    throw new RangeError("Invalid billing date");
  if (input.isVip || input.outstandingAmount === 0) return "ACTIVE";
  if (now <= due) return "ACTIVE";
  if (now <= due + input.graceDays * 86400000) return "GRACE_PERIOD";
  return input.networkSuspended ? "SUSPENDED" : "EXPIRED";
}
export interface OriginalServiceSnapshot {
  customerId: number;
  routerId: number;
  pppoeUsername: string;
  originalProfile: string;
  originalPackageId: number;
  originalMonthlyAmount: number;
  originalSpeedMbps: number;
  capturedAt: string;
}
export function assertRestorable(snapshot: OriginalServiceSnapshot, paidInFull: boolean, manuallyBlocked: boolean): void {
  if (!paidInFull) throw new Error("Unsettled invoices prevent automatic restoration");
  if (manuallyBlocked) throw new Error("Manual block requires authorized manual restoration");
  if (!snapshot.pppoeUsername || !snapshot.originalProfile || !snapshot.routerId)
    throw new Error("Original network profile snapshot is incomplete");
}
