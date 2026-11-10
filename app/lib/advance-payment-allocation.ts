/**
 * Advance-payment allocation policy. Amounts are integer minor units (paisa).
 * Callers must persist receipt, allocation and balance updates atomically, with
 * an idempotency key and approval checks; this module does not move money.
 */
export type AdvanceAllocation = {
  appliedPaisa: number;
  remainingAdvancePaisa: number;
  remainingInvoicePaisa: number;
};
function validAmount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
export function allocateApprovedAdvance(
  approvedUnallocatedPaisa: number,
  invoiceOutstandingPaisa: number
): AdvanceAllocation {
  if (!validAmount(approvedUnallocatedPaisa) || !validAmount(invoiceOutstandingPaisa)) {
    throw new RangeError("Advance and outstanding invoice amounts must be nonnegative safe integer paisa");
  }
  const appliedPaisa = Math.min(approvedUnallocatedPaisa, invoiceOutstandingPaisa);
  return {
    appliedPaisa,
    remainingAdvancePaisa: approvedUnallocatedPaisa - appliedPaisa,
    remainingInvoicePaisa: invoiceOutstandingPaisa - appliedPaisa
  };
}

/**
 * Pure validation before an atomic ledger allocation.
 * The caller must load these balances from the database within its write
 * transaction and enforce the same invariants on the write itself.
 */
export function validateAdvanceSettlement(input: {
  receiptCustomerId: number;
  invoiceCustomerId: number;
  receiptStatus: string;
  receiptAmountPaisa: number;
  receiptAlreadyAllocatedPaisa: number;
  invoiceOutstandingPaisa: number;
  requestedPaisa: number;
}): AdvanceAllocation {
  if (!Number.isSafeInteger(input.receiptCustomerId) || input.receiptCustomerId <= 0 ||
      !Number.isSafeInteger(input.invoiceCustomerId) || input.invoiceCustomerId <= 0 ||
      input.receiptCustomerId !== input.invoiceCustomerId) {
    throw new Error("Advance receipt and invoice must belong to the same customer");
  }
  if (input.receiptStatus !== "approved") {
    throw new Error("Only approved advance receipts can be allocated");
  }
  for (const amount of [input.receiptAmountPaisa, input.receiptAlreadyAllocatedPaisa,
    input.invoiceOutstandingPaisa, input.requestedPaisa]) {
    if (!validAmount(amount)) throw new RangeError("Invalid settlement amount");
  }
  if (input.receiptAlreadyAllocatedPaisa > input.receiptAmountPaisa) {
    throw new Error("Receipt allocation exceeds approved amount");
  }
  const available = input.receiptAmountPaisa - input.receiptAlreadyAllocatedPaisa;
  if (input.requestedPaisa <= 0 || input.requestedPaisa > available ||
      input.requestedPaisa > input.invoiceOutstandingPaisa) {
    throw new Error("Settlement exceeds available advance or outstanding invoice");
  }
  return {
    appliedPaisa: input.requestedPaisa,
    remainingAdvancePaisa: available - input.requestedPaisa,
    remainingInvoicePaisa: input.invoiceOutstandingPaisa - input.requestedPaisa
  };
}
