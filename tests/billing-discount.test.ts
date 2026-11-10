import {describe,it} from "node:test";
import assert from "node:assert/strict";
import {calculateDiscountPaisa} from "../app/lib/billing-discount";
describe("billing discounts",()=>{
  it("supports fixed discount with floor at zero",()=>{
    assert.deepEqual(calculateDiscountPaisa(100000,{type:"fixed",value:20000},"2026-11-10"),{discountPaisa:20000,payablePaisa:80000});
    assert.equal(calculateDiscountPaisa(100000,{type:"fixed",value:200000},"2026-11-10").payablePaisa,0);
  });
  it("supports percentage discounts and validity dates",()=>{
    assert.equal(calculateDiscountPaisa(100000,{type:"percent",value:12.5},"2026-11-10").payablePaisa,87500);
    assert.equal(calculateDiscountPaisa(100000,{type:"percent",value:10,startsOn:"2026-12-01"},"2026-11-10").discountPaisa,0);
  });
  it("rejects invalid values",()=>{
    assert.throws(()=>calculateDiscountPaisa(100,{type:"percent",value:101},"2026-11-10"));
    assert.throws(()=>calculateDiscountPaisa(100,{type:"fixed",value:-1},"2026-11-10"));
    assert.throws(()=>calculateDiscountPaisa(100,{type:"fixed",value:1.5},"2026-11-10"));
    assert.throws(()=>calculateDiscountPaisa(100,{type:"fixed",value:1},"2026-02-30"));
    assert.throws(()=>calculateDiscountPaisa(100,{type:"fixed",value:1,startsOn:"2026-02-30"},"2026-01-01"));
    assert.throws(()=>calculateDiscountPaisa(100,{type:"percent",value:150,startsOn:"2026-12-01"},"2026-01-01"));
    assert.throws(()=>calculateDiscountPaisa(100,{type:"fixed",value:1,startsOn:"2026-12-01",endsOn:"2026-01-01"},"2026-01-01"));
  });
});
