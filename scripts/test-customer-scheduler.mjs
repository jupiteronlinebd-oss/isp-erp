#!/usr/bin/env node
// Actual scheduler, authorization and queue SQL in isolated SQLite. No router,
// gateway, production database or synthetic successful ACK is used.
import assert from 'node:assert/strict';
import {readFileSync, existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {transform} from 'esbuild';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import * as router from 'react-router';
import {renderToStaticMarkup} from 'react-dom/server';

const root=process.cwd(),context=vm.createContext({Response,Request,URL,Headers,FormData,crypto,TextEncoder,TextDecoder,Date,console,setTimeout,clearTimeout});
const modules=new Map();let renderedData=null;
const mocks={react:React,'react/jsx-runtime':jsx,'react-router':{...router,
 useLoaderData:()=>renderedData,useActionData:()=>null,useNavigation:()=>({state:'idle'}),
 Link:({to,children,...props})=>React.createElement('a',{...props,href:to},children),
 Form:({children,...props})=>React.createElement('form',props,children)} };
async function load(file){
 if(modules.has(file))return modules.get(file);
 let mock=mocks[file];
 if(path.basename(file) === 'use-ui-language.ts')mock={useUiLanguage:()=>({t:value=>value})};
 if(mock){const module=new vm.SyntheticModule(Object.keys(mock),function(){for(const [k,v] of Object.entries(mock))this.setExport(k,v);},{context,identifier:file});modules.set(file,module);return module;}
 if(file.endsWith('.json')){
  const value=JSON.parse(readFileSync(file,'utf8'));
  const module=new vm.SyntheticModule(['default'],function(){this.setExport('default',value);},{context,identifier:file});
  modules.set(file,module);return module;
 }
 let source=readFileSync(file,'utf8');
 source=file.endsWith('.tsx')?(await transform(source,{loader:'tsx',format:'esm',jsx:'automatic'})).code:stripTypeScriptTypes(source,{mode:'strip'});
 const module=new vm.SourceTextModule(source,{context,identifier:file});modules.set(file,module);
 await module.link(async(specifier,owner)=>{
  if(mocks[specifier])return load(specifier);
  const base=path.resolve(path.dirname(owner.identifier),specifier);
  return load([base,base+'.ts',base+'.tsx'].find(candidate=>existsSync(candidate))||base+'.ts');
 });return module;
}
async function namespace(file){const module=await load(path.resolve(file));if(module.status!=='evaluated')await module.evaluate();return module.namespace;}
const helper=await namespace('app/lib/customer-scheduler.server.ts');
const route=await namespace('app/routes/customer-scheduler.tsx');
const auth=await namespace('app/lib/auth.server.ts');
const layouts=await namespace('app/lib/list-layout.ts');
const token='a'.repeat(64),now=new Date(),nowSql=now.toISOString().slice(0,19).replace('T',' ');
const scheduled=new Date(now.getTime()+10*60000),when=new Date(scheduled.getTime()+60000);
const local=new Date(scheduled.getTime()+6*3600000).toISOString().slice(0,16);
const staff={staffId:100,name:'Scoped staff',email:'staff@example.invalid',role:'manager',permissions:['customers.view','customers.update','network.mikrotik.manage']};
function fixture(migrate=true,filename=':memory:'){
 const sqlite=new DatabaseSync(filename);
 sqlite.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,username TEXT,package_id INTEGER,monthly_bill REAL,status TEXT,billing_status TEXT,updated_at TEXT,protocol_type TEXT,mikrotik_router_id INTEGER,mikrotik_profile TEXT,expire_date TEXT,archived_at TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,mikrotik_router_id INTEGER,mikrotik_profile_name TEXT,is_active INTEGER DEFAULT 1);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,connection_mode TEXT,is_active INTEGER);
 CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,last_seen_at TEXT,token_hash TEXT);
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT,last_error TEXT);
 CREATE UNIQUE INDEX agent_pending ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
 CREATE TABLE customer_mikrotik_agent_state(customer_id INTEGER PRIMARY KEY,profile_name TEXT,last_command_id INTEGER);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE roles(id INTEGER PRIMARY KEY);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
 CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 CREATE TABLE package_changes(id INTEGER PRIMARY KEY,customer_id INTEGER,old_package_id INTEGER,new_package_id INTEGER,old_package_name TEXT,new_package_name TEXT,change_type TEXT,old_price REAL,new_price REAL,price_difference REAL,requested_by TEXT,staff_id INTEGER,notes TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
 CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
 CREATE TABLE erp_ui_capabilities(resource_kind TEXT,resource_key TEXT,verb TEXT,permission_id INTEGER);
 INSERT INTO erp_ui_revisions VALUES(1,'{"tables":[{"key":"clients","columns":[]},{"key":"billing","columns":[]}]}');
 INSERT INTO erp_ui_publication VALUES(1,1);
 INSERT INTO erp_mikrotik_routers VALUES(10,'North Router',1,1,'router_agent',1),(20,'South Router',2,2,'router_agent',1);
 INSERT INTO packages VALUES(1,'Basic',500,10,'basic',1),(2,'Premium',900,10,'premium',1),(3,'Foreign',700,20,'foreign',1),(4,'Missing profile',600,10,'missing',1);
 INSERT INTO mikrotik_ppp_profiles VALUES(10,'basic'),(10,'premium'),(20,'foreign');
 INSERT INTO staff VALUES(100,'Scoped staff','staff@example.invalid','manager',1),(200,'South staff','south@example.invalid','manager',1),(1,'Admin','admin@example.invalid','admin',1);
 INSERT INTO hrm_staff_account_controls VALUES(100,1,0);
 INSERT INTO roles VALUES(10);
 INSERT INTO permissions VALUES(1,'customers.view'),(2,'customers.update'),(3,'network.mikrotik.manage');
 INSERT INTO role_permissions VALUES(10,1,1),(10,2,1),(10,3,1);
 INSERT INTO staff_role_assignments VALUES(100,10),(200,10);
 INSERT INTO staff_branch_scopes VALUES(100,1,1),(200,2,2);
 INSERT INTO customers VALUES(1,'Selected Client','01700000001','selected',1,500,'inactive','active','2026-01-01','pppoe',10,'basic','2027-01-01',NULL),
 (2,'Other Branch','01700000002','other',3,700,'active','active','2026-01-01','pppoe',20,'foreign','2027-01-01',NULL);
 INSERT INTO invoices VALUES(1,1,500,'paid'); INSERT INTO payments VALUES(1,1,500,'completed');
 `);
 sqlite.exec(readFileSync('migrations/2026-11-29-tenant-log-control.sql', 'utf8'));
 sqlite.exec(readFileSync('migrations/2026-11-29-role-active-status.sql', 'utf8'));
 sqlite.exec(readFileSync('migrations/0007_customer_operations.sql','utf8'));
 sqlite.exec(readFileSync('migrations/0011_customer_audit_logs.sql','utf8'));
 sqlite.exec(readFileSync('migrations/2026-11-13_customer_connection_queue.sql','utf8'));
 sqlite.prepare('INSERT INTO mikrotik_router_agent_tokens VALUES(10,1,?,?)').run(nowSql,'unchanged-token');
 sqlite.exec("INSERT INTO customer_schedules(schedule_number,customer_id,purpose,scheduled_at,notes) VALUES('EXISTING-VISIT',1,'maintenance','2026-12-01 12:00:00','Preserved appointment')");
 sqlite.exec("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(1,'on','synced',1,'selected',100)");
 if(migrate)sqlite.exec(readFileSync('migrations/0161_customer_schedule_actions.sql','utf8'));
 const state={beforeBatch:null,queries:[],writes:0};
 function statement(sql,args=[]){return {sql,args,bind(...values){return statement(sql,values)},async first(){state.queries.push(sql);return sqlite.prepare(sql).get(...args)||null},async all(){state.queries.push(sql);return {results:sqlite.prepare(sql).all(...args)}},async run(){state.queries.push(sql);const result=sqlite.prepare(sql).run(...args);state.writes++;return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}}};}
 const db={prepare:statement,async batch(statements){if(state.beforeBatch){const f=state.beforeBatch;state.beforeBatch=null;f(sqlite);}sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const env={DB:db,CACHE:{async get(key){return key==='auth:session:'+token?JSON.stringify({staffId:100,createdAt:now.getTime()-60000}):null},async delete(){},async put(){}}};
 return {sqlite,db,env,state};
}
const count=(f,table)=>Number(f.sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n);
const rows=(f,table)=>JSON.stringify(f.sqlite.prepare('SELECT * FROM '+table+' ORDER BY id').all());
function listPolicy(f,list,id,changes){
 const items=layouts.initialItems(list).map(item=>item.id===id?{...item,...changes}:item);
 f.sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:3,revision:1,rosterVersion:4,rosterOrder:'custom',items}));
}
async function input(f,kind='status',extra={}){const customer=await helper.schedulerCustomer(f.db,staff,1);return {kind,customerId:1,scheduledAt:local,snapshotKey:await helper.schedulerSnapshotKey(customer),targetPackageId:kind==='package'?2:null,targetState:kind==='status'?'off':null,notes:'Fixture only',number:'JBD-SCH-'+crypto.randomUUID(),...extra};}
async function create(f,kind='status',extra={}){const payload=await input(f,kind,extra);const result=await helper.createCustomerSchedule(f.db,staff,payload,now);assert.equal(result.success,true,result.error);return payload;}
function onlineAtExecution(f){f.sqlite.prepare('UPDATE mikrotik_router_agent_tokens SET last_seen_at=? WHERE router_id=10').run(when.toISOString().slice(0,19).replace('T',' '));}
const req=(query='',method='GET',form=null,headers={})=>new Request('https://erp.example.invalid/customers/scheduler'+query,{method,headers:{Authorization:'Bearer '+token,...(method==='POST'?{Origin:'https://erp.example.invalid'}:{}),...headers},...(form?{body:new URLSearchParams(form)}:{})});
const unwrap=value=>value?.data??value;
async function invoke(f,request,action=false){return (action?route.action:route.loader)({request,context:{cloudflare:{env:f.env}}});}

// Additive migration and absent-schema gate; read-only opens stay useful.
{
 const f=fixture(false),before=rows(f,'customer_schedules');
 assert.equal(await helper.schedulerSchemaReady(f.db),false);
 const result=unwrap(await invoke(f,req('?customer_id=1&kind=status')));
 assert.equal(result.ready,false);assert.match(result.eligibility,/database update/);assert.equal(f.state.writes,0);
 assert.deepEqual(JSON.parse(JSON.stringify(await helper.runCustomerSchedules(f.env,when))),{checked:0,queued:0,blocked:0});
 f.sqlite.exec(readFileSync('migrations/0161_customer_schedule_actions.sql','utf8'));
 assert.equal(await helper.schedulerSchemaReady(f.db),true);
 const old=JSON.parse(before)[0],after=f.sqlite.prepare('SELECT * FROM customer_schedules WHERE id=?').get(old.id);
 for(const [key,value] of Object.entries(old))assert.equal(after[key],value,'preserves existing appointment '+key);
}
// Full route auth, exact customer binding, origin and read-only field projection.
{
 const f=fixture();
 await assert.rejects(()=>invoke(f,new Request('https://erp.example.invalid/customers/scheduler?customer_id=1&kind=status')),error=>error.status===401);
 await assert.rejects(()=>invoke(f,req('?customer_id=2&kind=status')),error=>error.status===404);
 await assert.rejects(()=>invoke(f,req('?customer_id=0&kind=status')),error=>error.status===400);
 f.sqlite.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)');
 await assert.rejects(()=>invoke(f,req('?customer_id=1&kind=status')),error=>error.status===403);
 f.sqlite.exec('DELETE FROM hrm_staff_permission_overrides');
 const view=unwrap(await invoke(f,req('?customer_id=1&kind=package&from=billing')));
 assert.equal(view.customer.id,1);assert.deepEqual(view.packages.map(pkg=>pkg.id),[1,2]);assert.equal(view.back,'/billing/list');
 assert.ok(!JSON.stringify(view).includes('unchanged-token'));
 const form={customer_id:'2',kind:'status',confirmed:'yes'};
 assert.match(unwrap(await invoke(f,req('?customer_id=1&kind=status','POST',form),true)).error,/selected customer/);
 assert.match(unwrap(await invoke(f,req('?customer_id=1&kind=status','POST',{...form,customer_id:'1'},{Origin:'https://evil.invalid'}),true)).error,/origin/);
 assert.equal(f.state.writes,0);
 renderedData=view;const html=renderToStaticMarkup(React.createElement(route.default));
 assert.match(html,/Selected Client/);assert.match(html,/Package Scheduler/);assert.match(html,/name="customer_id" value="1"/);assert.match(html,/name="confirmed"/);assert.match(html,/Asia\/Dhaka/);
 assert.ok(!html.includes('Other Branch'));
}
// Creation is intent only, idempotent by form reference, and one pending action per kind.
{
 const f=fixture(),customerBefore=rows(f,'customers'),financial=[rows(f,'invoices'),rows(f,'payments')],payload=await create(f);
 assert.equal(count(f,'mikrotik_agent_commands'),0);assert.equal(rows(f,'customers'),customerBefore);assert.equal(count(f,'customer_connection_control_audit'),1);
 assert.equal((await helper.createCustomerSchedule(f.db,staff,payload,now)).success,true);
 assert.equal((await helper.createCustomerSchedule(f.db,staff,{...payload,number:'JBD-SCH-'+crypto.randomUUID()},now)).status,409);
 assert.equal(count(f,'customer_schedules'),2);assert.equal(count(f,'customer_audit_logs'),1);
 onlineAtExecution(f);const summary=await helper.runCustomerSchedules(f.env,when);assert.equal(summary.queued,1);
 const control=f.sqlite.prepare('SELECT * FROM customer_connection_control WHERE customer_id=1').get();
 assert.equal(control.desired_state,'off');assert.equal(control.version,2);assert.equal(control.sync_state,'pending');assert.equal(control.requested_by_staff_id,100);
 assert.equal(count(f,'mikrotik_agent_commands'),1);assert.equal(count(f,'customer_connection_control_audit'),2);
 assert.equal(rows(f,'customers'),customerBefore);assert.deepEqual([rows(f,'invoices'),rows(f,'payments')],financial);
 const result=(await helper.customerScheduleRows(f.db,1,'status'))[0];assert.equal(result.result_state,'queued');assert.equal(result.router_confirmed,0);assert.ok(result.agent_command_id>0);
 assert.equal((await helper.runCustomerSchedules(f.env,when)).checked,0);assert.equal(count(f,'mikrotik_agent_commands'),1);
 const row=f.sqlite.prepare("SELECT id,version FROM customer_schedules WHERE action_kind='status'").get();
 assert.equal((await helper.cancelCustomerSchedule(f.db,staff,1,'status',row.id,row.version)).status,409);
}
// Cancellation CAS cannot cancel a different customer/version and prevents execution.
{
 const f=fixture();await create(f);const row=f.sqlite.prepare("SELECT id,version FROM customer_schedules WHERE action_kind='status'").get();
 assert.equal((await helper.cancelCustomerSchedule(f.db,staff,2,'status',row.id,row.version)).status,404);
 assert.equal((await helper.cancelCustomerSchedule(f.db,staff,1,'status',row.id,8)).status,409);
 assert.equal((await helper.cancelCustomerSchedule(f.db,staff,1,'status',row.id,row.version)).success,true);
 onlineAtExecution(f);assert.equal((await helper.runCustomerSchedules(f.env,when)).checked,0);assert.equal(count(f,'mikrotik_agent_commands'),0);
 assert.equal(f.sqlite.prepare('SELECT version FROM customer_connection_control').get().version,1);
}
// Real package history + same router profile; preserve Internet and all issued money records.
{
 const f=fixture(),financial=[rows(f,'invoices'),rows(f,'payments')],oldControl=JSON.stringify(f.sqlite.prepare('SELECT * FROM customer_connection_control').all());
 await create(f,'package');onlineAtExecution(f);assert.equal((await helper.runCustomerSchedules(f.env,when)).queued,1);
 const customer=f.sqlite.prepare('SELECT * FROM customers WHERE id=1').get();assert.equal(customer.package_id,2);assert.equal(customer.monthly_bill,900);assert.equal(customer.mikrotik_profile,'premium');
 assert.equal(customer.status,'inactive');assert.equal(customer.billing_status,'active');assert.equal(JSON.stringify(f.sqlite.prepare('SELECT * FROM customer_connection_control').all()),oldControl);
 assert.deepEqual([rows(f,'invoices'),rows(f,'payments')],financial);assert.equal(count(f,'package_changes'),1);
 assert.equal(f.sqlite.prepare('SELECT staff_id FROM package_changes').get().staff_id,100);
 const result=(await helper.customerScheduleRows(f.db,1,'package'))[0];assert.equal(result.router_confirmed,0);
 f.sqlite.prepare("UPDATE mikrotik_agent_commands SET status='completed' WHERE id=?").run(result.agent_command_id);
 assert.equal((await helper.customerScheduleRows(f.db,1,'package'))[0].router_confirmed,0,'queue completion alone is not profile proof');
 f.sqlite.prepare('INSERT INTO customer_mikrotik_agent_state VALUES(1,?,?)').run('premium',result.agent_command_id);
 assert.equal((await helper.customerScheduleRows(f.db,1,'package'))[0].router_confirmed,1);
 f.sqlite.prepare("UPDATE mikrotik_agent_commands SET last_error='Profile not applied' WHERE id=?").run(result.agent_command_id);
 assert.equal((await helper.customerScheduleRows(f.db,1,'package'))[0].router_confirmed,0);
}
// Every changed authorization, scope, state or target blocks before a router command.
for(const [name,kind,change] of [
 ['role permission revoked','status',db=>db.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)')],
 ['staff disabled','status',db=>db.exec('UPDATE staff SET is_active=0 WHERE id=100')],
 ['login disabled','status',db=>db.exec('UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=100')],
 ['staff sessions revoked','status',db=>db.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=?').run(now.getTime()+1)],
 ['scope moved','status',db=>db.exec('UPDATE staff_branch_scopes SET pop_id=2 WHERE staff_id=100')],
 ['customer archived','status',db=>db.exec("UPDATE customers SET archived_at='2026-01-01' WHERE id=1")],
 ['newer Internet intent','status',db=>db.exec("UPDATE customer_connection_control SET version=2,desired_state='off' WHERE customer_id=1")],
 ['username renamed','status',db=>db.exec("UPDATE customers SET username='renamed' WHERE id=1")],
 ['mapping moved','status',db=>db.exec('UPDATE customers SET mikrotik_router_id=20 WHERE id=1')],
 ['duplicate username','status',db=>db.exec("UPDATE customers SET username='SELECTED' WHERE id=2")],
 ['conflicting device','status',db=>db.exec("INSERT INTO customer_network_devices VALUES(1,1,20,'active')")],
 ['target price edited','package',db=>db.exec('UPDATE packages SET price=999 WHERE id=2')],
 ['target profile removed','package',db=>db.exec("DELETE FROM mikrotik_ppp_profiles WHERE profile_name='premium'")],
 ['customer monthly price edited','package',db=>db.exec('UPDATE customers SET monthly_bill=450 WHERE id=1')],
 ['outbound route disabled','status',db=>db.exec("INSERT INTO mikrotik_router_connection_modes VALUES(10,'outbound_agent',0)")]
]){
 const f=fixture();await create(f,kind);onlineAtExecution(f);change(f.sqlite);
 assert.equal((await helper.runCustomerSchedules(f.env,when)).blocked,1,name);assert.equal(count(f,'mikrotik_agent_commands'),0,name);
 assert.equal(f.sqlite.prepare("SELECT result_state FROM customer_schedules WHERE action_kind=?").get(kind).result_state,'blocked',name);
}
// Both saved source layouts and explicit action/resource grants are enforced;
// hiding a column/action without a denial remains presentation only.
for(const [list,id,kind,changes] of [
 ['clients','package-scheduler','package',{permission:'restricted.schedule'}],
 ['billing','status-scheduler','status',{resourcePermission:'restricted.schedule'}],
 ['clients','c12','package',{permission:'restricted.money'}],
 ['billing','c8','package',{permission:'restricted.package'}],
 ['billing','c17','status',{permission:'restricted.router'}]
]){
 const f=fixture(),payload=await input(f,kind);listPolicy(f,list,id,changes);
 await assert.rejects(()=>invoke(f,req('?customer_id=1&kind='+kind)),error=>error.status===403);
 assert.equal((await helper.createCustomerSchedule(f.db,staff,payload,now)).status,403);
 assert.equal(count(f,'mikrotik_agent_commands'),0);assert.equal(count(f,'customer_schedules'),1);
}
{
 const f=fixture();listPolicy(f,'clients','package-scheduler',{enabled:false});
 listPolicy(f,'billing','c11',{enabled:false,showByDefault:false});
 assert.equal((await helper.schedulerSourceAccess(f.db,staff,'package')).allowed,true);
 const view=unwrap(await invoke(f,req('?customer_id=1&kind=status')));
 for(const field of ['monthly_bill','package_id','package_name','billing_status','expire_date'])assert.equal(field in view.customer,false,'status does not expose '+field);
 f.sqlite.exec("INSERT INTO permissions VALUES(9,'ui.resource.column.clients.c12.view'); INSERT INTO erp_ui_capabilities VALUES('column','clients.c12','view',9)");
 assert.equal((await helper.schedulerSourceAccess(f.db,staff,'package')).allowed,false);
 assert.equal((await helper.schedulerSourceAccess(f.db,staff,'status')).allowed,true,'financial grant not required for status');
}
for(const race of [false,true]){
 const f=fixture();await create(f,'package');onlineAtExecution(f);
 const deny=()=>listPolicy(f,'clients','package-scheduler',{permission:'restricted.schedule'});
 if(race)f.state.beforeBatch=deny;else deny();
 assert.equal((await helper.runCustomerSchedules(f.env,when)).blocked,1);
 assert.equal(count(f,'mikrotik_agent_commands'),0);assert.equal(count(f,'package_changes'),0);
}
// Revocation while a formerly authenticated form is parsed cannot authorize a
// new schedule using a later helper timestamp.
{
 const f=fixture(),payload=await input(f);
 const form={customer_id:'1',kind:'status',intent:'create',confirmed:'yes',target_state:'off',scheduled_at:local,snapshot_key:payload.snapshotKey,schedule_number:payload.number};
 const request=req('?customer_id=1&kind=status','POST',form),read=request.formData.bind(request);
 request.formData=async()=>{f.sqlite.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=?').run(Date.now()+1);return read();};
 const result=unwrap(await invoke(f,request,true));assert.match(result.error,/Another schedule or customer change/);
 assert.equal(count(f,'customer_schedules'),1);assert.equal(count(f,'mikrotik_agent_commands'),0);
}
// A revoke/field change between reads and the write is rejected inside the transaction.
for(const [kind,change] of [['status',db=>db.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)')],['package',db=>db.exec('UPDATE customers SET monthly_bill=450 WHERE id=1')]]){
 const f=fixture();await create(f,kind);onlineAtExecution(f);f.state.beforeBatch=change;
 assert.equal((await helper.runCustomerSchedules(f.env,when)).blocked,1);assert.equal(count(f,'mikrotik_agent_commands'),0);
 assert.equal(f.sqlite.prepare('SELECT version FROM customer_connection_control').get().version,1);assert.equal(count(f,'package_changes'),0);
}
// Audit failure rolls back service/package changes, queue and schedule completion.
for(const kind of ['status','package']){
 const f=fixture();await create(f,kind);onlineAtExecution(f);
 f.sqlite.exec("CREATE TRIGGER stop_schedule_audit BEFORE INSERT ON customer_audit_logs WHEN NEW.action='customer-schedule-executed' BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
 const before=rows(f,'customers');await helper.runCustomerSchedules(f.env,when);
 assert.equal(rows(f,'customers'),before);assert.equal(count(f,'mikrotik_agent_commands'),0);assert.equal(count(f,'package_changes'),0);
 assert.equal(f.sqlite.prepare('SELECT version FROM customer_connection_control').get().version,1);
 assert.equal(f.sqlite.prepare('SELECT status FROM customer_schedules WHERE action_kind=?').get(kind).status,'scheduled');
}
// Server time parsing, delayed cron, stale Agent and bounded queries are explicit.
{
 assert.equal(helper.schedulerDate('2026-02-31T09:00',new Date('2026-02-01T00:00:00Z')),null);
 assert.equal(helper.schedulerDate('2026-11-23T12:00',new Date('2026-11-23T05:59:30Z')),null);
 assert.equal(helper.schedulerDate('2026-11-23T12:00',new Date('2026-11-23T05:55:00Z')),'2026-11-23 06:00:00');
 assert.equal(helper.schedulerDate('2027-11-23T12:00',now),null);
 const f=fixture();await create(f);onlineAtExecution(f);
 assert.equal((await helper.runCustomerSchedules(f.env,new Date(when.getTime()+20*60000))).blocked,1);assert.equal(count(f,'mikrotik_agent_commands'),0);
 const stale=fixture();await create(stale);assert.equal((await helper.runCustomerSchedules(stale.env,when)).blocked,1);
 assert.ok(f.state.queries.some(sql=>/ORDER BY scheduled_at,id LIMIT 20/.test(sql)));
}
// Effective grants used by sessions and cron retain explicit deny semantics.
{
 const f=fixture();assert.deepEqual([...await auth.currentStaffPermissions(f.db,100,'manager')].sort(),staff.permissions.slice().sort());
 f.sqlite.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)');
 assert.ok(!(await auth.currentStaffPermissions(f.db,100,'manager')).includes('network.mikrotik.manage'));
 f.sqlite.exec('UPDATE roles SET is_active=0 WHERE id=10');
 assert.deepEqual([...await auth.currentStaffPermissions(f.db,100,'manager')],[]);
 assert.deepEqual([...await auth.currentStaffPermissions(f.db,1,'admin')],['*']);
}
// The existing release gate operates only on the isolated additive scheduler
// file, checks before applying, is repeatable, and rejects conflicting schema.
{
 const directory=mkdtempSync(path.join(tmpdir(),'jupiter-scheduler-schema-'));
 try{
  const filename=path.join(directory,'fixture.sqlite'),f=fixture(false,filename);
  f.sqlite.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT UNIQUE,applied_at TEXT DEFAULT CURRENT_TIMESTAMP)');
  const original=[rows(f,'customers'),rows(f,'invoices'),rows(f,'payments')],appointment=JSON.parse(rows(f,'customer_schedules'))[0];
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const run=mode=>execFileSync(python,['scripts/white-label-release-schema.py',mode,'--local-fixture',filename],{encoding:'utf8'});
  assert.match(run('check-scheduler'),/0161_customer_schedule_actions/);
  assert.equal(await helper.schedulerSchemaReady(f.db),false,'check does not apply the migration');
  assert.match(run('apply-scheduler'),/verified/);assert.equal(await helper.schedulerSchemaReady(f.db),true);
  assert.deepEqual([rows(f,'customers'),rows(f,'invoices'),rows(f,'payments')],original);
  const migrated=f.sqlite.prepare('SELECT * FROM customer_schedules WHERE id=?').get(appointment.id);
  for(const [key,value] of Object.entries(appointment))assert.equal(migrated[key],value);
  assert.equal(count(f,'d1_migrations'),1);assert.match(run('apply-scheduler'),/0 additive or idempotent statements/);
  assert.equal(count(f,'d1_migrations'),1);
  const badFile=path.join(directory,'conflict.sqlite'),bad=fixture(false,badFile);
  bad.sqlite.exec('ALTER TABLE customer_schedules ADD COLUMN version TEXT');
  assert.throws(()=>execFileSync(python,['scripts/white-label-release-schema.py','check-scheduler','--local-fixture',badFile],{encoding:'utf8',stdio:'pipe'}),error=>/Existing column differs: customer_schedules.version/.test(String(error.stderr)));
  f.sqlite.close();bad.sqlite.close();
 }finally{rmSync(directory,{recursive:true,force:true});}
 const workflow=readFileSync('.github/workflows/github-ubuntu-deploy.yml','utf8');
 assert.match(workflow,/check-scheduler, apply-scheduler/);
 assert.match(workflow,/!endsWith\(inputs.release_schema, '-scheduler'\).*github.ref == 'refs\/heads\/main'/);
 const worker=readFileSync('workers/app.ts','utf8');
 assert.match(worker,/runCustomerSchedules\(env,new Date\(event.scheduledTime\)\)/);
 assert.match(worker,/staffPage===\"\/customers\/scheduler\".*\"customers.update\"/);
}
console.log('PASS: exact-customer scheduler route, additive schema, RBAC/scope, time validation, cancellation/CAS, transactional queue/history/audit, stale/revoked guard and truthful router status');
