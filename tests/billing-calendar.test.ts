import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { billingDate, dayBeforeBillingDate, daysInBillingMonth, isValidBillingDate, isScheduledBillingDay } from "../app/lib/billing-calendar";

describe("billing calendar", () => {
  it("clamps 29–31 to the last day in shorter months", () => {
    assert.equal(billingDate(2026, 2, 31), "2026-02-28");
    assert.equal(billingDate(2028, 2, 31), "2028-02-29");
    assert.equal(billingDate(2026, 4, 31), "2026-04-30");
    assert.equal(billingDate(2026, 12, 31), "2026-12-31");
  });
  it("handles the day-before option across month/year boundaries", () => {
    assert.equal(dayBeforeBillingDate(2027, 1, 1), "2026-12-31");
    assert.equal(dayBeforeBillingDate(2028, 3, 1), "2028-02-29");
  });
  it("runs a 31st-day schedule on the final day of short months only", () => {
    assert.equal(isScheduledBillingDay("2026-02-28", 31), true);
    assert.equal(isScheduledBillingDay("2028-02-29", 31), true);
    assert.equal(isScheduledBillingDay("2026-04-30", 31), true);
    assert.equal(isScheduledBillingDay("2026-04-29", 31), false);
    assert.equal(isScheduledBillingDay("2026-12-31", 31), true);
    assert.equal(isScheduledBillingDay("2026-02-29", 31), false);
  });
  it("rejects invalid days and impossible calendar dates", () => {
    assert.throws(() => billingDate(2026, 2, 0));
    assert.throws(() => billingDate(2026, 2, 32));
    assert.equal(daysInBillingMonth(2028, 2), 29);
    assert.equal(isValidBillingDate("2026-02-29"), false);
    assert.equal(isValidBillingDate("2028-02-29"), true);
  });
});
