import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import validConfig from "../app/lib/ui-schema.generated.js";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const originalTable=(path,name)=>{const sql=read(path).match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+"\\s*\\([^;]+;","i"))?.[0];assert.ok(sql,name+" original DDL");return sql;};
function load(path,imports={}){
 const exports={};const js=ts.transpileModule(read(path),{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
 runInNewContext(js,{exports,module:{exports},crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Date,Intl,URL,atob,btoa,Response,Request,structuredClone,require:n=>{if(!Object.hasOwn(imports,n))throw Error("Unexpected import "+n);return imports[n];}},{filename:path,timeout:5000});
 return exports;
}
const registry=load("app/config/modules.registry.ts");
const verifier=load("app/server/license/verifier.ts",{"../../config/modules.registry":registry});
const locale=load("app/lib/tenant-localization.ts"),identity=load("app/lib/payment-tenant-policy.server.ts");
const nav=load("app/lib/ui-navigation.ts");
const catalog=load("app/lib/ui-catalog.ts",{"./sidebar-menu":load("app/lib/sidebar-menu.ts"),"../../docs/white-label/jupiter-defaults.json":JSON.parse(read("docs/white-label/jupiter-defaults.json")),"./ui-navigation":nav,"../locales":{translateText:value=>value}});
const design=load("app/lib/bill-receive-design.ts");
const contract=load("app/lib/ui-contract.ts",{"./bill-receive-design":design,"./ui-schema.generated.js":validConfig,"./ui-catalog":catalog});
const auth={hashPassword:async()=>({passwordHash:"fixture-hash",passwordSalt:"fixture-salt",iterations:100000}),isSameOrigin:req=>req.headers.get("Origin")===new URL(req.url).origin,safeSecretEqual:(a,b)=>a===b};
const packageSync=load("app/lib/tenant-package-sync.server.ts",{"./installation-identity.server":{},"../server/license/verifier":verifier});
const collectorPolicy=load("app/lib/collector-policy.server.ts");
const install=load("app/lib/tenant-installation.server.ts",{"./tenant-package-sync.server":packageSync,"./auth.server":auth,"./payment-tenant-policy.server":identity,"./ui-catalog":catalog,"./ui-contract":contract,"./tenant-localization":locale,"../server/license/verifier":verifier,"./collector-policy.server":collectorPolicy});
const route=load("app/routes/api.bootstrap-admin.tsx",{"../lib/auth.server":auth,"../lib/tenant-installation.server":install});
const key=await webcrypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const publicKey=Buffer.from(await webcrypto.subtle.exportKey("raw",key.publicKey)).toString("base64url");
const origin="https://erp.example.test",secret="fixture-setup-token-not-a-real-secret";
const claims={version:1,license_id:"fixture-license",tenant_id:"tenant-a",client_name:"Fixture",allowed_domains:["erp.example.test"],allowed_modules:["dashboard"],expires_at:"lifetime"};
async function sign(claims){const bytes=Buffer.from(JSON.stringify(claims)),signature=await webcrypto.subtle.sign("Ed25519",key.privateKey,Buffer.concat([Buffer.from("ERP-LICENSE-V1\n"),bytes]));return bytes.toString("base64url")+"."+Buffer.from(signature).toString("base64url");}
const body={setupToken:secret,license:await sign(claims),organization_name:"Fixture ISP",name:"Initial Admin",email:"admin@example.test",phone:"+447700900123",password:"fixture-password-only",localization:locale.suggestTenantLocalization("US")};
function fixture(id="tenant-a"){
 const sql=new DatabaseSync(":memory:");
 sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)");
 sql.exec("PRAGMA foreign_keys=ON;PRAGMA recursive_triggers=ON;"+originalTable("schema.sql","staff")+originalTable("schema.sql","employee_attendance")+originalTable("migrations/0012_rbac_payment_approvals.sql","erp_audit_logs")+["customers","invoices","payments","payment_merchant_accounts","network_ingest_routers","erp_mikrotik_routers","packages","pops","pop_funding","customer_network_devices","roles","permissions","role_permissions"].filter(t=>t!=="permissions"&&t!=="pop_funding").map(t=>"CREATE TABLE "+t+"(id INTEGER PRIMARY KEY);").join("")+"CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);CREATE TABLE pop_funding(id INTEGER PRIMARY KEY,entry_type TEXT);");
 for(const path of ["migrations/0001_staff_auth.sql","migrations/0153_erp_ui_customizer.sql","migrations/2026-11-29-tenant-localization-settings.sql","migrations/2026-11-29-tenant-installation-state.sql","migrations/2026-11-30-signed-package-limits.sql"])sql.exec(read(path));
 const state={ack:null},batches=[];
 const stmt=(query,args=[])=>({query,args,bind(...v){return stmt(query,v);},async first(){return sql.prepare(query).get(...args)??null;},runSync(){
  const before=sql.prepare("SELECT total_changes() n").get().n,statement=sql.prepare(query);
  const results=/^\s*(SELECT|WITH)\b/i.test(query)?statement.all(...args):(statement.run(...args),[]);
  return {success:true,results,meta:{changes:sql.prepare("SELECT total_changes() n").get().n-before}};
 }});
 const db={prepare:stmt,async batch(statements){
  batches.push(statements.map(s=>({sql:s.query,bind_count:s.args.length})));
  let out;sql.exec("BEGIN");try{out=statements.map(s=>s.runSync());sql.exec("COMMIT");}catch(e){sql.exec("ROLLBACK");throw e;}
  if(state.ack==="lost")throw Error("Fixture lost committed acknowledgement");
  if(state.ack==="truncated")return out.slice(0,-1);
  if(state.ack==="bad_receipt")out.at(-1).results=[{complete:0}];
  return out;
 }};
 return {sql,state,batches,env:{DB:db,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:id,PAYMENT_POLICY_DB:{},ERP_INSTALL_MODE:"isolated-d1-v1",ERP_INSTALL_ORIGIN:origin,ERP_LICENSE_PUBLIC_KEY:publicKey,ADMIN_SETUP_TOKEN:secret}};
}
const request=(payload=body,header=origin,url=origin+"/api/bootstrap-admin")=>new Request(url,{method:"POST",headers:{Origin:header,"Content-Type":"application/json"},body:JSON.stringify(payload)});
const perform=(fixture,payload=body,header=origin)=>route.action({request:request(payload,header),context:{cloudflare:{env:fixture.env}}});
const count=(f,t)=>f.sql.prepare("SELECT count(*) n FROM "+t).get().n;
const a=fixture(),b=fixture("tenant-b");
assert.equal(await install.installationReady(a.env,new Request(origin+"/install")),true);
assert.equal(await install.installationReady({...a.env,ERP_INSTALL_MODE:undefined},new Request(origin+"/install")),false);
assert.equal(await install.installationReady(a.env,new Request("https://wrong.example.test/install")),false);
assert.equal((await perform(a,{...body,setupToken:"incorrect"})).status,403);
assert.equal((await perform(a,{...body,license:await sign({...claims,expires_at:"2000-01-01T00:00:00.000Z"})})).status,403);
assert.equal((await perform(b)).status,403);
assert.equal((await perform(a,{...body,localization:{...body.localization,timezone:"Wrong/Zone"}})).status,400);
assert.equal((await perform(a,body,"https://wrong.example.test")).status,403);
assert.equal(count(a,"staff"),0);assert.equal(count(b,"staff"),0);assert.equal(count(a,"settings"),0);assert.equal(count(b,"settings"),0);
const occupied=fixture();occupied.sql.exec("INSERT INTO customers VALUES(1)");
assert.equal((await perform(occupied)).status,409);assert.equal(count(occupied,"customers"),1);assert.equal(count(occupied,"staff"),0);
const rollback=fixture();rollback.sql.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON erp_ui_revisions BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
assert.equal((await perform(rollback)).status,503);for(const table of ["staff","staff_auth","auth_bootstrap","tenant_installation_state","tenant_localization_settings","erp_ui_revisions","settings"])assert.equal(count(rollback,table),0,table);
const snapshot=f=>JSON.stringify(f.sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(({name})=>[name,f.sql.prepare('SELECT * FROM "'+name+'" ORDER BY rowid').all()]));
for(const table of ["tenant_installation_state","auth_bootstrap","staff","staff_auth","tenant_localization_settings","settings","erp_ui_revisions","erp_audit_logs"]){
 for(const failure of ["ABORT","IGNORE"]){
  const f=fixture(),before=snapshot(f);
  f.sql.exec(`CREATE TRIGGER fixture_failure BEFORE INSERT ON ${table} BEGIN SELECT RAISE(${failure}${failure==="ABORT"?",'fixture rejected write'":""}); END;`);
  assert.equal((await perform(f)).status,503,table+" "+failure);
  assert.equal(snapshot(f),before,table+" "+failure+" rolls back all rows and sequence state");f.sql.close();
 }
}
const ignoredUiAudit=fixture(),beforeUi=snapshot(ignoredUiAudit);
ignoredUiAudit.sql.exec("CREATE TRIGGER ignore_ui_audit BEFORE INSERT ON erp_audit_logs WHEN NEW.module='white_label' BEGIN SELECT RAISE(IGNORE); END;");
assert.equal((await perform(ignoredUiAudit)).status,503);assert.equal(snapshot(ignoredUiAudit),beforeUi);ignoredUiAudit.sql.close();
console.log("PASS installation receipt: every required write, silent ignored writes and UI trigger audit roll back atomically");
const results=await Promise.all([perform(a),perform(a)]);
assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
assert.equal(results.find(r=>r.status===201).headers.has("Set-Cookie"),false);
for(const table of ["staff","staff_auth","auth_bootstrap","tenant_installation_state","tenant_localization_settings","erp_ui_revisions"])assert.equal(count(a,table),1,table);
assert.equal(a.sql.prepare("SELECT role FROM staff").get().role,"super_admin");
assert.equal(a.sql.prepare("SELECT password_hash FROM staff_auth").get().password_hash,"fixture-hash");
assert.equal(a.sql.prepare("PRAGMA foreign_keys").get().foreign_keys,1);
assert.throws(()=>a.sql.exec("INSERT INTO staff_auth(staff_id,password_hash,password_salt) VALUES(999,'fixture-invalid','fixture-invalid')"),/FOREIGN KEY/);
assert.equal(a.sql.prepare("PRAGMA foreign_key_check").all().length,0);
assert.equal(a.sql.prepare("SELECT tenant_id FROM tenant_localization_settings").get().tenant_id,"tenant-a");
assert.equal(a.sql.prepare("SELECT json_extract(config_json,'$.branding.companyName') brand FROM erp_ui_revisions").get().brand,"Fixture ISP");
assert.equal(a.sql.prepare("SELECT json_extract(config_json,'$.branding.logoMode') mode FROM erp_ui_revisions").get().mode,"hidden");
assert.equal(a.sql.prepare("SELECT revision_id FROM erp_ui_publication").get().revision_id,1);
const installedControl=a.sql.prepare("SELECT value FROM settings WHERE key=?").get(collectorPolicy.collectorControlKey).value;
assert.equal(installedControl,JSON.stringify(collectorPolicy.collectorControlDefaults()));
assert.equal(count(a,"settings"),1,"Concurrent installation seeds one durable collector policy");
assert.equal(await install.installationReady(a.env,new Request(origin+"/install")),false);
const explicitOff=JSON.stringify({...collectorPolicy.collectorControlDefaults(),enabled:false,offline_after_seconds:300});
a.sql.prepare("UPDATE settings SET value=? WHERE key=?").run(explicitOff,collectorPolicy.collectorControlKey);
assert.equal((await perform(a)).status,409);
assert.equal(a.sql.prepare("SELECT value FROM settings WHERE key=?").get(collectorPolicy.collectorControlKey).value,explicitOff,"Duplicate setup cannot reset a saved OFF policy");
const preseeded=fixture();
preseeded.sql.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(collectorPolicy.collectorControlKey,explicitOff);
preseeded.sql.exec("INSERT INTO settings(key,value) VALUES('fixture.unrelated','preserved')");
assert.equal((await perform(preseeded)).status,201,"Explicit preseeded policy remains eligible for fresh installation");
assert.equal(preseeded.sql.prepare("SELECT value FROM settings WHERE key=?").get(collectorPolicy.collectorControlKey).value,explicitOff,"Fresh installation must preserve explicit OFF byte-for-byte");
assert.equal(preseeded.sql.prepare("SELECT value FROM settings WHERE key='fixture.unrelated'").get().value,"preserved");
assert.equal(count(b,"staff"),0);
for(const ack of ["lost","truncated","bad_receipt"]){
 const f=fixture();f.state.ack=ack;assert.equal((await perform(f)).status,409,ack);
 for(const table of ["staff","staff_auth","auth_bootstrap","tenant_installation_state","tenant_localization_settings","erp_ui_revisions"])assert.equal(count(f,table),1,ack+" "+table);
 f.state.ack=null;assert.equal((await perform(f)).status,409);assert.equal(count(f,"staff"),1);f.sql.close();
}
console.log("PASS installation acknowledgement: a committed result is preserved, never replayed as another administrator");
const audit=JSON.stringify(a.sql.prepare("SELECT * FROM erp_audit_logs").all());
assert.equal(audit.includes(secret)||audit.includes(body.password)||audit.includes(body.license),false);
// Support tokens are explicitly consented, narrowly scoped, hashed, revocable
// and bound to the signed license and the verified registry grant.
a.sql.exec(read("migrations/2026-11-29-tenant-support-consent.sql"));
b.sql.exec(read("migrations/2026-11-29-tenant-support-consent.sql"));
const supportAuth={...auth,getStaffSession:async env=>env.actor??null,hasPermission:(actor,key)=>actor.permissions.includes("*")||actor.permissions.includes(key),digestHex:async value=>Buffer.from(await webcrypto.subtle.digest("SHA-256",Buffer.from(value))).toString("hex")};
const support=load("app/lib/tenant-support-consent.server.ts",{"./auth.server":supportAuth,"./payment-tenant-policy.server":identity,"../server/license/verifier":verifier});
const control=new DatabaseSync(":memory:");
control.exec("CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);CREATE TABLE saas_module_grants(tenant_id TEXT,module_key TEXT,enabled INTEGER);CREATE TABLE saas_domains(tenant_id TEXT,hostname TEXT,verified_at_ms INTEGER);INSERT INTO saas_tenants VALUES('tenant-a','active');INSERT INTO saas_licenses VALUES('tenant-a',0,NULL);INSERT INTO saas_module_grants VALUES('tenant-a','support',1);INSERT INTO saas_domains VALUES('tenant-a','erp.example.test',1)");
const controlDb={prepare:q=>({bind:(...args)=>({first:async()=>control.prepare(q).get(...args)??null})})};
const admin={staffId:1,role:"super_admin",permissions:["*"],name:"Fixture",email:"admin@example.test"};
const supportEnv={...a.env,ERP_SUPPORT_MODE:"consent-diagnostics-v1",PAYMENT_POLICY_DB:controlDb,actor:admin};
const management=body=>new Request(origin+"/api/support/consent",body===undefined?{}:{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)});
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"issue",consent:true}))).status,403,"unlicensed support");
const supportLicense=await sign({...claims,allowed_modules:["dashboard","support"]});
a.sql.prepare("UPDATE tenant_installation_state SET signed_license=?").run(supportLicense);
assert.equal((await support.handleSupportConsent({...supportEnv,actor:{...admin,role:"staff"}},management())).status,403);
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"issue",consent:false}))).status,400);
const issued=await support.handleSupportConsent(supportEnv,management({action:"issue",consent:true}));
assert.equal(issued.status,201);const grant=await issued.json();
assert.match(grant.token,/^[A-Za-z0-9_-]{43}$/);
assert.ok(grant.grant.expires_at_ms>Date.now()&&grant.grant.expires_at_ms<=Date.now()+7200000);
assert.equal(a.sql.prepare("SELECT token_digest FROM tenant_support_grants").get().token_digest,await supportAuth.digestHex(grant.token));
assert.equal(JSON.stringify(a.sql.prepare("SELECT * FROM tenant_support_grants").all()).includes(grant.token),false);
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"issue",consent:true}))).status,409);
const diagnostics=()=>new Request(origin+"/api/support/consent-diagnostics",{headers:{Authorization:"Bearer "+grant.token}});
assert.equal((await support.handleSupportDiagnostics({...supportEnv,ERP_SUPPORT_MODE:undefined},diagnostics())).status,404);
assert.equal((await support.handleSupportDiagnostics(supportEnv,new Request(origin+"/api/support/consent-diagnostics?token="+grant.token))).status,403);
assert.equal((await support.handleSupportDiagnostics({...supportEnv,PAYMENT_POLICY_TENANT_ID:"tenant-b"},diagnostics())).status,403);
const diagnostic=await support.handleSupportDiagnostics(supportEnv,diagnostics());
assert.equal(diagnostic.status,200);assert.equal((await diagnostic.json()).scope,"installation.readiness");
assert.equal((await support.handleSupportDiagnostics(supportEnv,diagnostics())).status,429);
control.exec("UPDATE saas_tenants SET state='suspended'");
assert.equal((await support.handleSupportDiagnostics(supportEnv,diagnostics())).status,403);
control.exec("UPDATE saas_tenants SET state='active'");
assert.equal((await support.handleSupportConsent(supportEnv,management({action:"revoke",grant_id:grant.grant.grant_id}))).status,200);
assert.equal((await support.handleSupportDiagnostics(supportEnv,diagnostics())).status,403);
assert.equal(JSON.stringify(a.sql.prepare("SELECT * FROM erp_audit_logs").all()).includes(grant.token),false);
control.close();
for(const f of [a,b,occupied,rollback])f.sql.close();
console.log("PASS isolated first installation: signed tenant/domain/expiry, authorization, empty DB, atomic setup/rollback, durable collector defaults preserving OFF, canonical branding, concurrent claim lock, no auto-login");

