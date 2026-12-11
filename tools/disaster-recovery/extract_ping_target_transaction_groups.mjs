#!/usr/bin/env node
// Review input only. Reuse the actual isolated target fixture and handler;
// persist SQL and binding arity, never values, credentials or application rows.
// Default checks existing captures. --write refreshes only these review files.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {resolve,dirname} from "node:path";
import {pathToFileURL} from "node:url";
import ts from "typescript";

const groupsFile="tools/disaster-recovery/ping_target_transaction_groups.json";
const receiptFile="tools/disaster-recovery/ping_target_transaction_groups_source_receipt.json";
const fixtureFile="scripts/test-packet-loss-custom-targets.mjs";
const extractorFile="tools/disaster-recovery/extract_ping_target_transaction_groups.mjs";
const args=process.argv.slice(2);
assert.ok(args.length===0||(args.length===1&&args[0]==="--write"),"Use no arguments to check, or --write to regenerate review captures");
globalThis.fetch=()=>{throw Error("Review capture cannot use the network");};
const hash=value=>createHash("sha256").update(value).digest("hex");
const document=value=>JSON.stringify(value,null,2)+"\n";

const full=readFileSync(fixtureFile,"utf8");
const marker='for(const role of ["manager","staff","reseller"])';
const end=full.indexOf(marker);
assert.ok(end>0&&full.indexOf(marker,end+marker.length)===-1,"Actual fixture setup boundary must be unique");
const fixtureSource=full.slice(0,end).replaceAll("import.meta.url",JSON.stringify(pathToFileURL(resolve(fixtureFile)).href))+
 "\nexport {fixture,invoke,actor};\n";
const code=ts.transpileModule(fixtureSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
const loaded={};
Function("exports","require","__filename","__dirname",code)(loaded,createRequire(resolve(fixtureFile)),resolve(fixtureFile),dirname(resolve(fixtureFile)));
const metadata=Symbol("SQL shape only"),groups=[];
for(const method of ["PATCH","POST"]){
 const f=loaded.fixture(),batches=[];
 try{
  const prepare=f.DB.prepare.bind(f.DB),batch=f.DB.batch.bind(f.DB);
  f.DB.prepare=sql=>{
   assert.equal(typeof sql,"string");
   function wrap(statement,bind_count){return {
    [metadata]:{sql,bind_count},
    bind:(...values)=>wrap(statement.bind(...values),values.length),
    first:(...values)=>statement.first(...values),all:(...values)=>statement.all(...values),execute:()=>statement.execute(),
   };}
   return wrap(prepare(sql),0);
  };
  f.DB.batch=async statements=>{
   batches.push(statements.map(statement=>{assert.ok(statement[metadata]);return statement[metadata];}));
   return batch(statements);
  };
  const body={id:1,name:"Review capture",address:method==="POST"?"capture.example.invalid":"example.com"};
  const response=await loaded.invoke(f,method,body,loaded.actor("admin",["*"]));
  assert.equal(response.status,method==="POST"?201:200,"Actual synthetic target write must succeed");
  assert.equal(batches.length,1);assert.equal(batches[0].length,3);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS count FROM erp_audit_logs").get().count,1);
  const target=(await response.json()).target;assert.equal(target.configuration_acknowledged,false);
  groups.push({name:"ping_target."+method.toLowerCase()+".atomic",statements:batches[0]});
 }finally{f.close();}
}
const dependencies=["workers/app.ts",fixtureFile,"app/lib/auth.server.ts","app/lib/network-ping-target-address.ts",
 "app/lib/oracle-history.server.ts","app/lib/collector-policy.server.ts","workers/lib/packet-loss-history.ts",
 "app/routes/network.packet-loss.tsx","migrations/0062_packet_loss_sites.sql","migrations/0012_rbac_payment_approvals.sql",extractorFile];
const receipt={format:"jupiter-ping-target-transaction-capture-v1",status:"review-only-synthetic-fixture-capture",
 production_ready:false,relocation_authorized:false,provider_writes:false,source_application_rows_loaded:0,
 source_application_dml_executed:false,synthetic_fixture_mutations_executed:true,
 groups:groups.length,statement_instances:groups.reduce((count,group)=>count+group.statements.length,0),
 distinct_sql_texts:new Set(groups.flatMap(group=>group.statements.map(statement=>statement.sql))).size,
 input_file:groupsFile,input_sha256:hash(document(groups)),
 source_sha256:Object.fromEntries(dependencies.map(file=>[file,hash(readFileSync(file))])),
 fixture_boundary:{file:fixtureFile,before_unique_marker:marker},
 capture:"Actual isolated target fixture invokes the current Worker POST/PATCH handler; ordered D1 batch SQL and binding counts are captured. Bound values and fixture rows are omitted.",
 scope:"Two three-statement target mutation/audit/receipt batches only. Authentication, duplicate preflights, source-watermark reads and post-write presentation reads are outside these batches. No whole-handler transaction, live authorization or physical database relocation is qualified.",
 reproduction:["node "+extractorFile,"node "+extractorFile+" --write"]};
for(const [file,value] of [[groupsFile,groups],[receiptFile,receipt]]){
 const text=document(value);
 if(args.length)writeFileSync(file,text);else assert.equal(readFileSync(file,"utf8"),text,"Review capture/source pin changed; inspect actual source before regenerating "+file);
}
console.log("PASS actual target fixture capture: two ordered batches, six statement instances, no bound values or provider calls; "+(args.length?"review files written":"committed capture and source hashes match"));
