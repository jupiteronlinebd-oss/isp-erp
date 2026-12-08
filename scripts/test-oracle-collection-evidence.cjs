// Actual collector view, authorization and typed receipt adapter over isolated
// canonical/raw SQLite stores. Only the private receiver transport is mocked;
// archive/tail SQL parity runs in test_history_live.py. No network or writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
let imports=[];
function compile(file,mocks){
 const mod={exports:{}};
 Function('module','exports','require',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(mod,mod.exports,name=>{
  imports.push(name);if(!(name in mocks))throw Error('Unexpected import '+name);return mocks[name];
 });return mod.exports;
}
const sql=new DatabaseSync(':memory:'),raw=new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE tenant_installation_state(tenant_id TEXT);INSERT INTO tenant_installation_state VALUES('fixture');
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
INSERT INTO erp_mikrotik_routers VALUES(4,'A inventory',1,1,11),(5,'B retired inventory',0,1,12),(6,'C inventory only',1,2,21);
CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,mikrotik_router_id INTEGER,last_seen_at TEXT);
INSERT INTO network_ingest_routers VALUES(8,'A sender',1,4,NULL),(9,'B retired sender',0,5,NULL),(10,'C standalone sender',1,NULL,NULL);
CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT,revision INTEGER);
INSERT INTO mikrotik_managed_routers VALUES(4,'fixture',1),(5,'fixture',1),(6,'fixture',1);
CREATE TABLE network_router_telemetry(router_id INTEGER,received_at TEXT);
INSERT INTO network_router_telemetry VALUES(8,'2026-01-01'),(9,NULL);
CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT);
INSERT INTO network_devices VALUES(50,'Collector device');
CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY,agent_name TEXT,is_active INTEGER,router_device_id INTEGER);
INSERT INTO nms_agent_registrations VALUES(30,'Collector name',1,50);
CREATE TABLE nms_ingest_events(agent_id INTEGER,rejected_reason TEXT,received_at TEXT);
INSERT INTO nms_ingest_events VALUES(30,NULL,'2026-02-01'),(30,'rejected','2099-01-01');`);
for(const table of ['network_ingest_events','network_router_link_events','network_accounting_events'])sql.exec('CREATE TABLE '+table+'(router_id INTEGER,received_at TEXT)');
sql.exec("INSERT INTO network_ingest_events VALUES(8,'2025-01-01');INSERT INTO network_router_link_events VALUES(9,'z-canonical');INSERT INTO network_accounting_events VALUES(10,NULL)");
const families=['network_router_ping_samples','network_traffic_samples'];
for(const store of [sql,raw]){
 for(const table of families)store.exec('CREATE TABLE '+table+'(id INTEGER PRIMARY KEY,router_id INTEGER,received_at TEXT)');
 store.exec("INSERT INTO network_router_ping_samples VALUES(1,8,'2035-01-01'),(2,9,'2020-01-01'),(3,10,'');INSERT INTO network_traffic_samples VALUES(7,8,'2027-01-01'),(8,9,'2026-01-01')");
}
sql.exec("CREATE TABLE network_custom_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER,received_at TEXT);INSERT INTO network_custom_ping_samples VALUES(90,8,'zz-custom-must-not-count')");
let queries=[],rawQueries=[],writes=0,remoteMode=false;
function database(store,remote){
 function statement(query,args=[]){
  const execute=(kind,key)=>{
   (remote?rawQueries:queries).push(query);
   if(!remote&&remoteMode&&/network_(?:router_ping|custom_ping|traffic)_samples/.test(query))throw Error('Oracle evidence touched business raw history');
   if(remote&&!/^SELECT COALESCE\(MAX\(id\),0\) AS through_id FROM network_(router_ping|traffic)_samples$/.test(query))throw Error('Oracle evidence requested more than a watermark');
   const prepared=store.prepare(query);
   if(kind==='first'){const row=prepared.get(...args);return key?row?.[key]??null:row??null;}
   if(kind==='all')return {success:true,results:prepared.all(...args)};
   writes++;throw Error('Read-only evidence attempted a write');
  };
  return {bind:(...values)=>statement(query,values),first:async key=>execute('first',key),all:async()=>execute('all'),run:async()=>execute('run')};
 }
 return {prepare:statement,batch:async statements=>{const result=[];for(const s of statements)result.push(await s.all());return result;}};
}
const db=database(sql,false),rawDb=database(raw,true);
const env={DB:db,PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_TENANT_ID:'fixture',PAYMENT_POLICY_DB:{},ORACLE_HISTORY_MODE:'disabled',RAW_HISTORY_SOURCE_MODE:'disabled'};
let actor={staffId:1,role:'super_admin'},afterRemote=()=>{},corruptReply=value=>value,remoteCalls=0,selectorCalls=0,outage=false;
const requests=new WeakMap(),auth={getStaffSession:async(_env,request)=>{if(!requests.has(request))requests.set(request,actor?{...actor}:null);return requests.get(request);}};
const payment=require('../app/lib/payment-tenant-policy.server.ts'),installation=require('../app/lib/installation-identity.server.ts');
const operators=compile('app/lib/collector-profiles.server.ts',{'./auth.server':auth,'./installation-identity.server':installation,'./payment-tenant-policy.server':payment,'./collector-profiles':{}});
const history=require('../app/lib/oracle-history.server.ts'),collection=require('../app/lib/mikrotik-collection.server.ts'),collector=require('../app/lib/collector-policy.server.ts');
const rawEvidence=(store,ids)=>ids.map(router_id=>({router_id,received_at:store.prepare(`SELECT NULLIF(max(
 coalesce((SELECT received_at FROM network_router_ping_samples WHERE router_id=? ORDER BY received_at DESC LIMIT 1),''),
 coalesce((SELECT received_at FROM network_traffic_samples WHERE router_id=? ORDER BY received_at DESC LIMIT 1),'')),'') AS stamp`).get(router_id,router_id).stamp}));
const transport={async requestOracleHistoryRead(environment,tenant,operation,scope){
 remoteCalls++;assert.equal(environment,env);assert.equal(tenant,'fixture');assert.equal(operation,'collection_evidence');
 assert.deepEqual(Object.keys(scope).sort(),['minimum_through_ids','router_ids']);
 assert.deepEqual(scope.router_ids,sql.prepare('SELECT id FROM network_ingest_routers ORDER BY id').all().map(row=>row.id));
 assert(!scope.router_ids.includes(4),'Inventory IDs are not telemetry IDs');
 const coverage={};for(const table of families){const value=raw.prepare('SELECT COUNT(*) AS row_count,COALESCE(MAX(id),0) AS through_id FROM '+table).get();assert.equal(scope.minimum_through_ids[table],value.through_id);coverage[table]={...value,source_sequence:value.through_id};}
 if(outage)throw Error('Fixture secret must not escape');
 const result={success:true,coverage,snapshot_through_ids:{...Object.fromEntries(families.map(table=>[table,coverage[table].through_id])),network_custom_ping_samples:0},rows:rawEvidence(raw,scope.router_ids)};
 afterRemote();return corruptReply(result);
}};
const adapter=compile('app/lib/oracle-collection-evidence.server.ts',{'./oracle-history.server':transport});
const mocks={
 './auth.server':auth,'./collector-profiles.server':operators,'./installation-identity.server':installation,'./staff-webauthn.server':{},'./nms-ingest-body.server.mjs':{},
 './collector-operations':{},'./nms-snmp-secret.server':{},'./mikrotik-collection.server':collection,'./collector-policy.server':collector,
 '../../scripts/mikrotik/collector-node.py?raw':{default:'fixture'},'../../scripts/mikrotik/oracle-host-health.py?raw':{default:'fixture'},'../../scripts/mikrotik/oracle-inspector-snmp.py?raw':{default:'fixture'},
 './oracle-history.server':history,'./oracle-collection-evidence.server':adapter,
 './raw-history-source.server':{resolveRawHistorySource:async environment=>{selectorCalls++;assert.equal(environment,env);return rawDb;}}
};
const {collectionEvidence}=compile('app/lib/collector-operations.server.ts',mocks);
async function call(selected=''){let response;try{response=await collectionEvidence(new Request('https://fixture.invalid/api/collector?isp='+selected),env);}catch(error){if(!(error instanceof Response))throw error;response=error;}const body=await response.text();return {status:response.status,body:JSON.parse(body.startsWith('{')?body:JSON.stringify(body))};}
function enable(){env.ORACLE_HISTORY_MODE='pinned-v1';env.RAW_HISTORY_SOURCE_MODE='retained-source-v1';remoteMode=true;imports=[];queries=[];rawQueries=[];remoteCalls=0;selectorCalls=0;}
function reset(){actor={staffId:1,role:'super_admin'};afterRemote=()=>{};corruptReply=value=>value;outage=false;env.COLLECTOR_CATALOG_DB=undefined;
 sql.exec("UPDATE tenant_installation_state SET tenant_id='fixture';UPDATE network_ingest_routers SET name=CASE id WHEN 8 THEN 'A sender' WHEN 9 THEN 'B retired sender' ELSE 'C standalone sender' END,is_active=CASE id WHEN 9 THEN 0 ELSE 1 END,mikrotik_router_id=CASE id WHEN 8 THEN 4 WHEN 9 THEN 5 ELSE NULL END;UPDATE erp_mikrotik_routers SET branch_id=CASE id WHEN 6 THEN 2 ELSE 1 END,pop_id=CASE id WHEN 4 THEN 11 WHEN 5 THEN 12 ELSE 21 END;UPDATE mikrotik_managed_routers SET tenant_id='fixture',revision=1;DELETE FROM settings");enable();}
(async()=>{
 imports=[];const original=await call();assert.equal(original.status,200);assert.equal(remoteCalls,0);assert.equal(selectorCalls,0);assert(!imports.some(name=>name.includes('oracle-')||name.includes('raw-history')));assert.equal(original.body.profiles.find(row=>row.id===8&&row.kind==='router').last_ingest_at,'2035-01-01');
 enable();let result=await call();assert.deepEqual(result,original);assert.equal(remoteCalls,1);assert.equal(selectorCalls,1);assert.equal(rawQueries.length,2);assert.equal(writes,0);
 assert(queries.some(query=>query.includes('network_accounting_events')));assert(queries.every(query=>!families.some(table=>query.includes(table))));
 // Preserve SQLite BINARY, empty/NULL and arbitrary timestamps, not JS UTF-16
 // ordering or a newly imposed date/freshness parser.
 for(const value of ['a\0z','a\0y'])assert.equal(sql.prepare('SELECT hex(?) AS value').get(value).value,
  Buffer.from(value,'utf8').toString('hex').toUpperCase(),'SQLite binding must preserve embedded NUL bytes');
 for(const left of [null,'','1900-01-01','2099-01-01','z-legacy','\uE000','\u{10000}','a\0z'])for(const right of [null,'','2000-01-01','z-legacy','\uE000','\u{10000}','a\0y']){
  // Read the original SQL result as bytes: Node 22 TEXT extraction can truncate
  // embedded NUL, unlike D1 and newer Node versions. Keep NULL distinct.
  const bytes=sql.prepare("SELECT CAST(NULLIF(max(coalesce(?,''),coalesce(?,'')),'') AS BLOB) AS value").get(left,right).value;
  const expected=bytes===null?null:Buffer.from(bytes).toString('utf8');
  assert.equal(adapter.mergeCollectionEvidenceTimestamp(left,right),expected,JSON.stringify([left,right]));
 }
 for(const [canonical,recorded] of [[null,''],['1900-01-01','1800-01-01'],['2035-01-01','2099-01-01'],['\uE000','\u{10000}'],['\u{10000}','\uE000'],['not-an-ISO-time','z-legacy']]){
  reset();sql.prepare('UPDATE network_router_telemetry SET received_at=? WHERE router_id=8').run(canonical);
  for(const store of [sql,raw]){store.prepare('UPDATE network_router_ping_samples SET received_at=? WHERE router_id=8').run(recorded);store.prepare('UPDATE network_traffic_samples SET received_at=? WHERE router_id=8').run(recorded);}
  env.ORACLE_HISTORY_MODE='disabled';remoteMode=false;const baseline=await call();enable();assert.deepEqual(await call(),baseline);
 }
 reset();outage=true;result=await call();assert.equal(result.status,503);assert(!JSON.stringify(result).includes('Fixture secret'));assert.equal(remoteCalls,1);assert(queries.every(query=>!families.some(table=>query.includes(table))));
 const mutations=[
  ['session revoked',()=>actor=null],['operator role revoked',()=>actor={...actor,role:'admin'}],['different staff',()=>actor={...actor,staffId:2}],
  ['catalog aliases installation',()=>env.COLLECTOR_CATALOG_DB=db],['tenant identity changed',()=>sql.exec("UPDATE tenant_installation_state SET tenant_id='foreign'")],
  ['sender mapping changed',()=>sql.exec('UPDATE network_ingest_routers SET mikrotik_router_id=5 WHERE id=8')],['sender retired',()=>sql.exec('UPDATE network_ingest_routers SET is_active=0 WHERE id=8')],
  ['router renamed',()=>sql.exec("UPDATE network_ingest_routers SET name='Changed' WHERE id=8")],['POP reassigned',()=>sql.exec('UPDATE erp_mikrotik_routers SET pop_id=12 WHERE id=4')],
  ['ownership changed',()=>sql.exec("UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=4")],['mapping revision changed',()=>sql.exec('UPDATE mikrotik_managed_routers SET revision=2 WHERE router_id=4')],
  ['collection policy changed',()=>sql.exec("INSERT INTO settings VALUES('network.mikrotik.collection.inventory.4','{}',NULL)")],
  ['master disabled',()=>sql.exec("INSERT INTO settings VALUES('network.collector.control.v1','{}',NULL)")],['device disabled',()=>sql.exec("INSERT INTO settings VALUES('network.collector.device.inventory.4','0',NULL)")],
  ['master pause/resume revision',()=>sql.exec("INSERT INTO settings VALUES('network.collector.policy-revision.network.collector.control.v1','changed',NULL)")],
  ['device pause/resume revision',()=>sql.exec("INSERT INTO settings VALUES('network.collector.policy-revision.network.collector.device.inventory.4','changed',NULL)")]
 ];
 for(const [name,change] of mutations){reset();afterRemote=change;result=await call();assert([403,409].includes(result.status),name+' returned '+result.status);assert.equal(result.body.profiles,undefined,name);assert.equal(remoteCalls,1);assert.equal(writes,0);}
 reset();afterRemote=()=>sql.exec("UPDATE network_ingest_routers SET last_seen_at='2099-12-01';UPDATE network_router_telemetry SET received_at='zz-heartbeat-evidence' WHERE router_id=8");result=await call();assert.equal(result.status,200);assert.equal(result.body.profiles.find(row=>row.kind==='router'&&row.id===8).last_ingest_at,'zz-heartbeat-evidence');
 const invalidReplies=[
  value=>({...value,rows:value.rows.slice(1)}),value=>({...value,rows:[...value.rows].reverse()}),value=>({...value,rows:value.rows.map((row,index)=>index?row:{...row,router_id:4})}),
  value=>({...value,rows:value.rows.map((row,index)=>index?row:{...row,received_at:''})}),value=>({...value,coverage:{...value.coverage,network_traffic_samples:{...value.coverage.network_traffic_samples,through_id:0}}}),
  value=>({...value,snapshot_through_ids:{...value.snapshot_through_ids,network_router_ping_samples:0}}),value=>({...value,coverage:{network_router_ping_samples:value.coverage.network_router_ping_samples}}),
  value=>({...value,coverage:Object.fromEntries(families.map(table=>[table,{...value.coverage[table],row_count:0}]))})
 ];
 for(const corrupt of invalidReplies){reset();corruptReply=corrupt;result=await call();assert.equal(result.status,503);assert.equal(result.body.profiles,undefined);assert(queries.every(query=>!families.some(table=>query.includes(table))));}
 reset();env.ORACLE_HISTORY_MODE='invalid';result=await call();assert.equal(result.status,503);assert.equal(remoteCalls,0);assert.equal(selectorCalls,0);
 reset();result=await call('foreign');assert.equal(result.status,403);assert.equal(remoteCalls,0);
 reset();sql.exec("WITH RECURSIVE ids(id) AS (VALUES(1000) UNION ALL SELECT id+1 FROM ids WHERE id<5999) INSERT INTO network_ingest_routers(id,name,is_active) SELECT id,'Extra',1 FROM ids");result=await call();assert.equal(result.status,503);assert.equal(remoteCalls,0);sql.exec('DELETE FROM network_ingest_routers WHERE id>=1000');
 reset();sql.exec('DELETE FROM network_ingest_routers');result=await call();assert.equal(result.status,200);assert.equal(remoteCalls,0);assert.equal(selectorCalls,0);assert(result.body.profiles.every(row=>row.kind!=='router'));
 console.log('PASS actual collector evidence: original SQL/result parity, separate raw-source MAX-only reads, complete inventory/telemetry mapping and retired-router evidence, UTF-8 BINARY/null timestamps, fresh operator/tenant/mapping/policy/control-revision fences, outage/corrupt receipt rejection without fallback, empty inventory and disabled compatibility.');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{sql.close();raw.close();});
