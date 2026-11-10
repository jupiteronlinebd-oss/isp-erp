import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { calculateCustomerBillingCycle, nextCycleAfterLatePayment } from "../app/lib/customer-billing-policy";

describe("customer billing policy", () => {
  it("generates on the customer billing date even with legacy early-generation setting", () => {
    assert.deepEqual(calculateCustomerBillingCycle(2028, 2, {
      billingDay: 31, generateDayBefore: true, graceDays: 5, vip: false
    }), {
      billingOn: "2028-02-29", generateOn: "2028-02-29",
      expiresAt: "2028-03-05", exemptFromExpiry: false
    });
  });
  it("never generates early on the first day of the month", () => {
    const cycle = calculateCustomerBillingCycle(2027, 1, {
      billingDay: 1, generateDayBefore: true, graceDays: 0, vip: false
    });
    assert.equal(cycle.generateOn, "2027-01-01");
    assert.equal(cycle.billingOn, "2027-01-01");
  });
  it("does not expire VIP customers", () => {
    assert.equal(calculateCustomerBillingCycle(2026, 11, {
      billingDay: 10, generateDayBefore: false, graceDays: 0, vip: true
    }).exemptFromExpiry, true);
  });
  it("resets late-payment cycle only when no grace is configured", () => {
    assert.equal(nextCycleAfterLatePayment("2026-11-20", 0, "2026-11-10"), "2026-11-20");
    assert.equal(nextCycleAfterLatePayment("2026-11-20", 5, "2026-11-10"), "2026-11-10");
  });
  it("rejects invalid grace periods", () => {
    assert.throws(() => calculateCustomerBillingCycle(2026, 11, {
      billingDay: 10, generateDayBefore: false, graceDays: -1, vip: false
    }));
  });
});
