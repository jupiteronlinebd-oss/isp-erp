#!/usr/bin/env node
// Local review input only. Reuse the existing isolated application fixtures;
// capture SQL and bind counts, never values, credentials or production rows.
// Default checks committed input. --write updates review artifacts only.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {resolve,dirname} from "node:path";
import {pathToFileURL} from "node:url";
import ts from "typescript";

const target="tools/disaster-recovery/payment_settlement_transaction_groups.json";
const receiptTarget="tools/disaster-recovery/payment_transaction_groups_source_receipt.json";
const args=process.argv.slice(2);
assert.ok(args.length===0||(args.length===1&&args[0]==="--write"),"Use no arguments to check, or --write to regenerate local review inputs");
globalThis.fetch=()=>{throw new Error("Review extraction cannot use the network");};

function fixtureModule(file,marker,exports){
  const full=readFileSync(file,"utf8"),end=full.indexOf(marker);
  assert.ok(end>0&&full.indexOf(marker,end+marker.length)===-1,"Fixture boundary must be unique: "+file);
  // The existing ESM fixture locates its repository via import.meta.url.
  // Resolve only that module-location expression for this in-memory loader.
  const source=full.slice(0,end).replace(/^#![^\n]*\n/,"")
    .replaceAll("import.meta.url",JSON.stringify(pathToFileURL(resolve(file)).href))+"\nexport {"+exports.join(",")+"};\n";
  const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
  const result={};
  Function("exports","require","__filename","__dirname",code)(result,createRequire(resolve(file)),resolve(file),dirname(resolve(file)));
  return result;
}
const canonical=fixtureModule("scripts/test-payment-partial-accounting.mjs","const findings=[];",["fixture","engine"]);
const routes=fixtureModule("scripts/test-payment-approval-accounting.mjs","let cases=0;",["fixture"]);
const paybill=fixtureModule("scripts/test-paybill-payment-accounting.mjs","const originalFetch = globalThis.fetch;",["fixture"]);
const actor={staffId:2,role:"admin",name:"Review fixture",email:"review@example.invalid",permissions:["billing.collect"]};
const groups=[],variants=[],schemaPreparations=[],schemaPresenceReads=new Map();
const metadata=Symbol("captured local SQL");

function capture(f){
  const db=f.env.DB,prepare=db.prepare.bind(db),batch=db.batch.bind(db);
  const batches=[],reads=new Map(),writes=new Map(),ddl=new Map();let inBatch=false;
  db.prepare=sql=>{
    assert.equal(typeof sql,"string");
    function wrap(statement,bind_count){
      assert.ok(Buffer.byteLength(sql)<=100_000&&bind_count<=100,"D1 statement bounds");
      const shape={sql,bind_count};
      const record=method=>{
        if(inBatch)return;
        if(method!=="run"&&(/^PRAGMA table_info\((invoices|payments)\)$/.test(sql)||sql==="SELECT 1 FROM sqlite_master WHERE type='view' AND name='wallet_client_service_limits'"))schemaPresenceReads.set(JSON.stringify(shape),shape);
        else if(method!=="run"&&/^\s*(SELECT|WITH)\b/i.test(sql))reads.set(JSON.stringify(shape),shape);
        else if(/^\s*(ALTER|CREATE|DROP)\b/i.test(sql))ddl.set(JSON.stringify(shape),shape);
        else if(method==="run"&&/^\s*(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql))writes.set(JSON.stringify(shape),shape);
      };
      return {
        [metadata]:shape,
        bind:(...values)=>wrap(statement.bind(...values),values.length),
        first:(...values)=>{record("first");return statement.first(...values);},
        all:(...values)=>{record("all");return statement.all(...values);},
        run:(...values)=>{record("run");return statement.run(...values);},
      };
    }
    return wrap(prepare(sql),0);
  };
  db.batch=async statements=>{
    const shapes=statements.map(statement=>{assert.ok(statement[metadata],"All application batch SQL must be captured");return statement[metadata];});
    batches.push(shapes);inBatch=true;
    try{return await batch(statements);}finally{inBatch=false;}
  };
  return {batches,reads,writes,ddl};
}
function add(name,captured,description){
  assert.equal(captured.batches.length,1,"Exactly one financial batch expected: "+name);
  groups.push({name,statements:captured.batches[0]});
  const reads=[...captured.reads.values()];
  if(reads.length)groups.push({name:name+".independent_reads",statements:reads});
  const writes=[...captured.writes.values()];
  // These statements are NOT atomic with the captured batch, or each other.
  // Keep one group per standalone write so the placement tool cannot imply it.
  writes.forEach((statement,index)=>groups.push({name:name+".standalone_write"+index,statements:[statement]}));
  variants.push({name,kind:"ordered_application_batch",statements:captured.batches[0].length,independent_reads:reads.length,standalone_writes:writes.length,description});
  for(const statement of captured.ddl.values())schemaPreparations.push(statement);
}

for(const applied of [false,true])for(const advance of [false,true])for(const sender of [false,true])for(const entered of [false,true]){
  const f=canonical.fixture(0,{applied});
  if(!advance)f.sql.exec("ALTER TABLE payments DROP COLUMN advance_amount");
  const c=capture(f),name=`settlement.provider.applied${+applied}.advance${+advance}.sender${+sender}.code${+entered}`;
  const result=await f.pay(120,{...(sender?{senderNumber:"01700000001"}:{}),...(entered?{enteredCustomerCode:"REVIEW-001"}:{})});
  assert.equal(result.result.status,"auto_settled");
  add(name,c,"Verified provider settlement; optional invoice-cash mirror, advance capability, payer/sender and entered-code columns vary independently. Provider values remain bound, not persisted in this input.");
  f.sql.close();
}
for(const applied of [false,true])for(const receipt of [false,true])for(const wallet of receipt?[false,true]:[false]){
  const f=canonical.fixture(0,{applied});
  if(wallet)f.sql.exec("CREATE VIEW wallet_client_service_limits AS SELECT id,0 AS balance_minor,0 AS minus_renew,0 AS limit_minor FROM customers");
  const id=f.pending(120,{receipt}),c=capture(f);
  assert.equal((await canonical.engine.executeFinalSettlement(f.env.DB,id,actor)).status,"manual_settled");
  add(`settlement.approve.applied${+applied}.receipt${+receipt}.wallet${+wallet}`,c,
    "Manual approval using the canonical maker/checker and accounting guards. Assigned receipt adds expiry before invoice projection and resolves the unmatched receipt. Wallet-present SQL is qualified against the original actual view, not this synthetic fixture view.");
  f.sql.close();
}
{
  const f=canonical.fixture(),id=f.pending(120),c=capture(f);
  assert.equal((await canonical.engine.rejectManualSettlement(f.env.DB,id,actor,"Synthetic review")).status,"rejected");
  add("settlement.reject",c,"Canonical rejection; no cash ledger or invoice projection.");f.sql.close();
}
{
  const f=canonical.fixture(),id=f.pending(120);
  f.sql.exec("CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER); INSERT INTO staff_branch_scopes VALUES(2,1,NULL)");
  const c=capture(f);
  assert.equal((await canonical.engine.executeFinalSettlement(f.env.DB,id,{...actor,role:"staff"})).status,"manual_settled");
  add("settlement.approve.scoped_actor",c,"Actual canonical non-admin branch/POP preflight; same guarded financial SQL as the admin path.");f.sql.close();
}

// The existing fixture does not build a Router Agent installation. Extract the
// private renewal batch's three literal SQL nodes directly; do not simulate an
// authenticated ACK or execute the frozen network workflow to obtain SQL.
{
  const file="app/lib/payment-settlement.server.ts",source=ts.createSourceFile(file,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true);
  const fn=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==="queueVerifiedPaymentRenewal");
  assert.ok(fn,"Private canonical renewal function is required");
  const batches=[];
  function visit(node){
    if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.expression.getText(source)==="db"&&node.expression.name.text==="batch")batches.push(node);
    ts.forEachChild(node,visit);
  }
  visit(fn);assert.equal(batches.length,1);const array=batches[0].arguments[0];assert.ok(ts.isArrayLiteralExpression(array));
  const statements=array.elements.map(node=>{
    assert.ok(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==="bind");
    const prepare=node.expression.expression;
    assert.ok(ts.isCallExpression(prepare)&&prepare.expression.getText(source)==="db.prepare"&&prepare.arguments.length===1);
    const text=prepare.arguments[0];assert.ok(ts.isStringLiteral(text)||ts.isNoSubstitutionTemplateLiteral(text),"Renewal SQL gained a dynamic expression; review extraction explicitly");
    assert.ok(node.arguments.every(arg=>!ts.isSpreadElement(arg)),"Renewal bindings gained a spread; review extraction explicitly");
    return {sql:text.text,bind_count:node.arguments.length};
  });
  assert.equal(statements.length,3);groups.push({name:"settlement.verified_renewal",statements});
  variants.push({name:"settlement.verified_renewal",kind:"literal_ast_batch",statements:3,description:"Private canonical renewal batch; exact literal SQL and binding arity only, no Router Agent execution or live renewal claim."});
}

