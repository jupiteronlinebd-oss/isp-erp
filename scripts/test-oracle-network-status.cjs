// Actual Worker entry point and Oracle status helper against the existing
// canonical SQLite fixture. Only the typed receiver boundary is synthetic;
// its input/result semantics are checked against the actual legacy SQL.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const fixtureSource=fs.readFileSync('scripts/test-phase2-network-queries.cjs','utf8');
const prefix=fixtureSource.slice(0,fixtureSource.indexOf('const source=fs.readFileSync("workers/app.ts"'));
assert(prefix.length>1000);
const f=new Function('require',prefix+'\nreturn {sql,DB,queries,tenant,collectionPreset,routerCollection,parseCollection,hardwareAccess,hardwareAllowed,tenantForWorkspace,hasPermission,oracleHistoryEnabled,stamp,keys,setPolicy,ping};')(require);
const {sql,tenant,collectionPreset,routerCollection,parseCollection,hardwareAccess,hardwareAllowed,tenantForWorkspace,hasPermission,oracleHistoryEnabled,stamp,keys,setPolicy,ping}=f;
const {deviceRight}=require('../app/lib/hardware-permissions.ts');
sql.exec(`CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,type,device_type,ip_address,status,branch_id,pop_id);
CREATE TABLE network_ingest_device_map(router_id,device_id);
INSERT INTO network_devices VALUES(1,'Visible OLT','olt','olt','192.0.2.1','online',10,100),(2,'Visible Switch','switch','switch','192.0.2.2','offline',10,100),(3,'Foreign OLT','olt','olt','192.0.2.3','online',20,200),(4,'Direct POP OLT','olt','olt','192.0.2.4','online',NULL,300);
INSERT INTO network_ingest_device_map VALUES(70,1),(70,3),(80,3),(700,2),(150,4);
UPDATE scope_hardware_permissions SET grants_json='["mikrotik.view","olt.view","switch.view"]' WHERE scope='pop:100';
INSERT INTO network_router_telemetry(router_id,event_id,cpu_load,source_timestamp,received_at) VALUES(70,'t70',0,datetime('now'),datetime('now')),(80,'t80',99,datetime('now'),datetime('now')),(700,'t700',7,datetime('now'),datetime('now'));
INSERT INTO network_router_link_state(router_id,interface_name,link_type,status) VALUES(70,'ether1','interface','up'),(80,'ether2','interface','down'),(700,'ether3','interface','up');
INSERT INTO network_router_link_events(router_id,event_id,interface_name,link_type,status,source_timestamp) VALUES(70,'e70','ether1','interface','up',datetime('now')),(80,'e80','ether2','interface','down',datetime('now')),(700,'e700','ether3','interface','up',datetime('now'));`);
let actor,remote=false,captures=[],requests=[],expected=null,afterRemote=()=>{},outage=false,sessionRequests=[],entryRequest,rawReadAttempts=0;
let splitSource=false,sourceFailure=false,sourceSelections=0,sourceReads=0;
const rawSql=new (require('node:sqlite').DatabaseSync)(':memory:');
for(const [name,id] of Object.entries({network_router_ping_samples:91001,network_custom_ping_samples:92001,network_traffic_samples:93001}))rawSql.exec('CREATE TABLE '+name+'(id INTEGER PRIMARY KEY);INSERT INTO '+name+' VALUES('+id+')');
const rawDb={prepare(query){assert(query.startsWith('SELECT (SELECT COALESCE(MAX(id),0)'));return {async first(){sourceReads++;return rawSql.prepare(query).get();}};}};
const sourceSelector={async resolveRawHistorySource(environment){assert.equal(environment,env);sourceSelections++;if(sourceFailure)throw Error('Private transfer receipt mismatch');return rawDb;}};
const raw=q=>/\bnetwork_(?:router_ping|custom_ping|traffic)_samples\b/.test(q);
const DB={prepare(query){if(splitSource&&raw(query))assert.fail('Status watermark read canonical business DB');if(remote&&raw(query)&&!query.startsWith('SELECT (SELECT COALESCE(MAX(id),0)')){rawReadAttempts++;throw Error('Raw D1 fallback in Oracle status: '+query.slice(0,100));}const item=f.DB.prepare(query);let args=[];return {
 bind(...values){args=values;item.bind(...values);return this;},
 async all(){const result=await item.all();if(!remote&&raw(query))captures.push({query,args:[...args],results:structuredClone(result.results)});return result;},
 first:key=>item.first(key),run:()=>assert.fail('Status attempted a write')
 };},batch:()=>assert.fail('Status attempted a batch write')};
