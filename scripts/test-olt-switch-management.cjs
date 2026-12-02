const assert=require('node:assert/strict');
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,f);
const {mutate}=require('../app/lib/olt-switch-commands.server.ts');
const {collector}=require('../app/lib/olt-switch-collector.server.ts');
const {snmpTestWaitSeconds,probeDefaults,snmpAccessKey}=require('../app/lib/olt-switch.ts');
const {collectorControlKey,collectorControlDefaults,collectorDevicePrefix,collectionDeviceSql}=require('../app/lib/collector-policy.server.ts');
const {ownDevice,inspect}=require('../app/lib/olt-switch-inventory.server.ts');
const raw=new DatabaseSync(':memory:');
const db={prepare(q){const st=raw.prepare(q);let params=[];return {bind(...p){params=p;return this},first(k){const r=st.get(...params);return k?r?.[k]??null:r??null},all(){return {results:st.all(...params)}},run(){return {meta:{changes:Number(st.run(...params).changes)}}},batchRun(){if(st.columns().length)return {success:true,...this.all(),meta:{changes:0}};return {success:true,...this.run(),results:[]}}}},async batch(items){raw.exec('BEGIN');try{const out=items.map(i=>i.batchRun());raw.exec('COMMIT');return out}catch(e){raw.exec('ROLLBACK');throw e}}};
raw.exec("CREATE TABLE reseller_wallet_installation(singleton,tenant_id);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');CREATE TABLE erp_mikrotik_routers(id,name,host);INSERT INTO erp_mikrotik_routers VALUES(12,'protected','protected.invalid');CREATE TABLE customers(id,name,pppoe_username,username,mac_address,branch_id,pop_id);INSERT INTO customers VALUES(1,'permitted','user',NULL,NULL,NULL,NULL),(2,'outside','user',NULL,NULL,8,9);");
const migrate=fs.readFileSync('migrations/0035_olt_switch_management.sql','utf8');
raw.exec(migrate);raw.exec(migrate);raw.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
const env={DB:db,PAYMENT_POLICY_MODE:'owner_standalone',NID_ENCRYPTION_KEY:'bc'.repeat(32)},s={tenant:'owner_standalone',access:{head:true},grant:()=>true,disabled:[],actor:{staffId:1,role:'admin',permissions:['*']}};
const profile={'health.description':{oid:'1.3.6.1.2.1.1.1.0'},'health.uptime':{oid:'1.3.6.1.2.1.1.3.0'},'onu.admin':{oid:'1.3.6.1.4.1.99.2',values:{1:'up',2:'down'}}};
const input={name:'Fixture',host:'fixture.invalid',device_category:'OLT',snmp_version:'2c',snmp_port:5161,polling_interval_sec:40,snmp_ro_enabled:true,snmp_rw_enabled:false,ro_credential:'fixture-read',profile};
const status=n=>e=>e instanceof Response&&e.status===n;
(async()=>{
 await assert.rejects(mutate(env,s,undefined,'save',{...input,host:'protected.invalid'}),status(409));
 await assert.rejects(mutate(env,s,undefined,'save',{...input,snmp_rw_enabled:true,rw_credential:'fixture-write'}),status(403));
 const {id}=await mutate(env,s,undefined,'save',input);
 // Historical configuration remains inert and untouched in this isolated fixture.
 raw.prepare("UPDATE network_olt_switches SET snmp_rw_enabled=1,snmp_rw_community_enc=? WHERE id=?").run("legacy-cipher-fixture",id);
 const stored=raw.prepare('SELECT * FROM network_olt_switches WHERE id=?').get(id);
 assert.match(stored.snmp_ro_community_enc,/^nms1\./);assert.ok(!JSON.stringify(stored).includes('fixture-write'));
 assert.ok(!JSON.stringify(await ownDevice(db,s,id)).includes('nms1.'));
 await assert.rejects(ownDevice(db,{...s,tenant:'unrelated'},id),status(404));
 await assert.rejects(ownDevice(db,{...s,grant:()=>false},id),status(404));
 await assert.rejects(mutate(env,s,'router:12','delete',{revision:1}),status(403));
 const {token}=await mutate(env,s,id,'enroll',{revision:1}),request=new Request('https://erp.example/api/collector/olt-telemetry',{headers:{authorization:'Bearer '+token}});
 const agent=(op,extra={})=>collector(env,request,{device_id:id,revision:2,op,...extra});
 await assert.rejects(collector(env,new Request(request.url),{device_id:id,op:'poll'}),status(401));
 const config=await agent('poll');assert.equal(config.port,5161);assert.equal(Object.hasOwn(config,'probe_profile'),false);assert.ok(!JSON.stringify(config).includes('fixture-read'));
 const rawKey=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('olt-collector/v1:'+token));
 const key=await crypto.subtle.importKey('raw',rawKey,'AES-GCM',false,['decrypt']);
 const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(config.envelope.iv,'hex'),additionalData:Buffer.from(id)},key,Buffer.from(config.envelope.cipher,'hex'));
 assert.deepEqual(JSON.parse(Buffer.from(decoded)),{ro:'fixture-read',rw:null});
 const at=Math.floor(Date.now()/1000);
 await agent('telemetry',{sampled_at:at,health:{oper_status:'online',cpu_usage_pct:22},ports:[{key:'1',kind:'pon',oper_status:'up'}],onus:[{key:'1.2',pppoe_username:'user',oper_status:'los',admin_status:'down',rx_power_dbm:-29}]});
 // Same-timestamp divergent values must never overwrite an accepted observation.
 const equalSample={sampled_at:at,health:{oper_status:'online',cpu_usage_pct:22},ports:[{key:'1',kind:'pon',oper_status:'up'}],onus:[{key:'1.2',pppoe_username:'user',oper_status:'los',admin_status:'down',rx_power_dbm:-29}]};
 assert.deepEqual(await agent('telemetry',equalSample),{accepted:true});
 const beforeEqual=()=>JSON.stringify(['network_olt_switches','network_olt_ports','network_olt_onus'].map(table=>raw.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()));
 for(const conflicting of [{health:{oper_status:'offline'}},{ports:[{key:'1',kind:'pon',oper_status:'down'}]},{onus:[{...equalSample.onus[0],rx_power_dbm:-30}]},{health:equalSample.health,ports:[{key:'2',kind:'pon'}],onus:[{...equalSample.onus[0],rx_power_dbm:-30},{key:'1.3',oper_status:'online'}]}]){
  const snapshot=beforeEqual();
  await assert.rejects(agent('telemetry',{sampled_at:at,...conflicting}),status(409));
  assert.equal(beforeEqual(),snapshot);
 }
 // An HTTP success must not acknowledge an empty, stale, or superseded observation.
 await assert.rejects(agent('telemetry',{sampled_at:at}),status(400));
 await assert.rejects(agent('telemetry',{sampled_at:at-1,health:{oper_status:'offline'}}),status(409));
 await assert.rejects(agent('telemetry',{sampled_at:at-1,onus:[{key:'1.2',oper_status:'offline'}]}),status(409));
 assert.equal(raw.prepare('SELECT last_sample FROM network_olt_onus WHERE device_id=? AND onu_key=?').get(id,'1.2').last_sample,at);
 // A newer ONU in an otherwise fresh mixed batch must prevent ALL writes.
 await agent('telemetry',{sampled_at:at+1,onus:[{key:'1.2',pppoe_username:'user',oper_status:'los',admin_status:'down',rx_power_dbm:-29}]});
 const beforeMixed=raw.prepare('SELECT * FROM network_olt_switches WHERE id=?').get(id);
 await assert.rejects(agent('telemetry',{sampled_at:at,health:{oper_status:'offline'},ports:[{key:'1',kind:'pon',oper_status:'down'}],onus:[{key:'1.2',oper_status:'offline'},{key:'1.3',oper_status:'online'}]}),status(409));
 assert.deepEqual(raw.prepare('SELECT * FROM network_olt_switches WHERE id=?').get(id),beforeMixed);
 assert.equal(raw.prepare('SELECT oper_status FROM network_olt_ports WHERE device_id=? AND port_key=?').get(id,'1').oper_status,'up');
 assert.equal(raw.prepare('SELECT count(*) n FROM network_olt_onus WHERE device_id=? AND onu_key=?').get(id,'1.3').n,0);
 await assert.rejects(agent('telemetry',{sampled_at:at,onus:[{key:'1.3',oper_status:'online'},{key:'1.3',oper_status:'offline'}]}),status(400));
 assert.equal(raw.prepare('SELECT count(*) n FROM network_olt_onus WHERE device_id=? AND onu_key=?').get(id,'1.3').n,0);
 // Preserve the earlier complete fixture for the remaining existing assertions.
 raw.prepare('UPDATE network_olt_onus SET last_sample=? WHERE device_id=? AND onu_key=?').run(at,id,'1.2');
 const originalBatch=db.batch;
 try {
  db.batch=async items=>{raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);return originalBatch.call(db,items)};
  await assert.rejects(agent('telemetry',{sampled_at:at,health:{oper_status:'offline'}}),status(409));
 } finally {db.batch=originalBatch;raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id)}
 assert.equal(raw.prepare('SELECT oper_status FROM network_olt_switches WHERE id=?').get(id).oper_status,'online');
 const readings=await inspect(env,s,id);assert.equal(readings.connected_onus[0].customer_name,'permitted');assert.equal(readings.pon_ports.length,1);
 // Revocation/edit between the authenticated lookup and poll batch must not
 // cancel, expire or lease any probe, or release the cached credential.
 const raceInsert=raw.prepare("INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,status,requested_at,lease_until) VALUES(?,?,?,?,?,'probe',?,?,?)");
 raceInsert.run(s.tenant,id,'race-pending',s.actor.staffId,3,'pending',at,null);
 raceInsert.run(s.tenant,id,'race-expired',s.actor.staffId,2,'running',at,at-1);
 raceInsert.run(s.tenant,id,'race-overdue',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds-10,null);
 const raceSnapshot=()=>raw.prepare("SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? ORDER BY id").all(s.tenant,id);
 const beforeRace=raceSnapshot();
 // Collection pause is checked again within every mutating SQL statement,
 // not only before the authenticated device lookup.
 const pausedPolicies=[
  [collectorControlKey,JSON.stringify({...collectorControlDefaults(),enabled:false})],
  [collectorControlKey,"malformed-policy"],
  [collectorDevicePrefix+"inspector."+id,"0"],
 ];
 const pausePut=raw.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
 const pauseRemove=raw.prepare("DELETE FROM settings WHERE key=?");
 const beforePause=beforeEqual();
 for(const [policyKey,policyValue] of pausedPolicies){
  try{
   pausePut.run(policyKey,policyValue);
   await assert.rejects(agent('poll'),status(409));
   await assert.rejects(agent('telemetry',{sampled_at:at+2,health:{oper_status:'offline'}}),status(409));
   pauseRemove.run(policyKey);
   for(const op of ['poll','telemetry']){
    db.batch=async items=>{pausePut.run(policyKey,policyValue);return originalBatch.call(db,items)};
    await assert.rejects(agent(op,op==='telemetry'?{sampled_at:at+2,health:{oper_status:'offline'},ports:[{key:'3',kind:'pon'}]}:{}),status(409));
    assert.deepEqual(raceSnapshot(),beforeRace);
    assert.equal(beforeEqual(),beforePause);
    pauseRemove.run(policyKey);
   }
  }finally{db.batch=originalBatch;pauseRemove.run(policyKey)}
 }
 // An inventory-backed inspector also honors its canonical device switch.
 const deviceKey=collectorDevicePrefix+"device.44";
 try{
  pausePut.run(deviceKey,"0");
  assert.equal(raw.prepare("SELECT "+collectionDeviceSql("device","?")+" AS allowed").get(44).allowed,0);
  assert.equal(raw.prepare("SELECT "+collectionDeviceSql("device","?")+" AS allowed").get(45).allowed,1);
 }finally{pauseRemove.run(deviceKey)}
 for(const [column,value] of [['revision',3],['collector_hash','revoked-fixture'],['archived_at',at],['snmp_ro_enabled',0]]){
  const original=raw.prepare('SELECT '+column+' AS v FROM network_olt_switches WHERE id=?').get(id).v;
  try {
   db.batch=async items=>{raw.prepare('UPDATE network_olt_switches SET '+column+'=? WHERE id=?').run(value,id);return originalBatch.call(db,items)};
   await assert.rejects(agent('poll'),status(409));
   assert.deepEqual(raceSnapshot(),beforeRace);
  } finally {db.batch=originalBatch;raw.prepare('UPDATE network_olt_switches SET '+column+'=? WHERE id=?').run(original,id)}
 }
 const savedCredential=raw.prepare('SELECT snmp_ro_community_enc AS v FROM network_olt_switches WHERE id=?').get(id).v;
 try {
  raw.prepare('UPDATE network_olt_switches SET snmp_ro_community_enc=NULL WHERE id=?').run(id);
  await assert.rejects(agent('poll'),status(409));
  assert.deepEqual(raceSnapshot(),beforeRace);
 } finally {raw.prepare('UPDATE network_olt_switches SET snmp_ro_community_enc=? WHERE id=?').run(savedCredential,id)}
 raw.prepare("DELETE FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id IN ('race-pending','race-expired','race-overdue')").run(s.tenant,id);
 // A pending probe expires at the canonical deadline, before a lease or device poll.
 // Freeze the synthetic clock to exercise the exact boundary without timing flakes.
 const originalNow=Date.now;
 try {
  Date.now=()=>at*1000;
  raceInsert.run(s.tenant,id,'probe-overdue',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds-1,null);
  raceInsert.run(s.tenant,id,'probe-boundary',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds,null);
  raceInsert.run(s.tenant,id,'probe-fresh',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds+1,null);
  const deadlinePoll=await agent('poll');
  assert.equal(deadlinePoll.job.id,'probe-fresh');
  for(const expiredId of ['probe-overdue','probe-boundary']){
   const row=raw.prepare('SELECT status,lease,lease_until,result_text FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,expiredId);
   assert.equal(row.status,'cancelled');assert.equal(row.lease,null);assert.equal(row.lease_until,null);
   assert.equal(row.result_text,'Device collector did not pick up the test before its deadline');
  }
  assert.deepEqual(await agent('ack',{id:deadlinePoll.job.id,lease:deadlinePoll.job.lease,status:'verified',result:'Fixture'}),{accepted:true});
 } finally {
  Date.now=originalNow;
  raw.prepare("DELETE FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id IN ('probe-overdue','probe-boundary','probe-fresh')").run(s.tenant,id);
 }
 const spec={revision:2,request_id:'unique-00112233',kind:'onu',key:'1.2',operation:'admin',value:'up'};
 await assert.rejects(mutate(env,s,id,'snmp-write',spec),status(403));
 assert.equal(raw.prepare('SELECT count(*) n FROM network_olt_operations').get().n,0);
 // Simulate pre-policy legacy jobs only in the isolated SQLite fixture.
 raw.prepare("INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,target_kind,target_key,desired,requested_at) VALUES(?,?,?,?,?,'admin','onu','1.2','up',?)").run(s.tenant,id,spec.request_id,s.actor.staffId,2,at);
 const pending=await agent('poll');assert.equal(pending.job,null);
 const noWrite=await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(pending.envelope.iv,'hex'),additionalData:Buffer.from(id)},key,Buffer.from(pending.envelope.cipher,'hex'));
 assert.deepEqual(JSON.parse(Buffer.from(noWrite)),{ro:'fixture-read',rw:null});
 assert.equal(raw.prepare('SELECT status FROM network_olt_operations WHERE id=?').get(spec.request_id).status,'pending');
 raw.prepare("UPDATE network_olt_operations SET status='running',lease='legacy-lease',lease_until=? WHERE id=?").run(at+40,spec.request_id);
 await assert.rejects(agent('authorize',{id:spec.request_id,lease:'legacy-lease'}),status(403));
 await assert.rejects(agent('ack',{id:spec.request_id,lease:'legacy-lease',status:'verified',readback:'up'}),status(403));
 assert.equal((await inspect(env,s,id)).connected_onus[0].admin_status,'down');
 // Expired historical write lease is not altered by read-only polling.
 raw.prepare("UPDATE network_olt_operations SET lease_until=? WHERE id=?").run(at-1,spec.request_id);
 // Explicit connectivity probes may use standard OIDs without changing the saved polling profile.
 const savedProfile=raw.prepare('SELECT oid_profile FROM network_olt_switches WHERE id=?').get(id).oid_profile;
 let probe;
 try {
  raw.prepare('UPDATE network_olt_switches SET oid_profile=? WHERE id=?').run('{}',id);
  await mutate(env,s,id,'test-snmp',{revision:2,request_id:'probe-00112233'});
  const probePolicy=await agent('poll');
  assert.deepEqual(probePolicy.profile,probeDefaults); // Installed collectors still read this field.
  assert.deepEqual(probePolicy.probe_profile,probeDefaults);
  assert.deepEqual(probePolicy.telemetry_profile,{});
  probe=probePolicy.job;
  assert.equal(probe.operation,'probe');
  assert.equal(raw.prepare('SELECT oid_profile FROM network_olt_switches WHERE id=?').get(id).oid_profile,'{}');
 } finally {raw.prepare('UPDATE network_olt_switches SET oid_profile=? WHERE id=?').run(savedProfile,id)}
 const probeAck={id:probe.id,lease:probe.lease,status:'verified',result:'Fixture · 12 days'};
 assert.deepEqual(await agent('ack',probeAck),{accepted:true});
 const probeRow=()=>raw.prepare("SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?").get(s.tenant,id,probe.id);
 const firstReceipt=probeRow();
 // A repeated request is idempotent only within the exact device revision.
 assert.deepEqual(await mutate(env,s,id,'test-snmp',{revision:2,request_id:probe.id}),{id:probe.id,status:'verified',queued:false});
 try {
  raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);
  await assert.rejects(mutate(env,s,id,'test-snmp',{revision:3,request_id:probe.id}),status(409));
  assert.deepEqual(probeRow(),firstReceipt);
 } finally {raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id)}
 // A concurrent revision change after enqueue must not return a stale success.
 const originalPrepare=db.prepare;
 const raceRequest='probe-revision-race';
 try {
  db.prepare=function(q){
   const statement=originalPrepare.call(db,q);
   if(q.includes('INSERT INTO network_olt_operations')){
    const run=statement.run;
    statement.run=function(){const out=run.call(this);raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);return out};
   }
   return statement;
  };
  await assert.rejects(mutate(env,s,id,'test-snmp',{revision:2,request_id:raceRequest}),status(409));
 } finally {
  db.prepare=originalPrepare;
  raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id);
  raw.prepare('DELETE FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').run(s.tenant,id,raceRequest);
 }
 assert.deepEqual(await agent('ack',probeAck),{accepted:true});
 assert.deepEqual(probeRow(),firstReceipt);
 raw.prepare("UPDATE network_olt_operations SET lease_until=? WHERE tenant_id=? AND device_id=? AND id=?").run(at-1,s.tenant,id,probe.id);
 const expiredReceipt=probeRow();
 assert.deepEqual(await agent('ack',probeAck),{accepted:true});
 for(const change of [{result:'different'},{status:'failed'},{lease:'wrong-lease'}]){
  await assert.rejects(agent('ack',{...probeAck,...change}),status(409));
  assert.deepEqual(probeRow(),expiredReceipt);
 }
 await assert.rejects(agent('ack',{...probeAck,status:['verified']}),status(400));
 try {
  db.batch=async items=>{raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);return originalBatch.call(db,items)};
  await assert.rejects(agent('ack',probeAck),status(409));
 } finally {db.batch=originalBatch;raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id)}
 assert.deepEqual(probeRow(),expiredReceipt);
 assert.equal(raw.prepare("SELECT status FROM network_olt_operations WHERE id=?").get(spec.request_id).status,"running");
 // Preserve the main branch's safe connectivity diagnostics without accepting
 // raw credential/transport details, or rewriting an immutable terminal ACK.
 for(const [request_id,result,expected] of [
  ['probe-failure-01','SNMP authentication failed','SNMP authentication failed'],
  ['probe-failure-02','raw fixture-secret','Collector could not verify operation'],
  ['probe-failure-03',['SNMP timeout'],'Collector could not verify operation'],
 ]) {
  await mutate(env,s,id,'test-snmp',{revision:2,request_id});
  const failure=(await agent('poll')).job;
  assert.equal(failure.id,request_id);
  const receipt={id:failure.id,lease:failure.lease,status:'failed',result};
  assert.deepEqual(await agent('ack',receipt),{accepted:true});
  const row=()=>raw.prepare('SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,request_id);
  const stored=row();
  assert.equal(stored.result_text,expected);
  assert.deepEqual(await agent('ack',receipt),{accepted:true});
  await assert.rejects(agent('ack',{...receipt,result:'Device denied SNMP access'}),status(409));
  assert.deepEqual(row(),stored);
 }
 const fullBatch={sampled_at:at+2,onus:Array.from({length:100},(_,i)=>({key:'9.'+i,rx_power_dbm:-20}))};
 assert.deepEqual(await agent('telemetry',fullBatch),{accepted:true});
 const beforeReplay=beforeEqual();
 assert.deepEqual(await agent('telemetry',fullBatch),{accepted:true});
 assert.equal(beforeEqual(),beforeReplay);
 assert.equal(raw.prepare("SELECT count(*) n FROM network_olt_onus WHERE device_id=? AND onu_key LIKE '9.%'").get(id).n,100);
 await mutate(env,s,id,'save',{...input,snmp_rw_enabled:false,revision:2});
 const historical=raw.prepare("SELECT snmp_rw_enabled,snmp_rw_community_enc FROM network_olt_switches WHERE id=?").get(id);
 assert.equal(historical.snmp_rw_enabled,1);assert.equal(historical.snmp_rw_community_enc,"legacy-cipher-fixture");
 await assert.rejects(mutate(env,s,id,'snmp-write',{...spec,revision:3}),status(403));
 await assert.rejects(mutate(env,s,id,'delete',{revision:2}),status(409));await mutate(env,s,id,'delete',{revision:3});
 await assert.rejects(agent('poll'),status(403));
 assert.equal(raw.prepare('SELECT name FROM erp_mikrotik_routers WHERE id=12').get().name,'protected');

 // Reconcile main's private / public DST NAT path and audited collector release
 // without restoring legacy SNMP write authorization or modifying its history.
 raw.exec("CREATE TABLE nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json)");
 const usm={user:"fixture",auth:"fixture-auth",priv:"fixture-priv",authProtocol:"MD5",privProtocol:"DES"};
 const pub={...input,name:"Synthetic public path",host:"11.12.13.14",device_category:"SWITCH",snmp_access:"dst_nat",snmp_version:"3",snmp_port:18161,ro_credential:usm};
 const nat=await mutate(env,s,undefined,"save",pub);
 assert.equal((await ownDevice(db,s,nat.id)).snmp_access,"dst_nat");
 await assert.rejects(mutate(env,s,nat.id,"enroll",{revision:1}),status(400));
 await assert.rejects(mutate(env,s,nat.id,"snmp-write",{...spec,revision:1}),status(403));
 await assert.rejects(mutate(env,s,undefined,"save",{...pub,host:"10.1.2.3"}),status(400));
 await assert.rejects(mutate(env,s,undefined,"save",{...pub,host:"11.12.13.15",snmp_version:"2c",ro_credential:"fixture"}),status(400));
 const local=await mutate(env,s,undefined,"save",{...input,name:"Release fixture",host:"release.invalid"});
 const localEnrollment=await mutate(env,s,local.id,"enroll",{revision:1});
 const localRequest=new Request(request.url,{headers:{authorization:"Bearer "+localEnrollment.token}});
 await mutate(env,s,local.id,"test-snmp",{revision:2,request_id:"probe-release-001"});
 // Simulate a path-policy change independently of the old collector revision.
 // Neither an existing token nor an old queued request may authorize public polling.
 const pathKey=snmpAccessKey(s.tenant,local.id);
 for(const path of ["dst_nat","invalid",null]){
  raw.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(pathKey,path);
  await assert.rejects(collector(env,localRequest,{device_id:local.id,revision:2,op:"poll"}),status(409));
  await assert.rejects(collector(env,localRequest,{device_id:local.id,revision:2,op:"telemetry",sampled_at:at,health:{oper_status:"online"}}),status(409));
  await assert.rejects(mutate(env,s,local.id,"test-snmp",{revision:2,request_id:"probe-release-001"}),status(409));
  assert.equal(raw.prepare("SELECT status FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?").get(s.tenant,local.id,"probe-release-001").status,"pending");
 }
 raw.prepare("DELETE FROM settings WHERE key=?").run(pathKey);
 raw.prepare("INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,status,requested_at) VALUES(?,?,?,?,?,'admin','running',?)").run(s.tenant,local.id,"legacy-uncertain",s.actor.staffId,2,at);
 await assert.rejects(mutate(env,s,local.id,"release-collector",{revision:2,confirm:true}),status(409));
 assert.equal((await ownDevice(db,s,local.id)).enrolled,true);
 raw.prepare("UPDATE network_olt_operations SET status='failed' WHERE tenant_id=? AND device_id=? AND id=?").run(s.tenant,local.id,"legacy-uncertain");
 await assert.rejects(mutate(env,s,local.id,"release-collector",{revision:2}),status(400));
 await mutate(env,s,local.id,"release-collector",{revision:2,confirm:true});
 assert.equal((await ownDevice(db,s,local.id)).enrolled,false);
 assert.equal(raw.prepare("SELECT status FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?").get(s.tenant,local.id,"probe-release-001").status,"cancelled");
 assert.equal(raw.prepare("SELECT count(*) n FROM nms_audit_logs WHERE entity_id=?").get(local.id).n,1);
 await assert.rejects(collector(env,localRequest,{device_id:local.id,revision:2,op:"poll"}),status(403));
 await assert.rejects(mutate(env,s,local.id,"release-collector",{revision:2,confirm:true}),status(409));
 console.log('PASS additive migration replay, scoped CRUD, immutable ERP router, encrypted credentials, collector enrollment and stale leases, legacy write denial, read-only probe and fail-closed SNMP mode');
})().catch(e=>{console.error(e);process.exitCode=1});
