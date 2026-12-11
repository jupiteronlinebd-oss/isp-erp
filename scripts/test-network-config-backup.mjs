import assert from 'node:assert/strict';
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
const queries=[];
const DB={prepare(sql){queries.push(sql);const st=db.prepare(sql);const wrap=(...args)=>({sql,
 first:async(column)=>{const row=st.get(...args);return column?row?.[column]??null:row??null},
 run:async()=>({meta:st.run(...args)}),
 all:async()=>({results:st.all(...args),meta:{changes:db.prepare('SELECT changes() n').get().n}})});return {...wrap(),bind:wrap}},
 async batch(ops){db.exec('BEGIN');try{const results=[];for(const op of ops)results.push(await op.all());db.exec('COMMIT');return results}catch(e){db.exec('ROLLBACK');throw e}}
};
const files=new Map();let puts=0,corrupt=false;
const BACKUPS={async put(key,bytes,metadata){puts++;files.set(key,{bytes:Uint8Array.from(bytes),metadata})},async get(key){const object=files.get(key);if(!object)return null;const bytes=Uint8Array.from(object.bytes);if(corrupt)bytes[0]^=1;return {size:bytes.length,arrayBuffer:async()=>bytes.buffer}}};
let tenant='t',feature=false,workspace=true,disabled=[];
const rights=['backup.view','backup.manage','backup.network.capture','backup.network.download','network.olt.view','network.olt.manage','network.switch.view','network.switch.manage'];
const effective=new Map([[1,['*']],[2,[...rights]],[3,[...rights]],[4,['*']],[5,['backup.view','network.olt.view','network.switch.view']]]);
const actor=id=>{const s=db.prepare('SELECT * FROM staff WHERE id=?').get(id);return {staffId:id,name:s.name,email:s.email,role:s.role,permissions:effective.get(id)}};
const hasPermission=(s,key)=>s.permissions.includes('*')||s.permissions.includes(key);
const unavailable=(status,message)=>{throw Response.json({error:message},{status,headers:{'Cache-Control':'private, no-store'}})};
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

