/** Calendar-day scheduling helpers. No production billing behavior is changed by this module. */
export type InvoiceGenerationMode = "monthly_fixed_date" | "client_billing_date";

export function lastDayOfMonth(year: number, month: number): number {
  if (!Number.isSafeInteger(year) || year < 2000 || year > 2100 || !Number.isSafeInteger(month) || month < 1 || month > 12) throw new RangeError("Invalid billing month");
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function effectiveBillingDay(year: number, month: number, requestedDay: number): number {
  if (!Number.isSafeInteger(requestedDay) || requestedDay < 1 || requestedDay > 31) throw new RangeError("Billing day must be 1–31");
  return Math.min(requestedDay, lastDayOfMonth(year, month));
}

export function isInvoiceDueOnDate(mode: InvoiceGenerationMode, year: number, month: number, day: number, fixedDay: number, clientDay: number | null): boolean {
  if (!Number.isSafeInteger(day) || day < 1 || day > lastDayOfMonth(year, month)) return false;
  if (mode === "monthly_fixed_date") return day === effectiveBillingDay(year, month, fixedDay);
  if (mode === "client_billing_date") return clientDay !== null && day === effectiveBillingDay(year, month, clientDay);
  throw new RangeError("Unknown invoice generation mode");
}

export function dhakaCalendarParts(now: Date): {year:number;month:number;day:number;hour:number;minute:number} {
  const parts = new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return {year:Number(values.year),month:Number(values.month),day:Number(values.day),hour:Number(values.hour),minute:Number(values.minute)};
}