for(const applied of [false,true])for(const advance of [false,true]){
  for(const selection of ["single","bulk1","bulk100"])for(const decision of ["approve","reject"]){
    const f=routes.fixture({applied,advance}),count=selection==="bulk100"?100:1;
    const ids=Array.from({length:count},()=>f.payment(1)),c=capture(f);
    const result=selection==="single"?await f.approve(ids[0],{decision}):await f.bulk(ids,{decision});
    assert.equal(result.status,200,result.error);
    add(`approval.${decision}.${selection}.applied${+applied}.advance${+advance}`,c,
      "Actual approval route with synthetic authenticated staff and canonical financial SQL; one invoice, exact row count, optional capabilities. Permission and scope seams are the existing fixture stubs, not proof of live RBAC.");
    f.sql.close();
  }
  for(const decision of ["approve","reject"]){
    const f=routes.fixture({applied,advance}),id=f.payment(500,{discount:25,advance:advance?100:0,status:"completed"});
    f.ledger(id,advance?600:500);f.sql.exec("UPDATE invoices SET paid_amount=500,due_amount=0,status='paid',paid_date='2026-01-01' WHERE id=1");
    if(applied)f.sql.prepare("UPDATE payments SET applied_amount=500 WHERE id=?").run(id);
    const request=f.request(id,500),c=capture(f),result=await f.move(request,{decision});
    assert.equal(result.status,200,result.error);
    add(`reassignment.${decision}.applied${+applied}.advance${+advance}`,c,
      "Actual reassignment route; source and target authorization seams, snapshot CAS, reversal/replacement, audit assertion, cash ledger and both invoice projections remain in observed order.");
    f.sql.close();
  }
}
{
  const f=routes.fixture(),ids=[];
  for(let i=1;i<=100;i++){
    const invoice=i+2;f.sql.prepare("INSERT INTO invoices(id,customer_id,amount,status,paid_amount,due_amount) VALUES(?,1,525,'unpaid',0,525)").run(invoice);
    ids.push(f.payment(1,{invoice,customer:1}));
  }
  const c=capture(f);assert.equal((await f.bulk(ids)).status,200);
  add("approval.approve.bulk100.distinct_invoices",c,"Maximum existing selection: 100 payments and 100 invoice projections, with both optional columns present. Intermediate cardinalities repeat these exact SQL templates.");f.sql.close();
}
{
  const f=routes.fixture({caches:false}),id=f.payment(1),c=capture(f);f.deniedCustomers.add(1);
  assert.equal((await f.approve(id)).status,403);assert.equal(c.batches.length,0);assert.equal(c.ddl.size,0);f.sql.close();
  const missing=canonical.fixture(0,{cache:false}),observed=capture(missing);
  assert.equal((await missing.pay(120)).result.status,"auto_settled");
  const ddl=[...observed.ddl.values()];assert.equal(ddl.length,2);
  assert.ok(ddl.every(s=>/^ALTER TABLE invoices ADD COLUMN (paid_amount|due_amount) REAL NOT NULL DEFAULT 0$/.test(s.sql)&&s.bind_count===0));
  schemaPreparations.push(...ddl);missing.sql.close();
}

