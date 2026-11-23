export type InvoicePaperMode = "auto" | "a4";
export const defaultInvoicePaperMode: InvoicePaperMode = "a4"; // Preserve existing invoices until an entitled admin opts into Auto.
export const isInvoicePaperMode = (value: unknown): value is InvoicePaperMode => value === "auto" || value === "a4";

export function invoicePaperCss(mode: InvoicePaperMode) {
  // Auto delegates to the browser/print destination. Do not infer hardware or paper.
  return mode === "auto" ? "@media print{@page{size:auto;margin:14mm}}" : "@media print{@page{size:A4;margin:14mm}}";
}
