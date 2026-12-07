import { csvTable, headerKey } from "./client-import";
import { normalizeMfsMobile } from "./mfs-personal-parser.mjs";

/** Merchant exports are reconciliation evidence, never proof of settled funds. */
export const statementMaxBytes = 131072;
export const statementMaxRows = 100;
export const statementPageSize = 10;
export const statementChannels = [
  "BKASH_PAYBILL",
  "BKASH_WEBHOOK",
  "NAGAD_PAYBILL",
] as const;
export type StatementChannel = (typeof statementChannels)[number];
export type StatementRow = {
  rowNumber: number;
  transactionId: string;
  provider: "bkash" | "nagad";
  channel: StatementChannel;
  amountMinor: number;
  currency: "BDT";
  reference: string;
  payerPhone: string | null;
};
export type StatementRecord = {
  rowNumber: number;
  row: StatementRow | null;
  errors: string[];
};
export type ReferenceHint = { code: string; method: "arrow" | "label" };
const aliases = {
  transactionId: ["Trxn.ID", "Transaction ID", "transaction_id"],
  amount: ["Amount"],
  reference: ["Ref/CCode", "Trxn.Ref.", "Reference"],
  payer: ["FromWallet", "Payer"],
  channel: ["ForType", "TypeFor", "Type"],
  currency: ["Currency"],
} as const;
type StatementField = keyof typeof aliases;
const fields = Object.keys(aliases) as StatementField[];
const fieldFor = (name: string) =>
  fields.find((field) =>
    aliases[field].some((alias) => headerKey(alias) === headerKey(name)),
  );
const identifier = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;

export function statementAmountMinor(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(text))
    return null;
  const [whole, fraction = ""] = text.replaceAll(",", "").split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 && amount <= 10000000000
    ? amount
    : null;
}

/** Exact reference resolution always precedes these manual-review suggestions.
 * Unlabelled amounts and phone numbers in prose are not customer-code guesses.
 */