const initialQueries=queries.length,off=await service.networkBackupBoard(env,actor(1));
assert.equal(off.available,false);assert.equal('history' in off,false);assert.equal('profiles' in off,false);assert.equal(queries.length,initialQueries,'OFF returns no backup data and runs no inventory/backup reads');
await fail(act(1,{intent:'network-budget',budget_bytes:10000}),403);
await fail(service.networkBackupDownload(env,actor(1),randomUUID()),403);
assert.equal((await post({op:'backup_poll',device_id:100,adapters:[]})).status,403);
feature=true;
await fail(act(4,{intent:'network-budget',budget_bytes:10000}),403,'direct POP admin may not configure global budgets');
await fail(act(5,{intent:'network-budget',budget_bytes:10000}),403);
await profile('vsol_olt');await profile('bdcom_olt');await profile('cisco',{file_format:'json'});
await fail(act(1,{intent:'network-request',request_id:randomUUID(),device_id:100}),409,'zero budget blocks capture');
await reply(act(1,{intent:'network-budget',budget_bytes:20000}));
await fail(act(2,{intent:'network-request',request_id:randomUUID(),device_id:200}),403);
await fail(act(3,{intent:'network-request',request_id:randomUUID(),device_id:100}),403);
await fail(act(1,{intent:'network-request',request_id:randomUUID(),device_id:300}),403);
const id=await request(100,2);
await reply(act(2,{intent:'network-request',request_id:id,device_id:100}));
assert.equal(db.prepare('SELECT count(*) n FROM network_config_backup_requests WHERE id=?').get(id).n,1);
await fail(act(1,{intent:'network-request',request_id:randomUUID(),device_id:100}),409);
await fail(act(3,{intent:'network-upload',request_id:id,content_base64:encoded}),403);
await fail(act(2,{intent:'network-upload',request_id:id,content_base64:Buffer.alloc(1025,65).toString('base64')}),413);
assert.equal(db.prepare('SELECT status FROM network_config_backup_requests WHERE id=?').get(id).status,'pending');
await reply(act(2,{intent:'network-upload',request_id:id,content_base64:encoded}));
const originalPuts=puts;
await reply(act(2,{intent:'network-upload',request_id:id,content_base64:encoded}));assert.equal(puts,originalPuts,'exact replay does not write another object');
await fail(act(2,{intent:'network-upload',request_id:id,content_base64:Buffer.from('different').toString('base64')}),409);
await fail(service.networkBackupDownload(env,actor(3),id),403);await fail(service.networkBackupDownload(env,actor(5),id),403);
tenant='other';await fail(service.networkBackupDownload(env,actor(1),id),404);tenant='t';
const download=await service.networkBackupDownload(env,actor(2),id),bundle=await download.json();
assert.match(download.headers.get('Content-Disposition'),/^attachment;/);assert.equal(download.headers.get('Cache-Control'),'private, no-store');
assert.equal(decryptNetworkConfigBundle(bundle,Buffer.from(env.BACKUP_ENCRYPTION_KEY,'hex')).toString(),Buffer.from(encoded,'base64').toString());
assert.throws(()=>decryptNetworkConfigBundle({...bundle,tenant_id:'other'},Buffer.from(env.BACKUP_ENCRYPTION_KEY,'hex')));
assert.throws(()=>decryptNetworkConfigBundle(bundle,Buffer.from('34'.repeat(32),'hex')));
const modified=structuredClone(bundle);modified.encrypted_base64=Buffer.from('wrong').toString('base64');assert.throws(()=>decryptNetworkConfigBundle(modified,Buffer.from(env.BACKUP_ENCRYPTION_KEY,'hex')));
feature=false;assert.equal((await service.networkBackupBoard(env,actor(2))).available,false);await fail(service.networkBackupDownload(env,actor(2),id),403);feature=true;
const tmp=await mkdtemp(join(tmpdir(),'network-backup-test-'));
try{const source=join(tmp,'bundle.json'),target=join(tmp,'configuration.txt');await writeFile(source,JSON.stringify(bundle));
 await unsealNetworkConfigBundle(source,target,Buffer.from(env.BACKUP_ENCRYPTION_KEY,'hex'));
 if(process.platform==='win32'){
  const script = [
   "$ErrorActionPreference='Stop'",
   '$acl=[System.IO.File]::GetAccessControl($env:ERP_TEST_OUTPUT)',
   '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
   '$rules=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))',
   "if(!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid -or $rules[0].AccessControlType -ne 'Allow'){exit 1}",
  ].join('\n');
  execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,ERP_TEST_OUTPUT:target},windowsHide:true});
 }else assert.equal((await stat(target)).mode&0o777,0o600);
 await assert.rejects(unsealNetworkConfigBundle(source,target,Buffer.from(env.BACKUP_ENCRYPTION_KEY,'hex')),e=>e.code==='EEXIST');assert.equal(await readFile(target,'utf8'),Buffer.from(encoded,'base64').toString());
 const encrypted=join(tmp,'archive.bin'),restored=join(tmp,'restored.txt'),key=Buffer.from(env.BACKUP_ENCRYPTION_KEY,'hex');
 await seal(target,encrypted,key,['fixture']);
 const complete=await readFile(encrypted);
 await truncate(encrypted,complete.length-1);
 await assert.rejects(unseal(encrypted,restored,key,['fixture']),/Truncated archive/);
 await assert.rejects(stat(restored),e=>e.code==='ENOENT');
 await writeFile(encrypted,complete);
 await unseal(encrypted,restored,key,['fixture']);
 assert.deepEqual(await readFile(restored),await readFile(target));
}finally{await rm(tmp,{recursive:true,force:true})}
const popId=await request(200,3);assert.equal((await service.networkBackupBoard(env,actor(4))).history.every(q=>q.device_id===200),true);
await reply(act(3,{intent:'network-cancel',request_id:popId}));await fail(act(3,{intent:'network-upload',request_id:popId,content_base64:encoded}),409);
const jsonId=await request(400,2);await fail(act(2,{intent:'network-upload',request_id:jsonId,content_base64:encoded}),400);
await reply(act(2,{intent:'network-upload',request_id:jsonId,content_base64:Buffer.from('{"hostname":"fixture"}').toString('base64')}));

