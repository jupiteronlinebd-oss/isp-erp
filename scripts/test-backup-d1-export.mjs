import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("../workers/lib/backup-d1-export.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { listBackupTables, exportD1TablePage } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
function db({ hasPrimaryKey = true, rows = [{id:1}, {id:2}, {id:3}] } = {}) {
  return { prepare(sql) {
    return { bind(...params) { this.params = params; return this; },
      async first() { if (sql.includes("sqlite_master")) return {ok:1}; throw Error("unexpected first"); },
      async all() {
        if (sql.includes("SELECT name FROM sqlite_master")) return {results:[{name:"synthetic_clients"},{name:"unsafe;table"}]};
        if (sql.startsWith("PRAGMA table_info")) return {results:[{name:"id",pk:hasPrimaryKey?1:0}]};
        if (sql.startsWith("SELECT *")) return {results:rows.slice(this.params[1],this.params[1]+this.params[0])};
        throw Error("unexpected all: "+sql);
      }
    };
  }};
}
assert.deepEqual(await listBackupTables(db()), ["synthetic_clients"]);
const first = await exportD1TablePage(db(), "synthetic_clients", 0, 2);
assert.equal(first.rows.length, 2);
assert.equal(first.nextOffset, 2);
const last = await exportD1TablePage(db(), "synthetic_clients", 2, 2);
assert.equal(last.rows.length, 1);
assert.equal(last.nextOffset, null);
await assert.rejects(() => exportD1TablePage(db(), "bad;table", 0, 2), /Unsafe database identifier/);
await assert.rejects(() => exportD1TablePage(db(), "synthetic_clients", -1, 2), /Invalid export offset/);
await assert.rejects(() => exportD1TablePage(db(), "synthetic_clients", 0, 501), /Invalid export page limit/);
await assert.rejects(() => exportD1TablePage(db({hasPrimaryKey:false}), "synthetic_clients", 0, 2), /no declared primary key/);
console.log("PASS: synthetic D1 table inventory, paginated export, validation, fail-closed on missing primary key. No production D1 access.");
