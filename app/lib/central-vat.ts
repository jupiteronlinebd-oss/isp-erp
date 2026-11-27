export type VatMode = "disabled" | "included" | "excluded";
export type SelectionMode = "auto" | "manual";
export interface VatSettings { mode: VatMode; rate: number }
export function resolveVat(selection: SelectionMode, defaults: VatSettings, override?: VatSettings): VatSettings {
  if (selection === "auto") return defaults;
  if (selection !== "manual" || !override) throw new Error("Invalid VAT selection");
  return override;
}
function nonnegative(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new Error("Invalid nonnegative amount");
  return value;
}
function paisa(value: number) {
  const n = Math.round((nonnegative(value) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(n)) throw new Error("Amount exceeds safe range");
  return n;
}
export function calculateVat(amount: number, settings: VatSettings) {
  const price = paisa(amount);
  const {mode, rate} = settings;
  if (!["disabled", "included", "excluded"].includes(mode) || !Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error("Invalid VAT settings");
  const applied = mode === "disabled" ? 0 : rate;
  const base = mode === "included" ? Math.round(price / (1 + applied / 100)) : price;
  const tax = mode === "included" ? price - base : Math.round(price * applied / 100);
  const total = base + tax;
  if (!Number.isSafeInteger(total)) throw new Error("Total exceeds safe range");
  return { public_package_price: price / 100, base_amount: base / 100, vat_amount: tax / 100, total_amount: total / 100 };
}
export function calculatePurchase(selection: SelectionMode, bandwidth: number, unitPrice: number, manualAmount: number | undefined, settings: VatSettings) {
  nonnegative(bandwidth); nonnegative(unitPrice);
  if (selection !== "auto" && selection !== "manual") throw new Error("Invalid buying price selection");
  if (selection === "manual" && manualAmount === undefined) throw new Error("Manual amount required");
  return calculateVat(selection === "auto" ? bandwidth * unitPrice : manualAmount!, settings);
}
