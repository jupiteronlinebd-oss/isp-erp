import { describe, expect, it } from "vitest";
import { billingDate, dayBeforeBillingDate, daysInBillingMonth, isValidBillingDate } from "../app/lib/billing-calendar";

describe("billing calendar", () => {
  it("clamps 29–31 to the last day in shorter months", () => {
    expect(billingDate(2026, 2, 31)).toBe("2026-02-28");
    expect(billingDate(2028, 2, 31)).toBe("2028-02-29");
    expect(billingDate(2026, 4, 31)).toBe("2026-04-30");
    expect(billingDate(2026, 12, 31)).toBe("2026-12-31");
  });
  it("handles the day-before option across month/year boundaries", () => {
    expect(dayBeforeBillingDate(2027, 1, 1)).toBe("2026-12-31");
    expect(dayBeforeBillingDate(2028, 3, 1)).toBe("2028-02-29");
  });
  it("rejects invalid days and impossible calendar dates", () => {
    expect(() => billingDate(2026, 2, 0)).toThrow();
    expect(() => billingDate(2026, 2, 32)).toThrow();
    expect(daysInBillingMonth(2028, 2)).toBe(29);
    expect(isValidBillingDate("2026-02-29")).toBe(false);
    expect(isValidBillingDate("2028-02-29")).toBe(true);
  });
});
