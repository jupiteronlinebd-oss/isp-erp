/**
 * Read-only verification of an ISOLATED D1 restore target.
 * The caller must supply a separately provisioned test database, never env.DB.
 * This checks expected real tables, row counts and SQLite foreign-key integrity
 * after a separate restore process has completed. It is not full schema parity.
 */
export type RestoredTableExpectation = { table: string; expectedRows: number };
export type IsolatedRestoreVerification = {
  verifiedTables: number;
  verifiedRows: number;
  foreignKeyViolations: number;
  integrity: string;
  integrityMethod: "quick_check";
};

function quoteTable(table: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error("Invalid table name");
  return '"' + table + '"';
}

export async function verifyIsolatedD1Restore(
  isolatedDb: D1Database,
  expectations: RestoredTableExpectation[],
): Promise<IsolatedRestoreVerification> {
  if (!Array.isArray(expectations) || !expectations.length) throw new Error("Restore table inventory missing");
  const unique = new Set<string>();
  let verifiedRows = 0;
  // Reject a malformed inventory before touching the isolated database.
  for (const item of expectations) {
    if (!item || typeof item.table !== "string") throw new Error("Invalid table name");
    quoteTable(item.table);
    if (unique.has(item.table)) throw new Error("Duplicate restore table");
    unique.add(item.table);
    if (!Number.isSafeInteger(item.expectedRows) || item.expectedRows < 0 ||
        !Number.isSafeInteger(verifiedRows + item.expectedRows)) {
      throw new Error("Invalid expected row count");
    }
    verifiedRows += item.expectedRows;
  }
  for (const item of expectations) {
    const table = await isolatedDb.prepare(
      "SELECT name,type FROM sqlite_schema WHERE name=? AND type='table'"
    ).bind(item.table).first<{name:string;type:string}>();
    if (!table || table.name !== item.table || table.type !== "table") {
      throw new Error("Isolated restore expected table missing: " + item.table);
    }
    const actual = await isolatedDb.prepare(
      "SELECT COUNT(*) AS count FROM " + quoteTable(item.table)
    ).first<{ count: number }>();
    if (!actual || !Number.isSafeInteger(actual.count) || actual.count !== item.expectedRows) {
      throw new Error("Isolated restore table count mismatch: " + item.table);
    }
  }
  // Cloudflare D1 rejects PRAGMA integrity_check (SQLITE_AUTH); quick_check is
  // supported and is deliberately identified as the narrower SQLite check.
  // Do not call this a full integrity_check or silently ignore unavailable results.
  const integrity = await isolatedDb.prepare("PRAGMA quick_check").all<Record<string, string>>();
  const rows = integrity.results;
  if (integrity.success !== true || !Array.isArray(rows) || rows.length !== 1 || rows[0]?.quick_check !== "ok") {
    throw new Error("Isolated database quick integrity check failed");
  }
  const violations = await isolatedDb.prepare("PRAGMA foreign_key_check").all();
  if (violations.success !== true || !Array.isArray(violations.results) || violations.results.length) {
    throw new Error("Isolated restore foreign-key check failed");
  }
  return {
    verifiedTables: expectations.length,
    verifiedRows,
    foreignKeyViolations: 0,
    integrity: "ok",
    integrityMethod: "quick_check",
  };
}
