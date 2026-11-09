/**
 * Read-only, bounded D1 table export helper.
 *
 * This helper intentionally does not run a scheduled backup. A production
 * coordinator must enumerate every table, checkpoint pagination and enforce
 * a consistent snapshot before any archive is marked complete.
 */
export type D1ExportPage = {
  table: string;
  columns: string[];
  rows: Record<string, unknown>[];
  offset: number;
  nextOffset: number | null;
};

function quoteIdentifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error("Unsafe database identifier");
  return '"' + value + '"';
}

export async function listBackupTables(db: D1Database): Promise<string[]> {
  const result = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
  ).all<{ name: string }>();
  return (result.results ?? []).map(x => x.name).filter(x => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x));
}

export async function exportD1TablePage(
  db: D1Database,
  table: string,
  offset: number,
  limit = 100,
): Promise<D1ExportPage> {
  const safeTable = quoteIdentifier(table);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid export offset");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Invalid export page limit");
  const tableExists = await db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?"
  ).bind(table).first();
  if (!tableExists) throw new Error("Backup source table not found");
  const info = await db.prepare("PRAGMA table_info(" + safeTable + ")").all<{ name: string }>();
  const columns = (info.results ?? []).map(x => x.name);
  if (!columns.length) throw new Error("Backup source table has no columns");
  // A stable ordering is required for pagination; rowid is not guaranteed for
  // WITHOUT ROWID tables, so use their declared primary-key columns instead.
  const keys = (info.results ?? []).filter((x: any) => Number(x.pk) > 0)
    .sort((a: any, b: any) => Number(a.pk) - Number(b.pk)).map(x => quoteIdentifier(x.name));
  if (!keys.length) throw new Error("Table has no declared primary key; use snapshot-aware export");
  const order = keys.join(", ");
  const result = await db.prepare(
    "SELECT * FROM " + safeTable + " ORDER BY " + order + " LIMIT ? OFFSET ?"
  ).bind(limit + 1, offset).all<Record<string, unknown>>();
  const allRows = result.results ?? [];
  const rows = allRows.slice(0, limit);
  return { table, columns, rows, offset, nextOffset: allRows.length > limit ? offset + limit : null };
}
