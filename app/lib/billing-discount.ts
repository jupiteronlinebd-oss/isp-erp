/** Discount calculations in integer paisa; no paid invoice is mutated here. */
export type DiscountType = "fixed" | "percent";
export type DiscountRule = {
  type: DiscountType;
  value: number;
  startsOn?: string;
  endsOn?: string;
};
export function calculateDiscountPaisa(amountPaisa: number, rule: DiscountRule, invoiceDate: string) {
  if (!Number.isSafeInteger(amountPaisa) || amountPaisa < 0) throw new RangeError("Invalid invoice amount");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) || !Number.isFinite(Date.parse(invoiceDate)) ||
      new Date(invoiceDate).toISOString().slice(0,10) !== invoiceDate) throw new RangeError("Invalid invoice date");
  if ((rule.startsOn && invoiceDate < rule.startsOn) || (rule.endsOn && invoiceDate > rule.endsOn)) {
    return {discountPaisa: 0, payablePaisa: amountPaisa};
  }
  if (!Number.isFinite(rule.value) || rule.value < 0) throw new RangeError("Invalid discount");
  let discountPaisa: number;
  if (rule.type === "fixed") {
    if (!Number.isSafeInteger(rule.value)) throw new RangeError("Fixed discount must be integer paisa");
    discountPaisa = Math.min(amountPaisa, rule.value);
  } else if (rule.type === "percent") {
    if (rule.value > 100) throw new RangeError("Percent discount exceeds 100");
    discountPaisa = Math.min(amountPaisa, Math.round(amountPaisa * rule.value / 100));
  } else throw new RangeError("Unsupported discount type");
  return {discountPaisa, payablePaisa: amountPaisa - discountPaisa};
}
