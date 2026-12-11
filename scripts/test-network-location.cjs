// Run the actual registration, discovery and device-save paths against an isolated SQLite database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const {DatabaseSync} = require('node:sqlite');
const {execFileSync} = require('node:child_process');
const database = new DatabaseSync(':memory:');
const read = path => fs.readFileSync(path, 'utf8');
function compiled(source, globals = {}) {
  const js = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  Function('exports', ...Object.keys(globals), js)(exports, ...Object.values(globals));
  return exports;
}
const collectionModel=compiled(read('app/lib/mikrotik-collection.ts'));
const collectorPolicy=compiled(read('app/lib/collector-policy.server.ts'));
const trafficReads=compiled(read('app/lib/mikrotik-traffic-read.server.ts'));
const controls=compiled(read('app/lib/mikrotik-collection.server.ts'),{require:key=>{if(key==='./collector-policy.server')return collectorPolicy;if(key==='./mikrotik-traffic-read.server')return trafficReads;assert.equal(key,'./mikrotik-collection');return collectionModel;}});
const evidence=compiled(read('app/lib/router-connection-evidence.server.ts'),{require:()=>compiled(read('app/lib/router-card.ts'))});
const {registerScopedHttpsRouter, listTelemetryRegistrations} = compiled(read('app/lib/mikrotik-telemetry-registrations.server.ts'),{require:key=>key==='./router-connection-evidence.server'?evidence:controls});
const {recordNetworkDiscovery} = compiled(read('app/lib/network-discovery.server.ts'));
database.exec(`
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
  CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json);
  CREATE TABLE branches(id INTEGER PRIMARY KEY,status TEXT);
  CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,device_type TEXT,type TEXT,branch_id INTEGER,pop_id INTEGER,
    name TEXT,management_host TEXT,ip_address TEXT,mac_address TEXT,status TEXT);
  INSERT INTO branches VALUES (1,'active'),(2,'active');
  INSERT INTO pops VALUES (11,1,'active'),(12,1,'active'),(21,2,'active'),(22,2,'inactive');
  INSERT INTO staff_branch_scopes VALUES (7,1,11),(8,1,12),(9,2,NULL);
`);
database.exec(read('migrations/2026-12-02-direct-pop-scopes.sql'));
database.exec(read('migrations/2026-12-02-hardware-permissions.sql'));
const hardwareRules=compiled(read('app/lib/hardware-permissions.ts'));
const hardwareDb=compiled(read('app/lib/hardware-permissions.server.ts'),{require:()=>hardwareRules});
for (const path of ['0024_mikrotik_routers','0028_network_ingest_routers','0040_link_telemetry_to_mikrotik_inventory','0126_network_discovery_crud']) {
  database.exec(read('migrations/' + path + '.sql'));
}
database.exec(`ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id INTEGER;
  ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id INTEGER;
  ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT;
  CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,last_seen_at TEXT);`);
