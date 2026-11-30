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
    "SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,7)<>'sqlite_' AND substr(name,1,4)<>'_cf_' ORDER BY name"
  ).all<{ name: string }>();
  if (result.success !== true || !Array.isArray(result.results)) throw new Error("Backup table inventory unavailable");
  const names = result.results.map(x => x.name);
  // Never silently omit a table because our bounded page exporter cannot quote it.
  for (const name of names) quoteIdentifier(name);
  if (!names.length || new Set(names).size !== names.length) throw new Error("Incomplete backup table inventory");
  return names;
}

export type BackupSchemaRecord = {type: string; name: string; tbl_name: string; sql: string};

/** Complete user-owned schema inventory, for archive evidence only. Never execute SQL from it automatically. */
export async function listBackupSchema(db: D1Database): Promise<BackupSchemaRecord[]> {
  const result = await db.prepare(
    "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE type IN ('table','index','trigger','view') " +
    "AND substr(name,1,7)<>'sqlite_' AND substr(name,1,4)<>'_cf_' ORDER BY type,name"
  ).all<BackupSchemaRecord>();
  if (result.success !== true || !Array.isArray(result.results) || !result.results.length) {
    throw new Error("Backup schema inventory unavailable");
  }
  const seen = new Set<string>();
  let bytes = 0, tables = 0;
  for (const row of result.results) {
    if (!row || !["table","index","trigger","view"].includes(row.type) ||
        typeof row.name !== "string" || !row.name || row.name.length > 1024 ||
        typeof row.tbl_name !== "string" || !row.tbl_name || row.tbl_name.length > 1024 ||
        typeof row.sql !== "string" || !row.sql.trim() || seen.has(row.type+":"+row.name)) {
      throw new Error("Incomplete backup schema inventory");
    }
    seen.add(row.type+":"+row.name);
    if (row.type==="table") {quoteIdentifier(row.name);tables++;}
    bytes+=new TextEncoder().encode(JSON.stringify(row)).length;
    if (bytes>3*1024*1024 || seen.size>10000) throw new Error("Schema inventory exceeds archive chunk bound");
  }
  if (!tables) throw new Error("Backup schema has no tables");
  return result.results;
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
  const info = await db.prepare("PRAGMA table_info(" + safeTable + ")").all<{ name: string; pk: number }>();
  if (info.success !== true || !Array.isArray(info.results)) throw new Error("Backup source schema unavailable");
  const columns = info.results.map(x => x.name);
  if (!columns.length || new Set(columns).size!==columns.length) throw new Error("Backup source table has invalid columns");
  for (const column of columns) quoteIdentifier(column);
  // A stable ordering is required for pagination; rowid is not guaranteed for
  // WITHOUT ROWID tables, so use their declared primary-key columns instead.
  const keys = (info.results ?? []).filter((x: any) => Number(x.pk) > 0)
    .sort((a: any, b: any) => Number(a.pk) - Number(b.pk)).map(x => quoteIdentifier(x.name));
  if (!keys.length) throw new Error("Table has no declared primary key; use snapshot-aware export");
  const order = keys.join(", ");
  const result = await db.prepare(
    "SELECT * FROM " + safeTable + " ORDER BY " + order + " LIMIT ? OFFSET ?"
  ).bind(limit + 1, offset).all<Record<string, unknown>>();
  if (result.success !== true || !Array.isArray(result.results) || result.results.length > limit + 1) {
    throw new Error("Backup source page unavailable or invalid");
  }
  const allRows = result.results;
  const rows = allRows.slice(0, limit);
  return { table, columns, rows, offset, nextOffset: allRows.length > limit ? offset + limit : null };
}
