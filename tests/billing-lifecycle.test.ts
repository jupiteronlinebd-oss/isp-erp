import test from "node:test";
import assert from "node:assert/strict";
import { getBillingLifecycle, assertRestorable, type OriginalServiceSnapshot } from "../app/lib/billing-lifecycle.ts";

const base = { dueAt: "2026-11-01T00:00:00Z", now: "2026-11-02T00:00:01Z", graceDays: 0, isVip: false, outstandingAmount: 500, networkSuspended: false };
test("expired unpaid customer is not falsely marked network-suspended", () => {
  assert.equal(getBillingLifecycle(base), "EXPIRED");
  assert.equal(getBillingLifecycle({ ...base, networkSuspended: true }), "SUSPENDED");
});
test("grace period 0 to 90 and due date boundary", () => {
  assert.equal(getBillingLifecycle({ ...base, now: base.dueAt }), "ACTIVE");
  assert.equal(getBillingLifecycle({ ...base, graceDays: 90 }), "GRACE_PERIOD");
  assert.throws(() => getBillingLifecycle({ ...base, graceDays: 91 }), RangeError);
  assert.throws(() => getBillingLifecycle({ ...base, graceDays: -1 }), RangeError);
  assert.throws(() => getBillingLifecycle({ ...base, graceDays: 1.5 }), RangeError);
});
test("VIP and settled invoices do not expire", () => {
  assert.equal(getBillingLifecycle({ ...base, isVip: true }), "ACTIVE");
  assert.equal(getBillingLifecycle({ ...base, outstandingAmount: 0 }), "ACTIVE");
});
const snapshot: OriginalServiceSnapshot = { customerId: 1, routerId: 2, pppoeUsername: "customer1", originalProfile: "10M", originalPackageId: 3, originalMonthlyAmount: 500, originalSpeedMbps: 10, capturedAt: "2026-11-01T00:00:00Z" };
test("restore requires full settlement, no manual block and original PPPoE profile", () => {
  assert.doesNotThrow(() => assertRestorable(snapshot, true, false));
  assert.throws(() => assertRestorable(snapshot, false, false));
  assert.throws(() => assertRestorable(snapshot, true, true));
  assert.throws(() => assertRestorable({ ...snapshot, originalProfile: "" }, true, false));
});
