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