export function statementReferenceHints(reference: string): ReferenceHint[] {
  const text = reference.trim();
  if (!text || text.length > 256 || /[\u0000-\u001f\u007f]/.test(text))
    return [];
  if (text.includes(">>")) {
    const pieces = text.split(">>");
    const right = pieces.length === 2 ? pieces[1].trim() : "";
    return identifier.test(right) ? [{ code: right, method: "arrow" }] : [];
  }
  const pattern =
    /(?:^|[\s,;])(?:id(?:\s*(?:no\.?|number))?|(?:customer|client)\s*(?:code|id)|c\.?code|code)\s*[:#=-]?\s*([A-Za-z0-9][A-Za-z0-9._/-]{0,63})(?=$|[\s,;])/gi;
  const found = new Map<string, ReferenceHint>();
  for (const match of text.matchAll(pattern)) {
    const code = match[1];
    // A repeated label is not a value, and long phone-like prose remains review-only.
    if (["no", "number", "id", "code"].includes(code.toLowerCase())) continue;
    found.set(code.toLowerCase(), { code, method: "label" });
    if (found.size > 4) return [];
  }
  return [...found.values()];
}

export function normalizeStatementRow(
  input: unknown,
  rowNumber = 1,
): StatementRecord {
  const errors: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { rowNumber, row: null, errors: ["Invalid statement row."] };
  const values: Partial<Record<StatementField, string>> = {};
  for (const [key, value] of Object.entries(input)) {
    if (
      key.length > 128 ||
      !(
        value === null ||
        typeof value === "string" ||
        typeof value === "number"
      )
    ) {
      errors.push("Invalid statement cell.");
      continue;
    }
    const text = value === null ? "" : String(value).trim();
    if (
      text.length > 2048 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
    ) {
      errors.push("Oversized or invalid statement cell.");
      continue;
    }
    const field = fieldFor(key);
    if (!field) continue;
    if (Object.hasOwn(values, field)) {
      errors.push("Multiple columns map to " + field + ".");
      continue;
    }
    values[field] = text;
  }
  const transactionId = values.transactionId ?? "",
    reference = values.reference ?? "";
  if (!/^[A-Za-z0-9._/-]{4,100}$/.test(transactionId))
    errors.push("Valid transaction ID required.");
  const amountMinor = statementAmountMinor(values.amount);
  if (amountMinor === null)
    errors.push("Use a positive BDT amount with at most two decimal places.");
  const channel = values.channel?.toUpperCase() as StatementChannel | undefined;
  if (!channel || !statementChannels.includes(channel))
    errors.push("Unsupported or missing payment channel.");
  if (values.currency && values.currency !== "BDT")
    errors.push("Only BDT statements are supported.");
  if (reference.length > 256 || /[\r\n\t]/.test(reference))
    errors.push("Invalid or oversized customer reference.");
  const payerPhone = values.payer ? normalizeMfsMobile(values.payer) : null;
  if (values.payer && !payerPhone)
    errors.push("Invalid Bangladesh payer number.");
  if (errors.length || amountMinor === null || !channel)
    return { rowNumber, row: null, errors: [...new Set(errors)] };
  return {
    rowNumber,
    errors: [],
    row: {
      rowNumber,
      transactionId,
      reference,
      payerPhone,
      amountMinor,
      currency: "BDT",
      provider: channel === "NAGAD_PAYBILL" ? "nagad" : "bkash",
      channel,
    },
  };
}

export function parsePaymentStatement(csv: string): StatementRecord[] {
  if (
    typeof csv !== "string" ||
    new TextEncoder().encode(csv).byteLength > statementMaxBytes
  )
    throw Error("Upload a CSV no larger than 128 KiB.");
  let table: ReturnType<typeof csvTable>;
  try {
    table = csvTable(csv, statementMaxRows);
  } catch (e) {
    if (
      e instanceof Error &&
      e.message === "Include a header row and at least one client."
    )
      throw Error("Include a header row and at least one transaction.");
    throw e;
  }
  const seen = new Set<string>(),
    mapped = new Set<StatementField>();
  for (const header of table.headers) {
    const key = headerKey(header),
      field = fieldFor(header);
    if (!key || seen.has(key))
      throw Error("CSV headers must be nonempty and unique.");
    seen.add(key);
    if (field) {
      if (mapped.has(field))
        throw Error("Multiple CSV columns map to " + field + ".");
      mapped.add(field);
    }
  }
  for (const field of ["transactionId", "amount", "channel"] as const)
    if (!mapped.has(field))
      throw Error("Missing statement column: " + field + ".");
  return table.rows.map((values, index) =>
    normalizeStatementRow(
      Object.fromEntries(
        table.headers.map((key, column) => [key, values[column] ?? ""]),
      ),
      index + 1,
    ),
  );
}

export type StatementInvoice = {
  invoiceId: number;
  invoiceNumber: string;
  outstandingMinor: number;
};
export type StatementAllocation = {
  invoiceId: number;
  invoiceNumber: string;
  amountMinor: number;
  remainingMinor: number;
};
/** Input invoices must already be eligible, scoped, and ordered oldest first.
 * This plans amounts only; the caller must never use it as settlement evidence.
 */
export function planStatementAllocation(
  amountMinor: number,
  invoices: readonly StatementInvoice[],
) {
  if (
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    invoices.length > 100
  )
    throw Error("Invalid allocation preview.");
  let remaining = amountMinor;
  const allocations: StatementAllocation[] = [];
  for (const invoice of invoices) {
    if (
      !Number.isSafeInteger(invoice.invoiceId) ||
      invoice.invoiceId <= 0 ||
      !Number.isSafeInteger(invoice.outstandingMinor) ||
      invoice.outstandingMinor < 0
    )
      throw Error("Invoice balance unavailable.");
    if (!remaining || !invoice.outstandingMinor) continue;
    const applied = Math.min(remaining, invoice.outstandingMinor);
    allocations.push({
      invoiceId: invoice.invoiceId,
      invoiceNumber: invoice.invoiceNumber,
      amountMinor: applied,
      remainingMinor: invoice.outstandingMinor - applied,
    });
    remaining -= applied;
  }
  return { allocations, unallocatedMinor: remaining };
}