for(const gateway of ["bkash","nagad"])for(const kind of ["direct_payment","accounting_review","unmatched_receipt"]){
  const f=await paybill.fixture(gateway);
  if(kind==="accounting_review")f.sql.exec("UPDATE invoices SET paid_amount=120,due_amount=405,status='partial'");
  const c=capture(f),result=await f.callback("400.00","REVIEW-"+gateway+"-"+kind,
    kind==="unmatched_receipt"?{body:{client_code:"UNMIGRATED-REVIEW"}}:{});
  assert.equal(result.status,200,result.body.Status_Msg);
  const records=f.records();
  if(kind==="direct_payment"){
    assert.equal(records.payments.length,1);assert.equal(records.invoices[0].paid_amount,400);assert.equal(records.invoices[0].due_amount,125);
    assert.equal(c.batches[0].length,8);
  }else{
    assert.equal(records.payments.length,0);assert.equal(records.finance_ledger_entries.length,0);assert.equal(records.unmatched_payments.length,1);
    assert.equal(c.batches[0].length,kind==="accounting_review"?4:3);
    if(kind==="accounting_review")assert.equal(records.payment_checkout_attempts[0].status,"review");
  }
  add(`paybill.${gateway}.${kind}`,c,
    "Actual authenticated Mode A callback route with the existing synthetic merchant vault, exact Authorization/API key/shortcode contract and provider verifier. Financial/review batches and standalone internal-order preparation are separate. No provider networking or live activation is exercised.");
  f.sql.close();
}

