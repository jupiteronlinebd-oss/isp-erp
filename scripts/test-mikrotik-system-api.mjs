// Execute the actual System API handlers against SQLite, including real CAS/audit triggers.
// All tokens and customer/router rows are synthetic; no network or production bindings.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {handleSystemApiKeyAdmin:adminHandler,handleSystemApiWebhook:webhook}=require('../app/lib/mikrotik-system-api.server.ts');
const origin='https://erp.example.test',session={staffId:1,role:'admin',name:'Fixture',email:'fixture@example.test',permissions:['*']};
class D1 {
  constructor(){this.sqlite=new DatabaseSync(':memory:');this.beforeBatch=null;this.failures=[];}
  prepare(sql){const db=this;let args=[];const stmt={
    bind(...values){args=values;return stmt;},
    async first(column){try{const row=db.sqlite.prepare(sql).get(...args)??null;return column&&row?row[column]:row;}catch(e){db.failures.push(String(e));throw e;}},
    async all(){try{return {results:db.sqlite.prepare(sql).all(...args),success:true,meta:{changes:0}};}catch(e){db.failures.push(String(e));throw e;}},
    async run(){try{const start=db.sqlite.prepare('SELECT total_changes() AS n').get().n;const query=db.sqlite.prepare(sql);const results=query.columns().length?query.all(...args):(query.run(...args),[]);return {results,success:true,meta:{changes:db.sqlite.prepare('SELECT total_changes() AS n').get().n-start}};}catch(e){db.failures.push(String(e));throw e;}},
  };return stmt;}
  async batch(statements){if(this.beforeBatch){const race=this.beforeBatch;this.beforeBatch=null;race();}this.sqlite.exec('BEGIN');try{const results=[];for(const q of statements)results.push(await q.run());this.sqlite.exec('COMMIT');return results;}catch(e){this.sqlite.exec('ROLLBACK');throw e;}}
  exec(sql){this.sqlite.exec(sql);}
  row(sql,...args){return this.sqlite.prepare(sql).get(...args);}
  count(table){return this.row('SELECT COUNT(*) AS n FROM '+table).n;}
}
function fixture(){
 const db=new D1();db.exec(`
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);INSERT INTO staff VALUES(1,'admin',1),(2,'staff',1),(3,'admin',0);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER,connection_mode TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(11,1,1,NULL,'router_agent'),(12,1,1,NULL,'router_agent'),(13,1,1,NULL,'router_agent');
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 INSERT INTO mikrotik_managed_routers VALUES(11,'owner_standalone'),(12,'owner_standalone'),(13,'foreign-tenant');
 CREATE TABLE mikrotik_webhook_api_keys(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,key_hash TEXT UNIQUE,is_active INTEGER DEFAULT 1,created_by_staff_id INTEGER,created_at TEXT DEFAULT (datetime('now')),last_used_at TEXT);
 CREATE TABLE mikrotik_webhook_events(event_id TEXT PRIMARY KEY,action TEXT,customer_id INTEGER,received_at TEXT DEFAULT (datetime('now')),result TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER,mikrotik_profile TEXT,expire_date TEXT,updated_at TEXT,status TEXT,billing_status TEXT);
 INSERT INTO customers VALUES(21,'fixture-user','pppoe',NULL,1,11,NULL,'2999-01-01',NULL,'active','active'),(22,'other-user','pppoe',NULL,2,12,NULL,'2999-01-01',NULL,'active','active'),(23,'foreign-user','pppoe',NULL,3,13,NULL,'2999-01-01',NULL,'active','active');
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);INSERT INTO packages VALUES(1,11),(2,12),(3,13);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER);INSERT INTO mikrotik_router_agent_tokens VALUES(11,1),(12,1),(13,1);
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER DEFAULT 1,endpoint_url TEXT,rest_username TEXT,rest_ciphertext TEXT,updated_at TEXT DEFAULT 'fixture-config',health_status TEXT,last_checked_at TEXT,last_error TEXT,latency_ms INTEGER,is_active_route INTEGER DEFAULT 0);
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT);
 CREATE TABLE router_maintenance_policies(tenant_id TEXT,router_id INTEGER,paused INTEGER,revision INTEGER,outage_delay_minutes INTEGER);
 CREATE TABLE customer_mikrotik_service_desired(customer_id INTEGER PRIMARY KEY,manual_override INTEGER,desired_enabled INTEGER);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT);INSERT INTO mikrotik_ppp_profiles VALUES(11,'fixture-profile'),(12,'other-profile');
 CREATE TABLE customer_audit_logs(customer_id INTEGER,action TEXT,changes_json TEXT);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT);
 CREATE UNIQUE INDEX fixture_pending ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,amount INTEGER);INSERT INTO invoices VALUES(1,987);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,amount INTEGER);INSERT INTO payments VALUES(1,123);
 ALTER TABLE erp_mikrotik_routers ADD COLUMN timeout_seconds INTEGER DEFAULT 10;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT DEFAULT 'Fixture router';
 ALTER TABLE erp_mikrotik_routers ADD COLUMN host TEXT DEFAULT 'router.example.test';
 ALTER TABLE erp_mikrotik_routers ADD COLUMN username TEXT DEFAULT 'fixture';
 ALTER TABLE erp_mikrotik_routers ADD COLUMN password_ciphertext TEXT DEFAULT 'fixture-cipher';
 ALTER TABLE mikrotik_router_agent_tokens ADD COLUMN last_seen_at TEXT;UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now');
 CREATE TABLE mikrotik_dispatch_locks(customer_id INTEGER PRIMARY KEY,token TEXT,expires_at TEXT);
 `);db.exec(readFileSync(new URL('../migrations/2026-11-13_customer_connection_queue.sql',import.meta.url),'utf8'));
 const env={DB:db,CACHE:{},PAYMENT_POLICY_MODE:'owner_standalone'};
 return {db,env};
}
const form=(values)=>{const f=new FormData();for(const [k,v] of Object.entries(values))f.set(k,typeof v==='string'?v:JSON.stringify(v));return f;};
const admin=(env,values,actor=session,method='POST',headers={Origin:origin})=>adminHandler(new Request(origin+'/api/mikrotik/webhook-keys',{method,headers,body:method==='GET'?undefined:form(values)}),env,actor);
const call=(env,token,body,headers={})=>webhook(new Request(origin+'/api/integrations/mikrotik/webhook',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...headers},body:JSON.stringify(body)}),env);
const parse=async(p,status,db)=>{const r=await p,b=await r.json();assert.equal(r.status,status,JSON.stringify(b)+' '+JSON.stringify(db?.failures));assert.equal(r.headers.get('cache-control'),'private, no-store');return b;};
const create=async(env,options={})=>parse(admin(env,{action:'create',name:'Synthetic integration',router_ids:[11],actions:['sync_customer','set_service','set_profile'],...options}),200,env.DB);
const sync={event_id:'same-external-id',customer_id:21,action:'sync_customer'};
{
 const {db,env}=fixture();
 await parse(admin(env,{action:'create'},session,'POST',{}),403);
 await parse(admin(env,{action:'create'},{...session,staffId:2}),403);
 await parse(admin(env,{action:'create'},{...session,staffId:3}),403);
 await parse(admin(env,{action:'create',name:'x',router_ids:[13],actions:['sync_customer']}),403);
 assert.equal(db.count('mikrotik_webhook_api_keys'),0,'foreign router rejection persists no usable key');
 const key=await create(env);assert.match(key.token,/^joshook_[0-9a-f]{64}$/);
 const stored=db.row('SELECT * FROM mikrotik_webhook_api_keys WHERE id=?',key.id);assert(!JSON.stringify(stored).includes(key.token));assert.equal(stored.key_hash.length,64);
 const list=await parse(admin(env,{},session,'GET'),200);assert.equal(list.keys.length,1);assert.deepEqual(list.keys[0].router_ids,[11]);assert(!JSON.stringify(list).includes(key.token));assert(!JSON.stringify(list).includes(stored.key_hash));
 const accepted=await parse(call(env,key.token,sync),202,db);assert.equal(accepted.router_id,11);assert.equal(db.count('mikrotik_agent_commands'),1);assert.equal(db.count('customer_audit_logs'),1);
 const duplicate=await parse(call(env,key.token,sync),200,db);assert.equal(duplicate.duplicate,true);assert.equal(db.count('customer_audit_logs'),1);
 await parse(call(env,key.token,{...sync,action:'set_service',enabled:false,expected_version:0}),409);
 await parse(call(env,key.token,{...sync,event_id:'out-of-scope',customer_id:22}),403);
 await parse(call(env,key.token,{...sync,event_id:'foreign',customer_id:23}),403);
 for(const extra of [{tenant_id:'foreign-tenant'},{router_id:12},{settings:{'mikrotik.transport.identity.v1.x':'bad'}},{action:'set_setting'}])await parse(call(env,key.token,{...sync,event_id:crypto.randomUUID(),...extra}),extra.action?400:400);
 await parse(call(env,key.token,{...sync,event_id:'x'.repeat(121)}),400);
 await parse(call(env,key.token,{...sync,event_id:'x'.repeat(20000)}),413);
 const service=await parse(call(env,key.token,{event_id:'off-request',customer_id:21,action:'set_service',enabled:false,expected_version:0}),202,db);
 assert.equal(service.version,1);assert.deepEqual({...db.row('SELECT desired_state,requested_by_staff_id,version FROM customer_connection_control WHERE customer_id=21')},{desired_state:'off',requested_by_staff_id:1,version:1});
 assert.equal(db.count('customer_connection_control_audit'),1,'real canonical request trigger records actor and version');
 await parse(call(env,key.token,{event_id:'stale-on',customer_id:21,action:'set_service',enabled:true,expected_version:0}),409);
 await parse(call(env,key.token,{event_id:'profile',customer_id:21,action:'set_profile',profile_name:'fixture-profile',expected_profile:null}),202,db);
 assert.equal(db.row('SELECT mikrotik_profile FROM customers WHERE id=21').mikrotik_profile,'fixture-profile');
 await parse(call(env,key.token,{event_id:'profile-stale',customer_id:21,action:'set_profile',profile_name:'fixture-profile',expected_profile:null}),409);
 await parse(call(env,key.token,{event_id:'profile-foreign',customer_id:21,action:'set_profile',profile_name:'other-profile',expected_profile:'fixture-profile'}),409);
 assert.equal(db.row('SELECT amount FROM invoices').amount,987);assert.equal(db.row('SELECT amount FROM payments').amount,123);assert.equal(db.row('SELECT status FROM customers WHERE id=21').status,'active');
 const second=await create(env);await parse(call(env,second.token,sync),202,db);assert.equal(db.count('mikrotik_webhook_events'),4,'same external event id is independent per API key');
 await parse(admin(env,{action:'revoke',id:key.id}),200);await parse(call(env,key.token,sync),401);
 // Legacy unscoped and foreign-scoped keys never inherit this installation's authority.
 const legacyToken='joshook_'+'a'.repeat(64),foreignToken='joshook_'+'b'.repeat(64);
 const hash=async(v)=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))).toString('hex');
 for(const [id,token] of [[99,legacyToken],[100,foreignToken]])db.sqlite.prepare('INSERT INTO mikrotik_webhook_api_keys(id,name,key_hash,created_by_staff_id) VALUES(?,?,?,1)').run(id,'Legacy or foreign fixture',await hash(token));
 db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('mikrotik.webhook-key.100',JSON.stringify({version:1,tenant_id:'foreign-tenant',router_ids:[13],actions:['sync_customer'],created_by_staff_id:1}));
 assert.equal((await parse(admin(env,{},session,'GET'),200)).keys.length,2);
 await parse(call(env,legacyToken,sync),401);await parse(call(env,foreignToken,sync),401);await parse(admin(env,{action:'revoke',id:100}),404);
 assert.equal(db.failures.length,0,JSON.stringify(db.failures));
}
for(const [label,mutate] of [
 ['key revoke',db=>db.exec('UPDATE mikrotik_webhook_api_keys SET is_active=0')],
 ['grant removal',db=>db.exec("DELETE FROM settings WHERE key LIKE 'mikrotik.webhook-key.%'")],
 ['tenant replacement',db=>db.exec("UPDATE reseller_wallet_installation SET tenant_id='changed'")],
 ['creator role revoke',db=>db.exec("UPDATE staff SET role='staff' WHERE id=1")],
 ['creator login disabled',db=>db.exec('INSERT INTO hrm_staff_account_controls VALUES(1,0)')],
 ['router foreign ownership',db=>db.exec("UPDATE mikrotik_managed_routers SET tenant_id='changed' WHERE router_id=11")],
 ['customer remap',db=>db.exec('UPDATE customers SET mikrotik_router_id=12 WHERE id=21')],
 ['customer rename',db=>db.exec("UPDATE customers SET username='changed' WHERE id=21")],
 ['device remap',db=>db.exec("INSERT INTO customer_network_devices VALUES(21,12,'active')")],
 ['duplicate PPPoE name',db=>db.exec("UPDATE customers SET username='fixture-user' WHERE id=22")],
 ['router maintenance pause',db=>db.exec("INSERT INTO router_maintenance_policies VALUES('owner_standalone',11,1,1,NULL)")],
 ['agent route disable',db=>db.exec("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled) VALUES(11,'outbound_agent',0)")],
 ['manual override',db=>db.exec('INSERT INTO customer_mikrotik_service_desired VALUES(21,1,1)')],
 ['expiry changed',db=>db.exec("UPDATE customers SET expire_date='2000-01-01' WHERE id=21")],
 ['policy changed',db=>db.exec("INSERT INTO mikrotik_sync_policy VALUES('owner_standalone',11,'{}')")],
 ]){
 const {db,env}=fixture(),key=await create(env);db.beforeBatch=()=>mutate(db);
 await parse(call(env,key.token,{event_id:label,customer_id:21,action:'set_service',enabled:true,expected_version:0}),409,db);
 for(const table of ['customer_connection_control','customer_connection_control_audit','mikrotik_webhook_events','mikrotik_agent_commands','customer_audit_logs'])assert.equal(db.count(table),0,label+' must not write '+table);
 assert.equal(db.failures.length,0,label+': '+JSON.stringify(db.failures));
}
{
 const {db,env}=fixture(),key=await create(env);
 db.exec("UPDATE customers SET expire_date='2000-01-01' WHERE id=21");
 await parse(call(env,key.token,{event_id:'expired',customer_id:21,action:'set_service',enabled:true,expected_version:0}),409,db);
 db.exec("INSERT INTO settings(key,value) VALUES('billing.customer_grace_until.21','2999-01-01')");
 await parse(call(env,key.token,{event_id:'grace',customer_id:21,action:'set_service',enabled:true,expected_version:0}),202,db);
}
{
 const {db,env}=fixture(),key=await create(env);
 db.exec("CREATE TRIGGER fixture_queue_failure BEFORE INSERT ON mikrotik_agent_commands BEGIN SELECT RAISE(ABORT,'fixture_queue_unavailable'); END");
 await parse(call(env,key.token,{event_id:'rollback',customer_id:21,action:'set_profile',profile_name:'fixture-profile',expected_profile:null}),503,db);
 for(const table of ['customer_connection_control','customer_connection_control_audit','mikrotik_webhook_events','customer_audit_logs'])assert.equal(db.count(table),0,'one failed queue write rolls back '+table);
 assert.equal(db.row('SELECT mikrotik_profile FROM customers WHERE id=21').mikrotik_profile,null,'failed profile queue rolls back customer profile');
 db.exec('DROP TRIGGER fixture_queue_failure');
 await parse(call(env,key.token,{event_id:'rollback',customer_id:21,action:'set_profile',profile_name:'fixture-profile',expected_profile:null}),202,db);
}
// Exercise the real ordered dispatcher with synthetic native transports. Its
// only substitution is the socket adapter; API authorization/CAS/queue SQL and
// every beforeWrite guard run unchanged.
const nativePath=require.resolve('../app/lib/mikrotik-native.server.ts');
const {legacyPolicy}=require('../app/lib/mikrotik-workspace.ts');
for(const scenario of ['api','api_ssl','safe-failover','ambiguous-write','revoke-before-write','remap-before-write']){
 const {db,env}=fixture(),key=await create(env),modes=[],writes=[];
 db.exec("UPDATE erp_mikrotik_routers SET connection_mode='direct_api' WHERE id=11;DELETE FROM mikrotik_router_agent_tokens WHERE router_id=11;");
 const policy=legacyPolicy([],scenario==='api_ssl'?'api_ssl':'api');
 if(['safe-failover','ambiguous-write'].includes(scenario))policy.routes.find(r=>r.key==='api_ssl').enabled=true;
 db.sqlite.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,?)').run('owner_standalone',11,JSON.stringify(policy));
 let disabled='false';
 require.cache[nativePath]={id:nativePath,filename:nativePath,loaded:true,exports:{withNativeApi:async(_env,id,work,options)=>{
   assert.equal(id,11);assert.equal(options.tenantId,'owner_standalone');modes.push(options.mode);
   if(scenario==='safe-failover'&&options.mode==='api')throw Error('fixture transport unavailable before any write');
   return work(async(path,method='GET',body)=>{
     if(method==='PATCH'){
       writes.push({mode:options.mode,path,disabled:body.disabled});disabled=body.disabled;
       if(scenario==='ambiguous-write')throw Error('fixture write may have applied before transport failure');
       return {};
     }
     if(path.startsWith('/ppp/active'))return [];
     assert(path.startsWith('/ppp/secret'));
     if(!writes.length&&scenario==='revoke-before-write')db.exec('UPDATE mikrotik_webhook_api_keys SET is_active=0');
     if(!writes.length&&scenario==='remap-before-write')db.exec('UPDATE customers SET mikrotik_router_id=12 WHERE id=21');
     return [{'.id':'*F',name:'fixture-user',service:'pppoe',profile:'fixture-profile',disabled}];
   });
 }}};
 const input={event_id:'native-'+scenario,customer_id:21,action:'set_service',enabled:false,expected_version:0};
 const failed=['ambiguous-write','revoke-before-write','remap-before-write'].includes(scenario);
 const result=await parse(call(env,key.token,input),failed?502:200,db);
 assert.equal(result.accepted,true);assert.equal(result.sync_state,failed?'failed':'synced');assert.equal(result.queued,false);
 assert.equal(db.count('mikrotik_agent_commands'),0,'direct-only service control never fabricates an Agent queue');
 if(scenario.endsWith('before-write'))assert.equal(writes.length,0,'authorization is rechecked before the remote write');
 else assert.equal(writes.length,1);
 assert.deepEqual(modes,scenario==='safe-failover'?['api','api_ssl']:[scenario==='api_ssl'?'api_ssl':'api']);
 if(!scenario.endsWith('before-write')){
   const replay=await parse(call(env,key.token,input),failed?502:200,db);assert.equal(replay.duplicate,true);assert.equal(writes.length,1,'same event never replays a successful or uncertain remote write');
 }
 assert.equal(db.failures.length,0,JSON.stringify(db.failures));
}
delete require.cache[nativePath];
console.log('PASS actual System API handlers: scoped one-time keys, tenant/router/action isolation, legacy-key denial, bounded JSON, replay conflicts, per-key event namespace, canonical service CAS/audits, profile CAS, billing/manual protection, 15 authority races, atomic rollback, API/API-SSL ordered dispatch, safe prewrite fallback, no ambiguous replay and immediate-before-write revocation/remap rejection.');
