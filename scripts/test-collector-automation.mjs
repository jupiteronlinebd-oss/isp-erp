import assert from 'node:assert/strict';
process.on('uncaughtException',async error=>{console.error(error instanceof Response?await error.text():error);console.error(error.stack??'');process.exit(1)});
import {readFileSync} from 'node:fs';
import {mkdtemp,writeFile,readFile,stat,rm,truncate} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve,dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import {createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {decryptNetworkConfigBundle,unsealNetworkConfigBundle,seal,unseal} from '../tools/disaster-recovery/archive.mjs';

// Real production SQL and authenticated object encryption; no live services.
const db=new DatabaseSync(':memory:');
db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name,email,role,is_active);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id,access_level);
 CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE scope_hardware_permissions(scope PRIMARY KEY,grants_json);
 CREATE TABLE hrm_staff_account_controls(staff_id PRIMARY KEY,login_enabled,revoked_after_ms);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,branch_id,pop_id,status,type,device_type);
 CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY,token_hash,is_active);
 CREATE TABLE nms_agent_device_map(agent_id REFERENCES nms_agent_registrations(id),device_id REFERENCES network_devices(id));
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key UNIQUE,module,action,description);
 CREATE TABLE roles(id,role_key);CREATE TABLE role_permissions(role_id,permission_id,allowed);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY);
 INSERT INTO staff VALUES(1,'Owner','owner@example.invalid','admin',1),(2,'Branch operator','branch@example.invalid','staff',1),
 (3,'POP operator','pop@example.invalid','staff',1),(4,'POP admin','pop-admin@example.invalid','admin',1),(5,'Viewer','view@example.invalid','staff',1);
 INSERT INTO staff_branch_scopes VALUES(2,10,100,'write'),(5,10,100,'read');
 INSERT INTO staff_direct_pop_scopes VALUES(3,200),(4,200);
 INSERT INTO hrm_staff_account_controls VALUES(1,1,0),(2,1,0),(3,1,0),(4,1,0),(5,1,0);
 INSERT INTO network_devices VALUES(100,'Branch OLT',10,100,'online','olt','olt'),(200,'Direct POP OLT',NULL,200,'online','olt','olt'),
 (300,'Other tenant OLT',10,100,'online','olt','olt'),(400,'Branch switch',10,100,'online','switch','switch'),(500,'Outside branch',20,300,'online','olt','olt');`);
for(const path of ['migrations/2026-12-06-network-device-workspace.sql','migrations/2026-12-07-network-vendor-profiles.sql','migrations/2026-12-01-phase2-network-backup.sql'])db.exec(readFileSync(path,'utf8'));
const config=JSON.stringify({direction:'pull',interval:60,retries:0,modes:[{key:'ssh',enabled:true}]});
for(const [id,tenant,vendor] of [[100,'t','vsol_olt'],[200,'t','bdcom_olt'],[300,'other','vsol_olt'],[400,'t','cisco'],[500,'t','vsol_olt']]){
 db.prepare('INSERT INTO network_workspace_devices VALUES(?,?,?,?,?,1,?)').run(tenant,id,vendor,'OLT',config,randomUUID());
}
const token='a'.repeat(64),otherToken='b'.repeat(64),popToken='c'.repeat(64),hash=value=>createHash('sha256').update(value).digest('hex');
for(const [id,key] of [[10,token],[20,otherToken],[30,popToken]])db.prepare('INSERT INTO nms_agent_registrations VALUES(?,?,1)').run(id,hash(key));
db.exec('INSERT INTO nms_agent_device_map VALUES(10,100),(20,100),(30,200),(10,300)');
const queries=[];let beforeStatement=null;
const before=(sql,args)=>{if(beforeStatement)beforeStatement(sql,args);};
const DB={prepare(sql){queries.push(sql);const st=db.prepare(sql);const wrap=(...args)=>({sql,
 first:async(column)=>{before(sql,args);const row=st.get(...args);return column?row?.[column]??null:row??null},
 run:async()=>{before(sql,args);return {success:true,meta:st.run(...args)};},
 all:async()=>{before(sql,args);return {success:true,results:st.all(...args),meta:{changes:db.prepare('SELECT changes() n').get().n}};}});return {...wrap(),bind:wrap}},
 async batch(ops){db.exec('BEGIN');try{const results=[];for(const op of ops)results.push(await op.all());db.exec('COMMIT');return results}catch(e){db.exec('ROLLBACK');throw e}}
};
const files=new Map();let puts=0,corrupt=false;
const BACKUPS={async put(key,bytes,metadata){puts++;files.set(key,{bytes:Uint8Array.from(bytes),metadata})},async get(key){const object=files.get(key);if(!object)return null;const bytes=Uint8Array.from(object.bytes);if(corrupt)bytes[0]^=1;return {size:bytes.length,arrayBuffer:async()=>bytes.buffer}}};
let tenant='t',feature=false,workspace=true,disabled=[];
const rights=['backup.view','backup.manage','backup.network.capture','backup.network.download','network.olt.view','network.olt.manage','network.switch.view','network.switch.manage'];
const effective=new Map([[1,['*']],[2,[...rights]],[3,[...rights]],[4,['*']],[5,['backup.view','network.olt.view','network.switch.view']]]);
const actor=id=>{const s=db.prepare('SELECT * FROM staff WHERE id=?').get(id);return {staffId:id,name:s.name,email:s.email,role:s.role,permissions:effective.get(id)}};
const hasPermission=(s,key)=>s.permissions.includes('*')||s.permissions.includes(key);
const unavailable=(status,message)=>{const response=Response.json({error:message},{status,headers:{'Cache-Control':'private, no-store'}});response.stack=new Error(message).stack;throw response};
const modules=new Map();let hardwareAccess,hardwareAllowed;
const deps={
 './auth.server':{hasPermission,currentStaffPermissions:async(_,id)=>effective.get(id),digestHex:async value=>hash(value),safeSecretEqual:(a,b)=>a===b},
 './enterprise-controls.server':{featureEnabled:async(_,id)=>id==='network_device_workspace'?workspace:id==='network_config_backup'?feature:true},
 './mikrotik-workspace.server':{unavailable,tenantForWorkspace:async()=>tenant},
 './device-workspace.server':{deviceContext:async(_,s)=>{if(!workspace)unavailable(404,'Workspace off');const access=await hardwareAccess(DB,s);return {tenant,actor:s,access,disabled,
  grant:(family,op,place)=>!disabled.includes('family.'+family)&&hardwareAllowed(access,family+'.'+op,place?.branch_id,place?.pop_id)&&(access.head||hasPermission(s,'network.'+family+'.'+(op==='view'?'view':'manage')))}}}
};
function load(path){
 if(modules.has(path))return modules.get(path);
 const exports={};modules.set(path,exports);
 const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 vm.runInNewContext(code,{exports,Response,Request,URL,crypto,TextEncoder,TextDecoder,Uint8Array,atob,btoa,console,Date,JSON,
  require:key=>deps[key]??load(resolve(dirname(path),key+'.ts'))},{filename:path});
 return exports;
}
hardwareAccess=load(resolve('app/lib/hardware-permissions.server.ts')).hardwareAccess;
hardwareAllowed=load(resolve('app/lib/hardware-permissions.ts')).hardwareAllowed;
const service=load(resolve('app/lib/network-config-backup.server.ts')),collector=load(resolve('app/lib/device-collector.server.ts'));
const env={DB,BACKUPS,BACKUP_ENCRYPTION_KEY:'12'.repeat(32)};
const act=(s,body)=>service.networkBackupAction(env,actor(s),body);
const fail=(promise,status)=>assert.rejects(promise,e=>e instanceof Response&&e.status===status);
const reply=async promise=>{const response=await promise;assert.equal(response.status,200,await response.clone().text());return response.json()};
const post=(body,key=token,method='POST')=>collector.collectorTasks(new Request('https://erp.example.invalid/api/network/devices/collector',{
 method,headers:{...(key?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify(body)}:{})}),env);
const request=async(deviceId,staff=1)=>{const id=randomUUID();await reply(act(staff,{intent:'network-request',request_id:id,device_id:deviceId}));return id};
const age=(id)=>db.prepare('UPDATE network_config_backup_requests SET requested_ms=? WHERE device_id=?').run(Date.now()-301000,id);
const profile=async(vendor,extra={})=>{const old=db.prepare('SELECT revision FROM network_config_backup_profiles WHERE tenant_id=? AND vendor_key=?').get(tenant,vendor);return reply(act(1,{intent:'network-profile',vendor_key:vendor,enabled:true,source_kind:'manual',file_format:'text',adapter_key:'',max_bytes:1024,revision:old?.revision??0,...extra}))};
const encoded=Buffer.from('hostname fixture-device\ninterface uplink\n').toString('base64');

// Add the real migration to the same SQL/encryption/collector fixture. Transport
// fetches below are isolated stubs; no network request or message is sent.
db.exec(`CREATE TABLE branches(id INTEGER PRIMARY KEY,name);CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,name);
 INSERT INTO branches VALUES(10,'Fixture branch');INSERT INTO pops VALUES(100,10,'Fixture POP'),(200,NULL,'Other POP');
 CREATE TABLE collector_hosts(tenant_id TEXT,id TEXT,name,pop_id INTEGER,enabled INTEGER,token_hash TEXT,last_seen_at TEXT,PRIMARY KEY(tenant_id,id));
 CREATE TABLE nms_splitters(id INTEGER PRIMARY KEY);CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 UPDATE staff SET role='super_admin' WHERE id=1;`);
const nmsSchema=readFileSync('migrations/0144_nms_runtime_schema.sql','utf8');
db.exec(nmsSchema.slice(nmsSchema.indexOf('CREATE TABLE IF NOT EXISTS nms_alert_rules'),nmsSchema.indexOf('CREATE TABLE IF NOT EXISTS nms_audit_logs')));
db.exec(readFileSync('migrations/2026-12-02-collector-automation.sql','utf8'));
db.exec(readFileSync('migrations/2026-12-02-collector-automation.sql','utf8'));
Object.assign(env,{PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_TENANT_ID:'t',PAYMENT_POLICY_DB:{},ERP_FROZEN_V7_INGEST_MODE:'opt-in-v1',ERP_FROZEN_V7_INGEST_ORIGIN:'https://fixture.invalid'});
deps['./installation-identity.server']={installationTenant:async e=>{if(e.PAYMENT_POLICY_TENANT_ID!==tenant)unavailable(403,'Installation mismatch');return tenant;}};
deps['../../app/lib/auth.server']=deps['./auth.server'];
deps['../../app/lib/payment-tenant-policy.server']={paymentPortalTenant:e=>e.PAYMENT_POLICY_TENANT_ID};
deps['../../app/lib/device-workspace.server']=deps['./device-workspace.server'];
deps['./mikrotik-agent']={};
const automationAuth=load(resolve('app/lib/collector-automation-auth.server.ts'));
deps['../../app/lib/collector-automation-auth.server']=automationAuth;
const schedules=load(resolve('app/lib/network-backup-schedule.server.ts'));
const hostAlerts=load(resolve('app/lib/collector-offline-alerts.server.ts'));
const policy=load(resolve('app/lib/collector-policy.server.ts'));
const frozen=load(resolve('workers/lib/mikrotik-frozen-ingest.ts'));
const now=Date.now(),owner=actor(1);
assert.equal((await schedules.backupScheduleBoard(env,owner)).available,false);
assert.deepEqual(JSON.parse(JSON.stringify(await schedules.runNetworkBackupSchedules(env,now))),{checked:0,queued:0,skipped:0,review:0});
assert.equal((await hostAlerts.collectorAlertBoard(env,owner)).enabled,false);
assert.equal(db.prepare('SELECT count(*) n FROM network_config_backup_schedules').get().n,0);
feature=true;
await reply(act(1,{intent:'network-budget',budget_bytes:128*1024*1024}));
await profile('vsol_olt',{source_kind:'collector',adapter_key:'readonly_text_v1'});
await profile('cisco',{source_kind:'collector',adapter_key:'readonly_json_v1',file_format:'json'});
const scheduleInput=(device_id,extra={})=>({operation:'backup-schedule',family:'device',device_id,enabled:true,interval_minutes:60,respect_collection_pause:true,revision:0,...extra});
await fail(schedules.saveBackupSchedule(env,owner,scheduleInput(100),now),409);
await fail(schedules.saveBackupSchedule(env,actor(2),scheduleInput(100),now),403);
await fail(schedules.saveBackupSchedule(env,owner,scheduleInput(300),now),409);
async function verifyCapture(id,adapter,content){
 age(id);const captureId=await request(id,1);
 const lease=(await reply(post({op:'backup_poll',device_id:id,adapters:[adapter]}))).task;
 assert.equal(lease.id,captureId);
 await reply(post({op:'backup_upload',device_id:id,request_id:captureId,lease:lease.lease,content_base64:content}));
 return captureId;
}
db.exec('INSERT INTO nms_agent_device_map VALUES(10,400)');
await verifyCapture(100,'readonly_text_v1',encoded);
await verifyCapture(400,'readonly_json_v1',Buffer.from('{"hostname":"fixture-switch"}').toString('base64'));
const eligible=await schedules.backupScheduleBoard(env,owner);
assert.deepEqual(Array.from(eligible.devices,d=>d.device_id).sort(),[100,400]);
await fail(schedules.saveBackupSchedule({...env,BACKUPS:undefined},owner,scheduleInput(100),now),409);
await schedules.saveBackupSchedule(env,owner,scheduleInput(100),now);
await schedules.saveBackupSchedule(env,owner,scheduleInput(400),now);
const scheduleAudit=()=>db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='network.backup.schedule'").get().n;
const priorAudits=scheduleAudit();await fail(schedules.saveBackupSchedule(env,owner,scheduleInput(100),now),409);assert.equal(scheduleAudit(),priorAudits);
const firstDue=now+3600000;age(100);age(400);
const firstRun=await schedules.runNetworkBackupSchedules(env,firstDue);assert.equal(firstRun.queued,2);
const scheduledRows=db.prepare('SELECT * FROM network_config_backup_schedule_runs ORDER BY device_id').all();
assert.ok(scheduledRows.every(r=>r.id===r.capture_id&&r.status==='queued'));
assert.equal((await schedules.runNetworkBackupSchedules(env,firstDue)).checked,0,'Same cron never replays the capture request');
// Queue authorization is rechecked at execution, not only at the cron precheck.
const automaticOlt=scheduledRows.find(r=>r.device_id===100).id;
const pause=()=>db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,NULL)').run(policy.collectorControlKey,JSON.stringify({...policy.collectorControlDefaults(),enabled:false}));
const resume=()=>db.prepare('DELETE FROM settings WHERE key=?').run(policy.collectorControlKey);
const pollOlt=()=>reply(post({op:'backup_poll',device_id:100,adapters:['readonly_text_v1']}));
pause();assert.equal((await pollOlt()).task,null,'Queued automatic capture cannot start after master OFF');
resume();
for(const key of [policy.collectorDevicePrefix+'device.100',policy.collectorDevicePrefix+'collector.10']){
 db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,NULL)').run(key,'0');assert.equal((await pollOlt()).task,null,'Automatic capture respects device/collector OFF');db.prepare('DELETE FROM settings WHERE key=?').run(key);
}
db.exec('UPDATE network_config_backup_schedules SET enabled=0 WHERE device_id=100');assert.equal((await pollOlt()).task,null);db.exec('UPDATE network_config_backup_schedules SET enabled=1,revision=revision+1 WHERE device_id=100');assert.equal((await pollOlt()).task,null,'Edited schedules do not execute the previous revision');db.exec('UPDATE network_config_backup_schedules SET revision=revision-1 WHERE device_id=100');
db.exec("INSERT INTO staff_branch_scopes VALUES(1,10,100,'write')");assert.equal((await pollOlt()).task,null);db.exec('DELETE FROM staff_branch_scopes WHERE staff_id=1');
const automaticLease=(await pollOlt()).task;assert.equal(automaticLease.id,automaticOlt);
pause();const beforePausedUpload=puts;assert.equal((await post({op:'backup_upload',device_id:100,request_id:automaticOlt,lease:automaticLease.lease,content_base64:encoded})).status,409);assert.equal(puts,beforePausedUpload,'Pause prevents a new automatic receiving claim');resume();
await reply(post({op:'backup_upload',device_id:100,request_id:automaticOlt,lease:automaticLease.lease,content_base64:encoded}));
pause();age(100);const manualDuringPause=await request(100);const manualLease=(await pollOlt()).task;
assert.equal(manualLease.id,manualDuringPause,'An explicit manual capture remains available while paused');
await reply(post({op:'backup_upload',device_id:100,request_id:manualDuringPause,lease:manualLease.lease,content_base64:encoded}));resume();
for(const row of scheduledRows){const r=db.prepare('SELECT status,requested_by,source_kind FROM network_config_backup_requests WHERE id=?').get(row.id);assert.equal(r.status,row.device_id===100?'completed':'pending');assert.equal(r.requested_by,1);assert.equal(r.source_kind,'collector');if(r.status==='pending')await reply(act(1,{intent:'network-cancel',request_id:row.id}));}
const dueAgain=async(ms)=>{age(100);age(400);db.prepare('UPDATE network_config_backup_schedules SET next_due_ms=?').run(ms);return schedules.runNetworkBackupSchedules(env,ms)};
// Change policy after eligibility but immediately before the final queue write.
db.exec('UPDATE network_config_backup_schedules SET enabled=0 WHERE device_id=400');
for(const change of ['pause','revision']){
 let raced=false;const count=db.prepare('SELECT count(*) n FROM network_config_backup_requests').get().n;
 beforeStatement=(sql)=>{if(!sql.includes('INSERT OR IGNORE INTO network_config_backup_requests'))return;beforeStatement=null;raced=true;
  if(change==='pause')pause();else db.exec('UPDATE network_config_backup_schedules SET enabled=0,revision=revision+1 WHERE device_id=100');};
 assert.equal((await dueAgain(firstDue+1800000+(change==='revision'?1:0))).queued,0);assert.ok(raced);assert.equal(db.prepare('SELECT count(*) n FROM network_config_backup_requests').get().n,count,'No queue row is inserted after policy changes');
 resume();db.exec('UPDATE network_config_backup_schedules SET enabled=1 WHERE device_id=100');
}
db.exec('UPDATE network_config_backup_schedules SET enabled=1 WHERE device_id=400');
db.prepare('INSERT INTO settings VALUES(?,?,NULL)').run(policy.collectorControlKey,JSON.stringify({...policy.collectorControlDefaults(),enabled:false}));
assert.equal((await dueAgain(firstDue+3600000)).queued,0);
assert.ok(db.prepare("SELECT count(*) n FROM network_config_backup_schedule_runs WHERE error_code='collection_paused'").get().n>=2);
db.prepare('DELETE FROM settings WHERE key=?').run(policy.collectorControlKey);
db.prepare('INSERT INTO settings VALUES(?,?,NULL)').run(policy.collectorDevicePrefix+'device.100','0');
db.prepare('UPDATE network_config_backup_schedules SET enabled=0 WHERE device_id=400').run();
assert.equal((await dueAgain(firstDue+7200000)).queued,0);db.prepare('DELETE FROM settings WHERE key=?').run(policy.collectorDevicePrefix+'device.100');
db.exec('UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=1');
assert.equal((await dueAgain(firstDue+10800000)).queued,0);db.exec('UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=1');
db.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=1').run(now);
assert.equal((await dueAgain(firstDue+14400000)).queued,0);db.exec('UPDATE hrm_staff_account_controls SET revoked_after_ms=0 WHERE staff_id=1');
db.exec("INSERT INTO staff_branch_scopes VALUES(1,10,100,'write')");
assert.equal((await dueAgain(firstDue+18000000)).queued,0);db.exec('DELETE FROM staff_branch_scopes WHERE staff_id=1');
db.exec("UPDATE network_config_backup_profiles SET source_kind='manual' WHERE vendor_key='vsol_olt'");
assert.equal((await dueAgain(firstDue+21600000)).queued,0);db.exec("UPDATE network_config_backup_profiles SET source_kind='collector' WHERE vendor_key='vsol_olt'");
// Persisted claim survives process interruption and never gets replayed.
db.exec("INSERT INTO network_config_backup_schedule_runs VALUES('interrupted','t','device',100,1,1,1,'claimed',NULL,NULL,NULL);UPDATE network_config_backup_schedules SET last_run_id='interrupted',next_due_ms=1 WHERE device_id=100");
assert.equal((await schedules.runNetworkBackupSchedules(env,firstDue+25200000)).checked,0);
assert.equal(db.prepare("SELECT status FROM network_config_backup_schedule_runs WHERE id='interrupted'").get().status,'review');
await fail(schedules.saveBackupSchedule(env,owner,scheduleInput(100,{revision:1}),now+1),409);
feature=false;const offRuns=db.prepare('SELECT count(*) n FROM network_config_backup_schedule_runs').get().n;
await schedules.runNetworkBackupSchedules(env,firstDue+30000000);assert.equal(db.prepare('SELECT count(*) n FROM network_config_backup_schedule_runs').get().n,offRuns);feature=true;

// Use the same frozen queue, real identity lock schema and durable deterministic
// IDs. Original public requests still reject extra fields and require confirm.
db.exec(`ALTER TABLE erp_mikrotik_routers ADD COLUMN name;ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id;ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN is_active;ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode;
 CREATE TABLE mikrotik_router_agent_tokens(router_id,token_hash,is_active);CREATE TABLE mikrotik_router_connection_modes(router_id,mode_key,enabled);
 INSERT INTO erp_mikrotik_routers VALUES(900,'Fixture router',10,100,1,'router_agent');INSERT INTO mikrotik_router_agent_tokens VALUES(900,'fixture-hash',1);`);
db.exec(readFileSync('migrations/2026-11-29-mikrotik-v7-identity-lock.sql','utf8'));
db.exec(readFileSync('migrations/2026-11-29-mikrotik-v7-ingest-compat.sql','utf8'));
db.exec("INSERT INTO mikrotik_v7_identity_locks(tenant_id,router_id,isp_slug,mode,interval_seconds,expected_serial_kind,router_clock_timezone,serial_kind,serial_value,bound_at_ms) VALUES('t',900,'fixture','agent',15,'routerboard','UTC','routerboard','FIXTURE',1)");
const exportId=randomUUID(),exportReq=new Request('https://fixture.invalid/api/backup-settings');
const approved={intent:'request-router-export',router_id:900,confirm:true};
db.prepare('INSERT INTO network_config_backup_schedules(tenant_id,family,device_id,enabled,interval_minutes,requested_by,authorized_ms,next_due_ms,last_run_id) VALUES(?,?,?,?,?,?,?,?,?)').run('t','mikrotik',900,1,60,1,now,firstDue,exportId);
db.prepare('INSERT INTO network_config_backup_schedule_runs(id,tenant_id,family,device_id,schedule_revision,due_ms,claimed_ms,status) VALUES(?,?,?,?,?,?,?,?)').run(exportId,'t','mikrotik',900,1,now,now,'claimed');
assert.equal((await frozen.requestFrozenRouterExport(env,exportReq,owner,{...approved,request_id:exportId})).status,400);
assert.equal((await frozen.enqueueScheduledFrozenRouterExport(env,exportReq,owner,900,exportId,now)).status,201);
assert.equal((await frozen.enqueueScheduledFrozenRouterExport(env,exportReq,owner,900,exportId,now)).status,201);
assert.equal(db.prepare('SELECT count(*) n FROM mikrotik_v7_export_requests').get().n,1);
db.exec("UPDATE mikrotik_v7_export_requests SET status='uncertain'");
assert.equal((await frozen.enqueueScheduledFrozenRouterExport(env,exportReq,owner,900,exportId,now)).status,409);
assert.equal((await frozen.enqueueScheduledFrozenRouterExport(env,exportReq,owner,900,randomUUID(),now)).status,409);
db.exec("UPDATE mikrotik_v7_export_requests SET status='stored',receipt_json='{}'");
db.exec("INSERT INTO staff_branch_scopes VALUES(1,10,100,'write')");
assert.equal((await frozen.enqueueScheduledFrozenRouterExport(env,exportReq,owner,900,randomUUID(),now)).status,403);db.exec('DELETE FROM staff_branch_scopes WHERE staff_id=1');
db.prepare("UPDATE network_config_backup_schedule_runs SET status='queued' WHERE id=?").run(exportId);
await schedules.saveBackupSchedule(env,owner,scheduleInput(900,{family:'mikrotik',revision:1}),now);
const routerScheduled=await schedules.runNetworkBackupSchedules(env,firstDue);assert.equal(routerScheduled.queued,1);
const routerRun=db.prepare("SELECT * FROM network_config_backup_schedule_runs WHERE family='mikrotik' ORDER BY due_ms DESC LIMIT 1").get();
assert.equal(db.prepare('SELECT request_id FROM mikrotik_v7_export_requests WHERE request_id=?').get(routerRun.id).request_id,routerRun.id);
assert.equal((await schedules.runNetworkBackupSchedules(env,firstDue)).queued,0);
console.log('PASS scheduled device backups: actual encrypted collector captures, verified-adapter readiness, deterministic inventory/router requests, durable claims, duplicate cron, OFF/pause/scope/revocation/profile/storage guards and no unknown-outcome replay');

// Host transitions use nullable-device existing NMS outbox rows, real policy
// CAS, tenant/POP checks and the unchanged configured webhook payload.
const stamp=ms=>new Date(ms).toISOString();
db.exec("INSERT INTO nms_alert_rules(id,rule_type,webhook_kind,webhook_url,is_enabled,created_by_staff_id) VALUES(1,'device_down','telegram','https://bridge.example.invalid/telegram',1,1),(2,'device_down','whatsapp','https://bridge.example.invalid/whatsapp',1,1),(3,'device_down','generic',NULL,1,1)");
db.prepare('INSERT INTO collector_hosts VALUES(?,?,?,?,?,?,?)').run('t','node-a','Primary fixture',100,1,'token-a',stamp(now-600000));
db.prepare('INSERT INTO collector_hosts VALUES(?,?,?,?,?,?,?)').run('t','never','Unseen fixture',100,1,'token-never',null);
db.prepare('INSERT INTO collector_hosts VALUES(?,?,?,?,?,?,?)').run('t','unenrolled','Unenrolled fixture',100,1,null,stamp(now-600000));
db.prepare('INSERT INTO collector_hosts VALUES(?,?,?,?,?,?,?)').run('foreign','foreign','Other tenant host',100,1,'foreign-token',stamp(now-600000));
assert.equal((await hostAlerts.detectCollectorHostOutages(env,now)).queued,0);
const hostInput=(extra={})=>({enabled:true,threshold_seconds:180,rule_ids:[1,2],revision:0,...extra});
await fail(hostAlerts.saveCollectorAlertSettings(env,owner,hostInput({rule_ids:[3]}),now),409);
await hostAlerts.saveCollectorAlertSettings(env,owner,hostInput(),now);
const auditCount=()=>db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='collector.offline.policy'").get().n;
const beforeAudit=auditCount();await fail(hostAlerts.saveCollectorAlertSettings(env,owner,hostInput(),now),409);assert.equal(auditCount(),beforeAudit);
assert.equal((await hostAlerts.detectCollectorHostOutages(env,now)).queued,2);
assert.equal((await hostAlerts.detectCollectorHostOutages(env,now)).queued,0);
assert.ok(db.prepare('SELECT * FROM nms_alert_events').all().every(e=>e.device_id===null&&JSON.parse(e.entity_key)[0]==='t'));
db.prepare('UPDATE collector_hosts SET last_seen_at=? WHERE tenant_id=? AND id=?').run(stamp(now),'t','node-a');
assert.equal((await hostAlerts.detectCollectorHostOutages(env,now)).resolved,2);
db.prepare('UPDATE collector_hosts SET last_seen_at=? WHERE tenant_id=? AND id=?').run(stamp(now-600000),'t','node-a');
assert.equal((await hostAlerts.detectCollectorHostOutages(env,now)).queued,2);
const pending=db.prepare("SELECT id FROM nms_alert_events WHERE delivery_status='pending' ORDER BY id").all();
// A durable uncertain claim is excluded from the SELECT, so a small limit does
// not starve subsequent unsent host events. Another tenant is never drained.
db.prepare('INSERT INTO collector_host_alert_deliveries(alert_id,claimed_ms) VALUES(?,?)').run(pending[0].id,now);
db.exec("INSERT INTO collector_host_alert_settings VALUES('foreign',1,180,'[1]',1,1,1)");
db.prepare("INSERT INTO nms_alert_events(rule_id,device_id,entity_kind,entity_key,severity,message,delivery_status) VALUES(1,NULL,'collector_host',?,'critical','Foreign fixture','pending')").run(JSON.stringify(['foreign','foreign']));
const foreignAlert=db.prepare("SELECT id FROM nms_alert_events WHERE message='Foreign fixture'").get().id;
let deliveries=0,transportFailure=false;const dispatchedIds=[];const dispatcherExports={};
vm.runInNewContext(ts.transpileModule(readFileSync('workers/lib/nms-alerts.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
 {exports:dispatcherExports,URL,Date,JSON,console,AbortSignal,fetch:async(url,init)=>{deliveries++;assert.match(String(url),/^https:\/\/bridge\.example\.invalid\//);const body=JSON.parse(init.body);assert.equal(body.source,'JOS ERP NMS');dispatchedIds.push(body.alert_id);assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);if(transportFailure)throw new Error('Fixture response lost after relay accepted body');return new Response('{}')},require:key=>{assert.equal(key,'../../app/lib/collector-offline-alerts.server');return hostAlerts;}});
await dispatcherExports.deliverNmsAlerts(DB,1,'collector_host','t');assert.equal(deliveries,1);
await dispatcherExports.deliverNmsAlerts(DB,5,'collector_host','t');assert.equal(deliveries,1);
await dispatcherExports.deliverNmsAlerts(DB,5);assert.equal(deliveries,1,'Legacy lane excludes host notifications');
assert.equal(db.prepare('SELECT delivery_status FROM nms_alert_events WHERE id=?').get(foreignAlert).delivery_status,'pending');
assert.equal(await hostAlerts.claimCollectorHostAlertDelivery(DB,'t',foreignAlert,'https://bridge.example.invalid/telegram','telegram'),false);
// A transport exception after dispatch is not proof of a failed delivery.
db.prepare('UPDATE collector_hosts SET last_seen_at=? WHERE tenant_id=? AND id=?').run(stamp(now),'t','node-a');await hostAlerts.detectCollectorHostOutages(env,now);
db.prepare('UPDATE collector_hosts SET last_seen_at=? WHERE tenant_id=? AND id=?').run(stamp(now-600000),'t','node-a');await hostAlerts.detectCollectorHostOutages(env,now);
const beforeLost=deliveries;transportFailure=true;await dispatcherExports.deliverNmsAlerts(DB,1,'collector_host','t');
const uncertainId=dispatchedIds.at(-1);assert.equal(deliveries,beforeLost+1);
assert.equal(db.prepare('SELECT status FROM collector_host_alert_deliveries WHERE alert_id=?').get(uncertainId).status,'claimed');
assert.equal(db.prepare('SELECT delivery_status FROM nms_alert_events WHERE id=?').get(uncertainId).delivery_status,'pending');
transportFailure=false;await dispatcherExports.deliverNmsAlerts(DB,1,'collector_host','t');assert.equal(deliveries,beforeLost+2,'Unknown earlier delivery does not starve the next event');
await dispatcherExports.deliverNmsAlerts(DB,5,'collector_host','t');assert.equal(deliveries,beforeLost+2);assert.equal(dispatchedIds.filter(id=>id===uncertainId).length,1,'An unknown delivery is never retried');
// Legacy dispatch must not reference the optional automation migration.
const legacyDb=new DatabaseSync(':memory:');legacyDb.exec(`CREATE TABLE nms_alert_events(id,message,severity,entity_kind,entity_key,delivery_status,rule_id,detected_at);CREATE TABLE nms_alert_rules(id,webhook_url,webhook_kind,is_enabled);`);
await dispatcherExports.deliverNmsAlerts({prepare(sql){const st=legacyDb.prepare(sql);return {bind(...args){return {all:async()=>({results:st.all(...args)})}}}}},5);
legacyDb.close();
await hostAlerts.saveCollectorAlertSettings(env,owner,hostInput({enabled:false,revision:1}),now+1);
assert.equal((await hostAlerts.detectCollectorHostOutages(env,now+2)).queued,0);
assert.equal(db.prepare("SELECT count(*) n FROM nms_alert_events WHERE entity_key=? AND resolved_at IS NULL").get(JSON.stringify(['t','node-a'])).n,0);
console.log('PASS collector-host alerts: default OFF, real enrolled/previously-seen hosts, atomic CAS/audit, one outbox transition per channel, recovery/reoffline, nullable device dispatch, durable no-replay claim, no starvation and tenant-isolated scoped delivery');

