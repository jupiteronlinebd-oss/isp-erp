import { writeVerifiedBackupChunk, decryptVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";
import { exportD1TablePage, type D1ExportPage } from "./backup-d1-export";

/**
 * Exports a single bounded D1 page as an encrypted, read-back-verified R2
 * object. The coordinator must persist the receipt + cursor atomically and
 * establish a consistent snapshot across pages before publishing a manifest.
 *
 * Unsupported binary values fail closed rather than silently corrupting data.
 */
export type EncryptedD1Page = {
  table: string;
  offset: number;
  nextOffset: number | null;
  rowCount: number;
  receipt: BackupObjectReceipt;
};

function validCell(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value) &&
     (!Number.isInteger(value) || Number.isSafeInteger(value)));
}

function canonicalPage(page: D1ExportPage): Uint8Array {
  for (const row of page.rows) {
    for (const column of page.columns) {
      const value = row[column];
      if (!validCell(value)) throw new Error("Unsupported or unsafe D1 value requires lossless encoding");
    }
  }
  return new TextEncoder().encode(JSON.stringify({
    version: 1, table: page.table, columns: page.columns,
    offset: page.offset, nextOffset: page.nextOffset, rows: page.rows,
  }));
}

export async function exportEncryptedD1Page(
  db: D1Database,
  backups: R2Bucket,
  secret: string,
  runId: string,
  table: string,
  offset: number,
  limit = 100,
): Promise<EncryptedD1Page> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error("Invalid table identifier");
  const page = await exportD1TablePage(db, table, offset, limit);
  const payload = canonicalPage(page);
  if (payload.byteLength > 4 * 1024 * 1024) {
    throw new Error("D1 page exceeds encrypted chunk size; retry with a smaller limit");
  }
  const key = "backups/" + runId + "/database/" + table + "/" +
    String(offset).padStart(14, "0") + ".enc";
  const receipt = await writeVerifiedBackupChunk(backups, secret, runId, key, payload);
  return { table, offset, nextOffset: page.nextOffset, rowCount: page.rows.length, receipt };
}

/** Authenticate and decode one existing archive page. No destination writes. */
export async function readVerifiedD1Page(
  backups: R2Bucket, secret: string, runId: string, receipt: BackupObjectReceipt,
  table: string, offset: number,
): Promise<D1ExportPage> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table) || !Number.isSafeInteger(offset) || offset < 0 ||
      receipt?.key !== "backups/" + runId + "/database/" + table + "/" + String(offset).padStart(14, "0") + ".enc") {
    throw new Error("D1 page receipt identity mismatch");
  }
  const bytes = await decryptVerifiedBackupChunk(backups, secret, runId, receipt);
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const exact = (obj: any, keys: string[]) => obj !== null && typeof obj === "object" &&
    !Array.isArray(obj) && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
  if (!exact(value, ["version", "table", "columns", "offset", "nextOffset", "rows"]) ||
      value.version !== 1 || value.table !== table || value.offset !== offset ||
      !Array.isArray(value.columns) || value.columns.length < 1 || value.columns.length > 100 ||
      value.columns.some((c: unknown) => typeof c !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(c)) ||
      new Set(value.columns).size !== value.columns.length || !Array.isArray(value.rows) || value.rows.length > 500 ||
      !(value.nextOffset === null || (value.rows.length > 0 &&
        Number.isSafeInteger(value.nextOffset) && value.nextOffset === offset + value.rows.length))) {
    throw new Error("Invalid authenticated D1 page");
  }
  for (const row of value.rows) {
    if (!exact(row, value.columns) || value.columns.some((c: string) => !validCell(row[c]))) {
      throw new Error("Invalid or unsafe authenticated D1 row");
    }
  }
  return { table, columns: value.columns, rows: value.rows, offset, nextOffset: value.nextOffset };
}
