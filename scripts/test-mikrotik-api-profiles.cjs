// Actual profile refresh, ordered read dispatcher and SQLite cache transaction.
// Only the network adapter is synthetic; canonical tenant/mode/intent SQL runs.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),{DatabaseSync}=require('node:sqlite');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const native=require('../app/lib/mikrotik-native.server.ts'),{legacyPolicy}=require('../app/lib/mikrotik-workspace.ts');
const {refreshRouterProfiles}=require('../app/lib/mikrotik-api-profiles.server.ts');
const {readRouterApi}=require('../app/lib/mikrotik-api-observations.server.ts');
function fixture(order=['api','outbound_agent','api_ssl']){
 const sql=new DatabaseSync(':memory:');sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,username TEXT,password_ciphertext TEXT,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO erp_mikrotik_routers VALUES(7,'Fixture','placeholder.invalid','','','router_agent',1,1,2);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,revision INTEGER);INSERT INTO mikrotik_managed_routers VALUES('owner_standalone',7,1);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,last_seen_at TEXT,profiles_synced_at TEXT);INSERT INTO mikrotik_router_agent_tokens VALUES(7,1,datetime('now'),datetime('now'));
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER);
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,revision INTEGER,config_json TEXT);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT,rate_limit TEXT,local_address TEXT,remote_address TEXT,last_synced_at TEXT,PRIMARY KEY(router_id,profile_name));
 INSERT INTO mikrotik_ppp_profiles VALUES(7,'cached-agent','3M/3M',NULL,NULL,datetime('now'));`);
 const policy=legacyPolicy([],false);policy.push=false;policy.routes.sort((a,b)=>(order.indexOf(a.key)<0?99:order.indexOf(a.key))-(order.indexOf(b.key)<0?99:order.indexOf(b.key)));policy.routes.forEach(route=>route.enabled=order.includes(route.key));
 sql.prepare('INSERT INTO mikrotik_sync_policy VALUES(?,?,1,?)').run('owner_standalone',7,JSON.stringify(policy));
 const db={prepare(query){let args=[];const statement={bind(...values){args=values;return statement;},async first(column){const row=sql.prepare(query).get(...args)??null;return column&&row?row[column]:row;},async all(){return {results:sql.prepare(query).all(...args),meta:{changes:0}};},async run(){const result=sql.prepare(query).run(...args);return {results:[],meta:{changes:Number(result.changes)}};}};return statement;},async batch(statements){sql.exec('BEGIN');try{const rows=[];for(const s of statements)rows.push(await s.run());sql.exec('COMMIT');return rows;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return {sql,policy,env:{DB:db,CACHE:{},PAYMENT_POLICY_MODE:'owner_standalone'},rows:()=>sql.prepare('SELECT profile_name,rate_limit FROM mikrotik_ppp_profiles ORDER BY profile_name').all().map(r=>({...r})),savePolicy:()=>sql.prepare('UPDATE mikrotik_sync_policy SET config_json=?').run(JSON.stringify(policy))};
}
(async()=>{
 const original=native.withNativeApi;
 try{
  for(const scenario of ['agent-first','api-first','stale-agent','api-fail-agent-fresh','api-fail-agent-stale','invalid-list','empty-list','write-failure','metadata-race','tenant-race','pull-off','location-race']){
   const firstAgent=['agent-first','stale-agent'].includes(scenario),f=fixture(firstAgent?['outbound_agent','api','api_ssl']:['api','outbound_agent','api_ssl']),calls=[];
   if(['stale-agent','api-fail-agent-stale','invalid-list','empty-list'].includes(scenario))f.sql.exec("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now','-1 hour')");
   if(scenario==='pull-off'){f.policy.pull=false;f.savePolicy();}
   if(scenario==='write-failure')f.sql.exec("CREATE TRIGGER fixture_reject_profile BEFORE INSERT ON mikrotik_ppp_profiles BEGIN SELECT RAISE(ABORT,'fixture_cache_error'); END");
   native.withNativeApi=async(env,id,work,options)=>{
    assert.equal(env,f.env);assert.equal(id,7);assert.equal(options.tenantId,'owner_standalone');assert.equal(options.verifyIdentity,true);calls.push(options.mode);
    if(scenario.startsWith('api-fail')&&options.mode==='api')throw Error('fixture first API is unavailable before read');
    return work(async path=>{
     assert.equal(path,'/ppp/profile?.proplist=name,rate-limit,local-address,remote-address');
     if(scenario==='metadata-race')f.sql.exec('UPDATE mikrotik_managed_routers SET revision=revision+1');
     if(scenario==='tenant-race')f.sql.exec("UPDATE reseller_wallet_installation SET tenant_id='changed'");
     if(scenario==='invalid-list')return [{name:'duplicate'},{name:'duplicate'}];if(scenario==='empty-list')return [];
     return [{name:'api-profile','rate-limit':'10M/10M','local-address':'192.0.2.1','remote-address':'fixture-pool'}];
    });
   };
   const prior=f.rows(),failed=['invalid-list','empty-list','write-failure','metadata-race','tenant-race','pull-off','location-race'].includes(scenario);
   const task=refreshRouterProfiles(f.env,7,{branch_id:1,pop_id:scenario==='location-race'?99:2});
   if(failed){await assert.rejects(task);assert.deepEqual(f.rows(),prior,scenario+' preserves complete previous profiles');}
   else{
    const result=await task,agent=['agent-first','api-fail-agent-fresh'].includes(scenario);
    assert.equal(result.source,agent?'router_agent':scenario==='api-fail-agent-stale'?'api_ssl':'api');assert.equal(result.profiles[0].name,agent?'cached-agent':'api-profile');
    assert.equal(f.rows()[0].profile_name,agent?'cached-agent':'api-profile');
   }
   if(scenario==='agent-first'||scenario==='pull-off'||scenario==='location-race')assert.deepEqual(calls,[]);
   if(scenario==='api-fail-agent-fresh')assert.deepEqual(calls,['api'],'fresh Agent stops priority fallback before lower API-SSL');
   if(scenario==='api-fail-agent-stale')assert.deepEqual(calls,['api','api_ssl']);
  }
  const f=fixture(['api']);let opened=false;native.withNativeApi=async()=>{opened=true;throw Error('not enabled')};
  await assert.rejects(readRouterApi(f.env,7,async()=>[],['api_ssl']));assert.equal(opened,false,'allowedTransports never enables a disabled route');
 }finally{native.withNativeApi=original;}
 console.log('PASS actual profile API refresh: saved API/Agent priority, standby and stale fallback, read-only push-off operation, tenant/location/revision fences, invalid/empty response preservation, atomic rollback and allowed-mode intersection.');
})().catch(error=>{console.error(error);process.exitCode=1});