const pins={};
for(const file of ["app/lib/payment-settlement.server.ts","app/lib/payment-invoice-accounting.server.ts","app/lib/payment-tenant-policy.server.ts","app/lib/customer-connection.server.ts","app/lib/auth.server.ts","app/routes/api.payment-approvals.tsx","app/routes/api.payment-reassignment-approvals.tsx","app/routes/api.paybill-payment.ts","app/lib/payment-provider-verification.server.ts","app/lib/payment-merchant-vault.server.ts","app/lib/payment-unmatched-provider.server.ts","app/lib/saas-paybill.server.ts","scripts/test-payment-partial-accounting.mjs","scripts/test-payment-approval-accounting.mjs","scripts/test-paybill-payment-accounting.mjs","migrations/0012_rbac_payment_approvals.sql","migrations/0029_customer_payment_matching.sql","migrations/0140_payment_checkout_attempts.sql","tools/disaster-recovery/extract_payment_transaction_groups.mjs"]){
  const bytes=readFileSync(file);pins[file]=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
}
assert.equal(pins["app/lib/payment-settlement.server.ts"],"e5ac5053516a032d89bc07ef4f500e036eaf7787","Review only the owner-approved accounting and renewal-result core; changed protected source requires new scoped review");
assert.equal(pins["app/lib/payment-tenant-policy.server.ts"],"c1bacd3f5acd8508dde9eb6b557398c17a1e93a1","The protected tenant policy remains unchanged");
assert.equal(new Set(groups.map(g=>g.name)).size,groups.length);
assert.ok(groups.every(g=>g.name.length<=100&&/^[A-Za-z0-9._-]+$/.test(g.name)));
const output=JSON.stringify(groups,null,2)+"\n";
const receipt={format:"jupiter-payment-source-review-v1",production_ready:false,relocation_authorized:false,
  approved_payment_commit:"9a71756eb0dd366c727ab3a929445ca6c18fa59c",migration_base_commit:"e16c6d3ea73c8f591bb4450bbe2b910e317a91dd",
  source_pins:pins,input_file:target,input_sha256:createHash("sha256").update(output).digest("hex"),
  groups:groups.length,ordered_application_batches:variants.filter(v=>v.kind==="ordered_application_batch").length,
  literal_ast_batches:variants.filter(v=>v.kind==="literal_ast_batch").length,
  statement_instances:groups.reduce((n,g)=>n+g.statements.length,0),distinct_sql_texts:new Set(groups.flatMap(g=>g.statements.map(s=>s.sql))).size,
  maximum_statement_bytes:Math.max(...groups.flatMap(g=>g.statements.map(s=>Buffer.byteLength(s.sql)))),
  maximum_bindings:Math.max(...groups.flatMap(g=>g.statements.map(s=>s.bind_count))),
  fixture_application_dml_executed:true,source_application_rows_loaded:false,external_calls:0,
  schema_preparation_observed_only:[...new Map(schemaPreparations.map(s=>[JSON.stringify(s),s])).values()],
  schema_presence_reads_observed_only:[...schemaPresenceReads.values()],
  denied_scope_fixture:{financial_batches:0,schema_writes:0},
  variants,
  limitations:["This source extraction uses synthetic in-memory application DML; original-schema qualification is a separate EXPLAIN-only step.","Independent reads are explicitly separate groups, not represented as atomic with later writes. Every standalone write is its own group; internal-order preparation is not atomic with the subsequent payment/review batch.","Exact schema-presence PRAGMA/sqlite_master probes are retained separately, not falsely assigned to an application-table role.","The installed wallet view and all original triggers/FKs must be expanded by module_plan.py against the verified source schema.","Optional schema branches are exercised on isolated fixture bindings. No production DDL, backfill, live provider verification, customer import or cutover is performed.","Canonical manual settlement still requires its existing advance_amount column; optional absence is qualified only for the provider and legacy approval/reassignment paths that actually support it.","The private renewal batch is AST-qualified only. Existing authenticated Router Agent ACK and live host acceptance remain independent gates.","Earlier auth/control review provenance and all cross-role FK/delete blockers remain; this input does not qualify every application writer or dynamic variant."]};
const receiptOutput=JSON.stringify(receipt,null,2)+"\n";
if(args[0]==="--write"){
  writeFileSync(target,output);writeFileSync(receiptTarget,receiptOutput);
  console.log("WROTE local review input and source receipt; production_ready=false");
}else{
  assert.equal(readFileSync(target,"utf8"),output,"Payment review SQL is stale; inspect source changes before authorized --write");
  assert.equal(readFileSync(receiptTarget,"utf8"),receiptOutput,"Payment review provenance is stale");
  console.log("PASS current payment review SQL, exact source pins and fixture extraction");
}
console.log(JSON.stringify({groups:receipt.groups,statement_instances:receipt.statement_instances,distinct_sql_texts:receipt.distinct_sql_texts,maximum_statement_bytes:receipt.maximum_statement_bytes,maximum_bindings:receipt.maximum_bindings,production_ready:false}));