// Stale profile, transferred device and revoked account are fenced again when
// the one-use upload claim is made, not only when the button is shown.
age(100);const stale=await request(100,2);await profile('vsol_olt');
await fail(act(2,{intent:'network-upload',request_id:stale,content_base64:encoded}),409);await reply(act(2,{intent:'network-cancel',request_id:stale}));
age(100);const moved=await request(100,1);db.exec('UPDATE network_devices SET branch_id=20,pop_id=300 WHERE id=100');
await fail(act(1,{intent:'network-upload',request_id:moved,content_base64:encoded}),409);db.exec('UPDATE network_devices SET branch_id=10,pop_id=100 WHERE id=100');await reply(act(1,{intent:'network-cancel',request_id:moved}));
age(100);const revoked=await request(100,2);db.exec('UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=2');
await fail(act(2,{intent:'network-upload',request_id:revoked,content_base64:encoded}),403);db.exec('UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=2');
db.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=2').run(Date.now()+1);
await fail(act(2,{intent:'network-upload',request_id:revoked,content_base64:encoded}),403);db.exec('UPDATE hrm_staff_account_controls SET revoked_after_ms=0 WHERE staff_id=2');
effective.set(2,['backup.view']);await fail(act(2,{intent:'network-upload',request_id:revoked,content_base64:encoded}),403);effective.set(2,[...rights]);await reply(act(2,{intent:'network-cancel',request_id:revoked}));

