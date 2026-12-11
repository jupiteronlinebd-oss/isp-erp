import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";

const source=readFileSync(new URL("../app/lib/storage-governance.server.ts",import.meta.url),"utf8");
const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
const api={};
new Function("exports",outputText)(api);

const binding=(size, sample)=>({prepare:sql=>({
  all:async()=>({success:true,meta:{size_after:size}}),
  first:async()=>{assert.match(sql,/storage_cloudflare_account_usage/);return {value:JSON.stringify(sample)};},
})});
assert.equal(await api.readD1BindingBytes(binding(448_999_999)),448_999_999);
assert.equal(await api.canWriteD1Telemetry(binding(448_999_999)),true);
assert.equal(await api.canWriteD1Telemetry(binding(449_000_000)),false);
assert.equal(await api.canWriteD1Telemetry(binding(450_000_000)),false);
assert.equal(await api.canWriteD1Telemetry(binding(undefined),true),false);
assert.equal(await api.readAccountStorageUsage(binding(1,{observed_at:new Date(0).toISOString()})),null);
const fresh=await api.readAccountStorageUsage(binding(1,{
  observed_at:new Date().toISOString(),d1_daily_rows_read:0,r2_storage_bytes:123,r2_class_b_operations:-1,
}));
assert.equal(fresh.values.d1_daily_rows_read,0);
assert.equal(fresh.values.r2_storage_bytes,123);
assert.equal(fresh.values.r2_class_b_operations,null);
console.log("PASS D1 measured telemetry guard and D1/R2 account sample validation");
