// Actual workspace/IPAM loaders and canonical SQLite scope queries. Remote
// report bodies are synthetic here; original SQL/receiver parity is tested by
// test_history_live.py. No network, runtime configuration or provider writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
for(const ext of ['.ts','.tsx'])require.extensions[ext]=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
const compile=(file,imports)=>{const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module,exports:module.exports,require:name=>imports[name]??{},Request,Response,URL,Date,Number,Map,Set,JSON,Object,Promise,console:{error(){}},AbortSignal},{filename:file});return module.exports;};
const sql=new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,branch_id,pop_id,is_active);
CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name,mikrotik_router_id,is_active,last_seen_at);
CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,last_seen_at);
CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id,access_level);
CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes;
CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name,username,package_id,mikrotik_router_id,archived_at,protocol_type);
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE network_pppoe_sessions(id INTEGER PRIMARY KEY,router_id,customer_id,pppoe_username,remote_ip,status,ended_at,last_seen_at);
INSERT INTO erp_mikrotik_routers VALUES(4,'Router A',1,11,1),(5,'Router B',1,12,1);
INSERT INTO network_ingest_routers VALUES(8,'Source A',4,1,NULL),(9,'Source B',5,1,NULL);
INSERT INTO staff_branch_scopes VALUES(7,1,11,'read');
INSERT INTO scope_hardware_permissions VALUES('pop:11','["mikrotik.view"]');
INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
INSERT INTO mikrotik_managed_routers VALUES(4,'owner_standalone'),(5,'owner_standalone');`);
for(const file of ['0026_ip_management.sql','0027_cloudflare_network_ingest.sql','0039_mikrotik_live_telemetry.sql','0062_packet_loss_sites.sql','0159_ipam_observations.sql','0160_ipam_managed_addresses.sql'])sql.exec(fs.readFileSync('migrations/'+file,'utf8'));
sql.exec('CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at)');
let remoteMode=false,queries=[],writes=0,legacyProbeSql,legacyProbeArgs;
let splitSource=false,sourceFailure=false,sourceSelections=0,sourceReads=0;
const defaultMinimum={network_router_ping_samples:1,network_custom_ping_samples:0,network_traffic_samples:1};
let expectedMinimum={...defaultMinimum};
const rawSql=new DatabaseSync(':memory:');
for(const [name,id] of Object.entries({network_router_ping_samples:91,network_custom_ping_samples:92,network_traffic_samples:93}))rawSql.exec('CREATE TABLE '+name+'(id INTEGER PRIMARY KEY);INSERT INTO '+name+' VALUES('+id+')');
const rawDb={prepare(query){assert.match(query,/^SELECT COALESCE\(MAX\(id\),0\) AS through_id FROM network_(router_ping|custom_ping|traffic)_samples$/);return {async first(){sourceReads++;return rawSql.prepare(query).get();}};}};
const sourceSelector={async resolveRawHistorySource(environment){assert.equal(environment,env);sourceSelections++;if(sourceFailure)throw Error('Private source receipt mismatch');return rawDb;}};
function statement(query,params=[]){return {bind:(...args)=>statement(query,args),first:async key=>{if(splitSource&&/\bnetwork_(?:router_ping|custom_ping|traffic)_samples\b/.test(query))assert.fail('Watermark read used canonical business DB');queries.push(query);const row=sql.prepare(query).get(...params);return key?row?.[key]??null:row??null;},all:async()=>{
 queries.push(query);
 if(/WITH latest AS/.test(query)){legacyProbeSql=query;legacyProbeArgs=params;}
 if(remoteMode&&/FROM network_(?:router_ping|custom_ping|traffic)_samples/.test(query)&&!query.startsWith('SELECT COALESCE(MAX(id),0)'))throw Error('Remote route attempted a raw D1 sample fallback');
 return {success:true,results:sql.prepare(query).all(...params)};
 },run:async()=>{writes++;const r=sql.prepare(query).run(...params);return {success:true,meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}};}
const db={prepare:statement,batch:async statements=>{sql.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(await s.run());sql.exec('COMMIT');return rows;}catch(e){sql.exec('ROLLBACK');throw e;}}};
let actor={staffId:7,role:'staff',permissions:['network.view','network.mikrotik.view']},off=[],revision=1,feature=true,afterRemote=()=>{},remoteCalls=0,outage=false,empty=false;
const auth={getStaffSession:async()=>actor,hasPermission:(s,k)=>s.permissions.includes('*')||s.permissions.includes(k),isSameOrigin:()=>true};
const collection=require('../app/lib/mikrotik-collection.server.ts'),{collectionPreset}=require('../app/lib/mikrotik-collection.ts'),ipam=require('../app/lib/ipam.server.ts');
const {installationTenant}=require('../app/lib/installation-identity.server.ts'),hardware=require('../app/lib/hardware-permissions.ts'),{hardwareAccess}=require('../app/lib/hardware-permissions.server.ts');
const {legacyPolicy,workspaceTabs}=require('../app/lib/mikrotik-workspace.ts'),{effectiveRouterPolicy}=require('../app/lib/device-visibility.server.ts');
const {routerReadSenderSql}=require('../app/lib/mikrotik-traffic-read.server.ts'),{oracleHistoryEnabled,oracleRecordedHistoryMode}=require('../app/lib/oracle-history.server.ts');
const access=compile('app/lib/mikrotik-workspace.server.ts',{'./installation-identity.server':{installationTenant},'./hardware-permissions.server':{hardwareAccess},'./hardware-permissions':hardware,'./auth.server':auth,'./enterprise-controls.server':{featureEnabled:async()=>feature}});
const policy=legacyPolicy([],false),key='custom_'+'a'.repeat(24),ip='10.2.3.4',stamp=new Date(Date.now()-30000).toISOString();
const setCollection=p=>sql.prepare("INSERT INTO settings(key,value) VALUES('network.mikrotik.collection.inventory.4',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(p));
setCollection(collectionPreset(true));sql.exec("INSERT INTO settings(key,value) VALUES('network.ipam.enabled.8','1')");
sql.prepare('INSERT INTO network_ping_targets(name,address,target_key,is_enabled,updated_at) VALUES(?,?,?,?,?)').run('Current target','target.fixture.invalid',key,1,'2020-01-01T00:00:00Z');
const addPing=sql.prepare('INSERT INTO network_router_ping_samples(router_id,event_id,target_key,target_label,status,latency_ms,packet_loss,source_timestamp,received_at,destination_ip) VALUES(?,?,?,?,?,?,?,?,?,?)');
addPing.run(8,'fresh','gateway','Gateway','online',7,0,stamp,stamp,ip);
sql.prepare('INSERT INTO network_traffic_samples VALUES(1,8,?,?,?,?,?)').run('aggregate',0,42,stamp,stamp);
const env={DB:db,PAYMENT_POLICY_MODE:'owner_standalone',ORACLE_HISTORY_MODE:'disabled'};
const transport={
 async readOracleWorkspaceLive(environment,input){remoteCalls++;assert.equal(environment,env);assert.equal(input.tenant,'owner_standalone');assert.deepEqual(Array.from(input.routerIds),[8]);assert.equal(input.targets[0].target_key,key);assert.equal(input.minimum.network_router_ping_samples,expectedMinimum.network_router_ping_samples);assert.equal(input.minimum.network_traffic_samples,expectedMinimum.network_traffic_samples);assert.equal(input.minimum.network_custom_ping_samples,expectedMinimum.network_custom_ping_samples);assert.equal(input.ping,true);assert.equal(input.graph,true);
  if(outage)throw Error('fixture secret must not escape');afterRemote();return empty?{pings:[],traffic:null,history:[]}:{pings:[{target_key:'gateway',target_label:'Gateway',latency_ms:7,packet_loss:0,status:'online',observed_at:stamp}],traffic:{rx_bps:0,tx_bps:42,observed_at:stamp},history:[{rx_bps:0,tx_bps:42,observed_at:stamp}]};},
 async readOracleIpamProbes(environment,input,primary){assert.equal(!!primary,env.ORACLE_HISTORY_PRIMARY_MODE==="sealed-v1");remoteCalls++;assert.equal(environment,env);assert.equal(input.routerId,8);assert.equal(input.tenant,'owner_standalone');assert.equal(input.minimum.network_router_ping_samples,expectedMinimum.network_router_ping_samples);assert.equal(input.targets[0].address,'target.fixture.invalid');assert.equal(input.minimum.network_custom_ping_samples,expectedMinimum.network_custom_ping_samples);assert(Number.isFinite(Date.parse(input.cutoff)));
  if(outage)throw Error('fixture secret must not escape');const rows=empty?[]:sql.prepare(legacyProbeSql).all(8,8,input.cutoff);afterRemote();return rows;}
};
let primaryPins=0;
const pinOraclePrimaryReader=async(environment,database,tenant,recheck)=>{
 assert.equal(environment,env);assert.equal(database,db);assert.equal(tenant,"owner_standalone");primaryPins++;await recheck();
 return Object.freeze({tenant,throughIds:Object.freeze({...expectedMinimum}),read:async()=>{throw Error("Unexpected direct transport in caller fixture")}});
};
const shared={'../lib/raw-history-source.server':sourceSelector,'../lib/auth.server':auth,'../lib/oracle-history.server':{oracleHistoryEnabled,oracleRecordedHistoryMode,pinOraclePrimaryReader},'../lib/oracle-live-history.server':transport,'../lib/mikrotik-collection.server':collection,'../lib/installation-identity.server':{installationTenant},'../lib/collector-policy.server':require('../app/lib/collector-policy.server.ts')};
const workspace=compile('app/routes/api.mikrotik.workspace.ts',{...shared,'../lib/hardware-permissions':hardware,'../lib/device-visibility.server':{deviceOverrides:async()=>off,effectiveRouterPolicy},'../lib/mikrotik-workspace.server':{...access,workspacePolicy:async()=>({policy,revision,legacy:[]}),requireTab:(p,tab)=>{if(!p.tabs.includes(tab))access.unavailable(403,'Hidden tab');}},'../lib/mikrotik-workspace':{workspaceTabs},'../lib/mikrotik-traffic-read.server':{routerReadSenderSql}});
const ipamRoute=compile('app/routes/api.ip-management.tsx',{...shared,'../lib/ipam.server':ipam});
async function call(kind){const request=new Request(kind==='workspace'?'https://fixture.invalid/api/mikrotik/workspace?tab=routers&router_id=4&readings=1':'https://fixture.invalid/api/ip-management?view=map&router_id=8');const response=await (kind==='workspace'?workspace:ipamRoute).loader({request,context:{cloudflare:{env}}});return {status:response.status,body:await response.json()};}
const enable=()=>{env.ORACLE_HISTORY_MODE='pinned-v1';remoteMode=true;remoteCalls=0;queries=[];};
function reset(){delete env.RAW_HISTORY_SOURCE_MODE;for(const k of ["ORACLE_HISTORY_PRIMARY_MODE","ORACLE_HISTORY_PRIMARY_GENERATION_ID","ORACLE_HISTORY_PRIMARY_SEAL","ORACLE_HISTORY_SOURCE_ID","ORACLE_HISTORY_HMAC_KEY","ORACLE_HISTORY_URL"])delete env[k];primaryPins=0;splitSource=false;sourceFailure=false;sourceSelections=0;sourceReads=0;expectedMinimum={...defaultMinimum};actor={staffId:7,role:'staff',permissions:['network.view','network.mikrotik.view']};off=[];revision=1;feature=true;afterRemote=()=>{};outage=false;empty=false;setCollection(collectionPreset(true));sql.exec("UPDATE erp_mikrotik_routers SET branch_id=1,pop_id=11,is_active=1 WHERE id=4;UPDATE network_ingest_routers SET mikrotik_router_id=4,is_active=1 WHERE id=8;UPDATE mikrotik_managed_routers SET tenant_id='owner_standalone' WHERE router_id=4;UPDATE reseller_wallet_installation SET tenant_id='owner_standalone';DELETE FROM staff_branch_scopes;INSERT INTO staff_branch_scopes VALUES(7,1,11,'read');UPDATE network_ping_targets SET address='target.fixture.invalid',name='Current target',updated_at='2020-01-01T00:00:00Z',is_enabled=1;UPDATE settings SET value='1' WHERE key='network.ipam.enabled.8';DELETE FROM settings WHERE key='network.collector.control.v1' OR key LIKE 'network.collector.policy-revision.%'");enable();}
(async()=>{
 await ipam.recordIpam(db,8,{arp:[{ip,state:'reachable',mac:'02:00:00:00:00:02'}],networks:[{cidr:'10.2.3.0/24'}]},Date.now()-1000,'fixture-ipam',new Date().toISOString());writes=0;
 let old=await call('workspace');assert.equal(old.status,200);assert.equal(old.body.traffic.rx_bps,0);assert.equal(remoteCalls,0);assert(old.body.pings.some(r=>r.target_key===key&&r.status==='unknown'));
 const oldIpam=await call('ipam');assert.equal(oldIpam.status,200);assert.equal(oldIpam.body.rows[0].latency,7);assert(legacyProbeSql);assert.equal(legacyProbeArgs[0],8);
 for(const kind of ['workspace','ipam']){
  reset();let result=await call(kind);assert.equal(result.status,200);assert.equal(remoteCalls,1);assert.equal(writes,0);if(kind==='workspace'){assert.equal(result.body.traffic.rx_bps,0);assert.equal(result.body.history[0].observed_at,stamp);}else assert.equal(result.body.rows[0].latency,oldIpam.body.rows[0].latency);
  reset();empty=true;result=await call(kind);assert.equal(result.status,200);if(kind==='workspace'){assert.equal(result.body.traffic,null);assert.deepEqual(result.body.history,[]);}else assert.equal(result.body.rows[0].latency,null);
  reset();outage=true;result=await call(kind);assert.equal(result.status,503);assert(!JSON.stringify(result.body).includes('fixture secret'));assert.equal(remoteCalls,1);
  const mutations=[
   ['session revoked',()=>actor=null],['permission revoked',()=>actor={...actor,permissions:[]}],['staff replaced',()=>actor={...actor,staffId:8}],
   ['Branch/POP reassigned',()=>sql.exec('UPDATE erp_mikrotik_routers SET pop_id=12 WHERE id=4')],['staff scope removed',()=>sql.exec('DELETE FROM staff_branch_scopes')],
   ['foreign owner',()=>sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=4")],['installation changed',()=>sql.exec("UPDATE reseller_wallet_installation SET tenant_id='foreign'")],
   ['sender remapped',()=>sql.exec('UPDATE network_ingest_routers SET mikrotik_router_id=5 WHERE id=8')],['sender disabled',()=>sql.exec('UPDATE network_ingest_routers SET is_active=0 WHERE id=8')],
   ['target changed',()=>sql.exec("UPDATE network_ping_targets SET address='edited.fixture.invalid',updated_at='2026-12-08T00:00:00Z'")],['target renamed',()=>sql.exec("UPDATE network_ping_targets SET name='Renamed'")],['target disabled',()=>sql.exec('UPDATE network_ping_targets SET is_enabled=0')],
   ['collection disabled',()=>setCollection(collectionPreset(false))],['collector pause/resume revision',()=>sql.exec("INSERT INTO settings(key,value) VALUES('network.collector.policy-revision.network.collector.control.v1','new-master-revision')")],['device pause/resume revision',()=>sql.exec("INSERT INTO settings(key,value) VALUES('network.collector.policy-revision.network.collector.device.inventory.4','new-device-revision')")],['collector master paused',()=>sql.prepare("INSERT INTO settings(key,value) VALUES('network.collector.control.v1',?)").run(JSON.stringify({enabled:false,primary_node_id:null,backup_node_id:null,failover_enabled:false,offline_after_seconds:180}))],
   ...(kind==='workspace'?[['family hidden',()=>off=['family.mikrotik']],['tab hidden',()=>off=['tab.setup']],['policy revised',()=>revision++],['feature revoked',()=>feature=false]]:[['IPAM collection removed',()=>sql.exec("UPDATE settings SET value='0' WHERE key='network.ipam.enabled.8'")]])
  ];
  for(const [name,mutate] of mutations){reset();afterRemote=mutate;result=await call(kind);assert([403,404,409].includes(result.status),kind+' '+name+' returned '+result.status);assert.equal(remoteCalls,1);assert.equal(result.body.rows,undefined);assert.equal(result.body.pings,undefined);assert.equal(result.body.traffic,undefined);assert.equal(writes,0);}
  reset();setCollection(collectionPreset(false));result=await call(kind);assert.equal(result.status,200);assert.equal(remoteCalls,0,'Disabled collection never reads remote samples');if(kind==='workspace')assert.deepEqual(result.body,{});
  reset();env.ORACLE_HISTORY_MODE='invalid';result=await call(kind);assert.equal(result.status,503);assert.equal(remoteCalls,0);
  reset();env.ORACLE_HISTORY_MODE='disabled';remoteMode=false;result=await call(kind);assert.equal(result.status,200);assert.equal(remoteCalls,0);assert.equal(writes,0);
 }
 // IPAM intentionally has only a lower source-time bound and excludes a NULL
 // latest latency. Compare the real legacy query and the optional caller path.
 for(const [name,sourceTime,latency,expected] of [
  ['fresh',stamp,7,7],['stale','2020-01-01T00:00:00Z',7,null],
  ['future source time','2035-01-01T00:00:00Z',7,7],['NULL latest latency',stamp,null,null]
 ]){
  reset();sql.prepare('UPDATE network_router_ping_samples SET source_timestamp=?,latency_ms=? WHERE id=1').run(sourceTime,latency);
  env.ORACLE_HISTORY_MODE='disabled';remoteMode=false;const original=await call('ipam');assert.equal(original.status,200);assert.equal(original.body.rows[0].latency,expected,name);
  enable();const remote=await call('ipam');assert.equal(remote.status,200);assert.equal(remote.body.rows[0].latency,original.body.rows[0].latency,name+' original query parity');assert.equal(remoteCalls,1);
 }
 for(const kind of ['workspace','ipam']){
  reset();splitSource=true;env.RAW_HISTORY_SOURCE_MODE='retained-source-v1';expectedMinimum={network_router_ping_samples:91,network_custom_ping_samples:92,network_traffic_samples:93};
  let result=await call(kind);assert.equal(result.status,200,kind+' uses qualified raw source');assert.equal(sourceSelections,1);assert.equal(sourceReads,kind==='workspace'?3:2);assert.equal(remoteCalls,1);assert.equal(writes,0);
  reset();splitSource=true;sourceFailure=true;env.RAW_HISTORY_SOURCE_MODE='retained-source-v1';result=await call(kind);assert.equal(result.status,503);assert.equal(sourceReads,0);assert.equal(remoteCalls,0);assert(!JSON.stringify(result.body).includes('Private source'));
  reset();env.RAW_HISTORY_SOURCE_MODE='disabled';result=await call(kind);assert.equal(result.status,200);assert.equal(sourceSelections,0,'Disabled selector performs no resolution');
 }
 const primaryMode=()=>{
  reset();env.ORACLE_HISTORY_MODE='disabled';env.ORACLE_HISTORY_PRIMARY_MODE='sealed-v1';
  env.ORACLE_HISTORY_PRIMARY_GENERATION_ID='fixture-generation';env.ORACLE_HISTORY_PRIMARY_SEAL='a'.repeat(64);
  env.ORACLE_HISTORY_SOURCE_ID='fixture-source';env.ORACLE_HISTORY_HMAC_KEY='k'.repeat(32);env.ORACLE_HISTORY_URL='https://fixture.invalid/history/v1';
  splitSource=true;expectedMinimum={network_router_ping_samples:11,network_custom_ping_samples:3,network_traffic_samples:8};
 };
 primaryMode();sql.prepare('UPDATE network_router_ping_samples SET source_timestamp=?,latency_ms=? WHERE id=1').run(stamp,7);
 let primaryResult=await call('ipam');assert.equal(primaryResult.status,200);assert.equal(primaryResult.body.rows[0].latency,7);assert.equal(primaryPins,1);assert.equal(remoteCalls,1);assert.equal(sourceSelections,0);assert.equal(sourceReads,0);
 primaryMode();delete env.ORACLE_HISTORY_PRIMARY_SEAL;primaryResult=await call('ipam');assert.equal(primaryResult.status,503);assert.equal(primaryPins,0);assert.equal(remoteCalls,0);
 primaryMode();env.RAW_HISTORY_SOURCE_MODE='retained-source-v1';primaryResult=await call('ipam');assert.equal(primaryResult.status,503);assert.equal(sourceSelections,0);assert.equal(remoteCalls,0);
 primaryMode();setCollection(collectionPreset(false));primaryResult=await call('ipam');assert.equal(primaryResult.status,200);assert.equal(primaryPins,0);assert.equal(remoteCalls,0);
 primaryMode();afterRemote=()=>sql.exec("UPDATE network_ping_targets SET name='Changed'");primaryResult=await call('ipam');assert.equal(primaryResult.status,409);assert.equal(primaryResult.body.rows,undefined);assert.equal(writes,0);
 reset();
 console.log('PASS actual workspace/IPAM Oracle callers: measured zero and null/empty receipts, preserved legacy results, canonical watermarks, current session/permission/tenant/Branch/POP/mapping/target/collector-policy rechecks, outage without raw fallback and disabled-mode compatibility.');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{sql.close();rawSql.close();});