class Statement {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sql, args); }
  first() { return database.prepare(this.sql).get(...this.args) ?? null; }
  all() { return {results:database.prepare(this.sql).all(...this.args)}; }
  execute() {
    const statement = database.prepare(this.sql);
    const before=Number(database.prepare('SELECT total_changes() n').get().n);
    const results=statement.columns().length?statement.all(...this.args):(statement.run(...this.args),[]);
    const total=Number(database.prepare('SELECT total_changes() n').get().n)-before;
    return {success:true,results,meta:{changes:total,
      direct_changes:/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(this.sql)?Number(database.prepare('SELECT changes() n').get().n):0,
      last_row_id:Number(database.prepare('SELECT last_insert_rowid() n').get().n)}};
  }
}
let lastBatchResults=[];
let beforeBatch=null;
const db = {prepare:sql=>new Statement(sql),batch:async statements=>{
  if(beforeBatch)await beforeBatch();
  database.exec('BEGIN');
  try { const result=statements.map(s=>s.execute()); database.exec('COMMIT'); lastBatchResults=result;return result; }
  catch (error) {database.exec('ROLLBACK');throw error;}
}};
const staff = id => ({role:'staff',staffId:id});
const admin = {role:'admin',staffId:1};
const scalar = sql => Object.values(database.prepare(sql).get())[0];
async function test() {
  const register = async (user, name, branch, pop, id=null,collect=false) => {
    const response = await registerScopedHttpsRouter(db,user,name,branch,pop,id,collect);
    return {status:response.status, ...await response.json()};
  };
  for (const [branch,pop] of [[1,12],[1,null],[2,21],[1,21]]) assert.equal((await register(staff(7),'Router',branch,pop)).status,403);
  assert.equal((await register(admin,'Inactive POP',2,22)).status,403);
  const first = await register(staff(7),'Router',1,11);
  const retry = await register(staff(7),'router',1,11,null,true);
  assert.equal(first.status,200); assert.equal(retry.already_registered,true);
  assert.equal(first.router.id,retry.router.id);
  const other = await register(staff(8),'Router',1,12,null,true);
  assert.equal(other.status,200);
  assert.notEqual(other.router.id, first.router.id);
  assert.equal(scalar('SELECT count(*) FROM erp_mikrotik_routers'),2);

  database.exec("INSERT INTO network_ingest_routers(id,name) VALUES(40,'Legacy'); INSERT INTO network_ingest_credentials VALUES(40,NULL)");
  assert.equal((await listTelemetryRegistrations(db,'staff',true)).length,0);
  assert.deepEqual((await listTelemetryRegistrations(db,'admin',true)).map(row=>row.id),[40]);
  assert.equal((await register(staff(7),'Legacy',1,11,40)).status,403);
  assert.equal((await register(admin,'Legacy',2,21)).status,409);
  const off=controls.collectionPreset(false),on=controls.collectionPreset(true);
  assert.deepEqual(await controls.routerCollection(db,'telemetry',first.router.id),off);
  assert.deepEqual(await controls.routerCollection(db,'inventory',other.router.mikrotik_router_id),on);
  assert.deepEqual(await controls.routerCollection(db,'telemetry',40),on);
  const update=(actor,kind,id,expected,policy)=>controls.manageRouterCollection(db,actor,kind,id,{expected,policy});
  const mixed={...off,graph:true};
  assert.equal((await update(admin,'telemetry',40,null,mixed)).status,200);
  assert.equal((await update(admin,'telemetry',40,null,off)).status,409);
  assert.equal((await controls.manageRouterCollection(db,staff(8),'inventory',first.router.mikrotik_router_id)).status,404);
  assert.equal((await update(staff(8),'inventory',first.router.mikrotik_router_id,JSON.stringify(off),on)).status,409);
  assert.equal((await controls.manageRouterCollection(db,staff(7),'telemetry',40)).status,404);
  assert.equal(controls.validCollection({...off,graph:'false'}),false);
  assert.equal(scalar('SELECT count(*) FROM erp_audit_logs'),1);
  const env={DB:db};
  let actor=staff(7),manage=true;
  const api=compiled(read('app/routes/api.mikrotik.collection.ts'),{require:name=>name.includes('auth.server')?{
    getStaffSession:async()=>actor,hasPermission:(_,key)=>key.endsWith('.manage')?manage:true,
    isSameOrigin:req=>req.headers.get('Origin')===new URL(req.url).origin
  }:controls});
  const endpoint='https://erp.example/api/mikrotik/collection?kind=inventory&id='+first.router.mikrotik_router_id;
  const readPolicy=()=>api.loader({request:new Request(endpoint),context:{cloudflare:{env}}});
  const post=(body,origin='https://erp.example')=>api.action({context:{cloudflare:{env}},request:new Request(endpoint,{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)
  })});
  const initial=await (await readPolicy()).json();
  assert.deepEqual(initial.policy,off);
  assert.equal((await post({expected:initial.version,policy:on},'https://other.example')).status,403);
  assert.equal((await post({expected:initial.version,policy:{...off,graph:1}})).status,400);
  manage=false;assert.equal((await post({expected:initial.version,policy:on})).status,403);
  manage=true;actor=staff(8);assert.equal((await readPolicy()).status,404);
  actor=staff(7);assert.equal((await post({expected:initial.version,policy:mixed})).status,200);
  assert.deepEqual((await (await readPolicy()).json()).policy,mixed);
  actor=null;assert.equal((await readPolicy()).status,401);
  const assigned=await register(admin,'Legacy',2,21,40);
  assert.equal(assigned.router.id,40);
  assert.deepEqual(await controls.routerCollection(db,'inventory',assigned.router.mikrotik_router_id),mixed);
  assert.equal((await update(staff(9),'inventory',assigned.router.mikrotik_router_id,JSON.stringify(mixed),off)).status,200);
  assert.deepEqual(await controls.routerCollection(db,'telemetry',40),off);
  database.prepare("INSERT INTO network_ingest_routers(id,name) VALUES(?,?)").run(88,'Standalone');
  database.prepare("INSERT INTO erp_mikrotik_routers(id,name,host,port,username,password_ciphertext) VALUES(88,'Different','collision.invalid',0,'router-agent','')").run();
  assert.equal((await update(admin,'telemetry',88,null,off)).status,200);
  assert.deepEqual(await controls.routerCollection(db,'inventory',88),on);
  assert.equal((await register(admin,'Legacy',2,21,40)).router.id,40);
  assert.equal((await register(admin,'Legacy',1,11,40)).status,409);
  assert.equal(scalar('SELECT count(*) FROM network_ingest_credentials WHERE router_id=40'),1);

  database.exec("CREATE TRIGGER fixture_failure BEFORE INSERT ON network_ingest_routers WHEN NEW.name='Rollback' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  await assert.rejects(register(staff(7),'Rollback',1,11),/fixture/);
  assert.equal(scalar("SELECT count(*) FROM erp_mikrotik_routers WHERE name='Rollback'"),0);
  const routerId=first.router.mikrotik_router_id;
  const devices=database.prepare("INSERT INTO network_devices VALUES(?,'olt','olt',1,?,'OLT A',NULL,'192.0.2.5','02:00:00:00:00:05','unknown')");
  devices.run(1,12); devices.run(2,null); devices.run(3,11);
  const peer={source:'lldp_mndp',address:'192.0.2.5',mac:'02:00:00:00:00:05',identity:'OLT A',interface:'ether2'};
  async function report(rows) {
    database.prepare("UPDATE network_discovery_receipts SET last_received_at='2000-01-01' WHERE router_id=?").run(routerId);
    await recordNetworkDiscovery(db,routerId,rows);
  }
  await report([{...peer,source:'arp'}]);
  assert.equal(scalar('SELECT count(*) FROM network_device_router_links'),0);
  devices.run(4,11);
  await report([peer]);
  assert.equal(scalar('SELECT count(*) FROM network_device_router_links'),0);
  database.exec("UPDATE network_devices SET status='archived' WHERE id=4");
  await report([{...peer,mac:'02:00:00:00:00:09'}]);
  assert.equal(scalar('SELECT count(*) FROM network_device_router_links'),0);
  await report([peer]); await report([peer]);
  assert.equal(scalar('SELECT device_id FROM network_device_router_links'),3);
  assert.equal(scalar('SELECT count(*) FROM network_device_router_links'),1);
  database.exec("UPDATE network_device_router_links SET removed_at=datetime('now')");
  await report([peer]);
  assert.equal(scalar('SELECT count(*) FROM network_device_router_links WHERE removed_at IS NULL'),0);

  const worker = read('workers/app.ts');
  const deviceCode = worker.slice(worker.indexOf('async function handleNetworkDevices('),worker.indexOf('const requestHandler =',worker.indexOf('async function handleNetworkDevices(')));
  const scopeCode = worker.slice(worker.indexOf('async function networkBranchPopAllowed('),worker.indexOf('async function handleMikrotikSelectedClientSync('));
  const {handleNetworkDevices}=compiled(scopeCode+deviceCode+'\nexport {handleNetworkDevices};',{hasPermission:()=>true,isSameOrigin:()=>true,...hardwareRules,...hardwareDb});
  for (const id of [null,3]) {
    const form = new FormData();
    for(const [key,value] of Object.entries({op:'save',device_type:'olt',name:'test',branch_id:'1',pop_id:'12'})) form.set(key,value);
    if(id) form.set('id',String(id));
    const request=new Request('https://example.invalid/api/network/devices',{method:'POST',body:form});
    assert.equal((await handleNetworkDevices(request,{DB:db},staff(7))).status,403);
  }
  // Approve an unknown device in the reporting router's POP. A reused
  // management IP in another POP is legitimate. The whole approval is atomic.
  database.exec("ALTER TABLE network_devices ADD COLUMN management_port INTEGER; ALTER TABLE network_devices ADD COLUMN vendor TEXT; ALTER TABLE network_devices ADD COLUMN notes TEXT; ALTER TABLE network_devices ADD COLUMN created_by INTEGER; ALTER TABLE network_devices ADD COLUMN updated_at TEXT");
  const retainedDeviceSchema=JSON.parse(execFileSync('python3',['-B','-c',[
    "import sys,sqlite3,json", "sys.path.insert(0,'tools/disaster-recovery')",
    "from module_stage import retained_parent_key_schema", "db=sqlite3.connect(':memory:')",
    "db.execute('PRAGMA foreign_keys=ON')", "db.execute('CREATE TABLE network_devices(id INTEGER PRIMARY KEY)')",
    "print(json.dumps([r[3] for r in retained_parent_key_schema(db,['network_devices'])[0]['objects']]))"
  ].join('\n')],{encoding:'utf8'}));
  database.exec('PRAGMA foreign_keys=ON');
  database.exec(retainedDeviceSchema[0]);
  database.exec('INSERT INTO _erp_retained_key_network_devices(parent_id) SELECT id FROM network_devices');
  for(const sql of retainedDeviceSchema.slice(1))database.exec(sql);
  const {action}=compiled(read('app/routes/api.network-discovery.tsx'),{require:module=>{
    if(module.endsWith('/hardware-permissions'))return hardwareRules;
    if(module.endsWith('/hardware-permissions.server'))return hardwareDb;
    if(module.endsWith('/network-vendor'))return {advertisedVendor:()=>null};
    if(module.endsWith('/auth.server'))return {getStaffSession:()=>staff(7),hasPermission:()=>true,isSameOrigin:()=>true};
    throw Error(module);
  }});
  database.prepare("INSERT INTO network_devices(id,device_type,branch_id,pop_id,ip_address) VALUES(7,'switch',1,12,'192.0.2.8')").run();
  const addCandidate=database.prepare("INSERT INTO network_discovery_candidates(router_id,neighbor_key,source,device_type_hint,identity,management_ip) VALUES(?,?,'lldp_mndp','switch','Edge switch',?)");
  const approve=async (id,port,community='')=>{
    const form=new FormData();form.set('op','approve');form.set('candidate_id',String(id));
    if(port!==undefined)form.set('management_port',String(port));
    if(community)form.set('snmp_community',community);
    return action({context:{cloudflare:{env:{DB:db,NID_ENCRYPTION_KEY:'12'.repeat(32)}}},request:new Request('https://example.invalid/api/network-discovery',{method:'POST',body:form})});
  };
  const candidate=addCandidate.run(routerId,'single','192.0.2.8').lastInsertRowid;
  assert.equal((await approve(candidate)).status,200);
  assert.equal(lastBatchResults[0].meta.changes,2,'The retained-parent anchor is included in provider change metadata');
  assert.equal(lastBatchResults[0].meta.direct_changes,1,'SQLite changes() retains the single inventory INSERT meaning');
  const approved=database.prepare('SELECT device_id FROM network_discovery_candidates WHERE id=?').get(candidate).device_id;
  assert.equal(lastBatchResults[1].results[0].created_device_id,approved);
  assert.equal(lastBatchResults[1].results[0].created_device_rows,1);
  assert.equal(database.prepare('SELECT parent_id FROM _erp_retained_key_network_devices WHERE parent_id=?').get(approved).parent_id,approved);
  assert.ok(approved && approved!==7);
  assert.equal(database.prepare('SELECT router_id FROM network_device_router_links WHERE device_id=?').get(approved).router_id,routerId);
  assert.equal((await approve(candidate)).status,409);
  const sameIp=addCandidate.run(routerId,'duplicate','192.0.2.8').lastInsertRowid;
  assert.equal((await approve(sameIp)).status,409);
  assert.equal(scalar('SELECT count(*) FROM network_device_activity_audit'),1);
  // Same public management host with another forwarded port is a different endpoint.
  assert.equal((await approve(sameIp,1161)).status,200);
  const alternate=database.prepare('SELECT device_id FROM network_discovery_candidates WHERE id=?').get(sameIp).device_id;
  assert.notEqual(alternate,approved);
  assert.equal(database.prepare('SELECT management_port FROM network_devices WHERE id=?').get(alternate).management_port,1161);
  const dup=addCandidate.run(routerId,'duplicate-port','192.0.2.8').lastInsertRowid;
  assert.equal((await approve(dup,1161)).status,409);
  for(const port of [0,65536,'1e3','1.5']) assert.equal((await approve(dup,port)).status,400);
  const edit=async (id,port)=>{
    const form=new FormData();for(const [key,value] of Object.entries({op:'edit',id:String(id),name:'Edge switch',management_host:'192.0.2.8',management_port:String(port)}))form.set(key,value);
    return action({context:{cloudflare:{env:{DB:db}}},request:new Request('https://example.invalid/api/network-discovery',{method:'POST',body:form})});
  };
  assert.equal((await edit(alternate,161)).status,409);
  assert.equal((await edit(approved,2161)).status,200);
  assert.equal(database.prepare('SELECT management_port FROM network_devices WHERE id=?').get(approved).management_port,2161);
  assert.equal((await edit(alternate,161)).status,200); // another POP may reuse address/port
  assert.equal((await edit(7,3161)).status,403);
  // Exercise the exact NMS inventory matching SQL against a same-IP fixture.
  const nmsSource=read('app/routes/api.nms.tsx');
  const matchSql=nmsSource.match(/"SELECT id FROM network_devices WHERE mikrotik_router_id IS NULL[^"\n]+"/)?.[0];
  assert.ok(matchSql);
  database.exec("ALTER TABLE network_devices ADD COLUMN mikrotik_router_id INTEGER");
  database.exec("INSERT INTO network_devices(id,type,device_type,branch_id,pop_id,management_host,management_port,status) VALUES(90,'router','mikrotik',1,11,'192.0.2.20',8729,'unknown'),(91,'router','mikrotik',1,11,'192.0.2.20',18729,'unknown'),(92,'router','mikrotik',1,12,'192.0.2.20',18729,'unknown'),(93,'router','mikrotik',1,11,'192.0.2.20',18729,'archived')");
  const match=database.prepare(JSON.parse(matchSql));
  assert.deepEqual(match.all('192.0.2.20',18729,18729,1,11).map(row=>row.id),[91]);
  assert.deepEqual(match.all('192.0.2.20',8729,8729,1,11).map(row=>row.id),[90]);
  assert.deepEqual(match.all('192.0.2.20',18729,18729,1,12).map(row=>row.id),[92]);
  assert.equal(match.all('192.0.2.20',0,0,1,11).length,0);
  assert.equal(match.all('192.0.2.20',9876,9876,1,11).length,0);
  const failing=addCandidate.run(routerId,'broken','192.0.2.9').lastInsertRowid;
  const changed=addCandidate.run(routerId,'changed','192.0.2.40').lastInsertRowid;
  beforeBatch=()=>{beforeBatch=null;database.prepare("UPDATE network_discovery_candidates SET ignored_at=datetime('now') WHERE id=?").run(changed);};
  assert.equal((await approve(changed)).status,409);
  assert.equal(scalar("SELECT count(*) FROM network_devices WHERE ip_address='192.0.2.40'"),0);
  const raced=addCandidate.run(routerId,'reserved-race','192.0.2.41').lastInsertRowid;
  let contested;
  beforeBatch=()=>{
    beforeBatch=null;contested=scalar('SELECT max(id)+1 FROM network_devices');
    database.prepare("INSERT INTO network_devices(id,device_type,branch_id,pop_id,name,ip_address) VALUES(?,'switch',1,11,'Concurrent device','192.0.2.42')").run(contested);
  };
  assert.equal((await approve(raced,161,'readonly-fixture')).status,409);
  assert.equal(database.prepare('SELECT name FROM network_devices WHERE id=?').get(contested).name,'Concurrent device');
  assert.equal(scalar("SELECT count(*) FROM network_devices WHERE ip_address='192.0.2.41'"),0);
  assert.equal(database.prepare('SELECT device_id FROM network_discovery_candidates WHERE id=?').get(raced).device_id,null);
  const ignored=addCandidate.run(routerId,'ignored-insert','192.0.2.43').lastInsertRowid;
  database.exec("CREATE TRIGGER ignore_discovery_insert BEFORE INSERT ON network_devices WHEN NEW.ip_address='192.0.2.43' BEGIN SELECT RAISE(IGNORE); END");
  const retainedBefore=scalar('SELECT count(*) FROM _erp_retained_key_network_devices');
  assert.equal((await approve(ignored)).status,409);
  assert.equal(scalar("SELECT count(*) FROM network_devices WHERE ip_address='192.0.2.43'"),0);
  assert.equal(scalar('SELECT count(*) FROM _erp_retained_key_network_devices'),retainedBefore);
  assert.equal(database.prepare('SELECT device_id FROM network_discovery_candidates WHERE id=?').get(ignored).device_id,null);
  const secured=addCandidate.run(routerId,'with-credential','192.0.2.44').lastInsertRowid;
  const securedResponse=await approve(secured,2161,'readonly-fixture');
  assert.equal(securedResponse.status,200);
  const securedId=(await securedResponse.json()).device_id;
  const credential=database.prepare('SELECT device_id,ciphertext,nonce,updated_by FROM network_device_snmp_credentials WHERE device_id=?').get(securedId);
  assert.equal(credential.device_id,securedId);assert.equal(credential.updated_by,7);
  assert.match(credential.nonce,/^[0-9a-f]{24}$/);assert.ok(credential.ciphertext.length>32);
  assert.equal(database.prepare('SELECT device_id FROM network_discovery_candidates WHERE id=?').get(secured).device_id,securedId);
  assert.equal(database.prepare('SELECT parent_id FROM _erp_retained_key_network_devices WHERE parent_id=?').get(securedId).parent_id,securedId);
  database.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON network_device_activity_audit BEGIN SELECT RAISE(ABORT,'fixture_audit'); END");
  await assert.rejects(approve(failing),/fixture_audit/);
  assert.equal(scalar("SELECT count(*) FROM network_devices WHERE ip_address='192.0.2.9'"),0);

  // Exercise the actual discovery inventory helper without optional metadata.
  // Missing discovery tables or old agent schema must not erase inventory.
  const source=read('app/routes/network-olt-router-discovery.tsx');
  const start=source.indexOf('function observationTimestamp('),end=source.indexOf('export async function loader(',start);
  assert.ok(start>=0&&end>start);
  const {loadDiscoveryRouterInventory,buildDiscoveryDeviceViews,filterDiscoveryDeviceViews}=compiled(source.slice(start,end));
  {
  const when=Date.parse('2026-11-25T00:15:00Z');
  const devices=[{id:1,name:'Local OLT',device_type:'olt',vendor:'BDCOM',model:'GPON',management_host:'192.0.2.1',management_port:161},{id:2,name:'Local Switch',device_type:'switch',vendor:'Huawei'},{id:3,name:'Unassigned OLT',device_type:'olt'}];
  const routers=[{id:10,name:'Local router'},{id:11,name:'Other local router'}];
  const linkRows=[{device_id:2,router_id:10},{device_id:3,router_id:99},{device_id:999,router_id:10}];
  const seen=(id,router,port,delta)=>({device_id:id,router_id:router,local_interface:port,last_seen_at:new Date(when+delta).toISOString()});
  const observed=[seen(1,10,'sfp1',-1000),seen(1,10,'sfp1',-2000),seen(1,10,'old-port',-900001),seen(1,10,'future-port',1000),seen(1,99,'foreign-router',-1000),seen(999,10,'foreign-device',-1000)];
  const rows=buildDiscoveryDeviceViews(devices,routers,linkRows,[],observed,when);
  const plain=value=>JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(rows[0].uplinks),[{routerId:10,routerName:'Local router',port:'sfp1',conflict:false}]);
  assert.deepEqual(plain(rows[1].uplinks),[],'Assignment alone is not a verified physical port');
  assert.deepEqual(plain(rows[2].routerIds),[],'Unknown router links are not exposed');
  const find=(filters)=>plain(filterDiscoveryDeviceViews(rows,{query:'',kind:'all',router:'',...filters}).map(row=>row.device.id));
  assert.deepEqual(find({query:'gpon'}),[1]);
  assert.deepEqual(find({query:'SFP1'}),[1]);
  assert.deepEqual(find({query:'192.0.2.1'}),[1]);
  assert.deepEqual(find({router:'10'}),[1,2]);
  assert.deepEqual(find({router:'99'}),[]);
  assert.deepEqual(find({kind:'switch',router:'10'}),[2]);
  assert.deepEqual(find({query:'old-port'}),[]);
  const conflict=buildDiscoveryDeviceViews(devices,routers,linkRows,[],[...observed,seen(1,10,'ether2',-1000)],when)[0];
  assert.equal(conflict.uplinks[0].port,null);
  assert.equal(conflict.uplinks[0].conflict,true);
  console.log('PASS scoped device manager filtering and observed-port freshness; assignments never invent physical ports');
  }
  const routerFixture=new DatabaseSync(':memory:');
  routerFixture.exec(`
   CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
   CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
   INSERT INTO erp_mikrotik_routers VALUES(1,'JOS-R5 fixture',1,1,11),(2,'Foreign POP',1,1,12),(3,'Disabled',0,1,11);
   INSERT INTO staff_branch_scopes VALUES(7,1,11);
   CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,last_seen_at TEXT);
   INSERT INTO mikrotik_router_agent_tokens VALUES(1,'2026-11-01 00:00:00'),(2,'2026-11-01 00:00:00');
  `);
  let fault='',readCount=0;
  const fixtureDb={prepare(sql){assert.match(sql,/^SELECT /);return {bind(...args){return {async all(){
    readCount++;if(fault&&sql.includes(fault))throw Error('fixture storage unavailable');
    assert.ok(args.length<=2,'All metadata reads use a bounded JSON ID array');
    return {results:routerFixture.prepare(sql).all(...args)};
  }}}}}};
  let inventory=await loadDiscoveryRouterInventory(fixtureDb,false,7);
  assert.deepEqual(inventory.routers.map(r=>r.id),[1]);
  assert.equal(inventory.routers[0].last_seen_at,'2026-11-01 00:00:00');
  assert.equal(inventory.routers[0].agent_version,null);
  assert.equal(inventory.routers[0].last_neighbor_count,null);
  assert.ok(inventory.unavailable.includes('OLT / Switch discovery'));
  assert.ok(inventory.unavailable.includes('Agent version / heartbeat'));
  assert.ok(!inventory.unavailable.includes('Agent heartbeat'),'Legacy heartbeat fallback still works');
  const countBefore=readCount;
  assert.deepEqual((await loadDiscoveryRouterInventory(fixtureDb,false,999)).routers,[]);
  assert.equal(readCount,countBefore+1,'No optional metadata reads for empty scope');
  routerFixture.exec(`
   ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT;
   ALTER TABLE mikrotik_router_agent_tokens ADD COLUMN agent_version TEXT;
   UPDATE erp_mikrotik_routers SET connection_mode='api_ssl' WHERE id=1;
   UPDATE mikrotik_router_agent_tokens SET agent_version='1.22' WHERE router_id=1;
   CREATE TABLE olt_router_discovery_runs(router_id INTEGER PRIMARY KEY,last_received_at TEXT,last_neighbor_count INTEGER);
   CREATE TABLE network_discovery_receipts(router_id INTEGER PRIMARY KEY,last_received_at TEXT,last_record_count INTEGER);
   INSERT INTO olt_router_discovery_runs VALUES(1,'2026-11-01 00:02:00',4),(2,'2026-11-01 00:02:00',8);
   INSERT INTO network_discovery_receipts VALUES(1,'2026-11-01 00:01:00',0),(2,'2026-11-01 00:03:00',9);
  `);
  inventory=await loadDiscoveryRouterInventory(fixtureDb,false,7);
  assert.deepEqual(inventory.unavailable,[]);
  assert.equal(inventory.routers[0].connection_mode,'api_ssl');
  assert.equal(inventory.routers[0].agent_version,'1.22');
  assert.equal(inventory.routers[0].last_neighbor_count,4,'A stale modern receipt must not override newer legacy evidence');
  routerFixture.exec("UPDATE network_discovery_receipts SET last_received_at='2026-11-01 00:03:00',last_record_count=0 WHERE router_id=1");
  assert.equal((await loadDiscoveryRouterInventory(fixtureDb,false,7)).routers[0].last_neighbor_count,0,'An actual zero-count report remains zero');
  fault='FROM network_discovery_receipts';
  inventory=await loadDiscoveryRouterInventory(fixtureDb,false,7);
  assert.equal(inventory.routers.length,1);
  assert.equal(inventory.routers[0].last_neighbor_count,4);
  assert.ok(inventory.unavailable.includes('OLT / Switch discovery'));
  fault='SELECT r.id,r.name FROM erp_mikrotik_routers';
  await assert.rejects(loadDiscoveryRouterInventory(fixtureDb,false,7),/fixture storage unavailable/);
  fault='';
  assert.deepEqual((await loadDiscoveryRouterInventory(fixtureDb,true,1)).routers.map(r=>r.id),[2,1],'Admin inventory excludes inactive routers only');
  routerFixture.close();
  console.log('PASS discovery router inventory survives legacy/missing metadata; scoped and truthful diagnostics');
  console.log('PASS scoped registration, retry/rollback, legacy placement, isolated discovery and device write permissions');
}
test().catch(error=>{console.error(error);process.exitCode=1;});
