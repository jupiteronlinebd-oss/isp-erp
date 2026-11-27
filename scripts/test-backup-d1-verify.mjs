import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source = readFileSync(new URL("../workers/lib/backup-d1-verify.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { verifyIsolatedD1Restore } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
function mockDb({ rows = 3, integrity = "ok", quickRows = [{quick_check: integrity}], foreignKeys = [] } = {}) {
  return { prepare(sql) {
    return {
      async first() {
        if (sql.startsWith("SELECT COUNT")) return { count: rows };
        throw new Error("Unexpected query");
      },
      async all() {
        if (sql === "PRAGMA quick_check") return { results: quickRows };
        if (sql === "PRAGMA foreign_key_check") return { results: foreignKeys };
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
