import { strict as assert } from "node:assert";
import { test } from "node:test";
import { effectiveBillingDay, isInvoiceDueOnDate, dhakaCalendarParts } from "../app/lib/invoice-generation-calendar.ts";

test("31st billing day clamps to last day of short months", () => {
  assert.equal(effectiveBillingDay(2027, 2, 31), 28);
  assert.equal(effectiveBillingDay(2028, 2, 31), 29);
  assert.equal(effectiveBillingDay(2026, 4, 31), 30);
});

test("client billing date never generates early", () => {
  assert.equal(isInvoiceDueOnDate("client_billing_date", 2026, 11, 14, 1, 15), false);
  assert.equal(isInvoiceDueOnDate("client_billing_date", 2026, 11, 15, 1, 15), true);
  assert.equal(isInvoiceDueOnDate("client_billing_date", 2026, 11, 15, 1, null), false);
});

test("fixed mode uses configured day", () => {
  assert.equal(isInvoiceDueOnDate("monthly_fixed_date", 2026, 11, 1, 1, 15), true);
  assert.equal(isInvoiceDueOnDate("monthly_fixed_date", 2026, 11, 2, 1, 15), false);
});

test("Dhaka calendar uses Bangladesh local date", () => {
  const p = dhakaCalendarParts(new Date("2026-11-09T20:00:00Z"));
  assert.deepEqual([p.year, p.month, p.day, p.hour], [2026, 11, 10, 2]);
});

test("invalid invoice schedule inputs fail closed", () => {
  assert.throws(() => effectiveBillingDay(2026, 11, 0), RangeError);
  assert.throws(() => effectiveBillingDay(2026, 11, 32), RangeError);
  assert.throws(() => effectiveBillingDay(2026, 13, 15), RangeError);
  assert.throws(() => effectiveBillingDay(2026, 11, 1.5), RangeError);
  assert.equal(isInvoiceDueOnDate("monthly_fixed_date", 2026, 2, 29, 1, 1), false);
  assert.equal(isInvoiceDueOnDate("client_billing_date", 2028, 2, 29, 1, 31), true);
  assert.throws(() => isInvoiceDueOnDate("invalid" as never, 2026, 11, 1, 1, 1), RangeError);
});

test("Dhaka calendar handles UTC year rollover", () => {
  const p = dhakaCalendarParts(new Date("2026-12-31T19:00:00Z"));
  assert.deepEqual([p.year, p.month, p.day, p.hour, p.minute], [2027, 1, 1, 1, 0]);
});
