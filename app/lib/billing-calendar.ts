/**
 * Calendar-safe billing dates. All date strings are YYYY-MM-DD in Asia/Dhaka
 * business-calendar terms; this module never reads a server-local timezone.
 */
export function daysInBillingMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError("Invalid billing year/month");
  }
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function billingDate(year: number, month: number, preferredDay: number): string {
  if (!Number.isInteger(preferredDay) || preferredDay < 1 || preferredDay > 31) {
    throw new RangeError("Billing day must be between 1 and 31");
  }
  const actualDay = Math.min(preferredDay, daysInBillingMonth(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(actualDay).padStart(2, "0")}`;
}

export function dayBeforeBillingDate(year: number, month: number, preferredDay: number): string {
  const date = billingDate(year, month, preferredDay);
  const prior = new Date(Date.parse(`${date}T00:00:00.000Z`) - 86_400_000);
  return prior.toISOString().slice(0, 10);
}

export function isValidBillingDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Returns true only on the configured day, clamped for shorter months. */
export function isScheduledBillingDay(date: string, preferredDay: number): boolean {
  if (!isValidBillingDate(date)) return false;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return date === billingDate(year, month, preferredDay);
}