const env={DB,PAYMENT_POLICY_MODE:'owner_standalone',ORACLE_HISTORY_MODE:'disabled'};
const auth={hasPermission,getStaffSession:async(environment,request)=>{assert.equal(environment,env);assert.notEqual(request,entryRequest,'Revalidation must use a fresh request, not cached request auth');sessionRequests.push(request);return actor;}};
const receiver={async readOracleIngestStatus(environment,input){
 assert.equal(environment,env);assert(expected);requests.push(structuredClone(input));assert.equal(input.tenant,tenant);assert.equal(input.mode,expected.mode);assert(Number.isSafeInteger(input.asOfMs));
 assert.deepEqual(Array.from(input.routers,row=>({...row})),expected.routers,'Exact canonical inventory-to-telemetry mapping and names');
 assert.deepEqual(Array.from(input.targets,row=>({...row})),expected.targets,'Complete current enabled target versions');
 for(const [table,active] of Object.entries({network_router_ping_samples:true,network_custom_ping_samples:input.mode==='ping',network_traffic_samples:input.mode==='full'}))assert.equal(input.minimum[table],active?(splitSource?rawSql:sql).prepare('SELECT COALESCE(MAX(id),0) AS n FROM '+table).get().n:0);
 if(outage)throw Error('fixture private outage');const result=structuredClone(expected.measurements);afterRemote();return result;
}};
const compile=(file,imports)=>{const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,require:name=>{if(!(name in imports))throw Error('Unmapped status import: '+name);return imports[name];},Request,Response,URL,Date,Number,Object,JSON,Map,Set,Promise,console},{filename:file});return module.exports;};
const helper=compile('workers/lib/oracle-network-status.ts',{
 '../../app/lib/raw-history-source.server':sourceSelector,
 '../../app/lib/auth.server':auth,'../../app/lib/hardware-permissions.server':{hardwareAccess},'../../app/lib/hardware-permissions':{hardwareAllowed,deviceRight},
 '../../app/lib/mikrotik-workspace.server':{tenantForWorkspace},'../../app/lib/mikrotik-collection.server':{parseCollection,routerCollection},
 '../../app/lib/oracle-history.server':{oracleHistoryEnabled},'../../app/lib/oracle-live-history.server':receiver,
 '../../app/lib/collector-policy.server':require('../app/lib/collector-policy.server.ts')
});
const worker=fs.readFileSync('workers/app.ts','utf8'),tree=ts.createSourceFile('worker.ts',worker,ts.ScriptTarget.Latest,true);
const declaration=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='handleNetworkIngestStatus');assert(declaration);
const exportsUnderTest={};
vm.runInNewContext(ts.transpileModule(declaration.getText(tree)+'\nexport {handleNetworkIngestStatus};',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:exportsUnderTest,require:name=>{assert.equal(name,'./lib/oracle-network-status');return helper;},Response,Request,URL,Date,Number,Set,Map,Promise,console,tenantForWorkspace,hardwareAccess,hardwareAllowed,deviceRight,hasPermission,routerCollection,parseCollection});
async function call(params='',method='GET'){
 entryRequest=new Request('https://fixture.invalid/api/network-ingest/status?'+params,{method});
 try{const response=await exportsUnderTest.handleNetworkIngestStatus(entryRequest,env,actor);return {status:response.status,body:await response.json()};}
 catch(error){if(error instanceof Response)return {status:error.status,body:await error.json()};throw error;}
}
async function baseline(params=''){
 remote=false;env.ORACLE_HISTORY_MODE='disabled';captures=[];const result=await call(params);assert.equal(result.status,200);
 const mode=new URLSearchParams(params).get('view')==='ping'?'ping':'full';
 const pingRows=captures.find(row=>row.query.startsWith('WITH RECURSIVE targets'));
 const history=captures.find(row=>row.query.startsWith('SELECT p.*,r.name AS router_name FROM network_ingest_routers'));
 const traffic=captures.find(row=>row.query.startsWith('WITH recent AS'));
 const ids=mode==='ping'?(pingRows?.args.slice(0,pingRows.args.length/2)??[]):(history?.args??[]);
 expected={mode,routers:result.body.routers.filter(row=>ids.includes(row.id)).map(({id,name,mikrotik_router_id})=>({id,name,mikrotik_router_id})),
  targets:mode==='ping'?sql.prepare('SELECT target_key,name,address,updated_at FROM network_ping_targets WHERE is_enabled=1 ORDER BY id LIMIT 257').all().map(row=>({...row})):[],
  measurements:{pingSamples:pingRows?.results??[],pingHistory:history?.results??[],trafficSamples:traffic?.results??[]}};
 if(mode==='ping'&&pingRows)assert(/LIMIT 500\s*$/.test(pingRows.query));
 requests=[];sessionRequests=[];remote=true;env.ORACLE_HISTORY_MODE='pinned-v1';return result;
}
async function scenario(name,work){sql.exec('SAVEPOINT oracle_status_case');delete env.RAW_HISTORY_SOURCE_MODE;splitSource=false;sourceFailure=false;sourceSelections=0;sourceReads=0;actor={staffId:41,role:'staff',permissions:['network.mikrotik.view','network.olt.view','network.switch.view']};afterRemote=()=>{};outage=false;expected=null;requests=[];sessionRequests=[];rawReadAttempts=0;try{await work();assert.equal(rawReadAttempts,0,'No raw D1 fallback attempt, even if its failure would also return503');}catch(error){error.message=name+': '+error.message;throw error;}finally{sql.exec('ROLLBACK TO oracle_status_case; RELEASE oracle_status_case');}}
(async()=>{
 for(const params of ['view=ping','view=ping&router_id=7','view=ping&router_id=70','','router_id=7','router_id=70'])await scenario('legacy parity '+params,async()=>{
  const original=await baseline(params),actual=await call(params);assert.equal(actual.status,200);assert.deepEqual(actual.body,original.body);assert.equal(requests.length,1);assert.equal(sessionRequests.length,1);
  if(!params.includes('view=ping')){assert(actual.body.devices.every(row=>[1,2].includes(row.id)));assert(actual.body.mappings.every(row=>[1,2].includes(row.device_id)));for(const name of ['trafficSamples','telemetry','pingSamples','pingHistory','linkStates','linkEvents'])assert(actual.body[name].every(row=>[70,700].includes(row.router_id)));}
  if(params.endsWith('router_id=7'))assert.deepEqual(requests[0].routers.map(row=>row.id),[70]);
  if(params.endsWith('router_id=70'))assert.deepEqual(requests[0].routers.map(row=>row.id),[700]);
 });
 for(const params of ['view=ping&router_id=7','router_id=7']){
  const mutations=[
   ['session revoked',()=>actor=null],['different staff',()=>actor={...actor,staffId:42}],['category permissions revoked',()=>actor={...actor,permissions:[]}],
   ['Branch/POP changed',()=>sql.exec('UPDATE erp_mikrotik_routers SET pop_id=101 WHERE id=7')],['staff scope removed',()=>sql.exec('DELETE FROM enterprise_staff_scopes WHERE staff_id=41')],
   ['hardware grant revoked',()=>sql.exec("UPDATE scope_hardware_permissions SET grants_json='[]' WHERE scope='pop:100'")],
   ['foreign tenant',()=>sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=7")],['installation mismatch',()=>sql.exec("UPDATE reseller_wallet_installation SET tenant_id='foreign'")],
   ['sender remapped',()=>sql.exec('UPDATE network_ingest_routers SET mikrotik_router_id=8 WHERE id=70')],['source deactivated',()=>sql.exec('UPDATE network_ingest_routers SET is_active=0 WHERE id=70')],
   ['collection changed',()=>setPolicy(7,collectionPreset(false))],
   ['collector revision advanced',()=>sql.exec("INSERT INTO settings(key,value) VALUES('network.collector.policy-revision.network.collector.control.v1','changed')")],
   ...(params.includes('ping')?[
    ['target version changed',()=>sql.prepare('UPDATE network_ping_targets SET address=?,updated_at=? WHERE target_key=?').run('new.fixture.invalid',stamp(),keys.enabled)],
    ['target disabled',()=>sql.prepare('UPDATE network_ping_targets SET is_enabled=0 WHERE target_key=?').run(keys.enabled)],
    ['effective collector paused',()=>sql.prepare("INSERT INTO settings VALUES('network.collector.control.v1',?)").run(JSON.stringify({enabled:false,primary_node_id:null,backup_node_id:null,failover_enabled:false,offline_after_seconds:180}))]]
    :[['visible device moved',()=>sql.exec('UPDATE network_devices SET pop_id=200 WHERE id=1')]])
  ];
  for(const [name,mutate] of mutations)await scenario(params+' '+name,async()=>{await baseline(params);afterRemote=mutate;const result=await call(params);assert([403,409].includes(result.status),'Unexpected '+result.status);assert.equal(result.body.pingSamples,undefined);assert.equal(result.body.trafficSamples,undefined);assert.equal(requests.length,1);});
  await scenario(params+' heartbeat can advance',async()=>{const original=await baseline(params);afterRemote=()=>sql.exec("UPDATE network_ingest_routers SET last_seen_at='2030-01-01T00:00:00Z' WHERE id=70;UPDATE erp_mikrotik_routers SET last_test_status='online' WHERE id=7");const result=await call(params);assert.equal(result.status,200);assert.deepEqual(result.body.pingSamples,original.body.pingSamples);});
  await scenario(params+' no raw fallback',async()=>{await baseline(params);outage=true;const result=await call(params);assert.equal(result.status,503);assert(!JSON.stringify(result.body).includes('private'));assert.equal(requests.length,1);});
 }
 for(const inactive of [false,true])await scenario('global full-history limit before policy '+inactive,async()=>{
  sql.exec("UPDATE network_router_ping_samples SET received_at='2020-01-01T00:00:00Z'");
  for(let i=0;i<100;i++)ping(700,'google',0,1,-i);
  if(inactive)sql.exec('UPDATE network_ingest_routers SET is_active=0 WHERE id=700');else setPolicy(70,collectionPreset(false));
  const original=await baseline('');assert.equal(expected.measurements.pingHistory.length,100);assert(expected.measurements.pingHistory.every(row=>row.router_id===700));assert.deepEqual(original.body.pingHistory,[]);
  const result=await call('');assert.equal(result.status,200);assert.deepEqual(result.body,original.body);assert(requests[0].routers.some(row=>row.id===700),'Full status must include disabled/inactive source before global LIMIT100');
  await baseline('view=ping');const pingResult=await call('view=ping');assert.equal(pingResult.status,200);assert(!requests[0].routers.some(row=>row.id===700),'Ping status must remove disabled/inactive sources before LIMIT500');
 });
 await scenario('OLT only no raw router work',async()=>{actor.permissions=['network.olt.view'];const original=await baseline('');const result=await call('');assert.equal(result.status,200);assert.deepEqual(result.body,original.body);assert.deepEqual(result.body.routers,[]);assert.deepEqual(result.body.devices.map(row=>row.id),[1]);assert.equal(requests.length,0);});
 await scenario('unenrolled selection empty',async()=>{const original=await baseline('view=ping&router_id=12');const result=await call('view=ping&router_id=12');assert.equal(result.status,200);assert.deepEqual(result.body,original.body);assert.equal(requests.length,0);});
 for(const bad of ['0','-1','7x','1.5','9007199254740993',''])await scenario('invalid selection '+bad,async()=>{remote=true;env.ORACLE_HISTORY_MODE='pinned-v1';const result=await call('view=ping&router_id='+encodeURIComponent(bad));assert.equal(result.status,400);assert.equal(requests.length,0);});
 await scenario('enabled target scope overflow is unavailable',async()=>{
  const insert=sql.prepare('INSERT INTO network_ping_targets(name,address,target_key,is_enabled,updated_at) VALUES(?,?,?,?,?)');
  for(let i=0;i<254;i++)insert.run('Extra target '+i,'target'+i+'.fixture.invalid','custom_'+i.toString(16).padStart(24,'0'),1,'2020-01-01T00:00:00Z');
  await baseline('view=ping');const result=await call('view=ping');assert.equal(result.status,503);assert.equal(requests.length,0,'Oversized target scope cannot be silently truncated');
 });
 await scenario('invalid mode and method',async()=>{remote=true;env.ORACLE_HISTORY_MODE='invalid';assert.equal((await call('view=ping')).status,503);assert.equal((await call('view=ping','POST')).status,405);assert.equal(requests.length,0);});
 for(const params of ['view=ping&router_id=7','router_id=7']){
  await scenario('separate raw watermark source '+params,async()=>{const original=await baseline(params);splitSource=true;env.RAW_HISTORY_SOURCE_MODE='retained-source-v1';const result=await call(params);assert.equal(result.status,200);assert.deepEqual(result.body,original.body);assert.equal(sourceSelections,1);assert.equal(sourceReads,1);assert.equal(requests.length,1);});
  await scenario('unqualified raw source '+params,async()=>{await baseline(params);splitSource=true;sourceFailure=true;env.RAW_HISTORY_SOURCE_MODE='retained-source-v1';const result=await call(params);assert.equal(result.status,503);assert.equal(sourceSelections,1);assert.equal(sourceReads,0);assert.equal(requests.length,0);assert(!JSON.stringify(result.body).includes('Private transfer'));});
 }
 console.log('PASS actual Oracle network status: disabled/enabled SQL parity, ping/full and inventory/telemetry IDs, device/map/current-state filtering, canonical scope and revision rechecks, heartbeat advances, raw-MAX-only/outage behavior, global100 before policy and enabled-router500 ordering, OLT-only/empty/invalid/method paths.');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{sql.close();rawSql.close();});
