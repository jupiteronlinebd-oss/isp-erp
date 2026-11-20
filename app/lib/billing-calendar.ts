/** Calendar-safe billing dates, independent of server timezone. */
export function daysInBillingMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) throw new RangeError("Invalid billing year/month");
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
export function billingDate(year: number, month: number, preferredDay: number): string {
  if (!Number.isInteger(preferredDay) || preferredDay < 1 || preferredDay > 31) throw new RangeError("Billing day must be between 1 and 31");
  const day = Math.min(preferredDay, daysInBillingMonth(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
export function dayBeforeBillingDate(year: number, month: number, preferredDay: number): string {
  return new Date(Date.parse(`${billingDate(year, month, preferredDay)}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
}
export function isValidBillingDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
