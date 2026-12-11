// Actual legacy Worker ingress over distinct canonical/raw SQLite databases.
// Only the qualified runRawHistoryBatch boundary is mocked; its selector and
// retention guards have separate tests. No provider, device or network calls.
const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript');
const {DatabaseSync}=require('node:sqlite'),{createHash}=require('node:crypto');
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{
  fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const collection=require('../app/lib/mikrotik-collection.server.ts');
const policy=require('../app/lib/collector-policy.server.ts');
const history=require('../app/lib/oracle-history.server.ts');
function declarations(file,names){
  const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  return names.map(name=>{
    const matches=source.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
    assert.equal(matches.length,1,'Exactly one actual source declaration: '+name);
    return matches[0].getText(source);
  }).join('\n');
}
const code=[
  declarations('workers/app.ts',['ingestHex','ingestTokenHash','ingestSafeEqual','handleNetworkIngest']),
  declarations('workers/lib/mikrotik-agent.ts',['toHex','hashMikrotikToken','missingOptionalAgentSchema','outboundEnabled','authenticateMikrotikAgentRequest']),
  declarations('workers/lib/mikrotik-frozen-ingest.ts',['frozenIngressEnabled']),
  declarations('app/lib/mikrotik-cascade.server.ts',['modesFor']),
  'export {handleNetworkIngest,ingestTokenHash,ingestSafeEqual};'
].join('\n');
const compiled=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const token='c'.repeat(64),agentToken='josmt_'+'d'.repeat(64),key='custom_'+'a'.repeat(24),disabledKey='custom_'+'b'.repeat(24);
const hash=value=>createHash('sha256').update(value).digest('hex');
const rawNames=['network_traffic_samples','network_router_ping_samples','network_custom_ping_samples'];
const rawSql=/\bnetwork_(?:traffic|router_ping|custom_ping)_samples\b/;
const ddl=(file,name)=>{
  const match=fs.readFileSync(file,'utf8').match(new RegExp('CREATE TABLE IF NOT EXISTS '+name+' \\([\\s\\S]*?\\n\\);'));
  assert.ok(match,'Original schema definition: '+name);return match[0];
};
function installRaw(db){
  db.exec(ddl('migrations/0029_network_traffic_samples.sql','network_traffic_samples'));
  db.exec(ddl('migrations/0039_mikrotik_live_telemetry.sql','network_router_ping_samples'));
  db.exec('ALTER TABLE network_router_ping_samples ADD COLUMN raw_payload TEXT');
  for(const column of ['source_ip','destination_ip','wan_interface','gateway_ip'])db.exec('ALTER TABLE network_router_ping_samples ADD COLUMN '+column+' TEXT');
  db.exec(ddl('migrations/0062_packet_loss_sites.sql','network_custom_ping_samples'));
}
function fixture(mode='retained-source-v1'){
  const canonical=new DatabaseSync(':memory:'),raw=new DatabaseSync(':memory:');
  canonical.exec(ddl('migrations/0028_network_ingest_routers.sql','network_ingest_routers'));
  canonical.exec('ALTER TABLE network_ingest_routers ADD COLUMN mikrotik_router_id INTEGER');
  canonical.exec(ddl('migrations/0027_cloudflare_network_ingest.sql','network_ingest_credentials'));
  canonical.exec(ddl('migrations/0028_network_ingest_rate_limits.sql','network_ingest_rate_limits'));
  canonical.exec(ddl('migrations/0027_cloudflare_network_ingest.sql','network_ingest_events'));
  canonical.exec(ddl('migrations/0062_packet_loss_sites.sql','network_ping_targets'));
  canonical.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,connection_mode TEXT,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
    INSERT INTO reseller_wallet_installation VALUES(1,'fixture-tenant');
    CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,token_hash TEXT,pending_token_hash TEXT,profiles_synced_at TEXT);
    INSERT INTO erp_mikrotik_routers VALUES(17,'Canonical router',1,'router_agent',1,10),(18,'Other router',1,'router_agent',2,20);
    INSERT INTO network_ingest_routers(id,name,is_active,mikrotik_router_id,last_seen_at) VALUES(7,'Canonical sender',1,17,'2000-01-01'),(8,'Other sender',1,18,'2000-01-01');`);
  canonical.prepare("INSERT INTO network_ingest_credentials(router_id,token_hash,last_seen_at,updated_at) VALUES(7,?,'2000-01-01','2000-01-01')").run(hash(token));
  canonical.prepare('INSERT INTO mikrotik_router_agent_tokens VALUES(17,1,?,NULL,NULL)').run(hash(agentToken));
  canonical.prepare("INSERT INTO network_ping_targets(name,address,target_key) VALUES('Canonical target','saved.example.test',?)").run(key);
  canonical.prepare("INSERT INTO network_ping_targets(name,address,target_key,is_enabled) VALUES('Disabled target','disabled.example.test',?,0)").run(disabledKey);
  raw.exec('CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY);CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY NOT NULL);INSERT INTO network_ingest_routers VALUES(7),(8)');
  raw.prepare('INSERT INTO network_ping_targets VALUES(?)').run(key);
  for(const db of [canonical,raw]){installRaw(db);db.exec('PRAGMA foreign_keys=ON');}
  const trace=[],imports=[],parentsSeen=[];
  let failure=null,committed=false,admitted=0,primaryCalls=0,changeDuring=null,tenant='fixture-tenant';
  const external=()=>mode==='primary'||(!!env.RAW_HISTORY_SOURCE_MODE&&env.RAW_HISTORY_SOURCE_MODE!=='disabled');
  const metadata=()=>({routers:canonical.prepare('SELECT id,last_seen_at FROM network_ingest_routers ORDER BY id').all(),
    credentials:canonical.prepare('SELECT router_id,last_seen_at,updated_at FROM network_ingest_credentials ORDER BY router_id').all(),
    targets:canonical.prepare('SELECT id,name,address,target_key,is_enabled,sync_status,updated_at FROM network_ping_targets ORDER BY id').all()});
  const histories=db=>Object.fromEntries(rawNames.map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY id').all()]));
  function database(db,label){
    const prepare=(sql,values=[])=>({sql,values,bind(...args){return prepare(sql,args);},
      execute(kind){
        if(label==='canonical'&&external()&&rawSql.test(sql))throw Error('Enabled raw storage touched canonical sample tables');
        if(label==='canonical'&&/^UPDATE network_ingest_(?:credentials|routers)\b/.test(sql)&&external())assert.equal(committed,true,'Liveness must wait for durable raw admission');
        trace.push(label+':'+kind+':'+sql);
        const statement=db.prepare(sql);
        if(kind==='first')return statement.get(...values)??null;
        if(kind==='all')return{success:true,results:statement.all(...values)};
        const result=statement.run(...values);return{success:true,results:[],meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};
      },async first(){return this.execute('first');},async all(){return this.execute('all');},async run(){return this.execute('run');}
    });return{prepare};
  }
  const DB=database(canonical,'canonical'),RAW=database(raw,'raw');
  const env={DB,DB_RAW_HISTORY:RAW,...(mode==='primary'?{
    ORACLE_HISTORY_PRIMARY_MODE:'sealed-v1',ORACLE_HISTORY_PRIMARY_GENERATION_ID:'fixture-generation',ORACLE_HISTORY_PRIMARY_SEAL:'a'.repeat(64),
    ORACLE_HISTORY_SOURCE_ID:'fixture-source',ORACLE_HISTORY_HMAC_KEY:'fixture-only-'+'a'.repeat(40),ORACLE_HISTORY_URL:'https://fixture.invalid/history/v1'
  }:mode===undefined?{}:{RAW_HISTORY_SOURCE_MODE:mode})};
  const boundary={async runRawHistoryBatch(environment,parents,prepare){
    assert.equal(environment,env);assert.equal(parents.routerId,7);
    assert.ok(Array.isArray(parents.targetKeys));assert.equal(new Set(parents.targetKeys).size,parents.targetKeys.length);
    for(const target of parents.targetKeys)assert.ok(canonical.prepare('SELECT 1 FROM network_ping_targets WHERE target_key=? AND is_enabled=1').get(target),'Only server-validated enabled target keys reach the source');
    parentsSeen.push(structuredClone(parents));
    const before=metadata();trace.push('raw:admission');
    if(failure==='before')throw Error('Fixture source unavailable; private detail');
    const statements=prepare(RAW);assert.equal(statements.length,1);
    const statement=statements[0];
    assert.match(statement.sql,/^INSERT OR IGNORE INTO network_(traffic|router_ping|custom_ping)_samples /);
    assert.equal(statement.values[0],7,'Request payload cannot replace the authenticated router ID');
    assert.deepEqual(parents.targetKeys,statement.sql.includes('network_custom_ping_samples')?[statement.values[2]]:[]);
    raw.exec('BEGIN');try{
      const result=await statement.run();assert.deepEqual(metadata(),before,'Preparing/executing raw SQL cannot update canonical liveness');
      if(failure==='rollback')throw Error('Fixture admission rolled back');
      raw.exec('COMMIT');committed=true;admitted++;trace.push('raw:committed');return[result];
    }catch(error){raw.exec('ROLLBACK');throw error;}
  }};
  // Actual mode selector and actual Worker declaration. The remote admission
  // boundary is an explicit synthetic transaction using the original schemas;
  // signed receipt/CAS/HTTP qualification remains in the existing receiver tests.
  const primaryBoundary={oracleRecordedHistoryMode:history.oracleRecordedHistoryMode,
    async admitOraclePrimaryHistory(environment,db,scope,rows,recheck){
      primaryCalls++;assert.equal(environment,env);assert.equal(db,DB);
      assert.deepEqual(scope,{tenant:'fixture-tenant',source:'fixture-source',generation:'fixture-generation',seal:'a'.repeat(64)});
      assert.equal(rows.length,1);const [family,row]=rows[0];assert.equal(row.router_id,7);
      const table={traffic:rawNames[0],router_ping:rawNames[1],custom_ping:rawNames[2]}[family];assert.ok(table);
      const fields=family==='traffic'?['router_id','event_id','interface_name','rx_bps','tx_bps','source_timestamp']:
        ['router_id','event_id','target_key','target_label','target_address','status','latency_ms','packet_loss','source_timestamp','raw_payload','source_ip','destination_ip','wan_interface','gateway_ip'];
      assert.deepEqual(Object.keys(row).sort(),fields.slice().sort());
      await recheck(scope,rows);if(changeDuring)changeDuring(canonical,env,()=>{tenant='changed';});await recheck(scope,rows);
      if(failure==='before')throw Error('Fixture primary unavailable');
      const before=metadata();raw.exec('BEGIN');try{
        const result=raw.prepare('INSERT OR IGNORE INTO '+table+'('+fields.join(',')+') VALUES('+fields.map(()=>'?').join(',')+')').run(...fields.map(k=>row[k]));
        assert.deepEqual(metadata(),before);
        if(failure==='rollback')throw Error('Fixture primary rollback');
        raw.exec('COMMIT');committed=true;admitted++;trace.push('raw:committed');return{changes:[Number(result.changes)]};
      }catch(error){raw.exec('ROLLBACK');throw error;}
    }};
  const mod={exports:{}};
  Function('module','exports','require','routerCollection','inventoryCollectionSql',compiled)(mod,mod.exports,name=>{
    imports.push(name);
    if(name==='../app/lib/raw-history-source.server')return boundary;
    if(name==='../app/lib/oracle-history.server')return primaryBoundary;
    if(name==='../app/lib/installation-identity.server')return{installationTenant:async()=>tenant};
    throw Error('Unexpected import '+name);
  },collection.routerCollection,collection.effectiveInventoryCollectionSql);
  async function send(body,options={}){
    committed=false;const {method='POST',authorization=token,routerId=7,headers={},rawBody}=options;
    const rawBodyText=rawBody===undefined?JSON.stringify(body):rawBody;
    const response=await mod.exports.handleNetworkIngest(new Request('https://fixture.invalid/api/network-ingest/'+routerId,{
      method,headers:{...(authorization?{Authorization:'Bearer '+authorization}:{}),'Content-Type':'application/json',...headers},
      ...(method==='POST'?{body:rawBodyText}:{})}),env,routerId);
    return{status:response.status,body:await response.json(),cache:response.headers.get('Cache-Control')};
  }
  return{canonical,raw,env,trace,imports,parentsSeen,metadata,histories,send,api:mod.exports,
    get admitted(){return admitted;},get primaryCalls(){return primaryCalls;},fail(value){failure=value;},mutate(value){changeDuring=value;},close(){canonical.close();raw.close();}};
}
const envelope=(event,event_type,fields={})=>({event_id:event,event_type,timestamp:new Date().toISOString(),...fields});
const accepted={success:true,accepted:true},duplicate={success:true,duplicate:true};
async function expect(f,body,expected=accepted,options={}){
  const response=await f.send(body,options);assert.equal(response.status,200);assert.deepEqual(response.body,expected);assert.equal(response.cache,'no-store');return response;
}
(async()=>{
  const f=fixture();try{
    assert.equal(await f.api.ingestTokenHash(token),hash(token));assert.equal(f.api.ingestSafeEqual(hash(token),hash(token)),true);
    assert.equal(f.api.ingestSafeEqual(hash(token),hash('e'.repeat(64))),false);
    const cases=[
      ['network_traffic_samples',envelope('traffic-fixture-001','traffic_sample',{interface_name:' wan-লিঙ্ক ',rx_bps:0,tx_bps:42,router_id:999,targetKeys:['untrusted']})],
      ['network_router_ping_samples',envelope('builtin-fixture-001','ping_sample',{target_key:'GOOGLE',target_address:'1.1.1.1',status:'ONLINE',latency_ms:0,packet_loss:0,source_ip:' ',wan_interface:' wan1 ',destination_ip:'1.1.1.1'})],
      ['network_custom_ping_samples',envelope('custom-fixture-001','ping_sample',{target_key:key.toUpperCase(),target_address:'',status:'offline',latency_ms:null,packet_loss:null,source_ip:null,destination_ip:'',wan_interface:' ',gateway_ip:null,targetKeys:['untrusted']})]
    ];
    for(const [table,body] of cases){
      const traceStart=f.trace.length;await expect(f,body);
      const events=f.trace.slice(traceStart),commit=events.indexOf('raw:committed');assert.ok(commit>=0);
      assert.equal(events.filter(entry=>/^canonical:run:UPDATE network_ingest_(credentials|routers) /.test(entry)).length,2);
      assert.ok(events.findIndex(entry=>entry.startsWith('canonical:run:UPDATE network_ingest_credentials '))>commit);
      assert.ok(events.findIndex(entry=>entry.startsWith('canonical:run:UPDATE network_ingest_routers '))>commit);
      const original=f.raw.prepare('SELECT * FROM '+table+' WHERE event_id=?').get(body.event_id);assert.equal(original.router_id,7);
      const before=f.metadata(),oldRaw=f.histories(f.raw),oldCanonical=f.histories(f.canonical);
      await expect(f,{...body,interface_name:'changed',rx_bps:999,latency_ms:999,packet_loss:99,target_address:'changed.example.test'},duplicate);
      assert.deepEqual(f.histories(f.raw),oldRaw,'Duplicate event keeps original ID, values, raw payload and receipt');
      assert.deepEqual(f.metadata(),before,'Duplicate events cannot refresh canonical liveness');assert.deepEqual(f.histories(f.canonical),oldCanonical);
    }
    assert.deepEqual({...f.raw.prepare('SELECT interface_name,rx_bps,tx_bps FROM network_traffic_samples').get()},{interface_name:'wan-লিঙ্ক',rx_bps:0,tx_bps:42});
    const builtin=f.raw.prepare('SELECT * FROM network_router_ping_samples').get();
    assert.equal(builtin.target_key,'google');assert.equal(builtin.target_label,'Google');assert.equal(builtin.latency_ms,0);assert.equal(builtin.packet_loss,0);
    assert.equal(builtin.source_ip,null);assert.equal(builtin.gateway_ip,null);assert.equal(builtin.wan_interface,'wan1');assert.equal(builtin.raw_payload,JSON.stringify(cases[1][1]));
    const custom=f.raw.prepare('SELECT * FROM network_custom_ping_samples').get();
    assert.equal(custom.target_key,key);assert.equal(custom.target_label,'Canonical target');assert.equal(custom.target_address,'saved.example.test');
    for(const field of ['latency_ms','packet_loss','source_ip','destination_ip','wan_interface','gateway_ip'])assert.equal(custom[field],null,field);
    assert.equal(custom.raw_payload,JSON.stringify(cases[2][1]));assert.equal(f.canonical.prepare('SELECT sync_status FROM network_ping_targets WHERE target_key=?').get(key).sync_status,'pending');
    assert.equal(rawNames.reduce((sum,table)=>sum+f.canonical.prepare('SELECT COUNT(*) n FROM '+table).get().n,0),0,'Enabled writes never fall back to canonical sample storage');
    assert.deepEqual(f.parentsSeen.filter(parent=>parent.targetKeys.length).map(parent=>parent.targetKeys),[[key],[key]]);
    assert.deepEqual(f.raw.prepare('PRAGMA foreign_key_check').all(),[]);
    // The real optional Agent authenticator still verifies its saved token and
    // canonical router mapping before this same legacy handler admits a sample.
    await expect(f,envelope('agent-fixture-001','traffic_sample',{interface_name:'wan2',rx_bps:1,tx_bps:2}),accepted,{authorization:agentToken});
  }finally{f.close();}
  for(const failure of ['before','rollback']){
    const f=fixture();try{
      const before=f.metadata(),rawBefore=f.histories(f.raw);f.fail(failure);
      const response=await f.send(envelope('failure-fixture-001','ping_sample',{target_key:key,status:'online',latency_ms:0,packet_loss:0}));
      assert.equal(response.status,503);assert.deepEqual(response.body,{success:false,error:'Recorded telemetry storage is temporarily unavailable.'});assert.equal(response.cache,'no-store');
      assert.deepEqual(f.metadata(),before);assert.deepEqual(f.histories(f.raw),rawBefore);assert.equal(f.admitted,0);
      assert.equal(f.trace.some(entry=>/^canonical:run:UPDATE network_ingest_/.test(entry)),false);
      assert.equal(rawNames.reduce((sum,table)=>sum+f.canonical.prepare('SELECT COUNT(*) n FROM '+table).get().n,0),0);
    }finally{f.close();}
  }
  const rejected=[
    [401,{}, {authorization:null}],[401,{}, {authorization:'e'.repeat(64)}],[401,{}, {routerId:8}],
    [401,{}, {authorization:agentToken,routerId:8}],[405,{}, {method:'GET'}],[415,{}, {headers:{'Content-Type':'text/plain'}}],
    [400,{}, {rawBody:'{"bad":'}],[400,{event_id:'short'},{}],[400,{timestamp:'2000-01-01'},{}],
    [400,{interface_name:'',rx_bps:0,tx_bps:1},{}],[400,{rx_bps:-1},{}],
    [400,{event_type:'ping_sample',target_key:'unknown',status:'online'},{}],
    [400,{event_type:'ping_sample',target_key:'custom_'+'c'.repeat(24),status:'online'},{}],
    [400,{event_type:'ping_sample',target_key:disabledKey,status:'online'},{}],
    [400,{event_type:'ping_sample',target_key:key,status:'online',packet_loss:101},{}]
  ];
  for(const [status,change,options] of rejected){const f=fixture();try{
    const before=f.metadata();const result=await f.send(envelope('rejected-fixture-001','traffic_sample',{interface_name:'wan',rx_bps:0,tx_bps:1,...change}),options);
    assert.equal(result.status,status,JSON.stringify({change,options}));assert.equal(f.parentsSeen.length,0);assert.equal(f.imports.length,0);
    assert.deepEqual(f.metadata(),before);assert.equal(f.admitted,0);
  }finally{f.close();}}
  for(const kind of ['graph','ping','master','device']){const f=fixture();try{
    if(kind==='master')f.canonical.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(policy.collectorControlKey,JSON.stringify({...policy.collectorControlDefaults(),enabled:false}));
    else if(kind==='device')f.canonical.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(policy.collectorDevicePrefix+'inventory.17','0');
    else f.canonical.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(collection.collectionKeyPrefix+'inventory.17',JSON.stringify({...collection.collectionPreset(true),[kind]:false}));
    const before=f.metadata(),body=kind==='ping'?envelope('paused-fixture-001','ping_sample',{target_key:key,status:'online'}):envelope('paused-fixture-001','traffic_sample',{interface_name:'wan',rx_bps:0,tx_bps:1});
    await expect(f,body,{success:true,accepted:false,paused:true});assert.equal(f.parentsSeen.length,0);assert.equal(f.imports.length,0);assert.deepEqual(f.metadata(),before);
  }finally{f.close();}}
  // Absent/disabled configuration preserves the actual handler's original SQL
  // and responses, without importing the optional raw source implementation.
  for(const mode of [undefined,'disabled']){const f=fixture(mode);try{
    if(mode===undefined)delete f.env.RAW_HISTORY_SOURCE_MODE;
    const cases=[['network_traffic_samples',envelope('default-traffic-001','traffic_sample',{interface_name:'wan',rx_bps:0,tx_bps:2})],
      ['network_router_ping_samples',envelope('default-builtin-001','ping_sample',{target_key:'google',status:'online',latency_ms:0,packet_loss:0})],
      ['network_custom_ping_samples',envelope('default-custom-001','ping_sample',{target_key:key,status:'offline',latency_ms:null,packet_loss:null})]];
    for(const [table,body] of cases){await expect(f,body);const before=f.metadata(),row=f.canonical.prepare('SELECT * FROM '+table+' WHERE event_id=?').get(body.event_id);
      await expect(f,{...body,rx_bps:999,packet_loss:100},duplicate);assert.deepEqual(f.canonical.prepare('SELECT * FROM '+table+' WHERE event_id=?').get(body.event_id),row);assert.deepEqual(f.metadata(),before);}
    assert.equal(f.imports.length,0);assert.equal(f.parentsSeen.length,0);assert.equal(f.admitted,0);
    assert.equal(rawNames.reduce((sum,table)=>sum+f.raw.prepare('SELECT COUNT(*) n FROM '+table).get().n,0),0);
  }finally{f.close();}}
  // The sealed path runs only with the exact independently pinned mode and
  // current canonical installation, sender, credential, collection and target.
  const primaryCases=[
    ['network_traffic_samples',envelope('primary-traffic-001','traffic_sample',{interface_name:'wan-লিঙ্ক',rx_bps:0,tx_bps:42,router_id:999})],
    ['network_router_ping_samples',envelope('primary-ping-001','ping_sample',{target_key:'google',status:'online',latency_ms:0,packet_loss:0,source_ip:''})],
    ['network_custom_ping_samples',envelope('primary-custom-001','ping_sample',{target_key:key,status:'offline',latency_ms:null,packet_loss:null})]
  ];
  {
    const f=fixture('primary');try{
      for(const [table,body] of primaryCases){
        await expect(f,body);const before=f.metadata(),saved=f.histories(f.raw);
        assert.equal(f.raw.prepare('SELECT router_id FROM '+table+' WHERE event_id=?').get(body.event_id).router_id,7);
        await expect(f,{...body,rx_bps:999,packet_loss:99},duplicate);assert.deepEqual(f.histories(f.raw),saved);assert.deepEqual(f.metadata(),before);
      }
      await expect(f,envelope('primary-agent-001','traffic_sample',{interface_name:'wan2',rx_bps:1,tx_bps:2}),accepted,{authorization:agentToken});
      assert.equal(f.primaryCalls,7);assert.equal(f.parentsSeen.length,0);
      assert.equal(f.imports.includes('../app/lib/raw-history-source.server'),false);
      assert.equal(rawNames.reduce((sum,n)=>sum+f.canonical.prepare('SELECT COUNT(*) n FROM '+n).get().n,0),0);
      const row=f.raw.prepare('SELECT * FROM network_router_ping_samples').get();assert.equal(row.latency_ms,0);assert.equal(row.source_ip,null);
      assert.equal(f.raw.prepare('SELECT target_address FROM network_custom_ping_samples').get().target_address,'saved.example.test');
      assert.equal(f.canonical.prepare('SELECT sync_status FROM network_ping_targets WHERE target_key=?').get(key).sync_status,'pending');
    }finally{f.close();}
  }
  for(const change of [
    {ORACLE_HISTORY_PRIMARY_SEAL:undefined},{ORACLE_HISTORY_PRIMARY_GENERATION_ID:undefined},
    {ORACLE_HISTORY_PRIMARY_MODE:'disabled'},{ORACLE_HISTORY_PRIMARY_MODE:'unknown'},
    {ORACLE_HISTORY_MODE:'pinned-v1'},{RAW_HISTORY_SOURCE_MODE:'retained-source-v1'}
  ]){const f=fixture('primary');try{
    Object.assign(f.env,change);const before=f.metadata();const r=await f.send(primaryCases[0][1]);
    assert.equal(r.status,503);assert.equal(f.primaryCalls,0);assert.deepEqual(f.metadata(),before);assert.equal(f.admitted,0);
    assert.equal(f.imports.includes('../app/lib/raw-history-source.server'),false);
  }finally{f.close();}}
  for(const failure of ['before','rollback']){const f=fixture('primary');try{
    f.fail(failure);const before=f.metadata();const r=await f.send(primaryCases[2][1]);assert.equal(r.status,503);
    assert.deepEqual(f.metadata(),before);assert.equal(f.admitted,0);assert.equal(f.raw.prepare('SELECT count(*) n FROM network_custom_ping_samples').get().n,0);
    assert.equal(f.imports.includes('../app/lib/raw-history-source.server'),false);
  }finally{f.close();}}
  for(const [mutation,which,options] of [
    [(db)=>db.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=7"),0,{}],
    [(db)=>db.exec("UPDATE network_ingest_credentials SET token_hash='revoked' WHERE router_id=7"),0,{}],
    [(db)=>db.exec("UPDATE erp_mikrotik_routers SET pop_id=11 WHERE id=17"),0,{}],
    [(db)=>db.exec("UPDATE network_ingest_routers SET mikrotik_router_id=18 WHERE id=7"),0,{}],
    [(db)=>db.exec("INSERT INTO mikrotik_managed_routers VALUES(17,'foreign')"),0,{}],
    [(db)=>db.exec("UPDATE reseller_wallet_installation SET tenant_id='foreign'"),0,{}],
    [(_db,_env,changeTenant)=>changeTenant(),0,{}],
    [(_db,env)=>env.ORACLE_HISTORY_PRIMARY_SEAL='b'.repeat(64),0,{}],
    [(db)=>db.exec("UPDATE network_ping_targets SET is_enabled=0 WHERE target_key='"+key+"'"),2,{}],
    [(db)=>db.exec("UPDATE network_ping_targets SET address='changed.example.test' WHERE target_key='"+key+"'"),2,{}],
    [(db)=>db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(policy.collectorControlKey,JSON.stringify({...policy.collectorControlDefaults(),enabled:false})),0,{}],
    [(db)=>db.exec("UPDATE mikrotik_router_agent_tokens SET is_active=0 WHERE router_id=17"),0,{authorization:agentToken}]
  ]){const f=fixture('primary');try{
    f.mutate(mutation);const r=await f.send(primaryCases[which][1],options);assert.equal(r.status,503);
    assert.equal(f.primaryCalls,1);assert.equal(f.admitted,0);assert.equal(f.parentsSeen.length,0);
    assert.equal(f.trace.some(e=>/^canonical:run:UPDATE network_ingest_(credentials|routers) /.test(e)),false);
    assert.equal(rawNames.reduce((sum,n)=>sum+f.canonical.prepare('SELECT COUNT(*) n FROM '+n).get().n+f.raw.prepare('SELECT COUNT(*) n FROM '+n).get().n,0),0);
  }finally{f.close();}}
  console.log('PASS sealed primary ingress integration fixture: typed rows, durable changes, duplicates, agent and legacy auth, invalid pins, revocation, mapping/tenant/target/policy drift, outage without raw fallback');
  console.log('PASS actual legacy raw ingress: separate canonical/source stores; original traffic/builtin/custom SQL and zero/null values; first-event-wins duplicates; durable admission before liveness; source failure/rollback without fallback; real token/Agent authentication, mapping, payload and collection-policy gates; server-validated parent keys; unchanged disabled/absent mode.');
})().catch(error=>{console.error(error);process.exitCode=1;});
