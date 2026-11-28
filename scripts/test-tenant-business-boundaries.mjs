// Exercise actual business authentication, read-only payment matching and router
// authentication with two completely independent synthetic D1/KV environments.
// No network requests, real accounts, customer records or live deployments.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import {validateInstallationManifest} from "./tenant-installation-preflight.mjs";

function loadTs(path,imports={}){
 const source=readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const js=ts.transpileModule(source,{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports={};
 runInNewContext(js,{exports,module:{exports},crypto:webcrypto,TextEncoder,TextDecoder,Request,Response,URL,Headers,Date,Intl,console,require(name){
  if(!Object.hasOwn(imports,name))throw Error("Unexpected dependency: "+name);
  return imports[name];
 }},{filename:path,timeout:5000});
 return exports;
}
const auth=loadTs("app/lib/auth.server.ts");
const clients=loadTs("app/lib/client-auth.server.ts",{"./auth.server":auth});
const payment=loadTs("app/lib/payment-settlement.server.ts",{
 "./auth.server":auth,
 "./customer-connection.server":{linkedCustomerRouter:async(db)=>{if(!db.testPaybillScope)throw Error("Unexpected router access");return db.testPaybillScope;}},
 "./payment-settlement.constants":loadTs("app/lib/payment-settlement.constants.ts")
});
const routerCredentials=loadTs("app/lib/mikrotik-credentials.server.ts");
const deny=()=>{throw Error("Unexpected device write or transport")};
const agents=loadTs("workers/lib/mikrotik-agent.ts",{
 "../../app/lib/ipam-router-binding.server":{claimAddressBinding:deny,acknowledgeAddressBinding:deny},
 "../../app/lib/mikrotik-collection.server":loadTs("app/lib/mikrotik-collection.server.ts"),
 "../../app/lib/mikrotik-cascade.server":{modesFor:deny},
 "../../app/lib/onu-bridge.server":{recordBridgeObservations:deny},
 "../../app/lib/customer-grace":loadTs("app/lib/customer-grace.ts"),
 "../../app/lib/pppoe-secret.server":{decryptPppoeSecret:deny},
 "../../app/lib/olt-router-discovery.server":{recordRouterOltNeighbors:deny},
 "../../app/lib/network-discovery.server":{recordNetworkDiscovery:deny}
});
const code="CLIENT1001",pppoe="user1001",privateIp="192.168.1.10",sharedHost="198.51.100.10";
function assignment(tag,digit){
 return {tenantId:"isp-"+tag,workerName:"erp-"+tag,domains:["erp."+tag+".example.test"],databaseId:digit.repeat(8)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(4)+"-"+digit.repeat(12),cacheNamespaceId:digit.repeat(32),credentialScope:"secrets-"+tag,buckets:{CUSTOMER_DOCUMENTS:tag+"-docs",BRAND_ASSETS:tag+"-brand",BACKUPS:tag+"-backups",MOBILE_APP_DOWNLOADS:tag+"-mobile"},whiteLabelAppId:"test.example."+tag};
}
const manifest={schemaVersion:1,tenants:[assignment("a","1"),assignment("b","2")]};
assert.equal(validateInstallationManifest(manifest).ok,true);
for(const key of ["databaseId","cacheNamespaceId","credentialScope"]){
 const bad=structuredClone(manifest);bad.tenants[1][key]=bad.tenants[0][key];
 assert.equal(validateInstallationManifest(bad).ok,false,"shared "+key+" must fail preflight");
}
async function fixture(tag,amount,port,digit){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec("PRAGMA foreign_keys=ON");
 sqlite.exec(readFileSync(new URL("../migrations/0024_mikrotik_routers.sql",import.meta.url),"utf8"));
 sqlite.exec([
 "ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT;",
 "CREATE TABLE staff(id INTEGER PRIMARY KEY,name,email,role,is_active);",
 "CREATE TABLE hrm_staff_account_controls(staff_id PRIMARY KEY,login_enabled,revoked_after_ms);",
 "CREATE TABLE staff_geo_active_sessions(session_digest PRIMARY KEY,staff_id,last_verified_ms);",
 "CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,username,ip_address,status,archived_at);",
 "CREATE TABLE customer_portal_auth(customer_id PRIMARY KEY,password_hash,password_salt,iterations,is_enabled);",
 "CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,invoice_number,amount,status,archived_at);",
 "CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_status);",
 "CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);",
 "CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id);",
 "CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,token_hash TEXT UNIQUE,is_active,profiles_synced_at,pending_token_hash);"
 ].join("\n"));
 const name="ISP "+tag.toUpperCase(),password="synthetic-"+tag+"-password";
 const hashed=await auth.hashPassword(password);
 sqlite.prepare("INSERT INTO staff VALUES(1,?,?,'admin',1)").run(name+" Staff","same@example.test");
 sqlite.prepare("INSERT INTO customers VALUES(1,?,?,?,?,'active',NULL)").run(name+" Customer",code,pppoe,privateIp);
 sqlite.prepare("INSERT INTO customer_portal_auth VALUES(1,?,?,?,1)").run(hashed.passwordHash,hashed.passwordSalt,hashed.iterations);
 sqlite.prepare("INSERT INTO invoices VALUES(1,1,'INV-1001',?,'unpaid',NULL)").run(amount);
 const key=digit.repeat(64),routerPassword="synthetic-router-"+tag,encrypted=await routerCredentials.encryptRouterPassword(routerPassword,key);
 sqlite.prepare("INSERT INTO erp_mikrotik_routers(id,name,host,port,username,password_ciphertext,connection_mode) VALUES(1,?,?,?,?,?,'router_agent')").run(name+" Router",sharedHost,port,"same-user",encrypted);
 const agentToken="josmt_"+digit.repeat(64);
 sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(1,?,1,NULL,NULL)").run(await agents.hashMikrotikToken(agentToken));
 const cache=new Map();
 function statement(sql,args=[]){return {
  bind(...values){return statement(sql,values)},
  async first(){return sqlite.prepare(sql).get(...args)??null},
  async all(){return {results:sqlite.prepare(sql).all(...args)}},
  async run(){const result=sqlite.prepare(sql).run(...args);return {success:true,meta:{changes:Number(result.changes)}}}
 }}
 const env={DB:{prepare:statement},CACHE:{async get(k){return cache.get(k)??null},async put(k,v){cache.set(k,v)},async delete(k){cache.delete(k)}}};
 const staffToken=await auth.createAdminSession(env,1);
 const clientToken=await clients.createClientSession(env,1);
 return {env,sqlite,cache,staffToken,clientToken,agentToken,key,encrypted,routerPassword,password,name,amount,port,origin:"https://erp."+tag+".example.test"};
}
const a=await fixture("a",500,8729,"1"),b=await fixture("b",900,18729,"2");
const bearer=(tenant,token,path="/api/mobile/session")=>new Request(tenant.origin+path,{headers:{Authorization:"Bearer "+token}});
const cookie=(tenant,name,token)=>new Request(tenant.origin+"/portal",{headers:{Cookie:name+"="+token}});
try{
 for(const [own,other] of [[a,b],[b,a]]){
  assert.equal((await auth.getStaffSession(own.env,bearer(own,own.staffToken)))?.name,own.name+" Staff");
  assert.equal(await auth.getStaffSession(own.env,bearer(own,other.staffToken)),null);
  assert.equal(await auth.getStaffSession(own.env,cookie(own,"jupiter_session",other.staffToken)),null);
  assert.equal((await clients.getClientSession(own.env,bearer(own,own.clientToken)))?.name,own.name+" Customer");
  assert.equal(await clients.getClientSession(own.env,bearer(own,other.clientToken)),null);
  assert.equal(await clients.getClientSession(own.env,cookie(own,"jupiter_client_session",other.clientToken)),null);
  assert.equal(await clients.getClientSession(own.env,bearer(own,own.staffToken)),null);
  assert.equal(await auth.getStaffSession(own.env,bearer(own,own.clientToken)),null);
  assert.equal(await clients.verifyClientCredentials(own.env,code,own.password),1);
  assert.equal(await clients.verifyClientCredentials(own.env,code,other.password),null);
  const match=await payment.resolvePaybillOutstandingInvoices(own.env.DB,code);
  assert.equal(match.matched,true);assert.equal(match.customerId,1);
  assert.equal(match.invoices.length,1);assert.equal(match.invoices[0].invoiceNumber,"INV-1001");
  assert.equal(match.invoices[0].outstandingAmount,own.amount);
  assert.equal(own.sqlite.prepare("SELECT count(*) n FROM payments").get().n,0);
  assert.equal(own.sqlite.prepare("SELECT username FROM customers WHERE id=1").get().username,pppoe);
  assert.equal(own.sqlite.prepare("SELECT ip_address FROM customers WHERE id=1").get().ip_address,privateIp);
  assert.equal(own.sqlite.prepare("SELECT port FROM erp_mikrotik_routers WHERE id=1").get().port,own.port);
  const identity=await agents.authenticateMikrotikAgentRequest(bearer(own,own.agentToken,"/api/mikrotik/agent/poll"),own.env);
  assert.equal(identity?.routerId,1);assert.equal(identity?.name,own.name+" Router");
  assert.equal(await agents.authenticateMikrotikAgentRequest(bearer(own,other.agentToken,"/api/mikrotik/agent/poll"),own.env),null);
  assert.equal(await routerCredentials.decryptRouterPassword(own.encrypted,own.key),own.routerPassword);
  await assert.rejects(routerCredentials.decryptRouterPassword(other.encrypted,own.key));
 }
 // Reused codes across installations are valid, but ambiguous local codes fail closed.
 a.sqlite.prepare("INSERT INTO customers VALUES(2,'Ambiguous fixture',?,?,?,'active',NULL)").run(code,"other-user","192.168.1.11");
 assert.equal((await payment.resolvePaybillCustomerCode(a.env.DB,code)).reason,"ambiguous_code");
 assert.equal((await payment.resolvePaybillCustomerCode(b.env.DB,code)).matched,true);
 // Revocation in one tenant does not revoke the other tenant's account.
 await auth.destroyAdminSession(a.env,bearer(a,a.staffToken));
 await clients.destroyClientSession(a.env,bearer(a,a.clientToken));
 assert.equal(await auth.getStaffSession(a.env,bearer(a,a.staffToken)),null);
 assert.equal(await clients.getClientSession(a.env,bearer(a,a.clientToken)),null);
 assert.equal((await auth.getStaffSession(b.env,bearer(b,b.staffToken)))?.staffId,1);
 assert.equal((await clients.getClientSession(b.env,bearer(b,b.clientToken)))?.customerId,1);
 console.log("PASS synthetic A/B: duplicate customer/PPPoE/IP/record IDs, separate sessions, PayBill lookup, agent auth, encrypted credentials, custom ports and revocation");
}finally{a.sqlite.close();b.sqlite.close()}


// Legacy PayBill compatibility: exact captured paths, no public activation,
// authenticated sandbox tenant/merchant boundaries, and a disabled writer.
const routes=payment.LEGACY_PAYBILL_ENDPOINTS;
assert.equal(routes.length,3);
assert.equal(routes.find(e=>e.path==="/api/bkash-billquery")?.method,"GET");
assert.equal(routes.find(e=>e.path==="/api/nagad-billquery")?.method,"GET");
assert.equal(routes.find(e=>e.path==="/api/bkashPaymentNotification")?.method,"POST");
const api=loadTs("app/routes/api.pay.tsx",{"../lib/payment-settlement.server":payment});
const origin="https://erp.synthetic.example.test";
const req=(path,method="GET")=>new Request(origin+path,{method});
for(const endpoint of routes){
 const r=req(endpoint.path,endpoint.method);
 const response=endpoint.method==="GET"?await api.loader({request:r}):await api.action({request:r});
 assert.equal(response.status,503);
 assert.equal(response.headers.get("Cache-Control"),"no-store");
 const wrong=await payment.dispatchLegacyPaybillRequest(req(endpoint.path,endpoint.method==="GET"?"POST":"GET"));
 assert.equal(wrong.status,405);assert.equal(wrong.headers.get("Allow"),endpoint.method);
}
assert.equal(await payment.dispatchLegacyPaybillRequest(req("/BillTransaction/unverified/","POST")),null);
assert.equal(await payment.dispatchLegacyPaybillRequest(req("/api/nagadPaymentNotification","POST")),null);
assert.equal((await api.action({request:req("/api/pay","POST")})).status,503);
let lookedUp=0,encoded=0,attemptReads=0,matchingAttempt=true;
const denyAdapter={verify:async()=>null,encodeQuery:()=>{throw Error("unauthenticated query encoded")},encodeNotification:()=>{throw Error("unverified acknowledgement")}};
assert.equal((await payment.dispatchLegacyPaybillRequest(req("/api/bkash-billquery"),denyAdapter)).status,401);
const fakeDB={testPaybillScope:{router_id:1,branch_id:7,pop_id:8},prepare(sql){
 return {bind(...args){return {
  async first(){
   if(sql.includes("payment_merchant_accounts")){
    assert.equal(args[0],5);assert.equal(args[1],"BKASH_PAYBILL");assert.equal(args[2],"sandbox");
    return {branch_id:7,pop_id:8};
   }
   if(sql.includes("payment_checkout_attempts")){attemptReads++;assert.equal(args[0],"synthetic-order");assert.equal(args[1],5);assert.equal(args[4],11);assert.equal(args[5],50000);return matchingAttempt?{id:19}:null;}
   throw Error("Unexpected read: "+sql);
  },
  async all(){
   lookedUp++;
   if(sql.includes("FROM customers"))return {results:[{id:1,client_code:"SYNTHETIC"}]};
   if(sql.includes("FROM invoices"))return {results:[{id:11,invoice_number:"INV-SYNTHETIC",amount:500,paid:0}]};
   throw Error("Unexpected query: "+sql);
  }
 };}};
}};
const authMerchant={db:fakeDB,tenantId:"synthetic-tenant",verifiedHost:new URL(origin).hostname,merchantAccountId:5,provider:"BKASH_PAYBILL",environment:"sandbox"};
const queryAdapter={
 verify:async()=>({...authMerchant,kind:"query",customerCode:"SYNTHETIC"}),
 encodeQuery(result){encoded++;if(!result.matched){assert.equal(result.reason,"unknown_code");assert.equal(result.invoices.length,0);return Response.json({fixture:false});}assert.equal(result.invoices[0].outstandingAmount,500);return Response.json({fixture:true});},
 encodeNotification(){throw Error("Unexpected notification");}
};
assert.equal((await payment.dispatchLegacyPaybillRequest(req("/api/bkash-billquery"),queryAdapter)).status,200);
assert.equal(lookedUp,2);assert.equal(encoded,1);
const wrongHost={...queryAdapter,verify:async()=>({...authMerchant,verifiedHost:"other.example.test",kind:"query",customerCode:"SYNTHETIC"})};
assert.equal((await payment.dispatchLegacyPaybillRequest(req("/api/bkash-billquery"),wrongHost)).status,401);
assert.equal(lookedUp,2);
const live={...queryAdapter,verify:async()=>({...authMerchant,environment:"live",kind:"query",customerCode:"SYNTHETIC"})};
assert.equal((await payment.dispatchLegacyPaybillRequest(req("/api/bkash-billquery"),live)).status,403);
assert.equal(lookedUp,2);
fakeDB.testPaybillScope.pop_id=99;
const scoped=await payment.dispatchLegacyPaybillRequest(req("/api/bkash-billquery"),queryAdapter);
assert.equal(scoped.status,200);assert.equal((await scoped.json()).fixture,false);
assert.equal(lookedUp,3,"no invoice query for out-of-scope customer");assert.equal(encoded,2);
fakeDB.testPaybillScope.pop_id=8;
const notificationAdapter={
 ...queryAdapter,
 verify:async()=>({...authMerchant,kind:"notification",payment:{gateway:"bkash",invoiceId:11,customerId:1,amount:500,transactionId:"synthetic-trx",verificationSource:"provider-server-verify:synthetic",verifiedByServer:true,currency:"BDT",internalOrderId:"synthetic-order"}}),
 encodeNotification(){throw Error("Disabled engine must not acknowledge success");}
};
assert.equal((await payment.dispatchLegacyPaybillRequest(req("/api/bkashPaymentNotification","POST"),notificationAdapter)).status,503);
assert.equal(attemptReads,1,"verified callback reached the existing order guard");
matchingAttempt=false;
assert.equal((await payment.dispatchLegacyPaybillRequest(req("/api/bkashPaymentNotification","POST"),notificationAdapter)).status,409);
assert.equal(attemptReads,2,"missing or mismatched attempt rejected");
console.log("PASS synthetic legacy PayBill: exact paths, methods, disabled public API, provider and tenant-host gates, sandbox-only merchant/POP scope, existing fail-closed settlement");
