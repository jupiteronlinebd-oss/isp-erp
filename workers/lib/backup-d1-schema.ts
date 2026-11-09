/**
 * Read-only D1 schema inventory for an encrypted, isolated database restore.
 * Never execute returned SQL against production. The restore coordinator must
 * validate table contents, foreign keys, indexes and integrity in test D1.
 */
export type D1SchemaEntry = {
  type: "table" | "index" | "view" | "trigger";
  name: string;
  tableName: string;
  sql: string;
};
export type D1SchemaInventory = {
  entries: D1SchemaEntry[];
  tableCount: number;
};

export async function exportD1Schema(db: D1Database): Promise<D1SchemaInventory> {
  const { results } = await db.prepare(
    "SELECT type,name,tbl_name AS tableName,sql FROM sqlite_master " +
    "WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' " +
    "AND name NOT LIKE '_cf_%' AND sql IS NOT NULL " +
    "ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 WHEN 'index' THEN 2 ELSE 3 END, name"
  ).all<D1SchemaEntry>();
  const entries = results ?? [];
  for (const entry of entries) {
    if (!["table", "index", "view", "trigger"].includes(entry.type) ||
        !entry.name || !entry.tableName || !entry.sql) {
      throw new Error("Invalid D1 schema entry");
    }
  }
  const tableCount = entries.filter(x => x.type === "table").length;
  if (!tableCount) throw new Error("No user tables found in source database");
  return { entries, tableCount };
}
