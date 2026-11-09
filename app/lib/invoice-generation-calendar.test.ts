import { describe, expect, it } from "vitest";
import { effectiveBillingDay, isInvoiceDueOnDate, dhakaCalendarParts } from "./invoice-generation-calendar";

describe("invoice calendar modes", () => {
  it("runs each client on their own day", () => {
    for (const day of [5,15,25]) {
      expect(isInvoiceDueOnDate("client_billing_date",2026,11,day,1,day)).toBe(true);
      expect(isInvoiceDueOnDate("client_billing_date",2026,11,day-1,1,day)).toBe(false);
    }
  });
  it("uses the configured monthly fixed date", () => {
    expect(isInvoiceDueOnDate("monthly_fixed_date",2026,11,1,1,null)).toBe(true);
    expect(isInvoiceDueOnDate("monthly_fixed_date",2026,11,2,1,null)).toBe(false);
  });
  it("clamps to February and leap-year month ends", () => {
    expect(effectiveBillingDay(2026,2,31)).toBe(28);
    expect(effectiveBillingDay(2028,2,31)).toBe(29);
    expect(effectiveBillingDay(2026,4,31)).toBe(30);
    expect(effectiveBillingDay(2026,12,31)).toBe(31);
  });
  it("does not invoice clients with missing billing days", () => {
    expect(isInvoiceDueOnDate("client_billing_date",2026,11,5,1,null)).toBe(false);
  });
  it("reads the Asia/Dhaka date across UTC midnight", () => {
    expect(dhakaCalendarParts(new Date("2026-11-09T20:00:00Z"))).toMatchObject({year:2026,month:11,day:10,hour:2});
  });
});
