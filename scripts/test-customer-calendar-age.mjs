import { customerCalendarAge, customerDobToday, formatCustomerAge } from "../app/lib/customer-calendar-age.ts";
import assert from "node:assert/strict";
assert.equal(customerDobToday(new Date("2026-12-06T17:59:59Z")),"2026-12-06");
assert.equal(customerDobToday(new Date("2026-12-06T18:00:00Z")),"2026-12-07");
const examples = [
 ["2026-12-06","2026-12-07",{years:0,months:0,days:1},"Age: 1 day","বয়স: ১ দিন"],
 ["2026-12-07","2026-12-07",{years:0,months:0,days:0},"Age: 0 days","বয়স: ০ দিন"],
 ["2026-11-06","2026-12-07",{years:0,months:1,days:1},"Age: 1 month, 1 day","বয়স: ১ মাস, ১ দিন"],
 ["2026-11-30","2026-12-01",{years:0,months:0,days:1},"Age: 1 day","বয়স: ১ দিন"],
 ["2025-12-07","2026-12-06",{years:0,months:11,days:29},"Age: 11 months, 29 days","বয়স: ১১ মাস, ২৯ দিন"],
 ["2024-02-29","2025-02-28",{years:1,months:0,days:0},"Age: 1 year","বয়স: ১ বছর"],
 ["2026-01-31","2026-03-02",{years:0,months:1,days:2},"Age: 1 month, 2 days","বয়স: ১ মাস, ২ দিন"],
];
for (const [birth,today,expected,en,bn] of examples) {
 const value = customerCalendarAge(birth,today);
 assert.deepEqual(value,expected,birth + " " + today);
 assert.equal(formatCustomerAge(value,"en"),en);
 assert.equal(formatCustomerAge(value,"bn"),bn);
}
for (const value of ["","2026-02-29","2026-04-31","2026-12-08","0000-12-07","1800-03-01"]) assert.equal(customerCalendarAge(value,"2026-12-07"),null);
console.log("PASS 29 date/format checks");