await profile('vsol_olt',{source_kind:'collector',adapter_key:'readonly_text_v1'});age(100);const job=await request(100,2);
assert.equal((await post({op:'backup_poll',device_id:100,adapters:[]},null)).status,401);
assert.equal((await post({op:'backup_poll',device_id:100,adapters:[]},'d'.repeat(64))).status,403);
assert.equal((await post({op:'backup_poll',device_id:300,adapters:[]})).status,403,'mapped foreign-tenant device rejected');
assert.equal((await post({op:'backup_poll',device_id:100,tenant_id:'t',adapters:[]})).status,400);
assert.equal((await post({},token,'GET')).status,404);
assert.equal((await reply(post({op:'backup_poll',device_id:100,adapters:['other_adapter']}))).task,null);
const lease=(await reply(post({op:'backup_poll',device_id:100,adapters:['readonly_text_v1']}))).task;
assert.equal(lease.id,job);assert.ok(lease.expires_ms<=Date.now()+120000);assert.equal('token' in lease,false);assert.equal('command' in lease,false);
assert.equal((await reply(post({op:'backup_poll',device_id:100,adapters:['readonly_text_v1']},otherToken))).task,null);
assert.equal((await post({op:'backup_upload',device_id:100,request_id:job,lease:lease.lease,content_base64:encoded},otherToken)).status,403);
assert.equal((await post({op:'backup_upload',device_id:200,request_id:job,lease:lease.lease,content_base64:encoded},popToken)).status,403);
db.exec('UPDATE nms_agent_registrations SET is_active=0 WHERE id=10');
assert.equal((await post({op:'backup_upload',device_id:100,request_id:job,lease:lease.lease,content_base64:encoded})).status,403);db.exec('UPDATE nms_agent_registrations SET is_active=1 WHERE id=10');
db.prepare('UPDATE network_config_backup_requests SET lease_until_ms=? WHERE id=?').run(Date.now()-1,job);
assert.equal((await post({op:'backup_upload',device_id:100,request_id:job,lease:lease.lease,content_base64:encoded})).status,409);
await reply(post({op:'backup_poll',device_id:100,adapters:['readonly_text_v1']}));
assert.equal(db.prepare('SELECT status,reserved_bytes FROM network_config_backup_requests WHERE id=?').get(job).reserved_bytes,0);
age(100);const goodJob=await request(100,2),goodLease=(await reply(post({op:'backup_poll',device_id:100,adapters:['readonly_text_v1']}))).task;
await reply(post({op:'backup_upload',device_id:100,request_id:goodJob,lease:goodLease.lease,content_base64:encoded}));
const storedPuts=puts;await reply(post({op:'backup_upload',device_id:100,request_id:goodJob,lease:goodLease.lease,content_base64:encoded}));assert.equal(puts,storedPuts);
assert.equal(db.prepare('SELECT status FROM network_config_backup_requests WHERE id=?').get(goodJob).status,'completed');
const compare=(staff,family,before,after)=>service.networkBackupDiff(env,actor(staff),family,before,after);
assert.equal((await reply(compare(2,"inventory",id,goodJob))).identical,true);
await fail(compare(3,"inventory",id,goodJob),403);
await fail(compare(5,"inventory",id,goodJob),403);
feature=false;await fail(compare(2,"inventory",id,goodJob),403);feature=true;
corrupt=true;await fail(compare(2,"inventory",id,goodJob),409);corrupt=false;
tenant="other";await fail(compare(2,"inventory",id,goodJob),404);tenant="t";
const lineDiff=load(resolve("app/lib/config-line-diff.ts")).configLineDiff;
const changes=lineDiff("start\nold\nanchor\nlast\n","start\nsecret value\nanchor\nnew last\n");
assert.equal(changes.total,2);assert.doesNotMatch(JSON.stringify(changes),/secret value|old|anchor/);
assert.equal(lineDiff("a\na\n","a\nb\na\n").ranges[0].added,1);
assert.equal(lineDiff("a\n".repeat(32001),"a\n").detailLimited,true);
age(100);const failedJob=await request(100,2),failedLease=(await reply(post({op:'backup_poll',device_id:100,adapters:['readonly_text_v1']}))).task;
await reply(post({op:'backup_fail',device_id:100,request_id:failedJob,lease:failedLease.lease}));assert.equal(db.prepare('SELECT reserved_bytes FROM network_config_backup_requests WHERE id=?').get(failedJob).reserved_bytes,0);
assert.equal((await post({op:'backup_upload',device_id:100,request_id:failedJob,lease:failedLease.lease,content_base64:encoded})).status,409);
await profile('vsol_olt');age(100);const corruptJob=await request(100,2);corrupt=true;
await fail(act(2,{intent:'network-upload',request_id:corruptJob,content_base64:encoded}),503);corrupt=false;
const failed=db.prepare('SELECT status,reserved_bytes FROM network_config_backup_requests WHERE id=?').get(corruptJob);assert.equal(failed.status,'failed');assert.ok(failed.reserved_bytes>0,'uncertain storage reservation preserved');
await fail(act(2,{intent:'network-upload',request_id:corruptJob,content_base64:encoded}),409);
const usage=db.prepare('SELECT sum(reserved_bytes) n FROM network_config_backup_requests WHERE tenant_id=?').get('t').n;
await reply(act(1,{intent:'network-budget',budget_bytes:usage+1052}));age(200);const budgetJob=await request(200,3);age(100);
await fail(act(2,{intent:'network-request',request_id:randomUUID(),device_id:100}),409,'reservations fence concurrent device captures');
await reply(act(3,{intent:'network-cancel',request_id:budgetJob}));

