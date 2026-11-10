import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { allocateApprovedAdvance } from "../app/lib/advance-payment-allocation";

describe("advance payment allocation", () => {
  it("applies only what the invoice needs and carries forward the rest", () => {
    assert.deepEqual(allocateApprovedAdvance(120000, 100000), {
      appliedPaisa: 100000, remainingAdvancePaisa: 20000, remainingInvoicePaisa: 0
    });
  });
  it("leaves the invoice partly due when advance is insufficient", () => {
    assert.deepEqual(allocateApprovedAdvance(30000, 100000), {
      appliedPaisa: 30000, remainingAdvancePaisa: 0, remainingInvoicePaisa: 70000
    });
  });
  it("does not allocate absent advance or a fully settled invoice", () => {
    assert.equal(allocateApprovedAdvance(0, 100000).appliedPaisa, 0);
    assert.equal(allocateApprovedAdvance(50000, 0).remainingAdvancePaisa, 50000);
  });
  it("rejects invalid, fractional and unsafe monetary inputs", () => {
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => allocateApprovedAdvance(value, 100));
    }
  });
});
