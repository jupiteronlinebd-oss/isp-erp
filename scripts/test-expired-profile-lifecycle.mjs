// Actual application helpers and canonical queue with isolated SQLite.
// Synthetic router receipts are explicit; no router/provider/network IO occurs.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

globalThis.fetch=()=>{throw Error('External IO is forbidden in this fixture');};
function module(file,dependencies={}){
 const exports={};runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,require:id=>{assert.ok(Object.hasOwn(dependencies,id),'Unexpected dependency '+id);return dependencies[id];},Response,crypto,console,Date,Intl,URL});return exports;
}
const grace=module('app/lib/customer-grace.ts');
const calendar=module('app/lib/daily-billing-preflight.ts',{'./customer-grace':grace});
const identity=module('app/lib/installation-identity.server.ts',{'./payment-tenant-policy.server':{paymentPortalTenant:env=>env.tenant}});
const api=module('app/lib/expired-profile-lifecycle.server.ts',{'./installation-identity.server':identity,'./customer-grace':grace,'./daily-billing-preflight':calendar});
const connection=module('app/lib/customer-connection.server.ts',{'./customer-grace':grace,'./router-maintenance.server':{routerMaintenance:async()=>({paused:false})}});
const autoOff=module('app/lib/scheduled-auto-off.server.ts',{'./customer-grace':grace,'./daily-billing-preflight':calendar,'./customer-connection.server':connection});
const agent=readFileSync('workers/lib/mikrotik-agent.ts','utf8'),source=ts.createSourceFile('agent.ts',agent,ts.ScriptTarget.Latest,true);
const queueNode=source.statements.filter(x=>ts.isFunctionDeclaration(x)&&x.name?.text==='prepareMikrotikAgentCommand');assert.equal(queueNode.length,1);
const box={exports:{}};runInNewContext(ts.transpileModule(queueNode[0].getText(source),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,box);
const queue=box.exports.prepareMikrotikAgentCommand;
const plain=value=>JSON.parse(JSON.stringify(value));
const stats={cases:0,maxBytes:0,maxBindings:0};
function fixture({migration=true}={}){
 const sql=new DatabaseSync(':memory:'),now=Date.now(),today=calendar.dhakaCalendarDate(new Date(now));
 const yesterday=calendar.addUtcCalendarDays(today,-1),future=calendar.addUtcCalendarDays(today,30);
 sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role,is_active);
 CREATE TABLE hrm_staff_account_controls(staff_id,login_enabled,revoked_after_ms);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value);
 CREATE TABLE system_logs(level,category,message,entity_type);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username,package_id,status,billing_status,protocol_type,expire_date,archived_at,updated_at,mikrotik_router_id,mikrotik_profile,is_vip);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id,mikrotik_profile_name);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,connection_mode,branch_id,pop_id);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active,agent_version,last_seen_at);
 CREATE TABLE mikrotik_router_connection_modes(router_id,mode_key,enabled);
 CREATE TABLE mikrotik_managed_routers(router_id,tenant_id);
 CREATE TABLE mikrotik_ppp_profiles(router_id,profile_name,remote_address,rate_limit);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount,status,due_date,archived_at);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,discount_amount,payment_status);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,operation TEXT,force_password INTEGER,status TEXT,last_error TEXT,claimed_at TEXT);
 CREATE UNIQUE INDEX one_open_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
 CREATE TABLE billing_expired_access(tenant_id,router_id,profile_name,pool_name);
 CREATE TABLE billing_portal_preferences(tenant_id PRIMARY KEY,redirect_enabled);
 CREATE TABLE expired_portal_network(tenant_id PRIMARY KEY,guide_json);
 CREATE TABLE expired_portal_requests(tenant_id,customer_id,kind,state,expires_at,connection_version);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id,action,module,entity_type,entity_id,after_json);
 INSERT INTO staff VALUES(1,'super_admin',1);
 INSERT INTO packages VALUES(1,10,'base');
 INSERT INTO erp_mikrotik_routers VALUES(10,1,'router_agent',1,2),(20,1,'router_agent',1,2);
 INSERT INTO mikrotik_router_agent_tokens VALUES(10,1,'1.24',datetime('now'));
 INSERT INTO mikrotik_ppp_profiles VALUES(10,'base','normal','10M/10M'),(10,'restricted','expired-pool','64k/64k'),(10,'new-base','normal','20M/20M');
 INSERT INTO billing_expired_access VALUES('tenant-a',10,'restricted','expired-pool');
 INSERT INTO billing_portal_preferences VALUES('tenant-a',1);
 INSERT INTO settings VALUES('auto_off_grace_days','0');`);
 sql.exec(readFileSync('migrations/0011_customer_audit_logs.sql','utf8'));
 sql.exec(readFileSync('migrations/0143_mikrotik_service_state.sql','utf8'));
 sql.exec(readFileSync('migrations/2026-11-13_customer_connection_queue.sql','utf8'));
 sql.prepare("INSERT INTO customers VALUES(1,'pppoe1',1,'active','active','pppoe',?,NULL,'2026-12-01 00:00:00',10,'base',0)").run(yesterday);
 sql.prepare("INSERT INTO invoices VALUES(1,1,525,'overdue',?,NULL)").run(yesterday);
 sql.exec("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username) VALUES(1,'on','synced',7,'pppoe1'); INSERT INTO customer_mikrotik_service_desired(customer_id,desired_enabled,target_router_id,manual_override) VALUES(1,1,10,0)");
 const network=JSON.stringify({list:'expired',probe:'192.0.2.1',incoming:'80',listener:'192.0.2.2',port:'8080'});
 sql.prepare('INSERT INTO expired_portal_network VALUES(?,?)').run('tenant-a',network);
 if(migration)sql.exec(readFileSync('migrations/2026-12-08-expired-profile-lifecycle.sql','utf8'));
 let beforeBatch=null;
 const DB={prepare(text){stats.maxBytes=Math.max(stats.maxBytes,Buffer.byteLength(text));const statement=sql.prepare(text);
  const wrap=(...args)=>{stats.maxBindings=Math.max(stats.maxBindings,args.length);return {first:async()=>statement.get(...args)??null,all:async()=>({results:statement.all(...args)}),run:async()=>{
   const before=Number(sql.prepare('SELECT total_changes() n').get().n),r=statement.run(...args),after=Number(sql.prepare('SELECT total_changes() n').get().n);
   return {success:true,meta:{changes:after-before,last_row_id:Number(r.lastInsertRowid)}};
  }};};return {...wrap(),bind:wrap};},async batch(items){if(beforeBatch){const f=beforeBatch;beforeBatch=null;f();}sql.exec('BEGIN');try{const out=[];for(const s of items)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 const env={DB,tenant:'tenant-a',PAYMENT_POLICY_MODE:'owner_standalone'};
 const activation={routerId:10,profileName:'restricted',poolName:'expired-pool',enabled:true,expectedRevision:0,actorStaffId:1,networkReviewed:true,expectedNetworkGuideJson:network};
 const lease=()=>sql.prepare('SELECT * FROM customer_expired_profile_leases ORDER BY created_at_ms DESC,id DESC LIMIT 1').get();
 const customer=()=>sql.prepare(`SELECT c.*,ctrl.version control_version,ctrl.desired_state control_desired_state,ctrl.requested_pppoe_username control_username
   FROM customers c LEFT JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id WHERE c.id=1`).get();
 const financial=()=>JSON.stringify({customers:sql.prepare('SELECT * FROM customers').all(),invoices:sql.prepare('SELECT * FROM invoices').all(),payments:sql.prepare('SELECT * FROM payments').all()});
 const addCustomer=(id,vip=0)=>{
  sql.prepare("INSERT INTO customers VALUES(?,?,1,'active','active','pppoe',?,NULL,'2026-12-01 00:00:00',10,'base',?)").run(id,'pppoe'+id,yesterday,vip);
  sql.prepare("INSERT INTO invoices VALUES(?,?,525,'overdue',?,NULL)").run(id,id,yesterday);
  sql.prepare("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username) VALUES(?,'on','synced',7,?)").run(id,'pppoe'+id);
  sql.prepare('INSERT INTO customer_mikrotik_service_desired(customer_id,desired_enabled,target_router_id,manual_override) VALUES(?,1,10,0)').run(id);
 };
 const commands=()=>sql.prepare('SELECT * FROM mikrotik_agent_commands ORDER BY id').all();
 const claim=()=>{const q=sql.prepare("SELECT id FROM mikrotik_agent_commands WHERE status='pending' ORDER BY id LIMIT 1").get();assert.ok(q);sql.prepare("UPDATE mikrotik_agent_commands SET status='claimed',claimed_at=datetime('now') WHERE id=?").run(q.id);return q.id;};
 const realReceipt=(id,profile,enabled=true)=>{sql.prepare("UPDATE mikrotik_agent_commands SET status='completed' WHERE id=?").run(id);
  sql.prepare(`INSERT INTO customer_mikrotik_agent_state(customer_id,router_id,profile_name,service_enabled,connection_status,last_checked_at,last_command_id)
   VALUES(1,10,?,?,'online',datetime('now'),?) ON CONFLICT(customer_id) DO UPDATE SET profile_name=excluded.profile_name,service_enabled=excluded.service_enabled,last_command_id=excluded.last_command_id`).run(profile,+enabled,id);
  return {commandId:id,customerId:1,username:'pppoe1',profile,profileSynced:true,enabled};};
 return {sql,env,now,today,yesterday,future,network,activation,lease,customer,financial,addCustomer,commands,claim,realReceipt,setBeforeBatch:f=>{beforeBatch=f;},close:()=>sql.close()};
}
async function start(f){assert.deepEqual(plain(await api.saveExpiredProfileControl(f.env,f.activation,f.now)),{ok:true,revision:1});const r=await api.reconcileExpiredProfiles(f.env,queue,f.now);assert.equal(r.errors,0);assert.equal(r.queued,1);assert.equal(f.lease().status,'queued');return f.claim();}

{
 const f=fixture({migration:false});assert.equal(await api.expiredProfileLifecycleReady(f.env.DB),false);
 assert.deepEqual(plain(await api.expiredProfileDelivery(f.env,f.customer(),10,1,'base')),{handled:false,profile:'base'});
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue)).enabled,false);assert.equal(f.commands().length,0);f.close();stats.cases++;
}
{
 const f=fixture(),before=f.financial();assert.equal((await api.reconcileExpiredProfiles(f.env,queue)).queued,0,'no config means OFF');
 assert.equal((await api.saveExpiredProfileControl(f.env,{...f.activation,networkReviewed:false})).status,400);
 assert.equal((await api.saveExpiredProfileControl(f.env,{...f.activation,expectedNetworkGuideJson:undefined})).status,409,'review must bind the UI snapshot');
 assert.equal((await api.saveExpiredProfileControl(f.env,{...f.activation,expectedNetworkGuideJson:f.network+' '})).status,409,'stale reviewed guide rejected');
 f.sql.exec("UPDATE mikrotik_router_agent_tokens SET agent_version='1.18'");assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).status,409);
 f.sql.exec("UPDATE mikrotik_router_agent_tokens SET agent_version='1.24'");
 assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).ok,true);
 assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).status,409,'stale config revision rejected');
 f.sql.exec("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=10; DELETE FROM mikrotik_ppp_profiles; DELETE FROM expired_portal_network");
 assert.equal((await api.saveExpiredProfileControl(f.env,{...f.activation,enabled:false,expectedRevision:1,networkReviewed:false})).ok,true,'disable remains available after infrastructure disappears');
 assert.equal(f.financial(),before);f.close();stats.cases++;
}
for(const mode of ['ABORT','IGNORE']){
 const f=fixture();f.sql.exec(`CREATE TRIGGER reject_control_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(${mode}${mode==='ABORT'?',\'audit failure\'':''}); END`);
 await assert.rejects(()=>api.saveExpiredProfileControl(f.env,f.activation));assert.equal(f.sql.prepare('SELECT count(*) n FROM billing_expired_profile_controls').get().n,0);f.close();stats.cases++;
}
{
 const f=fixture(),before=f.financial(),id=await start(f);
 assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,id,'base',f.now)).profile,'restricted');
 const ack={commandId:id,customerId:1,username:'pppoe1',profile:'restricted',profileSynced:true,enabled:true};
 await api.acknowledgeExpiredProfile(f.env,10,ack,f.now);assert.equal(f.lease().status,'queued','helper alone cannot manufacture canonical router receipt');
 f.realReceipt(id,'restricted');
 for(const bad of [{...ack,profile:'base'},{...ack,profileSynced:false},{...ack,enabled:false},{...ack,commandId:id+1},{...ack,username:'other'}]){
  await api.acknowledgeExpiredProfile(f.env,10,bad,f.now);assert.equal(f.lease().status,'queued');
 }
 await api.acknowledgeExpiredProfile(f.env,20,ack,f.now);assert.equal(f.lease().status,'queued');
 await api.acknowledgeExpiredProfile(f.env,10,ack,f.now);assert.equal(f.lease().status,'restricted');
 const audits=f.sql.prepare('SELECT count(*) n FROM customer_audit_logs').get().n;await api.acknowledgeExpiredProfile(f.env,10,ack,f.now);assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_audit_logs').get().n,audits,'ACK replay does not add audit');
 f.sql.exec("INSERT INTO payments VALUES(1,1,1,400,0,'completed'); UPDATE invoices SET status='partial'");
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue,f.now+1)).queued,0);assert.equal(f.lease().status,'restricted');
 f.sql.exec("INSERT INTO payments VALUES(2,1,1,125,0,'completed'); UPDATE invoices SET status='paid'");f.sql.prepare('UPDATE customers SET expire_date=?').run(f.future);
 f.sql.exec("UPDATE customers SET mikrotik_profile='new-base'");
 const paid=f.financial();assert.equal((await api.reconcileExpiredProfiles(f.env,queue,f.now+2)).queued,1);
 assert.equal(f.lease().status,'restoring');const restore=f.claim();assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,restore,'new-base',f.now+3)).profile,'new-base');
 const restored=f.realReceipt(restore,'new-base');await api.acknowledgeExpiredProfile(f.env,10,restored,f.now+4);assert.equal(f.lease().status,'restored');
 assert.equal(f.financial(),paid,'lifecycle does not rewrite billing or customer profile');
 await api.reconcileExpiredProfiles(f.env,queue,f.now+5);assert.equal(f.commands().length,2);assert.notEqual(paid,before,'only explicit fixture payments changed financial state');f.close();stats.cases++;
}
for(const mutation of ["UPDATE customers SET is_vip=1","UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1","UPDATE customer_mikrotik_service_desired SET manual_override=1","UPDATE billing_portal_preferences SET redirect_enabled=0","UPDATE billing_expired_access SET pool_name='wrong'","UPDATE expired_portal_network SET guide_json='{}'","INSERT INTO mikrotik_managed_routers VALUES(10,'tenant-b')"]){
 const f=fixture();assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).ok,true);f.sql.exec(mutation);
 const r=await api.reconcileExpiredProfiles(f.env,queue,f.now);assert.equal(r.queued,0,mutation);assert.equal(f.commands().length,0);f.close();stats.cases++;
}
for(const mutation of ["UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1","UPDATE invoices SET status='paid'","UPDATE billing_expired_profile_controls SET enabled=0,revision=revision+1","UPDATE expired_portal_network SET guide_json='{}'"]){
 const f=fixture();const id=await start(f),snapshot=f.customer();f.setBeforeBatch(()=>f.sql.exec(mutation));
 assert.equal((await api.expiredProfileDelivery(f.env,snapshot,10,id,'base',f.now)).profile,null,'final CAS rejects '+mutation);
 assert.equal(f.lease().delivery_command_id,null);assert.equal(f.commands()[0].status,'claimed');f.close();stats.cases++;
}
for(const mode of ['ABORT','IGNORE']){
 const f=fixture();assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).ok,true);
 f.sql.exec(`CREATE TRIGGER reject_lease_audit BEFORE INSERT ON customer_audit_logs BEGIN SELECT RAISE(${mode}${mode==='ABORT'?',\'audit failure\'':''}); END`);
 const r=await api.reconcileExpiredProfiles(f.env,queue,f.now);assert.equal(r.errors,1);assert.equal(f.commands().length,0);assert.equal(f.lease(),undefined);f.close();stats.cases++;
}
{
 const f=fixture();const id=await start(f);f.sql.exec("DELETE FROM mikrotik_ppp_profiles WHERE profile_name='restricted'");
 assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,id,'base',f.now)).profile,null,'missing restricted profile never falls through to default/full access');assert.equal(f.lease().delivery_command_id,null);f.close();stats.cases++;
}
{
 const f=fixture();const id=await start(f);assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,id,'base',f.now)).profile,'restricted');
 await api.acknowledgeExpiredProfile(f.env,10,f.realReceipt(id,'restricted'),f.now);
 f.sql.exec("UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1,sync_state='pending'");
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue,f.now+1)).queued,1);const off=f.claim();
 assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,off,'base',f.now+2)).profile,'base');assert.equal(f.lease().delivery_enabled,0,'manual OFF is never replaced by ON');
 await api.acknowledgeExpiredProfile(f.env,10,f.realReceipt(off,'base',false),f.now+3);assert.equal(f.lease().status,'restored');assert.equal(f.sql.prepare('SELECT desired_state FROM customer_connection_control').get().desired_state,'off');f.close();stats.cases++;
}
{
 const f=fixture();const id=await start(f),other={...f.env,tenant:'tenant-b'};
 assert.deepEqual(plain(await api.expiredProfileDelivery(other,f.customer(),10,id,'base',f.now)),{handled:false,profile:'base'});
 assert.equal((await api.reconcileExpiredProfiles(other,queue,f.now)).queued,0);assert.equal(f.lease().status,'queued');f.close();stats.cases++;
}
// Run both actual cron helpers in production order. Restriction never synthesizes
// ON, and the pre-existing Auto OFF behavior remains for unversioned customers.
for(const versioned of [true,false]){
 const f=fixture();f.sql.exec("INSERT INTO settings VALUES('auto_off_enabled','true'),('auto_off_time_dhaka','00:05')");
 const when=new Date(f.yesterday+'T18:05:00Z');f.sql.prepare('UPDATE mikrotik_router_agent_tokens SET last_seen_at=?').run(when.toISOString().slice(0,19).replace('T',' '));
 if(!versioned)f.sql.exec('DELETE FROM customer_connection_control');
 // Activation tests real current online state; the reconciliation clock is an explicit fixture seam.
 f.sql.exec("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now')");assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).ok,true);
 f.sql.prepare('UPDATE mikrotik_router_agent_tokens SET last_seen_at=?').run(when.toISOString().slice(0,19).replace('T',' '));
 const restriction=await api.reconcileExpiredProfiles(f.env,queue,when.getTime());
 const off=await autoOff.runScheduledAutoOff(f.env.DB,when,async(db,router,id)=>{await queue(db,router,id).run();});
 assert.equal(restriction.queued,versioned?1:0);assert.equal(off.queued,versioned?0:1);assert.equal(off.errors,0);
 assert.equal(f.sql.prepare('SELECT desired_state FROM customer_connection_control').get().desired_state,versioned?'on':'off');
 assert.equal(f.commands().length,1);f.close();stats.cases++;
}
{
 const f=fixture();f.sql.prepare('UPDATE customers SET expire_date=?').run(f.today);
 await start(f);assert.equal(f.lease().status,'queued','exact expiry date with overdue bill is included');f.close();stats.cases++;
}
{
 const f=fixture();f.sql.exec('UPDATE customers SET is_vip=1');for(let i=2;i<=21;i++)f.addCustomer(i,i===21?0:1);
 assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).ok,true);
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue,f.now)).queued,0);
 assert.equal(f.sql.prepare('SELECT scan_after_customer_id n FROM billing_expired_profile_controls').get().n,20);
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue,f.now+1)).queued,1,'ineligible first page cannot starve later customers');
 assert.equal(f.lease().customer_id,21);f.close();stats.cases++;
}
{
 const f=fixture();assert.equal((await api.saveExpiredProfileControl(f.env,f.activation)).ok,true);
 // Synthetic confirmed history tests scan ordering, not physical acknowledgement.
 for(let i=1;i<=52;i++){
  if(i>1)f.addCustomer(i);
  f.sql.prepare(`INSERT INTO customer_expired_profile_leases(id,tenant_id,customer_id,router_id,username,control_version,normal_profile,policy_revision,restricted_profile,pool_name,status,created_at_ms,updated_at_ms,checked_at_ms)
   VALUES(?,'tenant-a',?,10,?,7,'base',1,'restricted','expired-pool','restricted',?,?,?)`).run('EP-scan-'+i,i,'pppoe'+i,f.now,f.now,i);
 }
 f.sql.exec("INSERT INTO payments VALUES(52,52,52,525,0,'completed')"); // status intentionally lags the completed ledger
 const r=await api.reconcileExpiredProfiles(f.env,queue,f.now+1);assert.equal(r.errors,0);assert.equal(r.queued,1);
 assert.equal(f.sql.prepare('SELECT status FROM customer_expired_profile_leases WHERE customer_id=52').get().status,'restoring','full payment is prioritized before the 50-row rotation');
 assert.equal(f.commands()[0].customer_id,52);f.close();stats.cases++;
}
for(const mode of ['legacy','wrong-control-identity','missing-normal','new-identity','old-agent']){
 const f=fixture(),id=await start(f),snapshot=f.customer();
 if(mode==='legacy')f.sql.exec('DELETE FROM customer_connection_control; UPDATE customer_mikrotik_service_desired SET manual_override=1,desired_enabled=0');
 if(mode==='wrong-control-identity')f.sql.exec("UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1,requested_pppoe_username='another-login'");
 if(mode==='missing-normal')f.sql.exec("DELETE FROM mikrotik_ppp_profiles WHERE profile_name='base'; UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1,sync_state='pending'");
 if(mode==='new-identity')f.sql.exec("UPDATE customers SET username='changed'; UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1,requested_pppoe_username='changed',sync_state='pending'");
 if(mode==='old-agent')f.sql.exec("UPDATE mikrotik_router_agent_tokens SET agent_version='1.18'; UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1,sync_state='pending'");
 if(mode==='legacy')assert.equal((await api.expiredProfileDelivery(f.env,snapshot,10,id,'base',f.now)).profile,null,'stale version cannot borrow current legacy intent');
 const delivery=await api.expiredProfileDelivery(f.env,f.customer(),10,id,'base',f.now+1);
 assert.equal(delivery.profile,['missing-normal','new-identity','old-agent'].includes(mode)?'base':null,mode);
 assert.equal(f.lease().delivery_command_id,null,'manual fallback does not invent restoration proof');
 assert.notEqual(f.lease().status,'restored');f.close();stats.cases++;
}
{
 const f=fixture(),id=await start(f);await api.expiredProfileDelivery(f.env,f.customer(),10,id,'base',f.now);
 await api.acknowledgeExpiredProfile(f.env,10,f.realReceipt(id,'restricted'),f.now);
 f.sql.exec("INSERT INTO payments VALUES(1,1,1,525,0,'completed'); UPDATE invoices SET status='paid'");
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue,f.now+1)).queued,1);const restore=f.claim();
 f.sql.exec('UPDATE customer_expired_profile_leases SET attempts=3');
 assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,restore,'base',f.now+2)).profile,null,'automated fourth attempt is blocked');
 f.sql.exec("UPDATE customer_connection_control SET version=8,desired_state='off',requested_by_staff_id=1,sync_state='pending'");
 assert.equal((await api.expiredProfileDelivery(f.env,f.customer(),10,restore,'base',f.now+3)).profile,'base','exhausted billing retries cannot veto a fresh exact staff OFF');
 assert.equal(f.lease().attempts,3);assert.equal(f.lease().status,'restoring');assert.equal(f.lease().delivery_command_id,null,'staff fallback does not claim automated restoration');
 f.close();stats.cases++;
}
{
 const f=fixture();f.sql.exec(`ALTER TABLE staff ADD COLUMN name; ALTER TABLE staff ADD COLUMN email;
  ALTER TABLE packages ADD COLUMN is_active INTEGER DEFAULT 1;
  CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id); CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
  INSERT INTO packages(id,mikrotik_router_id,mikrotik_profile_name) VALUES(2,10,'fast');
  INSERT INTO mikrotik_ppp_profiles VALUES(10,'fast','normal','50M/50M');`);
 f.sql.exec(readFileSync('migrations/2026-12-01-turbo-boost.sql','utf8'));
 const turbo=module('app/lib/turbo-boost.server.ts',{
  './auth.server':{currentStaffPermissions:async()=>['*'],digestHex:async value=>createHash('sha256').update(value).digest('hex')},
  './customer-branch-scope.server':module('app/lib/customer-branch-scope.server.ts'),
  './customer-scheduler.server':{canSchedule:()=>true,schedulerEligibility:()=>null,schedulerSnapshotKey:async()=>'snapshot',schedulerSourceAccess:async()=>({allowed:true}),
   schedulerCustomer:async()=>({...f.customer(),router_id:10,desired_state:f.customer().control_desired_state}),schedulerPackages:async()=>f.sql.prepare('SELECT * FROM packages').all()},
  './enterprise-controls.server':{featureEnabled:async()=>true},'./installation-identity.server':identity,'./expired-profile-lifecycle.server':api});
 const actor={staffId:1,role:'super_admin',name:'Owner',email:'owner@example.invalid',permissions:['*']};
 const boostId='TB-'+crypto.randomUUID(),boost=()=>f.sql.prepare('SELECT * FROM customer_turbo_boosts WHERE id=?').get(boostId);
 await turbo.createTurboBoost(f.env,actor,{id:boostId,customerId:1,packageId:2,minutes:10,snapshot:'snapshot'},queue);
 const fast=f.claim();assert.equal(await turbo.turboDeliveryProfile(f.env,f.customer(),10,fast,'base'),'fast');
 await turbo.acknowledgeTurboBoost(f.env,10,f.realReceipt(fast,'fast'));assert.equal(boost().status,'active');
 const restriction=await start(f);assert.equal(await turbo.turboDeliveryProfile(f.env,f.customer(),10,restriction,'base'),'restricted');
 assert.equal(boost().status,'restoring','boost UI no longer claims an active faster profile');
 await turbo.acknowledgeTurboBoost(f.env,10,f.realReceipt(restriction,'restricted'));
 assert.equal(f.lease().status,'restricted');assert.equal(boost().status,'restoring','restricted ACK cannot complete boost restoration');
 const n=f.commands().length;await turbo.reconcileTurboBoosts(f.env,queue);assert.equal(f.commands().length,n,'boost reconciliation cannot queue over restriction');
 f.sql.exec("INSERT INTO payments VALUES(1,1,1,525,0,'completed'); UPDATE invoices SET status='paid'");
 assert.equal((await api.reconcileExpiredProfiles(f.env,queue)).queued,1);const restore=f.claim();
 assert.equal(await turbo.turboDeliveryProfile(f.env,f.customer(),10,restore,'base'),'base');
 assert.equal(f.lease().restore_command_id,restore);assert.equal(boost().restore_command_id,restore,'both leases record the exact shared command');
 await turbo.acknowledgeTurboBoost(f.env,10,f.realReceipt(restore,'base'));
 assert.equal(f.lease().status,'restored');assert.equal(boost().status,'restored');f.close();stats.cases++;
}
assert.ok(stats.maxBytes<100000&&stats.maxBindings<=100,JSON.stringify(stats));
console.log('PASS expired profile lifecycle: explicit opt-in, exact policy/network CAS, atomic audit/queue, partial/full restoration, real receipt requirements, manual/version/tenant guards and missing-schema OFF');
console.log(JSON.stringify({...stats,syntheticRouterReceipts:true,physicalRouterExecuted:false,providerCalls:0}));
