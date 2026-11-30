// Synthetic, local-only contract regression for the actual payment approvals action.
const assert=require('node:assert/strict'),fs=require('node:fs');
const ts=require('typescript');
const source=ts.transpileModule(fs.readFileSync('app/routes/api.payment-approvals.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const {DatabaseSync}=require('node:sqlite');
const code=`
const exports={};
const require=id=>id.includes('auth.server')?{
 getStaffSession:async(env,r)=>r.headers.has('role')?{role:r.headers.get('role'),staffId:42}:null,
 hasPermission:(s,p)=>s.role!=='viewer',isSameOrigin:r=>r.headers.get('origin')==='https://erp.test'
}:id.includes('daily-collection-permissions.server')?{
 canDeleteCollection:s=>['admin','super_admin'].includes(s.role),
 canReverseCollection:s=>['admin','super_admin'].includes(s.role),
 isGlobalCollectionAdmin:s=>['admin','super_admin'].includes(s.role),
 isScopedCollectionAdmin:()=>false
}:{getPaymentSettlementScope:async(db,id)=>({allowed:id!==999})};
${source}
export default{fetch(request,env){return exports.action({context:{cloudflare:{env}},request})}}
`;
(async()=>{
const sqlite=new DatabaseSync(':memory:');
function statement(sql,args=[]){
 const q=sqlite.prepare(sql);
 return {bind:(...xs)=>statement(sql,xs),first:async()=>q.get(...args),all:async()=>({results:q.all(...args)}),run:async()=>({meta:q.run(...args)})};
}
const d={prepare:statement,async batch(stmts){
 sqlite.exec('BEGIN');
 try {const results=[];for(const s of stmts)results.push(await s.run());sqlite.exec('COMMIT');return results;}
 catch(e){sqlite.exec('ROLLBACK');throw e;}
}};
const vm=require('node:vm');
const runAction=vm.runInNewContext(code.replace(/export default\{fetch[\s\S]*$/,'exports.action'),{Response,Request,URL,console});
const run=sql=>d.prepare(sql).run();
await run('CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,entry_by INTEGER,payment_status TEXT,approved_by INTEGER,approved_at TEXT)');
await run('CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id,action,module,entity_type,entity_id,after_json)');
await run('CREATE TABLE finance_ledger_entries(reference_type,reference_id TEXT)');
await run("INSERT INTO payments VALUES(1,10,31,'pending',NULL,NULL),(2,10,31,'completed',55,'2026-11-26'),(3,10,31,'rejected',55,'2026-11-26'),(4,10,NULL,'pending',NULL,NULL),(5,999,31,'pending',NULL,NULL),(6,10,31,'pending',NULL,NULL),(7,10,31,'pending',NULL,NULL)");
await run("INSERT INTO finance_ledger_entries VALUES('payment','7')");
async function req(ids,options={}){return runAction({context:{cloudflare:{env:{DB:d}}},request:new Request('https://erp.test/api/payments/approvals',{method:'POST',headers:{role:options.role??'admin',origin:options.origin??'https://erp.test','content-type':'application/json'},body:JSON.stringify({decision:'delete',payment_ids:ids,reason:options.reason??'Duplicate entry',confirmed:options.confirmed??true})})});}
for(const [ids,o,status] of [[[1],{role:'staff'},403],[[1],{origin:'https://outside.test'},403],[[1],{confirmed:false},400],[[1],{reason:' '},400],[[1,1],{},400],[[1,2],{},409],[[3],{},409],[[4],{},409],[[1,5],{},403],[[7],{},409]]){
 const r=await req(ids,o);assert.equal(r.status,status,await r.text());
}
assert.equal((await d.prepare('SELECT count(*) n FROM erp_audit_logs').first()).n,0);
await run("CREATE TRIGGER audit_fail BEFORE INSERT ON erp_audit_logs WHEN NEW.entity_id='6' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
let r=await req([1,6]);assert.equal(r.status,500,await r.text());
assert.equal((await d.prepare('SELECT count(*) n FROM erp_audit_logs').first()).n,0);
assert.equal((await d.prepare('SELECT payment_status FROM payments WHERE id=1').first()).payment_status,'pending');
await run('DROP TRIGGER audit_fail');
r=await req([1,6]);assert.equal(r.status,200,await r.text());
assert.deepEqual((await d.prepare("SELECT p.id,p.payment_status FROM payments p WHERE (lower(p.payment_status)<>'rejected' OR NOT EXISTS(SELECT 1 FROM erp_audit_logs a WHERE a.entity_type='payment' AND a.entity_id=CAST(p.id AS TEXT) AND a.module='payments' AND a.action='payment.deleted')) ORDER BY p.id").all()).results.map(x=>x.id),[2,3,4,5,7]);
assert.deepEqual((await d.prepare("SELECT entity_id,action,json_extract(after_json,'$.reason') AS reason FROM erp_audit_logs ORDER BY entity_id").all()).results.map(row=>({...row})),[{entity_id:'1',action:'payment.deleted',reason:'Duplicate entry'},{entity_id:'6',action:'payment.deleted',reason:'Duplicate entry'}]);
assert.equal((await d.prepare('SELECT count(*) n FROM finance_ledger_entries').first()).n,1);
assert.equal((await req([1])).status,409);
await run("INSERT INTO payments VALUES(8,10,31,'pending',NULL,NULL)");
const concurrently=[await req([8]),await req([8])];
assert.deepEqual(concurrently.map(r=>r.status).sort(),[200,409]);
assert.equal((await d.prepare("SELECT count(*) n FROM erp_audit_logs WHERE entity_id='8'").first()).n,1);
console.log('PASS actual approval API: role, CSRF, confirmation, scope, no approved/ledger/gateway deletion, exact all-or-nothing batch, rollback, audit, race, and no finance mutation');
// Existing batch Approve/Reject preserve the optional/mandatory notes in the audit record.
sqlite.exec(`
 ALTER TABLE payments ADD COLUMN invoice_id INTEGER;
 ALTER TABLE payments ADD COLUMN received_by INTEGER;
 ALTER TABLE payments ADD COLUMN amount REAL;
 ALTER TABLE payments ADD COLUMN advance_amount REAL;
 ALTER TABLE payments ADD COLUMN discount_amount REAL;
 ALTER TABLE payments ADD COLUMN payment_method TEXT;
 ALTER TABLE finance_ledger_entries ADD COLUMN entry_type TEXT;
 ALTER TABLE finance_ledger_entries ADD COLUMN account_id INTEGER;
 ALTER TABLE finance_ledger_entries ADD COLUMN direction TEXT;
 ALTER TABLE finance_ledger_entries ADD COLUMN amount REAL;
 ALTER TABLE finance_ledger_entries ADD COLUMN currency TEXT;
 ALTER TABLE finance_ledger_entries ADD COLUMN description TEXT;
 ALTER TABLE finance_ledger_entries ADD COLUMN created_by INTEGER;
 CREATE TABLE finance_accounts(id INTEGER PRIMARY KEY,account_name TEXT,status TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,status TEXT,amount REAL,paid_date TEXT);
 INSERT INTO finance_accounts VALUES(1,'cash','active');
 INSERT INTO invoices VALUES(11,'unpaid',100,NULL),(12,'unpaid',100,NULL),(13,'unpaid',100,NULL),(15,'unpaid',100,NULL);
 INSERT INTO payments(id,customer_id,entry_by,payment_status,invoice_id,received_by,amount,advance_amount,discount_amount,payment_method)
 VALUES(11,10,42,'pending',11,42,100,0,0,'cash'),(12,10,31,'pending',12,31,100,0,0,'cash'),(13,10,31,'pending',13,31,100,0,0,'cash'),(14,999,42,'pending',13,42,100,0,0,'cash'),(15,10,42,'pending',15,42,100,0,0,'cash');
`);
sqlite.exec(`CREATE TRIGGER trg_payment_no_self_approval
 BEFORE UPDATE OF payment_status,approved_by ON payments
 WHEN NEW.payment_status IN ('completed','rejected') AND NEW.approved_by IS NOT NULL AND NEW.approved_by=NEW.received_by
 BEGIN SELECT RAISE(ABORT,'Payment receiver cannot approve or reject their own payment'); END;`);
sqlite.exec(fs.readFileSync('migrations/2026-11-27_daily_collection_self_approval.sql','utf8'));
async function decide(id,decision,reason,role="admin"){
 return runAction({context:{cloudflare:{env:{DB:d}}},request:new Request('https://erp.test/api/payments/approvals',{
  method:'POST',headers:{role,origin:'https://erp.test','content-type':'application/json'},
  body:JSON.stringify({payment_ids:[id],decision,reason})})});
}
assert.equal((await decide(13,'reject','   ')).status,400);
assert.equal((await decide(11,'approve',undefined,'viewer')).status,403);
assert.equal((await decide(14,'approve',undefined,'staff')).status,403);
assert.equal((await decide(15,'reject','Own entry')).status,403);
assert.equal((await decide(11,'approve',' Receipt verified ')).status,200);
assert.equal((await decide(15,'approve',undefined,'staff')).status,200);
assert.equal((await d.prepare("SELECT json_extract(after_json,'$.self_approved') AS own FROM erp_audit_logs WHERE entity_id='11'").first()).own,1);
assert.equal((await decide(12,'approve')).status,200);
assert.equal((await decide(13,'reject',' Wrong receipt ')).status,200);
for(const [id,expected] of [[11,'Receipt verified'],[12,null],[13,'Wrong receipt']]){
 const row=await d.prepare("SELECT json_extract(after_json,'$.reason') reason FROM erp_audit_logs WHERE entity_id=?").bind(String(id)).first();
 assert.equal(row?.reason,expected);
}
assert.deepEqual((await d.prepare("SELECT status FROM invoices ORDER BY id").all()).results.map(x=>x.status),['paid','paid','unpaid','paid']);
console.log('PASS batch decision contract: approval accepts empty note, records provided reason, rejects blank rejection and preserves reason without settling.');

// Exercise the actual collection edit callback with synthetic responses only.
{
 const collection=fs.readFileSync('app/routes/daily-collection.tsx','utf8');
 const start=collection.indexOf(' const updatePayment=async');
 const end=collection.indexOf('   const appliedStaffFilters=',start);
 assert.ok(start>=0&&end>start,'Collection update callback extraction');
 assert.match(collection,/const \[bulkNotice,setBulkNotice\]=useState\("")/);
 const updateSource=collection.slice(start,end);
 const {stripTypeScriptTypes}=require('node:module');
 const uncertain='Update could not be confirmed. Refresh the collection list before retrying.';
 const cases=[
  [true,{success:true,message:'Saved'},'Saved',1],
  [true,{success:true},'Update complete',1],
  [false,{success:false,error:'Denied'},'Denied',0],
  [true,{success:false,message:'Rejected'},'Rejected',0],
  [false,{success:true,message:'Saved'},uncertain,0],
  [true,{success:'true'},uncertain,0],
  [true,null,uncertain,0],
  [true,[],uncertain,0],
  [true,'bad-json',uncertain,0],
  [true,'network-failure',uncertain,0],
  [true,{success:false,error:{bad:1}},'Update failed',0]
 ];
 for(const [ok,body,expected,refresh] of cases){
  const notices=[];let calls=0,revalidations=0;
  const update=vm.runInNewContext(stripTypeScriptTypes(updateSource,{mode:'strip'})+'\nupdatePayment',{
   fetch:async(url,init)=>{calls++;assert.equal(url,'/api/payments');assert.equal(init.method,'POST');assert.equal(init.credentials,'same-origin');assert.deepEqual(JSON.parse(init.body),{intent:'update',payment_id:7,notes:'fixture'});if(body==='network-failure')throw new Error('network');return {ok,json:async()=>{if(body==='bad-json')throw new SyntaxError('bad');return body}};},
   setBulkNotice:v=>notices.push(v),t:v=>v,revalidator:{revalidate:()=>revalidations++}
  });
  await update(7,{notes:'fixture'});assert.equal(calls,1);assert.equal(notices[0],'');assert.equal(notices.at(-1),expected);assert.equal(revalidations,refresh);
 }
 console.log('PASS collection update UI outcomes (11 cases); no automatic retry or false success');
}
sqlite.close();})().catch(e=>{console.error(e);process.exitCode=1});
