import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { customerAge, customerAgeToday, formatCustomerAge } from "../app/lib/customer-age.mjs";

assert.deepEqual(customerAge("2000-05-24", "2026-11-27"), { years: 26, months: 6, days: 3 });
assert.deepEqual(customerAge("2024-02-29", "2025-02-28"), { years: 1, months: 0, days: 0 });
assert.deepEqual(customerAge("2025-01-31", "2025-03-01"), { years: 0, months: 1, days: 1 });
assert.deepEqual(customerAge("2025-01-31", "2025-02-27"), { years: 0, months: 0, days: 27 });
assert.deepEqual(customerAge("2026-11-27", "2026-11-27"), { years: 0, months: 0, days: 0 });
for (const value of ["", "2026-11-28", "2026-02-29", "2026-11-31", "2026-00-01", "0000-01-01", "1895-11-27"]) {
  assert.equal(customerAge(value, "2026-11-27"), null);
}
assert.equal(customerAgeToday(new Date("2026-11-27T17:59:59Z")), "2026-11-27");
assert.equal(customerAgeToday(new Date("2026-11-27T18:00:00Z")), "2026-11-28");
assert.equal(formatCustomerAge({ years: 1, months: 2, days: 1 }, "en"), "Age: 1 year, 2 months, 1 day");
assert.equal(formatCustomerAge({ years: 26, months: 6, days: 3 }, "bn"), "বয়স: ২৬ বছর ৬ মাস ৩ দিন");

for (const route of ["customers.new.tsx", "customers.$customerId.edit.tsx"]) {
  const source = readFileSync(new URL("../app/routes/" + route, import.meta.url), "utf8");
  assert.ok(source.includes('name="date_of_birth" value={dob} max={today}'));
  assert.ok(source.includes("const age=customerAge(dob,today);"));
  assert.ok(source.includes("{formatCustomerAge(age,language)}"));
}
console.log("Customer Add/Edit age: Dhaka calendar, months, days, boundaries and languages passed");