const {signPackage}=await import("../apps/control-plane/isp-licenses.mjs");
const encodedPrivate=Buffer.from(await webcrypto.subtle.exportKey("pkcs8",key.privateKey)).toString("base64");
const issueMs=Date.now(),capClaims={...claims,issued_at_ms:issueMs,limits:{clients:1,routers:0,pops:1},expires_at:"lifetime"};
const tokenCap=await signPackage(capClaims,encodedPrivate);
const verifiedCap=await verifier.verifyLicense(tokenCap,publicKey,{tenantId:claims.tenant_id,origin});
assert.equal(verifiedCap.status,"active");
assert.equal((await verifier.verifyLicense(tokenCap,publicKey,{tenantId:"other",origin})).status,"invalid");
assert.equal((await verifier.verifyLicense(await signPackage({...capClaims,limits:{clients:-1,routers:0,pops:1}},encodedPrivate),publicKey,{tenantId:claims.tenant_id,origin})).status,"invalid");
const limited=fixture();assert.equal((await perform(limited,{...body,license:tokenCap})).status,201);
assert.equal(limited.sql.prepare("SELECT routers FROM tenant_signed_package_limits").get().routers,0);
for(const failure of ["ABORT","IGNORE"]){
 const f=fixture(),before=snapshot(f);f.sql.exec(`CREATE TRIGGER reject_quota BEFORE INSERT ON tenant_signed_package_limits BEGIN SELECT RAISE(${failure}${failure==="ABORT"?",'fixture rejected quota'":""}); END;`);
 assert.equal((await perform(f,{...body,license:tokenCap})).status,503);assert.equal(snapshot(f),before);f.sql.close();
}
const capturedGroups=[
 {name:"auth.installation.quota0",statements:a.batches[0]},
 {name:"auth.installation.quota1",statements:limited.batches[0]}
];
for(const group of capturedGroups)for(const statement of group.statements){assert.ok(statement.bind_count<=100);assert.ok(Buffer.byteLength(statement.sql)<=100000);}
if(process.env.ISSUE524_SQL_CAPTURE)writeFileSync(process.env.ISSUE524_SQL_CAPTURE,JSON.stringify(capturedGroups,null,2)+"\n",{mode:0o600});
limited.sql.close();preseeded.sql.close();
const quotas=new DatabaseSync(":memory:");
quotas.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY);CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY);CREATE TABLE pops(id INTEGER PRIMARY KEY);CREATE TABLE tenant_installation_state(tenant_id TEXT PRIMARY KEY,signed_license TEXT);");
quotas.exec(read("migrations/2026-11-30-signed-package-limits.sql"));
quotas.prepare("INSERT INTO tenant_installation_state VALUES(?,?)").run(claims.tenant_id,tokenCap);
const quotaDb={prepare(sql){return {bind(...v){return {run:()=>quotas.prepare(sql).run(...v)}}}}};
packageSync.packageWrite(quotaDb,claims.tenant_id,verifiedCap.claims,tokenCap).run();
quotas.exec("INSERT INTO customers DEFAULT VALUES;INSERT INTO pops DEFAULT VALUES");
for(const table of ["customers","erp_mikrotik_routers","pops"])assert.throws(()=>quotas.exec("INSERT INTO "+table+" DEFAULT VALUES"),/resource limit/);
console.log("Control-plane Ed25519 package, tenant binding and atomic client/router/POP quotas passed");
