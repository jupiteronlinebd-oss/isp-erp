import assert from "node:assert/strict";
import {randomBytes,webcrypto,createHmac,createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
globalThis.crypto??=webcrypto;
const compile=(path)=>ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const backup=url(compile("../workers/lib/backup-crypto.ts")),vault=url(compile("../workers/lib/gateway-credential-vault.ts").replace('"./backup-crypto"',JSON.stringify(backup)));
const {sealGatewayCredentials}=await import(vault);
const {handleMfsSmsIngest,mfsEvidenceSigningBytes}=await import(url(compile("../workers/lib/mfs-sms-ingest.ts").replace('"./gateway-credential-vault"',JSON.stringify(vault))));
const db=new DatabaseSync(":memory:");db.exec("PRAGMA foreign_keys=ON; CREATE TABLE staff(id INTEGER PRIMARY KEY); CREATE TABLE branches(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO branches VALUES(1,'active'),(2,'active'); CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT); CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO nms_connection_tenant VALUES(1,'fixture-a'); CREATE TABLE payments(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO payments VALUES(1,'pending'); CREATE TABLE invoices(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO invoices VALUES(1,'unpaid');");
for(const name of ["0139_payment_merchant_accounts.sql","2026-11-28-payment-mfs-evidence.sql"]){const sql=readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8");db.exec(sql);db.exec(sql);}
const scopeMigration=readFileSync(new URL("../migrations/2026-11-28-payment-mfs-scope.sql",import.meta.url),"utf8");
// This additive ALTER migration is applied once by the migration ledger.
db.exec(scopeMigration);
const d1={prepare(sql){const bind=(args=[])=>({first:async()=>db.prepare(sql).get(...args)??null,run:async()=>({meta:db.prepare(sql).run(...args)})});return {...bind(),bind:(...args)=>bind(args)};}};
const secret=randomBytes(32).toString("hex"),ipnSecret=randomBytes(32).toString("hex"),tenantId="fixture-a",now=1795824000000;
const ref="vault:11111111-2222-4333-8444-555555555555",scope={tenantId,purpose:"ipn",provider:"mfs_sms_bkash",environment:"sandbox",accountRef:ref,branchId:1,popId:null,apiBaseUrl:null};
const sealed=await sealGatewayCredentials(secret,scope,{ipnSecret});
db.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,environment,merchant_id,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,'verified')").run(scope.provider,"fixture",1,"sandbox",ref,sealed.encrypted_credentials,sealed.encryption_iv);
const env={DB:d1,PAYMENT_CREDENTIAL_ENCRYPTION_KEY:secret,MFS_SMS_INGEST_MODE:"review-only"};
const event=(n)=>String(n).padStart(8,"0")+"-1111-4111-8111-111111111111";
const data={sender:"bKash",trxId:"FIXTURE123",amountMinor:50000,customerReference:"CLIENT-TEST",payerPhone:"8801700001234"};
let count=0;const eq=(a,b)=>{assert.deepEqual(a,b);count++;};
// Test the existing MFS/unmatched inbox response boundary without React or real payments.
const matchingSource=readFileSync(new URL("../app/routes/payment-matching.tsx",import.meta.url),"utf8");
const matchingStart=matchingSource.indexOf("function parseMatchingResponse("),matchingEnd=matchingSource.indexOf("export default function PaymentMatching",matchingStart);
assert.ok(matchingStart>=0&&matchingEnd>matchingStart);
const {parseMatchingResponse}=await import(url(ts.transpileModule(matchingSource.slice(matchingStart,matchingEnd)+"\nexport {parseMatchingResponse};",{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText));
for(const [value,mode] of [[{"success":true,"data":[]},"list"],[{"success":true,"data":[{"id":1,"amount":12,"reason":null}]},"list"],[{"success":true,"data":[{"receiver_id":2,"event_id":"fixture","amount_minor":100}]},"list"],[{"success":false,"error":"Denied"},"list"],[{"success":true,"message":"Saved"},"mutation"],[{"success":true,"request_number":"FIXTURE-1"},"request"]])eq(parseMatchingResponse(value,mode).success,value.success);
for(const [value,mode] of [[null,"list"],[[],"list"],[{"success":"true","data":[]},"list"],[{"success":true},"list"],[{"success":true,"data":{}},"list"],[{"success":true,"data":[null]},"list"],[{"success":true,"data":[[]]},"list"],[{"success":true,"data":[{"reason":{}}]},"list"],[{"success":true,"request_number":" "},"request"],[{"success":true,"request_number":123},"request"],[{"success":1},"mutation"]]){assert.throws(()=>parseMatchingResponse(value,mode));count++;}
assert.throws(()=>parseMatchingResponse({success:true,data:[{amount:Infinity}]},"list"));count++;

async function signed({body=data,n=1,stamp=String(now),signTenant=tenantId,signRef=ref,device=ref,signature,rawBody,contentType="application/json",version=null,signEnvironment="sandbox",signProvider=scope.provider,signBranch=scope.branchId,signPop=scope.popId,unscopedV2=false}={}){
 const raw=new TextEncoder().encode(rawBody??JSON.stringify(body)),eventId=event(n);
 // Independent Node digest, canonical signing tuple and HMAC implementation.
 const digest=createHash("sha256").update(raw).digest("hex");
 const fields=version==="2"?["mfs-sms-evidence-v2",signTenant,signRef,signEnvironment,signProvider,...(unscopedV2?[]:[signBranch,signPop]),stamp,eventId,digest]:["mfs-sms-evidence-v1",signTenant,signRef,stamp,eventId,digest];
 const sig=signature??createHmac("sha256",Buffer.from(ipnSecret,"hex")).update(JSON.stringify(fields)).digest("hex");
 return new Request("https://fixture.example.test/api/ipn/mfs-sms-ingest",{method:"POST",headers:{"Content-Type":contentType,"X-MFS-Device":device,"X-MFS-Timestamp":stamp,"X-MFS-Event":eventId,"X-MFS-Signature":sig,...(version===null?{}:{"X-MFS-Signature-Version":version})},body:raw});
}
const call=async(options={},e=env)=>handleMfsSmsIngest(await signed(options),e,now);
const vectorRaw=new TextEncoder().encode(JSON.stringify(data));
const vector=await mfsEvidenceSigningBytes(tenantId,ref,String(now),event(1),vectorRaw,{...scope,branch_id:scope.branchId,pop_id:scope.popId});
eq(new TextDecoder().decode(vector.message),JSON.stringify(["mfs-sms-evidence-v2",tenantId,ref,scope.environment,scope.provider,scope.branchId,scope.popId,String(now),event(1),createHash("sha256").update(vectorRaw).digest("hex")]));
eq((await call({}, {...env,MFS_SMS_INGEST_MODE:undefined})).status,503);
eq((await call({signature:"00".repeat(32)})).status,403);
eq((await call({signTenant:"fixture-b"})).status,403);
eq((await call({signRef:"vault:21111111-2222-4333-8444-555555555555"})).status,403);
eq((await call({stamp:String(now-300001)})).status,403);eq((await call({stamp:String(now+300001)})).status,403);
eq((await call({body:{...data,sender:"unknown"}})).status,400);eq((await call({body:{...data,amountMinor:0}})).status,400);
eq((await call({body:{...data,extra:"field"}})).status,400);eq((await call({rawBody:JSON.stringify(data)+" "})).status,400);
eq((await call({rawBody:"x".repeat(4097)})).status,413);
for(const contentType of ["application/jsonp","application/jsonx","text/plain","application/json, text/plain",""])eq((await call({contentType})).status,400);
const duplicateAccount=db.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,environment,merchant_id,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,'verified')").run(scope.provider,"duplicate fixture",1,"sandbox",ref,sealed.encrypted_credentials,sealed.encryption_iv).lastInsertRowid;
eq((await call()).status,403);
eq(db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence").get().n,0);
db.prepare("UPDATE payment_merchant_accounts SET status='disabled' WHERE id=?").run(duplicateAccount);
const accepted=await call({contentType:"Application/JSON; charset=utf-8"});eq(accepted.status,201);eq(await accepted.json(),{success:true,ack:event(1),status:"unverified_evidence"});
const retry=await call();eq(retry.status,200);eq((await retry.json()).duplicate,true);
eq((await call({version:"1"})).status,200);
eq((await call({version:"2"})).status,200);
for(const version of ["","0","3","1, 2","02","v2"])eq((await call({version})).status,403);
eq((await call({version:"2",signEnvironment:"live"})).status,403);
eq((await call({version:"2",signProvider:"mfs_sms_nagad"})).status,403);
eq((await call({version:"2",signBranch:2})).status,403);
eq((await call({version:"2",signPop:11})).status,403);
eq((await call({version:"2",unscopedV2:true})).status,403);
eq((await call({n:2})).status,409);eq((await call({body:{...data,trxId:"FIXTURE456"}})).status,409);
eq(db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence").get().n,1);
const saved=db.prepare("SELECT * FROM payment_mfs_sms_evidence").get();eq(saved.payer_suffix,"1234");eq(JSON.stringify(saved).includes(data.payerPhone),false);eq(saved.customer_reference,data.customerReference);eq(saved.branch_scope_id,1);eq(saved.pop_scope_id,null);
const concurrent=await Promise.all(Array.from({length:5},()=>call({body:{...data,trxId:"FIXTURE999"},n:3})));eq(concurrent.filter(x=>x.status===201).length,1);eq(concurrent.filter(x=>x.status===200).length,4);
db.prepare("UPDATE payment_merchant_accounts SET status='verified' WHERE id=?").run(duplicateAccount);
eq((await call()).status,403);
db.prepare("UPDATE payment_merchant_accounts SET status='disabled' WHERE id=?").run(duplicateAccount);
// A reconfigured sandbox receiver cannot acknowledge a sandbox event as live evidence.
const liveSealed=await sealGatewayCredentials(secret,{...scope,environment:"live"},{ipnSecret});
db.prepare("UPDATE payment_merchant_accounts SET environment='live',encrypted_credentials=?,encryption_iv=? WHERE id=1").run(liveSealed.encrypted_credentials,liveSealed.encryption_iv);
eq((await call()).status,403);
eq((await call({version:"1",n:4,body:{...data,trxId:"FIXTURELIVE"}})).status,403);
eq((await call({version:"2",n:4,body:{...data,trxId:"FIXTURELIVE"}})).status,403);
eq((await call({version:"2",signEnvironment:"live",signProvider:"mfs_sms_nagad",n:4,body:{...data,trxId:"FIXTURELIVE"}})).status,403);
eq((await call({version:"2",signEnvironment:"live"})).status,409);
eq(db.prepare("SELECT environment FROM payment_mfs_sms_evidence WHERE event_id=?").get(event(1)).environment,"sandbox");
eq(db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence WHERE environment='live'").get().n,0);
const liveEvent={version:"2",signEnvironment:"live",n:4,body:{...data,trxId:"FIXTURELIVE"}};
eq((await call(liveEvent)).status,201);eq((await call(liveEvent)).status,200);
eq(db.prepare("SELECT environment FROM payment_mfs_sms_evidence WHERE event_id=?").get(event(4)).environment,"live");
// Re-seal synthetic credentials under a different registered POP. Existing
// event IDs remain reserved but cannot be acknowledged under the new scope.
db.exec("INSERT INTO pops VALUES(11,1,'active')");
const movedSealed=await sealGatewayCredentials(secret,{...scope,environment:"live",popId:11},{ipnSecret});
db.prepare("UPDATE payment_merchant_accounts SET pop_id=11,encrypted_credentials=?,encryption_iv=? WHERE id=1").run(movedSealed.encrypted_credentials,movedSealed.encryption_iv);
eq((await call(liveEvent)).status,403);
// Even a previously unseen event signed under the old scope cannot be moved.
const movedEvent={...liveEvent,n:5,body:{...data,trxId:"FIXTUREMOVED"},signPop:11};
eq((await call({...movedEvent,signPop:null})).status,403);
eq((await call({...liveEvent,signPop:11})).status,409);
eq((await call(movedEvent)).status,201);eq((await call(movedEvent)).status,200);
eq(db.prepare("SELECT pop_scope_id FROM payment_mfs_sms_evidence WHERE event_id=?").get(event(4)).pop_scope_id,null);
eq(db.prepare("SELECT pop_scope_id FROM payment_mfs_sms_evidence WHERE event_id=?").get(event(5)).pop_scope_id,11);
// Revoked or moved topology must fail closed, including previously accepted ACKs.
const topologyEvent={...movedEvent,n:6,body:{...data,trxId:"FIXTURETOPOLOGY"}};
const countBeforeTopology=db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence").get().n;
for(const [sql,restore] of [
 ["UPDATE branches SET status='inactive' WHERE id=1","UPDATE branches SET status='active' WHERE id=1"],
 ["UPDATE pops SET status='inactive' WHERE id=11","UPDATE pops SET status='active' WHERE id=11"],
 ["UPDATE pops SET branch_id=2 WHERE id=11","UPDATE pops SET branch_id=1 WHERE id=11"],
]){
 db.exec(sql);eq((await call(topologyEvent)).status,403);eq((await call(movedEvent)).status,403);
 eq(db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence").get().n,countBeforeTopology);db.exec(restore);
}
// Simulate a topology change after HMAC verification but before the insert.
const raceD1={prepare(sql){const q=d1.prepare(sql);if(!sql.startsWith("INSERT OR IGNORE INTO payment_mfs_sms_evidence"))return q;return {...q,bind(...args){const stmt=q.bind(...args);return {...stmt,run:async()=>{db.exec("UPDATE pops SET status='inactive' WHERE id=11");return stmt.run();}};}};}};
eq((await call(topologyEvent,{...env,DB:raceD1})).status,409);
eq(db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence").get().n,countBeforeTopology);
db.exec("UPDATE pops SET status='active' WHERE id=11");eq((await call(topologyEvent)).status,201);eq((await call(topologyEvent)).status,200);
db.exec("UPDATE payment_merchant_accounts SET status='disabled'");eq((await call()).status,403);
eq(db.prepare("SELECT status FROM payments WHERE id=1").get().status,"pending");eq(db.prepare("SELECT status FROM invoices WHERE id=1").get().status,"unpaid");

 // Execute the actual inbox query against an independent synthetic database.
 // No production bindings, credentials, or financial records are used.
 const inboxSource=readFileSync(new URL("../app/routes/api.unmatched-payments.tsx",import.meta.url),"utf8");
 const inboxSql=inboxSource.match(/prepare\("(SELECT e\.receiver_id[^"\n]+)"\)\.bind\(tenantId,s\.role==="super_admin"\?1:0,s\.staffId\)\.all\(\)/)?.[1];
 assert.ok(inboxSql,"MFS inbox must bind authenticated tenant, role and staff ID");
 const inboxDb=new DatabaseSync(":memory:");
 inboxDb.exec(`CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO nms_connection_tenant VALUES(1,'fixture-a');
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,environment TEXT,provider TEXT,status TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER);
 INSERT INTO staff VALUES(10,1,'admin'),(11,1,'admin'),(12,1,'admin'),(13,1,'admin'),(14,1,'super_admin'),(15,0,'admin'),(16,1,'staff');
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE payment_mfs_sms_evidence(tenant_id TEXT,receiver_id INTEGER,event_id TEXT,environment TEXT,provider TEXT,transaction_id TEXT,amount_minor INTEGER,customer_reference TEXT,payer_suffix TEXT,received_at_ms INTEGER);
  `);
 inboxDb.exec(scopeMigration);
 inboxDb.exec(`INSERT INTO payment_merchant_accounts VALUES(1,1,NULL,'live','mfs_sms_bkash','disabled'),(2,1,11,'sandbox','mfs_sms_bkash','verified'),(3,1,12,'sandbox','mfs_sms_bkash','verified'),(4,2,21,'sandbox','mfs_sms_nagad','verified'),(5,1,11,'live','mfs_sms_nagad','verified');
 INSERT INTO staff_branch_scopes VALUES(10,1,NULL),(11,1,11),(12,2,21),(13,1,11),(13,1,11),(15,1,NULL),(16,1,NULL);
 INSERT INTO payment_mfs_sms_evidence VALUES('fixture-a',1,'event1','sandbox','mfs_sms_bkash','old-sandbox',1,'','',1,1,NULL),('fixture-a',1,'event2','live','mfs_sms_bkash','current-live',1,'','',2,1,NULL),('fixture-a',2,'event3','sandbox','mfs_sms_bkash','pop11',1,'','',3,1,11),('fixture-a',3,'event4','sandbox','mfs_sms_bkash','pop12',1,'','',4,1,12),('fixture-a',4,'event5','sandbox','mfs_sms_nagad','branch2',1,'','',5,2,21),('fixture-a',5,'event6','live','mfs_sms_bkash','old-provider',1,'','',6,1,11),('fixture-b',2,'event7','sandbox','mfs_sms_bkash','other-tenant',1,'','',7,1,11),('fixture-a',99,'event8','sandbox','mfs_sms_bkash','orphan',1,'','',8,NULL,NULL);`);
 const inboxRows=(staff,superAdmin=0,tenant="fixture-a")=>inboxDb.prepare(inboxSql).all(tenant,superAdmin,staff).map(x=>x.transaction_id);
 eq(inboxRows(10),["pop12","pop11","current-live"]);
 eq(inboxRows(11),["pop11"]);eq(inboxRows(12),["branch2"]);eq(inboxRows(13),["pop11"]);eq(inboxRows(14),[]);
 eq(inboxRows(14,1),["orphan","old-provider","branch2","pop12","pop11","current-live","old-sandbox"]);
 eq(inboxRows(14,1,"fixture-b"),[]);eq(inboxRows(11,0,"fixture-b"),[]);
 // Receiver reassignment cannot transfer visibility of a previous receipt.
 inboxDb.exec("UPDATE payment_merchant_accounts SET branch_id=2,pop_id=21 WHERE id=2");
 eq(inboxRows(11),["pop11"]);eq(inboxRows(12),["branch2"]);
 inboxDb.exec("INSERT INTO payment_mfs_sms_evidence VALUES('fixture-a',2,'event9','sandbox','mfs_sms_bkash','legacy',1,'','',9,NULL,NULL)");
 eq(inboxRows(11),["pop11"]);eq(inboxRows(12),["branch2"]);eq(inboxRows(14,1)[0],"legacy");
 assert.throws(()=>inboxDb.exec("UPDATE payment_mfs_sms_evidence SET branch_scope_id=2,pop_scope_id=21 WHERE event_id='event3'"),/immutable/);count++;
 assert.throws(()=>inboxDb.exec("UPDATE payment_mfs_sms_evidence SET branch_scope_id=2 WHERE event_id='event9'"),/immutable/);count++;
 inboxDb.exec("DELETE FROM staff_branch_scopes WHERE staff_id=11");eq(inboxRows(11),[]);
 // A stale session cannot bypass current role/activation or gain super-admin scope.
 eq(inboxRows(15),[]);eq(inboxRows(16),[]);eq(inboxRows(99,1),[]);
 eq(inboxRows(10,1),["pop12","pop11","current-live"]);
 inboxDb.exec("UPDATE staff SET role='admin' WHERE id=14");eq(inboxRows(14,1),[]);
 inboxDb.exec("INSERT INTO staff_branch_scopes VALUES(14,2,21)");eq(inboxRows(14,1),["branch2"]);
 inboxDb.exec("UPDATE staff SET role='staff' WHERE id=14");eq(inboxRows(14,1),[]);
 inboxDb.exec("UPDATE staff SET is_active=0 WHERE id=10");eq(inboxRows(10),[]);
 inboxDb.exec("UPDATE staff SET role='super_admin' WHERE id=14");
 inboxDb.exec("UPDATE nms_connection_tenant SET tenant_id='fixture-b' WHERE singleton=1");eq(inboxRows(14,1),[]);eq(inboxRows(14,1,"fixture-b"),["other-tenant"]);
 // Revoked login is independent of active employment and role.
 inboxDb.exec("UPDATE nms_connection_tenant SET tenant_id='fixture-a' WHERE singleton=1; UPDATE staff SET is_active=1 WHERE id=10");
 for(const [actor,flag] of [[10,0],[14,1]]){
  const before=inboxRows(actor,flag);assert.ok(before.length>0);
  inboxDb.prepare("INSERT INTO hrm_staff_account_controls VALUES(?,0)").run(actor);
  eq(inboxRows(actor,flag),[]);
  inboxDb.prepare("UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=?").run(actor);
  eq(inboxRows(actor,flag),before);
 }
 inboxDb.close();
console.log("PASS: signed MFS evidence, wrong tenant/receiver, invalid sender, timestamp window, replay/conflict and concurrent ACK, revocation, masked payer and unchanged financial rows; "+count+" assertions. No real gateway or network calls.");
