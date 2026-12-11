import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { billingDate, dayBeforeBillingDate, daysInBillingMonth, isValidBillingDate } from "../app/lib/billing-calendar.ts";
describe("billing calendar", () => {
  it("clamps 31 to last day, including leap years", () => {
    assert.equal(billingDate(2026, 2, 31), "2026-02-28");
    assert.equal(billingDate(2028, 2, 31), "2028-02-29");
    assert.equal(billingDate(2026, 4, 31), "2026-04-30");
  });
  it("handles year and leap-month boundaries", () => {
    assert.equal(dayBeforeBillingDate(2027, 1, 1), "2026-12-31");
    assert.equal(dayBeforeBillingDate(2028, 3, 1), "2028-02-29");
  });
  it("rejects impossible dates", () => {
    assert.throws(() => billingDate(2026, 2, 0));
    assert.throws(() => billingDate(2026, 2, 32));
    assert.equal(daysInBillingMonth(2028, 2), 29);
    assert.equal(isValidBillingDate("2026-02-29"), false);
    assert.equal(isValidBillingDate("2028-02-29"), true);
  });
});
