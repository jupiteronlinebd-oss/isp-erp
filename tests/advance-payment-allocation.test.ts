import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { allocateApprovedAdvance, validateAdvanceSettlement } from "../app/lib/advance-payment-allocation";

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

describe("advance settlement authorization invariants", () => {
  const approved = {
    receiptCustomerId: 42, invoiceCustomerId: 42, receiptStatus: "approved",
    receiptAmountPaisa: 120000, receiptAlreadyAllocatedPaisa: 20000,
    invoiceOutstandingPaisa: 100000, requestedPaisa: 100000
  };
  it("accepts exactly the remaining approved advance", () => {
    assert.deepEqual(validateAdvanceSettlement(approved), {
      appliedPaisa: 100000, remainingAdvancePaisa: 0, remainingInvoicePaisa: 0
    });
  });
  it("honors a partial requested settlement without consuming all available credit", () => {
    assert.deepEqual(validateAdvanceSettlement({...approved, requestedPaisa:25000}), {
      appliedPaisa: 25000, remainingAdvancePaisa: 75000, remainingInvoicePaisa: 75000
    });
  });
  it("rejects unapproved or cross-customer settlements", () => {
    assert.throws(() => validateAdvanceSettlement({...approved, receiptStatus:"pending"}));
    assert.throws(() => validateAdvanceSettlement({...approved, invoiceCustomerId:43}));
  });
  it("rejects duplicate, excessive, fractional and negative settlement amounts", () => {
    for (const requestedPaisa of [0, -1, 0.5, 100001, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => validateAdvanceSettlement({...approved, requestedPaisa}));
    }
  });
  it("rejects over-allocated receipts and invoice overpayment", () => {
    assert.throws(() => validateAdvanceSettlement({...approved, receiptAlreadyAllocatedPaisa:120001}));
    assert.throws(() => validateAdvanceSettlement({...approved, invoiceOutstandingPaisa:99999}));
  });
});
