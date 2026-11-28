import assert from "node:assert/strict";
import {randomBytes,webcrypto} from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
globalThis.crypto??=webcrypto;
const compile=(path)=>ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const url=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const backup=url(compile("../workers/lib/backup-crypto.ts"));
const {sealGatewayCredentials,openGatewayCredentials,readGatewayTenant,reserveGatewayStepUp}=await import(url(compile("../workers/lib/gateway-credential-vault.ts").replace('"./backup-crypto"',JSON.stringify(backup))));
const {deriveScopedAesGcmKey}=await import(backup);
const secret=randomBytes(32).toString("hex");
const scope={tenantId:"fixture-a",purpose:"merchant",provider:"bkash",environment:"sandbox",accountRef:"vault:11111111-2222-4333-8444-555555555555",branchId:1,popId:null,apiBaseUrl:null};
const data={merchantId:"fixture-id",apiKey:"fixture-key-not-live",apiSecret:"fixture-secret-not-live"};
let count=0;const eq=(a,b)=>{assert.deepEqual(a,b);count++;};const ok=v=>{assert.ok(v);count++;};const rejects=async f=>{await assert.rejects(f);count++;};
const sealed=await sealGatewayCredentials(secret,scope,data);
eq(await openGatewayCredentials(secret,scope,sealed),data);
ok(!JSON.stringify(sealed).includes(data.apiSecret));
ok(!JSON.stringify(sealed).includes(data.apiKey));
const again=await sealGatewayCredentials(secret,scope,data);ok(again.encryption_iv!==sealed.encryption_iv);ok(again.encrypted_credentials!==sealed.encrypted_credentials);
for(const [field,value] of Object.entries({tenantId:"fixture-b",purpose:"sms",provider:"stripe",environment:"live",accountRef:"vault:21111111-2222-4333-8444-555555555555",branchId:2,popId:2,apiBaseUrl:"https://fixture.example.test"}))await rejects(()=>openGatewayCredentials(secret,{...scope,[field]:value},sealed));
await rejects(()=>openGatewayCredentials(randomBytes(32).toString("hex"),scope,sealed));
await rejects(()=>openGatewayCredentials(secret,scope,{...sealed,encrypted_credentials:sealed.encrypted_credentials.slice(0,-1)+(sealed.encrypted_credentials.endsWith("0")?"1":"0")}));
await rejects(()=>openGatewayCredentials(secret,scope,{...sealed,encryption_iv:"00".repeat(12)}));
await rejects(()=>openGatewayCredentials(secret,scope,{encrypted_credentials:"legacy-ciphertext",encryption_iv:"00".repeat(12)}));
for(const tenantId of ["",null,"a:b","a\n"])await rejects(()=>sealGatewayCredentials(secret,{...scope,tenantId},data));
await rejects(()=>sealGatewayCredentials("bad",scope,data));
await rejects(()=>sealGatewayCredentials(secret,scope,{apiKey:42}));
await rejects(()=>sealGatewayCredentials(secret,scope,{apiKey:"x".repeat(8193)}));
// Verify the shared helper against independent WebCrypto HKDF for backward compatibility.
const encoder=new TextEncoder(),context=encoder.encode(JSON.stringify(["run-id","backup-key"])),iv=new Uint8Array(12),plain=encoder.encode("fixture");
const root=await crypto.subtle.importKey("raw",Buffer.from(secret,"hex"),"HKDF",false,["deriveKey"]);
const old=await crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("jupiterbd:backup:v1"),info:context},root,{name:"AES-GCM",length:256},false,["encrypt"]);
const shared=await deriveScopedAesGcmKey(secret,"jupiterbd:backup:v1",context,["encrypt"]);
eq(new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},shared,plain)),new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},old,plain)));
console.log("PASS: tenant/provider/environment/account-bound credential AEAD, tamper rejection, wrong key, legacy format rejection, shared backup derivation compatibility");
const d=new DatabaseSync(":memory:");d.exec("PRAGMA foreign_keys=ON; CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1),(2); CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO nms_connection_tenant VALUES(1,'fixture-a');");
const sql=readFileSync(new URL("../migrations/2026-11-28-payment-credential-vault.sql",import.meta.url),"utf8");d.exec(sql);d.exec(sql);
const db={prepare(query){return {first:async()=>d.prepare(query).get()??null,bind(...args){return {run:async()=>({meta:d.prepare(query).run(...args)})};}};}};
eq(await readGatewayTenant(db),"fixture-a");eq(await readGatewayTenant({prepare(){throw Error("unavailable")}}),null);
const now=2000000;const attempts=await Promise.all(Array.from({length:10},()=>reserveGatewayStepUp(db,"fixture-a",1,now)));eq(attempts.filter(Boolean).length,5);eq(await reserveGatewayStepUp(db,"fixture-a",1,now+899999),false);eq(await reserveGatewayStepUp(db,"fixture-b",1,now),true);eq(await reserveGatewayStepUp(db,"fixture-a",2,now),true);eq(await reserveGatewayStepUp(db,"fixture-a",1,now-1),false);eq(await reserveGatewayStepUp(db,"fixture-a",1,now+900000),true);eq(d.prepare("SELECT attempts FROM payment_credential_step_up_limits WHERE tenant_id=? AND staff_id=?").get("fixture-a",1).attempts,1);
console.log("PASS: atomic five-attempt step-up limiter, tenant/actor separation, expiry and clock rollback rejection; "+count+" assertions; synthetic keys and SQLite only");

 // Execute exact settings route SQL using isolated SQLite, not real credentials.
 const source=readFileSync(new URL("../app/routes/settings-payments.tsx",import.meta.url),"utf8");
 const insert=source.match(/prepare\("(INSERT INTO payment_merchant_accounts\(provider,account_name[^"\n]+)"\)\.bind\(provider,accountName,branch,pop,environment,accountRef,apiBase\|\|null,encrypted\.encrypted_credentials,encrypted\.encryption_iv,s\.staffId,s\.staffId,auth\.password_hash,branch,pop,tenantId,branch,pop,pop\)/)?.[1];
 const select=source.match(/prepare\("(SELECT id,provider,account_name,branch_id,pop_id,environment,status,created_at FROM payment_merchant_accounts a[^"\n]+)"\)\.bind\(s\.role==="super_admin"\?1:0,s\.staffId\)/)?.[1];
 ok(insert);ok(select);
 const draftDb=new DatabaseSync(":memory:");
 draftDb.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT); CREATE TABLE staff_auth(staff_id INTEGER,password_hash TEXT); CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER); CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER); CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT); CREATE TABLE branches(id INTEGER PRIMARY KEY,status TEXT); CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT); CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider TEXT,account_name TEXT,branch_id INTEGER,pop_id INTEGER,environment TEXT,merchant_id TEXT,api_base_url TEXT,encrypted_credentials TEXT,encryption_iv TEXT,updated_by INTEGER,status TEXT DEFAULT 'draft',created_at TEXT); INSERT INTO staff VALUES(1,1,'admin'),(2,1,'admin'),(3,1,'super_admin'),(4,1,'admin'),(5,0,'admin'); INSERT INTO staff_auth SELECT id,'hash' FROM staff; INSERT INTO staff_branch_scopes VALUES(1,1,NULL),(2,1,11),(5,1,NULL); INSERT INTO branches VALUES(1,'active'),(2,'active'),(3,'inactive'); INSERT INTO pops VALUES(11,1,'active'),(12,1,'active'),(21,2,'active'),(13,1,'inactive'); INSERT INTO nms_connection_tenant VALUES(1,'fixture-a');`);
 const create=(actor,branch,pop,tenant="fixture-a",hash="hash")=>Number(draftDb.prepare(insert).run("bkash","fixture",branch,pop,"sandbox","fixture-"+count,null,"encrypted","iv",actor,actor,hash,branch,pop,tenant,branch,pop,pop).changes);
 for(const [actor,branch,pop,expected] of [[1,1,null,1],[1,1,11,1],[1,2,21,0],[2,1,11,1],[2,1,null,0],[2,1,12,0],[3,2,21,1],[3,1,21,0],[3,3,null,0],[3,1,13,0],[4,1,11,0],[5,1,11,0]])eq(create(actor,branch,pop),expected);
 eq(create(3,1,11,"fixture-b"),0);eq(create(3,1,11,"fixture-a","stale"),0);
 const visible=(actor,superAdmin=0)=>draftDb.prepare(select).all(superAdmin,actor).map(x=>[x.branch_id,x.pop_id]);
 eq(visible(1),[[1,11],[1,11],[1,null]]);eq(visible(2),[[1,11],[1,11]]);eq(visible(4),[]);eq(visible(3,1),[[2,21],[1,11],[1,11],[1,null]]);
 draftDb.exec("DELETE FROM staff_branch_scopes WHERE staff_id=2");eq(create(2,1,11),0);eq(visible(2),[]);
 // The request's cached role alone cannot grant tenant-wide visibility after demotion.
 eq(visible(5),[]);eq(visible(99,1),[]);eq(visible(1,1),[[1,11],[1,11],[1,null]]);
 eq(visible(3),[]);
 draftDb.exec("UPDATE staff SET role='admin' WHERE id=3");eq(visible(3,1),[]);
 draftDb.exec("INSERT INTO staff_branch_scopes VALUES(3,2,21)");eq(visible(3,1),[[2,21]]);
 draftDb.exec("UPDATE staff SET is_active=0 WHERE id=3");eq(visible(3,1),[]);
 draftDb.exec("UPDATE staff SET is_active=0 WHERE id=1");eq(visible(1),[]);
 // Login controls can change after the session/password was checked.
 for(const [actor,superFlag,branch,pop] of [[1,0,1,11],[3,1,2,21]]){
  draftDb.exec("UPDATE staff SET is_active=1 WHERE id="+actor);
  if(superFlag)draftDb.exec("UPDATE staff SET role='super_admin' WHERE id=3");
  draftDb.prepare("INSERT INTO hrm_staff_account_controls VALUES(?,0)").run(actor);
  eq(visible(actor,superFlag),[]);eq(create(actor,branch,pop),0);
  draftDb.prepare("UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=?").run(actor);
  ok(visible(actor,superFlag).length>0);eq(create(actor,branch,pop),1);
 }
 draftDb.close();
 console.log("PASS: merchant draft read/write scope, active Branch/POP, tenant marker, stale password and revoked scope; synthetic SQLite");
