// Birth dates are calendar dates, not instants. Use Dhaka's current date in both forms.
const dhakaDate = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Dhaka", calendar: "gregory", numberingSystem: "latn",
  year: "numeric", month: "2-digit", day: "2-digit",
});

export function customerAgeToday(now = new Date()) {
  const parts = Object.fromEntries(dhakaDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return parts.year.padStart(4, "0") + "-" + parts.month + "-" + parts.day;
}

function daysInMonth(year: number, month: number) {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function calendarParts(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year === 0 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function customerAge(dob: string, today = customerAgeToday()) {
  const birth = calendarParts(dob);
  const current = calendarParts(today);
  if (!birth || !current || dob > today) return null;
  let months = (current.year - birth.year) * 12 + current.month - birth.month;
  // Clamp the anniversary to the last calendar day when a month is shorter.
  if (current.day < Math.min(birth.day, daysInMonth(current.year, current.month))) months -= 1;
  const years = Math.floor(months / 12);
  if (years > 130) return null;
  const monthIndex = birth.month - 1 + months;
  const anchorYear = birth.year + Math.floor(monthIndex / 12);
  const anchorMonth = monthIndex % 12 + 1;
  const anchorDay = Math.min(birth.day, daysInMonth(anchorYear, anchorMonth));
  const days = anchorMonth === current.month && anchorYear === current.year
    ? current.day - anchorDay
    : daysInMonth(anchorYear, anchorMonth) - anchorDay + current.day;
  return { years, months: months % 12, days };
}

const banglaNumber = new Intl.NumberFormat("bn-BD", { useGrouping: false });

export function formatCustomerAge(age: { years: number; months: number; days: number }, language: string) {
  const { years, months, days } = age;
  if (language === "bn") {
    return "বয়স: " + banglaNumber.format(years) + " বছর " + banglaNumber.format(months)
      + " মাস " + banglaNumber.format(days) + " দিন";
  }
  const unit = (value: number, label: string) => value + " " + label + (value === 1 ? "" : "s");
  return "Age: " + [unit(years, "year"), unit(months, "month"), unit(days, "day")].join(", ");
}