db.exec("ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT; ALTER TABLE erp_mikrotik_routers ADD COLUMN is_active INTEGER; ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id INTEGER; ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id INTEGER; CREATE TABLE mikrotik_v7_export_requests(request_id,router_id,tenant_id,status,receipt_json,completed_at_ms); INSERT OR REPLACE INTO erp_mikrotik_routers(id,name,is_active) VALUES(900,'fixture router',1)");
const {writeVerifiedBackupChunk}=load(resolve("workers/lib/backup-crypto.ts"));
async function routerVersion(content){
 const version=randomUUID(),path="backups/"+version+"/routers/t/900/export.rsc.enc";
 const receipt=await writeVerifiedBackupChunk(BACKUPS,env.BACKUP_ENCRYPTION_KEY,version,path,new TextEncoder().encode(content));
 db.prepare("INSERT INTO mikrotik_v7_export_requests VALUES(?,900,'t','stored',?,?)").run(version,JSON.stringify(receipt),Date.now());
 return version;
}
const routerA=await routerVersion("/interface\nold value"),routerB=await routerVersion("/interface\nnew value");
const compared=await reply(compare(1,"mikrotik",routerA,routerB));
assert.equal(compared.identical,false);assert.equal(compared.ranges[0].before,2);
assert.equal((await service.networkBackupBoard(env,actor(1))).routerHistory.length,2);
await fail(compare(2,"mikrotik",routerA,routerB),404);
assert.ok(db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='network.backup.compared'").get().n>=2);
// Source-level Worker integration contract: only this exact POST is exempt
// from staff login; all credential failures above exercise the actual handler.
const worker=readFileSync('workers/app.ts','utf8'),line=worker.split('\n').find(l=>l.includes('if(path==="/api/network/devices/collector"'));
assert.ok(line);const condition=line.match(/if\((.+)\) publicPaths\.add\(path\)/)?.[1];assert.ok(condition);
const publicCondition=new Function('path','request','return ('+condition+')');
assert.equal(publicCondition('/api/network/devices/collector',{method:'POST'}),true);
for(const method of ['GET','HEAD','PUT','DELETE','OPTIONS'])assert.equal(publicCondition('/api/network/devices/collector',{method}),false);
for(const path of ['/api/network/devices/collector/','/api/network/devices/collector/extra','/api/network/devices/collectors'])assert.equal(publicCondition(path,{method:'POST'}),false);
assert.equal(worker.match(/publicPaths\.add\(path\).*mapped per-agent/g)?.length,1);
const ui=readFileSync('app/components/NetworkConfigBackups.tsx','utf8');assert.match(ui,/if\(!data\.available\)return null/);assert.match(ui,/data-menu-key="backup\.network\.download"/);
console.log('PASS network config backups: strict OFF, scoped profiles/devices, budgets, capture dedup, immutable authenticated ciphertext, offline decrypt/no overwrite, revocation/transfer/profile fences, real collector auth/device/tenant/lease checks, failure preservation and exact POST Worker exception');

// Execute the real quick-backup component's submit handler against the same
// isolated SQL service. Only React hook storage and the HTTP transport are fixtures.
const require=createRequire(import.meta.url);
const quickCode=ts.transpileModule(ui,{fileName:'NetworkConfigBackups.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function quickForm(props,fetchFixture,language='en'){
 const state=[],exports={};let cursor=0;
 const hooks={...React,
  useState(initial){const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return [state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v}];},
  useRef(initial){const i=cursor++;if(!(i in state))state[i]={current:initial};return state[i];}
 };
 vm.runInNewContext(quickCode,{exports,crypto,fetch:fetchFixture,Response,Error,console,
  require(key){
   if(key==='react')return hooks;
   if(key==='react/jsx-runtime')return require(key);
   if(key==='react-router')return {useRevalidator(){throw Error('The quick form does not mount a second route controller');}};
   if(key.endsWith('/use-ui-language'))return {useUiLanguage:()=>({language})};
   if(key==='./NetworkBackupSchedules')return {default:()=>null};
   if(key.endsWith('.css'))return {};
   throw Error('Unexpected quick-backup dependency '+key);
  }});
 return ()=>{cursor=0;return exports.NetworkBackupRequest(props);};
}
const elementNodes=n=>n&&typeof n==='object'&&n.props?[n,...[n.props.children].flat(Infinity).flatMap(elementNodes)]:[];
const submitButton=tree=>elementNodes(tree).find(n=>n.type==='button');
const device={id:100,name:'Branch OLT',family:'olt'};
await reply(act(1,{intent:'network-budget',budget_bytes:64*1024*1024}));age(100);
const board=await service.networkBackupBoard(env,actor(2));
let requests=0,refreshes=0,finish;const gate=new Promise(resolve=>finish=resolve);
const quick=quickForm({data:board,device,onRequested:()=>refreshes++},async(url,init)=>{
 requests++;assert.equal(url,'/api/backup-settings');assert.equal(init.method,'POST');
 const body=JSON.parse(init.body);
 assert.deepEqual(Object.keys(body).sort(),['device_id','intent','request_id']);
 assert.equal(body.intent,'network-request');assert.equal(body.device_id,100);
 await gate;return act(2,body);
});
let form=quick();assert.equal(submitButton(form).props.disabled,false);
const posted=form.props.onSubmit({preventDefault(){}});
await form.props.onSubmit({preventDefault(){}});
assert.equal(requests,1,'An immediate double click creates one request');
assert.equal(submitButton(quick()).props.disabled,true);
finish();await posted;form=quick();
assert.equal(refreshes,1);assert.equal(submitButton(form).props.children,'Requested');
assert.equal(submitButton(form).props.disabled,true);
assert.equal(db.prepare("SELECT status FROM network_config_backup_requests WHERE tenant_id='t' AND device_id=100 ORDER BY requested_ms DESC LIMIT 1").get().status,'pending','Request acceptance is not a completed backup');
assert.match(renderToStaticMarkup(form),/Capture reserved/);
await form.props.onSubmit({preventDefault(){}});assert.equal(requests,1);
for(const candidate of [
 {available:false,message:'off'},
 {...board,storageReady:false},
 {...board,devices:board.devices.map(d=>({...d,canCapture:false}))},
 {...board,profiles:board.profiles.map(p=>({...p,enabled:0}))},
]){
 const blocked=quickForm({data:candidate,device,onRequested(){throw Error('Blocked form accepted');}},()=>{throw Error('Blocked form submitted');},'bn');
 const tree=blocked();assert.equal(submitButton(tree).props.disabled,true);
 assert.match(renderToStaticMarkup(tree),/ব্যাকআপ/);await tree.props.onSubmit({preventDefault(){}});
}
const staleForm=quickForm({data:board,device,onRequested(){throw Error('Denied request accepted');}},async(_,init)=>{
 try{return await act(5,JSON.parse(init.body));}catch(response){assert.equal(response.status,403);return response;}
});
await staleForm().props.onSubmit({preventDefault(){}});
assert.match(renderToStaticMarkup(staleForm()),/Network backup permission required/);
assert.equal(submitButton(staleForm()).props.children,'Request backup');
let routerBody;
const routerQuick=quickForm({data:null,device:{id:900,name:'Approved router',family:'mikrotik'},canRouterExport:true,onRequested(){}},async(_,init)=>{
 routerBody=JSON.parse(init.body);return Response.json({success:false,error:'Enrollment unavailable'},{status:403});
});
await routerQuick().props.onSubmit({preventDefault(){}});
assert.deepEqual(routerBody,{intent:'request-router-export',router_id:900,confirm:true});
assert.match(renderToStaticMarkup(routerQuick()),/Enrollment unavailable/);
console.log('PASS All Devices quick backup: actual form submit to canonical SQL capture, one request on double click, queued-state truth, OFF/storage/profile/permission guards, Bengali labels and frozen-agent authorization payload.');
