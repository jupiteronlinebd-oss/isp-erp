export const MAX_REFERENCED_MONTHS = 12;
const ISO_MONTH = /^(?:20\d{2}|2100)-(?:0[1-9]|1[0-2])$/;

export function normalizeReferencedMonths(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_REFERENCED_MONTHS ||
      !value.every(month => typeof month === "string" && ISO_MONTH.test(month))) return null;
  return Array.from(new Set<string>(value)).sort();
}

export function readReferencedMonths(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try { return normalizeReferencedMonths(JSON.parse(raw)) || []; }
  catch { return []; }
}

export function formatReferencedMonth(month: string, language: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(language === "bn" ? "bn-BD" : "en-GB", {
    month: "long", year: "numeric", timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}
