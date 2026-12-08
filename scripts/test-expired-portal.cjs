// Exercise the shipping resolver, editor, customer projection and SSR against isolated tenant databases.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const Module=require("node:module");
const {DatabaseSync}=require("node:sqlite");
const esbuild=require("esbuild");
const React=require("react");
const {renderToStaticMarkup}=require("react-dom/server");
function loadPortal(){
  const exports=["app/lib/expired-portal","app/lib/expired-portal-view.server","app/lib/expired-portal-admin.server","app/lib/billing-portal.server","app/lib/expired-portal-actions.server","app/components/ExpiredPortal"];
  const contents=exports.map(p=>'export * from "./'+p+'"').join("\n")+'\nexport {action as settingsAction,loader as settingsLoader} from "./app/routes/settings.expired-access";\nexport {createStaffSession,sessionCookie,destroyStaffSession} from "./app/lib/auth.server";';
  const {outputFiles}=esbuild.buildSync({stdin:{contents,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",packages:"external",format:"cjs",jsx:"automatic",loader:{".css":"empty"}});
  const m=new Module(__filename,module);m.filename=__filename;m.paths=module.paths;m._compile(outputFiles[0].text,__filename);return m.exports;
}
function database(){
  const sql=new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(
    "CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active,role); INSERT INTO staff VALUES(1,1,'admin'); CREATE TABLE staff_branch_scopes(staff_id);"+
    "CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,name,status,archived_at); INSERT INTO pops VALUES(3,1,'POP A','active',NULL),(4,1,'POP B','active',NULL);"+
    "CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,name,status); INSERT INTO bw_resellers VALUES(5,'Reseller','active');"+
    "CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active); INSERT INTO erp_mikrotik_routers VALUES(1,1,NULL,1),(2,1,3,1);"+
    "CREATE TABLE settings(key,value); INSERT INTO settings VALUES('organization_name','Fixture ISP'); CREATE TABLE customers(id INTEGER PRIMARY KEY,mikrotik_router_id,package_id,archived_at,mobile_number,phone,username,client_code,expire_date,name,status,billing_status,protocol_type,is_vip);"+
    "INSERT INTO customers VALUES(1,1,1,NULL,'01800000001',NULL,'private-main','C1','2020-01-01','Main','active','active','pppoe',0),(2,2,1,NULL,'01800000002',NULL,'private-pop','C2','2020-01-01','POP','active','active','pppoe',0);"+
    "CREATE TABLE customer_portal_auth(customer_id,is_enabled);INSERT INTO customer_portal_auth VALUES(2,1); CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id,name); INSERT INTO packages VALUES(1,NULL,'Fiber');"+
    "CREATE TABLE customer_network_devices(customer_id,router_id,status); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount REAL,status,archived_at,due_date,paid_date); INSERT INTO invoices VALUES(1,1,100,'unpaid',NULL,'2020-01-01',NULL),(2,2,200,'unpaid',NULL,'2020-01-01',NULL);"+
    "CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id,invoice_id,payment_status,amount,discount_amount); CREATE TABLE payment_checkout_attempts(invoice_id,status);"+
    "CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms INTEGER,expiry_at_ms INTEGER); INSERT INTO payment_merchant_accounts VALUES(1,'SSLCOMMERZ',1,NULL,'live','verified',1,NULL),(2,'BKASH_PAYBILL',1,3,'live','verified',1,NULL);"+
    "CREATE TABLE payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled); INSERT INTO payment_gateway_scopes VALUES('SSLCOMMERZ',1,NULL,'customer',1),('BKASH_PAYBILL',1,3,'customer',1),('manual_send_money',1,3,'customer',1);"+
    "CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled); INSERT INTO payment_gateway_extended_scopes VALUES(2,'owner_standalone','pop_client_portal',3,NULL,1);"+
    "CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);CREATE TABLE erp_ui_publication(singleton,revision_id);"
  );
  sql.exec("CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,desired_state,sync_state,version INTEGER,requested_pppoe_username,requested_by_staff_id,requested_at,last_error,next_retry_at,retry_count); CREATE TABLE customer_mikrotik_service_desired(customer_id,manual_override);");
  const migration=fs.readFileSync("migrations/2026-11-30_public_billing_portal.sql","utf8");sql.exec(migration);sql.exec(migration);
  sql.exec("INSERT INTO billing_hosted_links VALUES('owner_standalone',1,'https://main.example.invalid/pay','https://main.example.invalid'),('owner_standalone',2,'https://pop.example.invalid/pay','https://pop.example.invalid'); INSERT INTO billing_portal_preferences VALUES('owner_standalone',1,1)");
  const DB={prepare(q){const stmt=sql.prepare(q);let args=[];return{bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args)}}}},async batch(rows){sql.exec("BEGIN");try{const results=[];for(const row of rows)results.push(await row.run());sql.exec("COMMIT");return results}catch(e){sql.exec("ROLLBACK");throw e}}};
  const CACHE={get:async k=>k.startsWith("client-auth:session:")?'{"customerId":2}':null};
  return {env:{DB,CACHE,PAYMENT_POLICY_MODE:"owner_standalone"},sql};
}
async function settingsActionChecks(p){
  const {env,sql}=database(),origin="https://portal.example.invalid";
  const fetch=globalThis.fetch;let networkCalls=0;
  globalThis.fetch=async()=>{networkCalls++;throw Error("No network request is allowed in the settings fixture")};
  try{
    sql.exec(`
      ALTER TABLE staff ADD COLUMN name TEXT;
      ALTER TABLE staff ADD COLUMN email TEXT;
      UPDATE staff SET name='Fixture global administrator',email='admin@example.invalid';
      INSERT INTO staff(id,is_active,role,name,email) VALUES(2,1,'employee','Employee with payment permissions','employee@example.invalid'),(3,1,'admin','Scoped administrator','scoped@example.invalid'),(4,1,'super_admin','Super administrator','super@example.invalid'),(5,1,'admin','Disabled login','disabled@example.invalid');
      INSERT INTO staff_branch_scopes VALUES(3);
      CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
      INSERT INTO hrm_staff_account_controls VALUES(5,0,0);
      CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER);
      CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
      CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
      CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
      CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
      INSERT INTO roles VALUES(1,1);
      INSERT INTO permissions VALUES(1,'payments.settlement.settings'),(2,'payment.configure');
      INSERT INTO role_permissions VALUES(1,1,1),(1,2,1);
      INSERT INTO staff_role_assignments VALUES(2,1);
      CREATE TABLE staff_geo_active_sessions(session_digest TEXT,staff_id INTEGER,last_verified_ms INTEGER);
      ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT;
      UPDATE erp_mikrotik_routers SET name='Fixture router '||id;
      INSERT INTO erp_mikrotik_routers VALUES(3,1,NULL,0,'Inactive router');
      CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT,remote_address TEXT,PRIMARY KEY(router_id,profile_name));
      INSERT INTO mikrotik_ppp_profiles VALUES(1,'expired-main','expired-pool'),(1,'expired-alternate','alternate-pool'),(1,'numeric-remote','192.0.2.1'),(2,'expired-pop','pop-expired-pool'),(3,'inactive-profile','inactive-pool');
      ALTER TABLE payment_merchant_accounts ADD COLUMN account_name TEXT;
      INSERT INTO billing_portal_preferences VALUES('another-tenant',0,1);
    `);
    // Only storage transports are adapted. The shipping session creation,
    // revocation, active-account and current-permission code remains intact.
    const cache=new Map(),reads=[];
    env.CACHE={
      async get(key){reads.push(key);const item=cache.get(key);return item&&item.until>Date.now()?item.value:null},
      async put(key,value,{expirationTtl}={}){cache.set(key,{value,until:expirationTtl?Date.now()+expirationTtl*1000:Infinity})},
      async delete(key){cache.delete(key)}
    };
    const tokens={};for(const id of [1,2,3,4,5])tokens[id]=await p.createStaffSession(env,id);
    const request=(form,{staff=1,origin:from=origin,method="POST"}={})=>new Request(origin+"/settings/expired-access",{
      method,headers:{...(staff?{Cookie:p.sessionCookie(tokens[staff]).split(";")[0]}:{}),...(from?{Origin:from}:{})},
      ...(method==="POST"?{body:new URLSearchParams(form)}:{})
    });
    const invoke=(form,options={},bindings={})=>p.settingsAction({request:request(form,options),params:{},context:{cloudflare:{env:{...env,...bindings}}}});
    const state=()=>Object.fromEntries(["billing_portal_preferences","billing_expired_access","billing_hosted_links","erp_audit_logs","customer_connection_control","customers","invoices","payments","billing_expired_profile_controls","customer_expired_profile_leases"].filter(table=>sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)).map(table=>[table,sql.prepare("SELECT * FROM "+table+" ORDER BY rowid").all().map(row=>({...row}))]));
    const rejected=async(form,status,options={},bindings={})=>{
      const before=state();await assert.rejects(()=>invoke(form,options,bindings),error=>error instanceof Response&&error.status===status);
      assert.deepEqual(state(),before,"Rejected settings request cannot persist settings, audit or financial/network state");
    };
    const visible={op:"visibility",lookup:"on"};
    await rejected(visible,401,{staff:0});
    await rejected(visible,403,{staff:2});
    await rejected(visible,403,{staff:3});
    await rejected(visible,401,{staff:5});
    await rejected(visible,403,{origin:"https://untrusted.example.invalid"});
    await rejected(visible,403,{origin:null});
    await rejected(visible,403,{method:"GET"});
    assert.deepEqual(await invoke(visible),{saved:true});
    assert.deepEqual(await p.billPreferences(env),{tenant:"owner_standalone",redirect:false,lookup:true});
    assert.deepEqual({...sql.prepare("SELECT * FROM billing_portal_preferences WHERE tenant_id='another-tenant'").get()},{tenant_id:"another-tenant",redirect_enabled:0,lookup_enabled:1});
    assert.deepEqual({...sql.prepare("SELECT * FROM erp_audit_logs ORDER BY rowid DESC LIMIT 1").get()},{actor_staff_id:1,action:"billing.portal.update",module:"billing",entity_type:"visibility",entity_id:"owner_standalone",after_json:'{"tenant":"owner_standalone"}'});
    assert.deepEqual(await invoke({op:"visibility",redirect:"on"},{staff:4}),{saved:true});
    assert.deepEqual(await p.billPreferences(env),{tenant:"owner_standalone",redirect:true,lookup:false});
    assert.equal(sql.prepare("SELECT actor_staff_id FROM erp_audit_logs ORDER BY rowid DESC LIMIT 1").get().actor_staff_id,4);
    assert.ok(reads.includes("auth:session:"+tokens[1]));assert.ok(reads.includes("auth:revoked:"+tokens[1]));

    const access={op:"access",router:"1",profile:"expired-main",pool:"expired-pool"};
    for(const change of [
      {router:"0"},{router:"1.5"},{router:"999"},{router:"3",profile:"inactive-profile",pool:"inactive-pool"},
      {router:"2"},{profile:"not-synchronized"},{pool:"another-pool"},{profile:"numeric-remote",pool:"192.0.2.1"}
    ])await rejected({...access,...change},400);
    await rejected(access,403,{staff:2});await rejected(access,403,{staff:3});
    assert.deepEqual(await invoke(access),{saved:true});
    assert.deepEqual({...sql.prepare("SELECT * FROM billing_expired_access").get()},{tenant_id:"owner_standalone",router_id:1,profile_name:"expired-main",pool_name:"expired-pool",radius_enabled:0,hotspot_enabled:0});
    assert.deepEqual({...sql.prepare("SELECT * FROM erp_audit_logs ORDER BY rowid DESC LIMIT 1").get()},{actor_staff_id:1,action:"billing.portal.update",module:"billing",entity_type:"access",entity_id:"1",after_json:'{"tenant":"owner_standalone"}'});
    const loaded=await p.settingsLoader({request:request({}, {method:"GET"}),params:{},context:{cloudflare:{env}}});
    assert.equal(loaded.redirect,true);assert.equal(loaded.lookup,false);
    assert.equal(loaded.automation.ready,false,"Missing optional migration keeps profile automation unavailable");
    assert.equal(loaded.profiles.some(row=>row.id===3||row.remote_address==="192.0.2.1"),false);
    assert.deepEqual(loaded.saved.map(row=>({...row})),[{router_id:1,profile_name:"expired-main",pool_name:"expired-pool",radius_enabled:0,hotspot_enabled:0}]);

    // Deliberately reject the audit insert in the isolated fixture. Both
    // settings writes must roll back, rather than silently save unaudited state.
    sql.exec("CREATE TEMP TRIGGER fixture_reject_billing_audit BEFORE INSERT ON erp_audit_logs WHEN NEW.action='billing.portal.update' BEGIN SELECT RAISE(ABORT,'fixture billing audit unavailable'); END;");
    for(const form of [visible,{...access,profile:"expired-alternate",pool:"alternate-pool"}]){
      const before=state();await assert.rejects(()=>invoke(form),/fixture billing audit unavailable/);assert.deepEqual(state(),before,"Settings write and audit are atomic");
    }
    sql.exec("DROP TRIGGER fixture_reject_billing_audit");

    const expected={tenant:"owner_standalone",router:1,profile:"expired-main",pool:"expired-pool",path:"/internet-expired"},calls=[];
    for(const [toggle,binding] of [["radius","EXPIRED_RADIUS"],["hotspot","EXPIRED_HOTSPOT"]]){
      await rejected({...access,[toggle]:"on"},409);
      const adapter={billingLanding:async input=>{calls.push({binding,input});return {ready:false}}};
      await rejected({...access,[toggle]:"on"},409,{}, {[binding]:adapter});
      assert.deepEqual(calls.at(-1),{binding,input:expected});
    }
    const ready=binding=>({billingLanding:async input=>{calls.push({binding,input});return {ready:true}}});
    const beforeCalls=calls.length;
    assert.deepEqual(await invoke({...access,radius:"on",hotspot:"on"},{},{EXPIRED_RADIUS:ready("EXPIRED_RADIUS"),EXPIRED_HOTSPOT:ready("EXPIRED_HOTSPOT")}),{saved:true});
    assert.deepEqual(calls.slice(beforeCalls),[{binding:"EXPIRED_RADIUS",input:expected},{binding:"EXPIRED_HOTSPOT",input:expected}]);
    assert.deepEqual({...sql.prepare("SELECT radius_enabled,hotspot_enabled FROM billing_expired_access").get()},{radius_enabled:1,hotspot_enabled:1});
    assert.equal(sql.prepare("SELECT count(*) AS count FROM billing_expired_access").get().count,1,"Updating a router policy preserves its single scoped row");
    assert.deepEqual(await invoke(access),{saved:true});
    assert.deepEqual({...sql.prepare("SELECT radius_enabled,hotspot_enabled FROM billing_expired_access").get()},{radius_enabled:0,hotspot_enabled:0});

    // The real settings route owns activation, not an existing saved profile.
    // Local network review is an explicit operator attestation; no router or
    // listener is contacted or reported as physically verified by this fixture.
    const automation={op:"automation",router:"1",profile:"expired-main",pool:"expired-pool",revision:"0",enabled:"on",network_reviewed:"on"};
    await rejected(automation,409);
    const guide={op:"network",list:"expired-fixture",probe:"192.0.2.10",incoming:"80",listener:"192.0.2.20",port:"8088"};
    assert.deepEqual(await invoke(guide),{saved:true});
    automation.network_snapshot=sql.prepare("SELECT guide_json FROM expired_portal_network WHERE tenant_id='owner_standalone'").get().guide_json;
    await rejected(automation,503);
    const lifecycle=fs.readFileSync("migrations/2026-12-08-expired-profile-lifecycle.sql","utf8");sql.exec(lifecycle);sql.exec(lifecycle);
    sql.exec(`
      ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT DEFAULT 'router_agent';
      CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,agent_version TEXT,last_seen_at TEXT);
      INSERT INTO mikrotik_router_agent_tokens VALUES(1,1,'1.24',datetime('now'));
      CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER);
      CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
    `);
    await rejected(automation,401,{staff:0});await rejected(automation,403,{staff:2});await rejected(automation,403,{staff:3});
    await rejected({...automation,network_reviewed:""},409);
    await rejected({...automation,network_snapshot:""},409);
    await rejected({...automation,network_snapshot:JSON.stringify({...JSON.parse(automation.network_snapshot),listener:"192.0.2.21"})},409);
    await rejected({...automation,pool:"wrong-pool"},409);
    sql.exec("UPDATE erp_mikrotik_routers SET connection_mode='direct_api' WHERE id=1");await rejected(automation,409);
    sql.exec("UPDATE erp_mikrotik_routers SET connection_mode='router_agent' WHERE id=1; UPDATE mikrotik_router_agent_tokens SET last_seen_at='2000-01-01' WHERE router_id=1");await rejected(automation,409);
    sql.exec("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now') WHERE router_id=1; INSERT INTO mikrotik_managed_routers VALUES(1,'foreign-tenant')");await rejected(automation,409);
    sql.exec("DELETE FROM mikrotik_managed_routers");
    assert.deepEqual(await invoke(automation),{saved:true});
    const enabled=sql.prepare("SELECT * FROM billing_expired_profile_controls WHERE tenant_id='owner_standalone' AND router_id=1").get();
    assert.equal(enabled.enabled,1);assert.equal(enabled.revision,1);
    const evidence=JSON.parse(sql.prepare("SELECT after_json FROM erp_audit_logs WHERE action='billing.expired-profile.control' ORDER BY rowid DESC LIMIT 1").get().after_json);
    assert.equal(evidence.network_reviewed,true);assert.equal(evidence.physical_test_performed,false);
    await rejected(automation,409);
    const enabledView=await p.settingsLoader({request:request({}, {method:"GET"}),params:{},context:{cloudflare:{env}}});
    assert.equal(enabledView.automation.ready,true);assert.equal(enabledView.automation.controls[0].enabled,1);
    assert.equal(enabledView.automation.networkSnapshot,automation.network_snapshot,"Confirmation is bound to the exact rendered network configuration");
    // The owner selects the exact expired profile separately for each router.
    // Persisting and switching router 2 must leave router 1's policy/control intact.
    const firstPolicy={...sql.prepare("SELECT * FROM billing_expired_access WHERE router_id=1").get()};
    const secondAccess={op:"access",router:"2",profile:"expired-pop",pool:"pop-expired-pool"};
    assert.deepEqual(await invoke(secondAccess),{saved:true});
    assert.deepEqual({...sql.prepare("SELECT * FROM billing_expired_access WHERE router_id=1").get()},firstPolicy);
    await rejected({...secondAccess,profile:"expired-main",pool:"expired-pool"},400);
    sql.exec("INSERT INTO mikrotik_router_agent_tokens VALUES(2,1,'1.24',datetime('now'))");
    const secondAutomation={...automation,router:"2",profile:"expired-pop",pool:"pop-expired-pool"};
    assert.deepEqual(await invoke(secondAutomation),{saved:true});
    assert.deepEqual({...sql.prepare("SELECT * FROM billing_expired_profile_controls WHERE router_id=1").get()},{...enabled});
    assert.deepEqual(await invoke({...secondAutomation,revision:"1",enabled:"",network_reviewed:""}),{saved:true});
    const perRouter=await p.settingsLoader({request:request({}, {method:"GET"}),params:{},context:{cloudflare:{env}}});
    assert.deepEqual(perRouter.saved.map(row=>[row.router_id,row.profile_name,row.pool_name]).sort((a,b)=>a[0]-b[0]),[[1,"expired-main","expired-pool"],[2,"expired-pop","pop-expired-pool"]]);
    assert.deepEqual(perRouter.automation.controls.map(row=>[row.router_id,row.enabled]),[[1,1],[2,0]],"Each router has independent profile automation");
    assert.deepEqual({...sql.prepare("SELECT * FROM billing_expired_profile_controls WHERE router_id=1").get()},{...enabled});
    console.log("PASS per-router expired profile/pool selection and independent automation: two real saved policies, wrong-router profile rejection and router 2 OFF preserving router 1 ON.");
    assert.deepEqual(await invoke({...guide,listener:"192.0.2.21"}),{saved:true});
    await rejected({...automation,revision:"1"},409);
    assert.deepEqual(["queued_count","restricted_count","restoring_count","review_count"].map(key=>enabledView.automation.controls[0][key]),[0,0,0,0]);
    const disable={...automation,revision:"1",enabled:"",network_reviewed:""};
    for(const kind of ["ABORT","IGNORE"]){
      sql.exec("CREATE TEMP TRIGGER fixture_refuse_profile_audit BEFORE INSERT ON erp_audit_logs WHEN NEW.action='billing.expired-profile.control' BEGIN SELECT RAISE("+kind+(kind==="ABORT"?",'fixture profile audit unavailable'":"")+"); END;");
      const before=state();await assert.rejects(()=>invoke(disable));assert.deepEqual(state(),before,"Missing required audit cannot persist profile activation or deactivation");
      sql.exec("DROP TRIGGER fixture_refuse_profile_audit");
    }
    // An unavailable router/profile cannot prevent disabling future execution.
    sql.exec("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=1; DELETE FROM billing_expired_access WHERE router_id=1; DELETE FROM expired_portal_network");
    assert.deepEqual(await invoke(disable),{saved:true});
    assert.equal(sql.prepare("SELECT enabled FROM billing_expired_profile_controls WHERE router_id=1").get().enabled,0);
    assert.equal(sql.prepare("SELECT count(*) n FROM customer_expired_profile_leases").get().n,0,"Saving an execution policy does not manufacture a router receipt");
    console.log("PASS actual profile automation settings: default OFF/missing migration, network attestation, Agent-only readiness, stale revision/foreign ownership denial, ABORT/IGNORE audit rollback and deactivation despite unavailable router/profile; no physical acceptance claim.");
    await p.destroyStaffSession(env,request(visible));await rejected(visible,401);
    assert.equal(sql.prepare("SELECT count(*) AS count FROM customer_connection_control").get().count,0);
    assert.equal(sql.prepare("SELECT count(*) AS count FROM payments").get().count,0);
    assert.equal(networkCalls,0);
    console.log("PASS actual expired-access settings action/loader: real staff sessions, permission and origin gates, persisted visibility, exact active synced profile/pool, atomic audit rollback and optional adapter readiness; synthetic adapters are not physical router acceptance.");
  }finally{globalThis.fetch=fetch;sql.close()}
}
(async()=>{
  const p=loadPortal(),{env,sql}=database(),request=new Request("https://portal.example.invalid/settings/expired-access");
  for(const phone of ["01712345678","+8801712345678","008801712345678"]) assert.equal(p.maskedPhone(phone),"017****5678");
  async function save(scope,t,rev=0){const f=new FormData();Object.entries({op:"template",scope,template:JSON.stringify(t),revision:String(rev)}).forEach(([k,v])=>f.set(k,v));return p.editorWrite(env,request,f,1)}
  const project=id=>p.projectPortal(env,id,false);
  const system=await project(2);
  assert.equal(system.identity.name,"Fixture ISP");assert.deepEqual(system.blocks.find(b=>b.kind==="info").items,[{label:"Total due amount",value:"200"}]);
  assert.match(JSON.stringify(system),/pop\.example/);assert.doesNotMatch(JSON.stringify(system),/main\.example|private-pop|018000/);
  const t=p.defaultTemplate();t.overrides=true;t.identity.name="Main custom";t.identity.helplines="09000000001";t.blocks.push(p.newBlock("links","links"));
  t.links=[{id:"private",label:"Tenant private",url:"https://main.example.invalid/help",enabled:true,shared:false},{id:"help",label:"Published guide",url:"https://shared.example.invalid/guide",enabled:true,shared:true}];
  await save("tenant",t);
  let v=await project(2);assert.equal(v.identity.name,"Main custom");assert.match(JSON.stringify(v),/Published guide/);assert.doesNotMatch(JSON.stringify(v),/Tenant private|09000000001|main\.example/);
  assert.match(JSON.stringify(await project(1)),/Tenant private/);assert.doesNotMatch(JSON.stringify(await project(null)),/private-main|Tenant private|09000000001/);
  const local=p.defaultTemplate();local.enabled=true;local.branding=true;local.identity.name="My POP";local.identity.helplines="09000000002";
  local.blocks=[{...p.newBlock("manual","manual"),value:"09000000003"},p.newBlock("trx","evidence"),{...p.newBlock("info","fields"),fields:["mobile"]},{...p.newBlock("notice","hidden"),en:"Removed notice",enabled:false}];
  await save("pop:3",local);v=await project(2);const html=renderToStaticMarkup(React.createElement(p.ExpiredPortal,{portal:v,preview:true}));assert.match(html,/My POP/);assert.match(html,/018\*+0002/);assert.match(html,/09000000003/);assert.doesNotMatch(html,/Removed notice|Total due|Transaction ID|private-pop|01800000002/);
  const other={...local,identity:{...local.identity,name:"Other POP"}};await save("pop:4",other);assert.doesNotMatch(JSON.stringify(await project(2)),/Other POP/);
  const res={...local,identity:{...local.identity,name:"My reseller"}};await save("reseller:5",res);
  sql.exec("INSERT INTO expired_portal_reseller_customers VALUES('owner_standalone',2,5)");assert.equal((await project(2)).identity.name,"My reseller");
  res.branding=false;await save("reseller:5",res,1);v=await project(2);assert.equal(v.identity.name,"My POP");assert.doesNotMatch(JSON.stringify(v),/09000000003|09000000002/);
  sql.exec("DELETE FROM expired_portal_reseller_customers");const f=new URLSearchParams({code:"C2",mobile:"01800000002"});
  sql.prepare("INSERT INTO billing_lookup_limits(tenant_id,window_id,digest,hits) VALUES(?,?,?,1)").run("another-tenant",0,"fixture");
  const lookup=()=>p.publicBillLookup(env,new Request("https://portal.example.invalid/billing/lookup",{method:"POST",headers:{Origin:"https://portal.example.invalid"},body:f}));
  for(const phone of ["01800000002","+880 1800 000002","008801800000002"]){
    f.set("mobile",phone);
    const response=await lookup();assert.equal(response.status,200);
    const body=await response.text();assert.match(body,/My POP/);assert.match(body,/018\*+0002/);
    assert.doesNotMatch(body,/01800000002|8801800000002/);
  }
  f.set("mobile","01800000009");assert.equal((await lookup()).status,404);
  for(let i=4;i<10;i++)await lookup();assert.equal((await lookup()).status,429);
  async function action(block,value){return p.submitPortalAction(env,new Request("https://portal.example.invalid/api/client/expired-portal",{method:"POST",headers:{Origin:"https://portal.example.invalid",Authorization:"Bearer "+"0".repeat(64)},body:new URLSearchParams({block,value})}))}
  assert.equal((await action("evidence","Ref1234")).status,201);assert.equal((await action("evidence","Ref1234")).status,409);assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,0);
  local.blocks=[{...p.newBlock("voucher","promo"),enabled:true,provider:"SAVE10",value:"10"}];await save("pop:3",local,1);
  assert.equal((await action("promo","SAVE10")).status,200);assert.equal((await action("promo","SAVE10")).status,409);assert.equal(sql.prepare("SELECT amount FROM invoices WHERE id=2").get().amount,190);
  assert.deepEqual({...sql.prepare("SELECT paid_amount,due_amount FROM invoices WHERE id=2").get()},{paid_amount:0,due_amount:190});
  local.blocks=[{...p.newBlock("grace","promise"),enabled:true,hours:2}];await save("pop:3",local,2);
  sql.exec("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username) VALUES(2,'off','synced',1,'private-pop')");
  assert.equal((await action("promise","")).status,200);assert.equal(await p.dueForPortal(env,2),false);
  sql.exec("UPDATE expired_portal_requests SET expires_at=0 WHERE kind='grace'");await p.expirePortalPromises(env);
  assert.equal(sql.prepare("SELECT desired_state FROM customer_connection_control WHERE customer_id=2").get().desired_state,"off");assert.equal((await action("promise","")).status,409);
  local.blocks=[];await save("pop:3",local,3);assert.deepEqual((await project(2)).blocks,[]);assert.equal((await action("promo","SAVE10")).status,404);
  await assert.rejects(save("pop:3",local,3),e=>e.status===409);
  t.overrides=false;await save("tenant",t,1);assert.equal((await project(2)).identity.name,"Main custom");await assert.rejects(save("pop:3",local,3),e=>e.status===409);
  assert.throws(()=>p.parseTemplate({...t,links:[{...t.links[0],url:"file:///tmp/local"}]}));
  assert.equal((await p.projectPortal(database().env,2,false)).identity.name,"Fixture ISP");
  await assert.rejects(p.projectPortal({...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"other",PAYMENT_POLICY_DB:env.DB},2,false));
  assert.equal(sql.prepare("SELECT hits FROM billing_lookup_limits WHERE tenant_id='another-tenant'").get().hits,1);
  // Voucher edits project the new invoice liability in the same transaction,
  // and never erase unexplained opening cash from a legacy invoice.
  for(const opening of [false,true]){
    const fixture=database(),template=p.defaultTemplate();
    template.blocks=[{...p.newBlock("voucher","full-voucher"),enabled:true,provider:"FULL",value:"200"}];
    const form=new FormData();Object.entries({op:"template",scope:"tenant",template:JSON.stringify(template),revision:"0"}).forEach(([key,value])=>form.set(key,value));
    await p.editorWrite(fixture.env,request,form,1);
    if(opening)fixture.sql.exec("ALTER TABLE invoices ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0;ALTER TABLE invoices ADD COLUMN due_amount REAL NOT NULL DEFAULT 0;UPDATE invoices SET paid_amount=50,due_amount=150 WHERE id=2");
    const response=await p.submitPortalAction(fixture.env,new Request("https://portal.example.invalid/api/client/expired-portal",{method:"POST",headers:{Origin:"https://portal.example.invalid",Authorization:"Bearer "+"0".repeat(64)},body:new URLSearchParams({block:"full-voucher",value:"FULL"})}));
    assert.equal(response.status,opening?409:200);
    assert.deepEqual({...fixture.sql.prepare("SELECT amount,status,paid_amount,due_amount FROM invoices WHERE id=2").get()},opening?{amount:200,status:"unpaid",paid_amount:50,due_amount:150}:{amount:0,status:"paid",paid_amount:0,due_amount:0});
    assert.equal(fixture.sql.prepare("SELECT count(*) AS n FROM payments").get().n,0);
    assert.equal(fixture.sql.prepare("SELECT count(*) AS n FROM expired_portal_requests WHERE kind='voucher'").get().n,opening?0:1);
  }
  await settingsActionChecks(p);
  console.log("PASS expired portal resolution, separate tenant databases, explicit merchant and manual scope, public proof and throttling, SSR field hiding, revisions, TrxID and voucher replay.");
})().catch(e=>{console.error(e);process.exitCode=1});
