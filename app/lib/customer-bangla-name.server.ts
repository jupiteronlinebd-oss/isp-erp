import { CustomerFieldError } from "./customer-field-error";

export function normalizeCustomerBanglaName(value: FormDataEntryValue | null): string {
  if (value === null) return "";
  if (typeof value !== "string") throw new CustomerFieldError("name_bn", "Enter a valid Bangla name.");
  const name = value.trim().normalize("NFC");
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(name) || [...name].length > 150) {
    throw new CustomerFieldError("name_bn", "Enter a single-line Bangla name of up to 150 characters.");
  }
  return name;
}

export async function readCustomerBanglaName(db: D1Database, id: number): Promise<string> {
  try {
    const saved = await db.prepare("SELECT name_bn FROM customer_entry_values WHERE id=?").bind(id).first<{name_bn: string|null}>();
    return saved?.name_bn ?? "";
  } catch (error) {
    // The Edit form must remain readable while the additive migration is pending.
    if (/no such (?:table:\s*customer_entry_values|column:\s*name_bn)\b/i.test(String(error))) return "";
    throw error;
  }
}

export function writeCustomerBanglaName(db: D1Database, id: number, name: string) {
  return db.prepare("INSERT INTO customer_entry_values(id,name_bn) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name_bn=excluded.name_bn").bind(id,name||null);
}
