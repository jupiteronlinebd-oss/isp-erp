/** Use the ERP's Bangladesh calendar day, regardless of the browser's local zone. */
const businessCalendar = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Dhaka",
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function customerDobToday(now = new Date()): string {
  const parts = businessCalendar.formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function parseCalendarDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return null;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? date : null;
}

/** Advance calendar months, clamping the anniversary to the last day of shorter months. */
function addCalendarMonths(date: Date, months: number): Date {
  const next = new Date(date.valueOf());
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + months + 1, 0);
  next.setUTCDate(Math.min(next.getUTCDate(), date.getUTCDate()));
  return next;
}

export function customerCalendarAge(dob: string, today: string) {
  const birth = parseCalendarDate(dob), end = parseCalendarDate(today);
  if (!birth || !end || birth > end) return null;
  let yearMonths = (end.getUTCFullYear() - birth.getUTCFullYear()) * 12;
  if (addCalendarMonths(birth, yearMonths) > end) yearMonths -= 12;
  const years = yearMonths / 12;
  if (years > 130) return null;
  const anniversary = addCalendarMonths(birth, yearMonths);
  let months = Math.min(11, (end.getUTCFullYear() - anniversary.getUTCFullYear()) * 12 + end.getUTCMonth() - anniversary.getUTCMonth());
  if (addCalendarMonths(anniversary, months) > end) months--;
  const days = (end.valueOf() - addCalendarMonths(anniversary, months).valueOf()) / 86_400_000;
  return { years, months, days };
}

export function formatCustomerAge(age: NonNullable<ReturnType<typeof customerCalendarAge>>, language: string): string {
  const bn = language === "bn";
  const fmt = new Intl.NumberFormat(bn ? "bn-BD" : "en", { useGrouping: false });
  const parts: string[] = [];
  for (const [value, unit, bnUnit] of [[age.years, "year", "বছর"], [age.months, "month", "মাস"], [age.days, "day", "দিন"]] as const) {
    if (value || unit === "day" && !parts.length) parts.push(`${fmt.format(value)} ${bn ? bnUnit : unit + (value === 1 ? "" : "s")}`);
  }
  return (bn ? "বয়স: " : "Age: ") + parts.join(", ");
}
