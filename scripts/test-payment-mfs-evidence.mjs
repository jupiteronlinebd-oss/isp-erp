import assert from "node:assert/strict";
import {randomBytes,webcrypto,createHmac} from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
globalThis.crypto??=webcrypto;
const compile=(path)=>ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const backup=url(compile("../workers/lib/backup-crypto.ts")),vault=url(compile("../workers/lib/gateway-credential-vault.ts").replace('"./backup-crypto"',JSON.stringify(backup)));
const {sealGatewayCredentials}=await import(vault);
const {handleMfsSmsIngest,mfsEvidenceSigningBytes}=await import(url(compile("../workers/lib/mfs-sms-ingest.ts").replace('"./gateway-credential-vault"',JSON.stringify(vault))));
const db=new DatabaseSync(":memory:");db.exec("PRAGMA foreign_keys=ON; CREATE TABLE staff(id INTEGER PRIMARY KEY); CREATE TABLE branches(id INTEGER PRIMARY KEY); INSERT INTO branches VALUES(1); CREATE TABLE pops(id INTEGER PRIMARY KEY); CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO nms_connection_tenant VALUES(1,'fixture-a'); CREATE TABLE payments(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO payments VALUES(1,'pending'); CREATE TABLE invoices(id INTEGER PRIMARY KEY,status TEXT); INSERT INTO invoices VALUES(1,'unpaid');");
for(const name of ["0139_payment_merchant_accounts.sql","2026-11-28-payment-mfs-evidence.sql"]){const sql=readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8");db.exec(sql);db.exec(sql);}
const d1={prepare(sql){const bind=(args=[])=>({first:async()=>db.prepare(sql).get(...args)??null,run:async()=>({meta:db.prepare(sql).run(...args)})});return {...bind(),bind:(...args)=>bind(args)};}};
const secret=randomBytes(32).toString("hex"),ipnSecret=randomBytes(32).toString("hex"),tenantId="fixture-a",now=1795824000000;
const ref="vault:11111111-2222-4333-8444-555555555555",scope={tenantId,purpose:"ipn",provider:"mfs_sms_bkash",environment:"sandbox",accountRef:ref,branchId:1,popId:null,apiBaseUrl:null};
const sealed=await sealGatewayCredentials(secret,scope,{ipnSecret});
db.prepare("INSERT INTO payment_merchant_accounts(provider,account_name,branch_id,environment,merchant_id,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,'verified')").run(scope.provider,"fixture",1,"sandbox",ref,sealed.encrypted_credentials,sealed.encryption_iv);
const env={DB:d1,PAYMENT_CREDENTIAL_ENCRYPTION_KEY:secret,MFS_SMS_INGEST_MODE:"review-only"};
const event=(n)=>String(n).padStart(8,"0")+"-1111-4111-8111-111111111111";
const data={sender:"bKash",trxId:"FIXTURE123",amountMinor:50000,customerReference:"CLIENT-TEST",payerPhone:"8801700001234"};
let count=0;const eq=(a,b)=>{assert.deepEqual(a,b);count++;};
async function signed({body=data,n=1,stamp=String(now),signTenant=tenantId,signRef=ref,device=ref,signature,rawBody,contentType="application/json"}={}){
 const raw=new TextEncoder().encode(rawBody??JSON.stringify(body)),eventId=event(n),m=await mfsEvidenceSigningBytes(signTenant,signRef,stamp,eventId,raw);
 // Independent Node HMAC implementation, not the verifier's WebCrypto API.
 const sig=signature??createHmac("sha256",Buffer.from(ipnSecret,"hex")).update(m.message).digest("hex");
 return new Request("https://fixture.example.test/api/ipn/mfs-sms-ingest",{method:"POST",headers:{"Content-Type":contentType,"X-MFS-Device":device,"X-MFS-Timestamp":stamp,"X-MFS-Event":eventId,"X-MFS-Signature":sig},body:raw});
}
const call=async(options={},e=env)=>handleMfsSmsIngest(await signed(options),e,now);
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
eq((await call({n:2})).status,409);eq((await call({body:{...data,trxId:"FIXTURE456"}})).status,409);
eq(db.prepare("SELECT COUNT(*) AS n FROM payment_mfs_sms_evidence").get().n,1);
const saved=db.prepare("SELECT * FROM payment_mfs_sms_evidence").get();eq(saved.payer_suffix,"1234");eq(JSON.stringify(saved).includes(data.payerPhone),false);eq(saved.customer_reference,data.customerReference);
const concurrent=await Promise.all(Array.from({length:5},()=>call({body:{...data,trxId:"FIXTURE999"},n:3})));eq(concurrent.filter(x=>x.status===201).length,1);eq(concurrent.filter(x=>x.status===200).length,4);
db.prepare("UPDATE payment_merchant_accounts SET status='verified' WHERE id=?").run(duplicateAccount);
eq((await call()).status,403);
db.prepare("UPDATE payment_merchant_accounts SET status='disabled' WHERE id=?").run(duplicateAccount);
// A reconfigured sandbox receiver cannot acknowledge a sandbox event as live evidence.
const liveSealed=await sealGatewayCredentials(secret,{...scope,environment:"live"},{ipnSecret});
db.prepare("UPDATE payment_merchant_accounts SET environment='live',encrypted_credentials=?,encryption_iv=? WHERE id=1").run(liveSealed.encrypted_credentials,liveSealed.encryption_iv);
eq((await call()).status,409);
eq(db.prepare("SELECT environment FROM payment_mfs_sms_evidence WHERE event_id=?").get(event(1)).environment,"sandbox");
db.exec("UPDATE payment_merchant_accounts SET status='disabled'");eq((await call()).status,403);
eq(db.prepare("SELECT status FROM payments WHERE id=1").get().status,"pending");eq(db.prepare("SELECT status FROM invoices WHERE id=1").get().status,"unpaid");
console.log("PASS: signed MFS evidence, wrong tenant/receiver, invalid sender, timestamp window, replay/conflict and concurrent ACK, revocation, masked payer and unchanged financial rows; "+count+" assertions. No real gateway or network calls.");
