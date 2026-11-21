import { test } from "node:test";
import { strict as assert } from "node:assert";
import { calculateDiscountPaisa } from "../app/lib/billing-discount.ts";

test("fixed discount is capped at the invoice amount", () => {
  assert.deepEqual(calculateDiscountPaisa(10000, {type:"fixed",value:15000}, "2026-11-21"), {discountPaisa:10000,payablePaisa:0});
});
test("percent discounts round to integer paisa", () => {
  assert.deepEqual(calculateDiscountPaisa(1001, {type:"percent",value:10}, "2026-11-21"), {discountPaisa:100,payablePaisa:901});
});
test("discount outside effective dates leaves invoice unchanged", () => {
  assert.deepEqual(calculateDiscountPaisa(10000, {type:"fixed",value:500,startsOn:"2026-12-01"}, "2026-11-21"), {discountPaisa:0,payablePaisa:10000});
});
test("invalid discounts and dates fail closed", () => {
  assert.throws(() => calculateDiscountPaisa(10000,{type:"percent",value:101},"2026-11-21"), RangeError);
  assert.throws(() => calculateDiscountPaisa(10000,{type:"fixed",value:-1},"2026-11-21"), RangeError);
  assert.throws(() => calculateDiscountPaisa(10000,{type:"fixed",value:10},"2026-02-30"), RangeError);
});
