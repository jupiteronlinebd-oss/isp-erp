import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {resolve,dirname} from 'node:path';
import {createHmac} from 'node:crypto';

// Exercise production SQL against SQLite; only authentication, SMS delivery and
// installation policy are replaced. No network, router or Cloudflare calls.
const db=new DatabaseSync(':memory:');
db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,username,mobile_number,phone,package_id,mikrotik_router_id,archived_at);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE tickets(id INTEGER PRIMARY KEY,customer_id,ticket_number,status);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes
  UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key UNIQUE,module,action,description);
 CREATE TABLE roles(id,role_key);CREATE TABLE role_permissions(role_id,permission_id,allowed);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,branch_id,pop_id,device_type,type,status);
 CREATE TABLE network_workspace_devices(device_id,tenant_id);
 CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,serial_number,learned_mac,pon_port_key,status,last_seen_at);
 CREATE TABLE nms_onu_pppoe_mappings(onu_id INTEGER PRIMARY KEY,customer_id,pppoe_username,confidence,caller_id_mac,last_confirmed_at,linked_at);
 INSERT INTO staff VALUES(1,'Owner','admin',1),(2,'Branch tech','staff',1),(3,'POP tech','staff',1),(4,'POP manager','admin',1),(5,'Unscoped staff','staff',1);
 INSERT INTO staff_branch_scopes VALUES(2,10,100);
 INSERT INTO staff_direct_pop_scopes VALUES(3,200),(4,200);
 INSERT INTO erp_mikrotik_routers VALUES(1,10,100,1),(2,NULL,200,1),(3,20,300,1);
 INSERT INTO customers VALUES(3,'Client','C-3','client3','01712345678',NULL,NULL,1,NULL),
 (4,'Direct POP','C-4','client4','01712345679',NULL,NULL,2,NULL),
 (5,'Outside','C-5','client5','01712345670',NULL,NULL,3,NULL),
 (6,'Second client','C-6','client6','01712345671',NULL,NULL,1,NULL);
 INSERT INTO network_devices VALUES(100,'Branch OLT',10,100,'olt','olt','online'),(200,'Direct OLT',NULL,200,'olt','olt','online');
 INSERT INTO nms_olt_onus VALUES(10,100,'ALCL12345678','AA:BB:CC:DD:EE:10','1/1','online',datetime('now')),
 (20,200,'ZTEG12345678','AA:BB:CC:DD:EE:20','1/2','online',datetime('now')),
 (30,100,'HWTC12345678','AA:BB:CC:DD:EE:30','1/3','online',datetime('now'));`);
for(const p of ['migrations/2026-11-30-field-dispatch.sql','migrations/2026-12-01-phase2-field-onu.sql'])db.exec(readFileSync(p,'utf8'));
let beforeBatch=null;
const DB={prepare(sql){const st=db.prepare(sql);const wrap=(...params)=>({sql,
 first:async(column)=>{const row=st.get(...params);return column?row?.[column]??null:row??null},
 run:async()=>({meta:st.run(...params)}),
 all:async()=>({results:st.all(...params),meta:{changes:db.prepare('SELECT changes() n').get().n}})});return {...wrap(),bind:wrap}},
 async batch(ops){if(beforeBatch){const hook=beforeBatch;beforeBatch=null;hook(ops)}db.exec('BEGIN');try{const rows=[];for(const op of ops)rows.push(await op.all());db.exec('COMMIT');return rows}catch(e){db.exec('ROLLBACK');throw e}}
};
let actor=1,sms='',tenant='t',feature=true,barcodeRight=true;
globalThis.__fieldTestDeps={
 './auth.server':{getStaffSession:async()=>({staffId:actor,role:db.prepare('SELECT role FROM staff WHERE id=?').get(actor).role}),
 hasPermission:(_,p)=>p!=='field.dispatch.onu.bind'||barcodeRight,currentStaffPermissions:async()=>['field.dispatch.work'],isSameOrigin:()=>true},
 './installation-identity.server':{installationTenant:async()=>tenant},
 './enterprise-controls.server':{featureEnabled:async()=>feature},
 './customer-onboarding-otp.server':{getCustomerOtpSecret:()=>'test-secret',normalizeBangladeshMobile:v=>v,
 customerOtpHmacHex:async(k,v)=>createHmac('sha256',k).update(v).digest('hex')},
 './sms':{isSmsModuleEnabled:async()=>true,sendSms:async(_,number,message)=>{sms=message.match(/code: (\d{4})\./)[1];return {success:true}}}
};
const urls=new Map();
const dataUrl=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
function source(path){
 if(urls.has(path))return urls.get(path);
 let code=stripTypeScriptTypes(readFileSync(path,'utf8'),{mode:'transform'});
 code=code.replace(/from\s+["'](\.[^"']+)["']/g,(_,key)=>{
  const dependency=globalThis.__fieldTestDeps[key];
  const url=dependency?dataUrl(Object.keys(dependency).map(name=>`export const ${name}=globalThis.__fieldTestDeps[${JSON.stringify(key)}][${JSON.stringify(name)}];`).join('\n')):source(resolve(dirname(path),key+'.ts'));
  return 'from '+JSON.stringify(url);
 });
 const url=dataUrl(code);urls.set(path,url);return url;
}
const {fieldChange,fieldBoard,fieldActor}=await import(source(resolve('app/lib/field-dispatch.server.ts')));
const {onuIdentifier}=await import(source(resolve('app/lib/device-barcode.ts')));
const request=()=>new Request('https://a.invalid',{method:'POST'});
const action=v=>fieldChange({DB},request(),v);
const reject=(v,status)=>assert.rejects(action(v),e=>e instanceof Response&&e.status===status);
async function assign(code,tech){await action({op:'assign',ref:crypto.randomUUID(),kind:'connection',customer:code,staff:tech});return db.prepare('SELECT max(id) id FROM field_dispatch_tasks').get().id}
const branchTask=await assign('C-3',2),popTask=await assign('C-4',3);
await reject({op:'assign',ref:crypto.randomUUID(),kind:'connection',customer:'C-3',staff:3},409);
await reject({op:'assign',ref:crypto.randomUUID(),kind:'connection',customer:'C-3',staff:5},409);
actor=4;assert.equal((await fieldActor({DB},request())).head,false,'direct POP admin is not tenant-wide');
assert.deepEqual((await fieldBoard({DB},request())).tasks.map(t=>t.id),[popTask]);
await reject({op:'assign',ref:crypto.randomUUID(),kind:'connection',customer:'C-3',staff:2},409);
actor=3;await reject({op:'send',task:branchTask},404);
actor=2;tenant='other';await reject({op:'send',task:branchTask},404);tenant='t';
db.exec('DELETE FROM staff_branch_scopes WHERE staff_id=2');await reject({op:'send',task:branchTask},404);await reject({op:'start'},409);
db.exec('INSERT INTO staff_branch_scopes VALUES(2,10,100)');
const {share}=await action({op:'start'}),stamp=Date.now();
const position={op:'position',latitude:22,longitude:90,accuracy:10,stamp,share};
await action(position);await action({...position,stamp:stamp+1,latitude:23});
assert.equal(db.prepare('SELECT latitude FROM field_dispatch_locations').get().latitude,22,'GPS persistence is bounded to 30 seconds');
await reject({...position,stamp:stamp-100000},400);await action({op:'stop'});await action({...position,stamp:stamp+2});
assert.equal(db.prepare('SELECT count(*) n FROM field_dispatch_locations').get().n,0);
feature=false;await reject({op:'scan_onu',task:branchTask,barcode:'ALCL12345678'},403);feature=true;
barcodeRight=false;await reject({op:'scan_onu',task:branchTask,barcode:'ALCL12345678'},403);barcodeRight=true;
await reject({op:'scan_onu',task:branchTask,barcode:'ZTEG12345678'},409);
db.exec("INSERT INTO nms_olt_onus VALUES(11,100,'ALCL12345678',NULL,'1/4','offline',datetime('now'))");
await reject({op:'scan_onu',task:branchTask,barcode:'ALCL12345678'},409);db.exec('DELETE FROM nms_olt_onus WHERE id=11');
db.exec("UPDATE nms_olt_onus SET last_seen_at=datetime('now','-16 minutes') WHERE id=10");
await reject({op:'scan_onu',task:branchTask,barcode:'ALCL12345678'},409);db.exec("UPDATE nms_olt_onus SET last_seen_at=datetime('now') WHERE id=10");
await action({op:'scan_onu',task:branchTask,barcode:'ALCL12345678'});
assert.equal(db.prepare('SELECT count(*) n FROM nms_onu_pppoe_mappings').get().n,0,'scan only stages evidence');
await action({op:'send',task:branchTask});const oldCode=sms;assert.match(oldCode,/^\d{4}$/);
await reject({op:'send',task:branchTask},429);await reject({op:'complete',task:branchTask,code:sms==='0000'?'1111':'0000'},409);
assert.equal(db.prepare('SELECT otp_attempts n FROM field_dispatch_tasks WHERE id=?').get(branchTask).n,1);
await action({op:'scan_onu',task:branchTask,barcode:'MAC:AA:BB:CC:DD:EE:10'});
await reject({op:'complete',task:branchTask,code:oldCode},409);
db.prepare('UPDATE field_dispatch_tasks SET last_send=0 WHERE id=?').run(branchTask);
await action({op:'send',task:branchTask});await action({op:'complete',task:branchTask,code:sms});
assert.equal(db.prepare('SELECT customer_id FROM nms_onu_pppoe_mappings WHERE onu_id=10').get().customer_id,3);
assert.ok(db.prepare('SELECT confirmed_at FROM field_dispatch_onu_confirmations WHERE task_id=?').get(branchTask).confirmed_at);
await reject({op:'complete',task:branchTask,code:sms},404);
feature=false;
const hiddenBoard=await fieldBoard({DB},request());
assert.equal(hiddenBoard.canBindOnu,false);
for(const task of hiddenBoard.tasks)for(const key of ['onu_id','identifier_kind','identifier_value','onu_confirmed_at'])assert.equal(task[key],null,'OFF hides stored barcode evidence');
assert.ok(db.prepare('SELECT confirmed_at FROM field_dispatch_onu_confirmations WHERE task_id=?').get(branchTask).confirmed_at,'OFF preserves stored confirmation');
feature=true;
assert.equal(db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='field.task.completed'").get().n,1);
actor=1;const raceTask=await assign('C-6',2);actor=2;
await action({op:'scan_onu',task:raceTask,barcode:'HWTC12345678'});await action({op:'send',task:raceTask});
beforeBatch=ops=>{assert.match(ops[0].sql,/completed_at=CASE/);db.exec("INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence) VALUES(30,5,'client5','manual')")};
await reject({op:'complete',task:raceTask,code:sms},409);
assert.equal(db.prepare('SELECT completed_at FROM field_dispatch_tasks WHERE id=?').get(raceTask).completed_at,null);
assert.equal(db.prepare('SELECT customer_id FROM nms_onu_pppoe_mappings WHERE onu_id=30').get().customer_id,5,'racing mapping is preserved');
await action({op:'clear_onu',task:raceTask});assert.equal(db.prepare('SELECT count(*) n FROM field_dispatch_onu_confirmations WHERE task_id=?').get(raceTask).n,0);
assert.deepEqual(onuIdentifier('SN:123456789012'),{kind:'serial',value:'123456789012'});
assert.equal(onuIdentifier('https://example.invalid/?serial=ABCDEF'),null);
console.log('PASS field dispatch: Branch/direct-POP scope, assignment and revocation, bounded GPS, barcode toggle/RBAC, unique fresh ONU, OTP binding, one-time completion and racing mapping preservation');
