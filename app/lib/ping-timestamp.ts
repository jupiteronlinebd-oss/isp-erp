/** Format router/ERP event timestamps at second precision in Bangladesh time. */
export function formatPingTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const raw = value.trim();
  // D1/SQLite UTC timestamps can omit their explicit Z suffix.
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)
    ? raw.replace(" ", "T") + "Z"
    : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw) ? raw + "Z" : raw;
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime())) return raw + " (timezone unverified)";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "00";
  return `${get("day")}-${get("month")}-${get("year")} ${get("hour")}:${get("minute")}:${get("second")} BDT (UTC+06:00)`;
}
