import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
const source = readFileSync(new URL("../workers/lib/backup-d1-verify.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { verifyIsolatedD1Restore } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
function mockDb({ rows = 3, integrity = "ok", quickRows = [{quick_check: integrity}], foreignKeys = [], tableType = "table", missingTable = false, quickSuccess = true, fkSuccess = true } = {}) {
  return { prepare(sql) {
    let tableName;
    return {
      bind(name) { tableName=name; return this; },
      async first() {
        if (sql.startsWith("SELECT name,type")) return missingTable ? null : {name:tableName,type:tableType};
        if (sql.startsWith("SELECT COUNT")) return { count: rows };
        throw new Error("Unexpected query");
      },
      async all() {
        if (sql === "PRAGMA quick_check") return { success:quickSuccess,results: quickRows };
        if (sql === "PRAGMA foreign_key_check") return { success:fkSuccess,results: foreignKeys };
        throw new Error("Unexpected query");
      }
    };
  }};
}
const expected = [{ table: "synthetic_customers", expectedRows: 3 }];
assert.deepEqual(await verifyIsolatedD1Restore(mockDb(), expected), {
  verifiedTables: 1, verifiedRows: 3, foreignKeyViolations: 0, integrity: "ok", integrityMethod: "quick_check"
});
await assert.rejects(() => verifyIsolatedD1Restore(mockDb({rows: 2}), expected), /count mismatch/);
await assert.rejects(() => verifyIsolatedD1Restore(mockDb({integrity: "corrupt"}), expected), /integrity/);
await assert.rejects(() => verifyIsolatedD1Restore(mockDb({foreignKeys: [{}]}), expected), /foreign-key/);
await assert.rejects(() => verifyIsolatedD1Restore(mockDb(), [{table: "bad;DROP TABLE x",expectedRows: 3}]), /Invalid table/);
for (const quickRows of [null, [], [{quick_check:"ok"},{quick_check:"corrupt"}], [{other:"ok"}]]) {
  await assert.rejects(() => verifyIsolatedD1Restore(mockDb({quickRows}), expected), /integrity/);
}
await assert.rejects(() => verifyIsolatedD1Restore(mockDb({foreignKeys:null}), expected), /foreign-key/);
await assert.rejects(() => verifyIsolatedD1Restore(mockDb(), [expected[0],expected[0]]), /Duplicate restore table/);
console.log("PASS: isolated D1 verification helper validates row counts, supported quick_check, foreign keys, malformed results and identifiers. Mock data only.");

for (const value of [null,"3",3.5,NaN,Infinity,-1]) {
  await assert.rejects(()=>verifyIsolatedD1Restore(mockDb({rows:value}),expected),/count mismatch/);
}
await assert.rejects(()=>verifyIsolatedD1Restore(mockDb({missingTable:true}),expected),/expected table missing/);
await assert.rejects(()=>verifyIsolatedD1Restore(mockDb({tableType:"view"}),expected),/expected table missing/);
await assert.rejects(()=>verifyIsolatedD1Restore(mockDb({quickSuccess:false}),expected),/integrity/);
await assert.rejects(()=>verifyIsolatedD1Restore(mockDb({fkSuccess:false}),expected),/foreign-key/);
const noAccess={prepare(){throw Error("database must not be touched")}};
for(const invalid of [[null],[{table:null,expectedRows:1}],[{table:"good",expectedRows:0},{table:"bad;DROP",expectedRows:0}],[{table:"a",expectedRows:Number.MAX_SAFE_INTEGER},{table:"b",expectedRows:1}]]){
 await assert.rejects(()=>verifyIsolatedD1Restore(noAccess,invalid),/Invalid/);
}
const isolated=new DatabaseSync(":memory:");
try {
 isolated.exec("CREATE TABLE synthetic_customers(id INTEGER PRIMARY KEY); INSERT INTO synthetic_customers VALUES(1),(2),(3);");
 const adapter={prepare(sql){const statement=isolated.prepare(sql);let params=[];return {bind(...values){params=values;return this},first:async()=>statement.get(...params),all:async()=>({success:true,results:statement.all(...params)})}}};
 assert.equal((await verifyIsolatedD1Restore(adapter,expected)).verifiedRows,3);
 isolated.exec("ALTER TABLE synthetic_customers RENAME TO source_fixture; CREATE VIEW synthetic_customers AS SELECT * FROM source_fixture;");
 await assert.rejects(()=>verifyIsolatedD1Restore(adapter,expected),/expected table missing/);
}finally{isolated.close()}
console.log("PASS: isolated SQLite schema-object and strict evidence checks; no production database accessed.");
