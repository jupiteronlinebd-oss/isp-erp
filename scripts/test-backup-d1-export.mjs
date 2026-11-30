import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("../workers/lib/backup-d1-export.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { listBackupTables, listBackupSchema, exportD1TablePage } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const schemaRows=[{type:"index",name:"idx_fixture",tbl_name:"synthetic_clients",sql:"CREATE INDEX idx_fixture ON synthetic_clients(id)"},{type:"table",name:"synthetic_clients",tbl_name:"synthetic_clients",sql:"CREATE TABLE synthetic_clients(id INTEGER PRIMARY KEY)"}];
function db({ hasPrimaryKey = true, rows = [{id:1}, {id:2}, {id:3}], names=["synthetic_clients"], schema=schemaRows, fail=false, columns=[{name:"id"}] } = {}) {
  return { prepare(sql) {
    return { bind(...params) { this.params = params; return this; },
      async first() { if (sql.includes("sqlite_master")) return {ok:1}; throw Error("unexpected first"); },
      async all() {
        if (sql.includes("SELECT name FROM sqlite_master")) return {success:!fail,results:names.map(name=>({name}))};
        if (sql.includes("SELECT type,name,tbl_name,sql FROM sqlite_master")) return {success:!fail,results:schema};
        if (sql.startsWith("PRAGMA table_info")) return {success:!fail,results:columns.map((c,i)=>({...c,pk:hasPrimaryKey&&i===0?1:0}))};
        if (sql.startsWith("SELECT *")) return {success:!fail,results:rows.slice(this.params[1],this.params[1]+this.params[0])};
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
await assert.rejects(()=>listBackupTables(db({names:["synthetic_clients","unsafe;table"]})),/Unsafe database identifier/);
await assert.rejects(()=>listBackupTables(db({names:[]})),/Incomplete backup table inventory/);
await assert.rejects(()=>listBackupTables(db({fail:true})),/unavailable/);
await assert.rejects(()=>listBackupTables(db({names:["synthetic_clients","synthetic_clients"]})),/Incomplete/);
assert.deepEqual(await listBackupSchema(db()),schemaRows);
await assert.rejects(()=>listBackupSchema(db({schema:[]})),/unavailable/);
await assert.rejects(()=>listBackupSchema(db({schema:[{...schemaRows[1],sql:null}]})),/Incomplete/);
await assert.rejects(()=>listBackupSchema(db({schema:[schemaRows[1],schemaRows[1]]})),/Incomplete/);
await assert.rejects(()=>exportD1TablePage(db({fail:true}),"synthetic_clients",0,2),/unavailable/);
await assert.rejects(()=>exportD1TablePage(db({columns:[{name:"unsafe;column"}]}),"synthetic_clients",0,2),/Unsafe database identifier/);
console.log("PASS: full declared table and schema inventory, paginated export, no silent omissions, unavailable/invalid results and missing primary key denied. No production D1 access.");
