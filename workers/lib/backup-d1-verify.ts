/**
 * Read-only verification of an ISOLATED D1 restore target.
 * The caller must supply a separately provisioned test database, never env.DB.
 * This checks schema, row counts and SQLite foreign-key integrity after a
 * separate restore process has completed.
 */
export type RestoredTableExpectation = { table: string; expectedRows: number };
export type IsolatedRestoreVerification = {
  verifiedTables: number;
  verifiedRows: number;
  foreignKeyViolations: number;
  integrity: string;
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
  for (const item of expectations) {
    if (unique.has(item.table)) throw new Error("Duplicate restore table");
    unique.add(item.table);
    if (!Number.isSafeInteger(item.expectedRows) || item.expectedRows < 0) {
      throw new Error("Invalid expected row count");
    }
    const actual = await isolatedDb.prepare(
      "SELECT COUNT(*) AS count FROM " + quoteTable(item.table)
    ).first<{ count: number }>();
    if (!actual || Number(actual.count) !== item.expectedRows) {
      throw new Error("Isolated restore table count mismatch: " + item.table);
    }
    verifiedRows += item.expectedRows;
  }
  const integrity = await isolatedDb.prepare("PRAGMA integrity_check").first<Record<string, string>>();
  const integrityResult = integrity ? Object.values(integrity)[0] : "";
  if (integrityResult !== "ok") throw new Error("Isolated database integrity check failed");
  const violations = await isolatedDb.prepare("PRAGMA foreign_key_check").all();
  if ((violations.results ?? []).length) throw new Error("Isolated restore foreign-key check failed");
  return {
    verifiedTables: expectations.length,
    verifiedRows,
    foreignKeyViolations: 0,
    integrity: "ok",
  };
}
