// Run the actual registration, discovery and device-save paths against an isolated SQLite database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const {DatabaseSync} = require('node:sqlite');
const database = new DatabaseSync(':memory:');
const read = path => fs.readFileSync(path, 'utf8');
function compiled(source, globals = {}) {
  const js = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  Function('exports', ...Object.keys(globals), js)(exports, ...Object.values(globals));
  return exports;
}
const controls=compiled(read('app/lib/mikrotik-collection.server.ts'));
const registrationSource=read('app/lib/mikrotik-telemetry-registrations.server.ts');
assert.equal((registrationSource.match(/export async function withRouterTelemetryMetadata</g)||[]).length,1,'Keep one router metadata implementation');
assert.equal((registrationSource.match(/export type RouterReportedMetadata\s*=/g)||[]).length,1,'Keep one router metadata type');
const {registerScopedHttpsRouter, listTelemetryRegistrations, withRouterTelemetryMetadata, detectRouterLocation} = compiled(registrationSource,{require:()=>controls});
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
    if (statement.columns().length) return {results:statement.all(...this.args), meta:{changes:0}};
    return {results:[], meta:statement.run(...this.args)};
  }
}
const db = {prepare:sql=>new Statement(sql),batch:async statements=>{
  database.exec('BEGIN');
  try { const result=statements.map(s=>s.execute()); database.exec('COMMIT'); return result; }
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
  const {handleNetworkDevices}=compiled(scopeCode+deviceCode+'\nexport {handleNetworkDevices};',{hasPermission:()=>true});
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
  const {action}=compiled(read('app/routes/api.network-discovery.tsx'),{require:module=>{
    if(module.endsWith('/network-vendor'))return {advertisedVendor:()=>null};
    if(module.endsWith('/auth.server'))return {getStaffSession:()=>staff(7),hasPermission:()=>true,isSameOrigin:()=>true};
    throw Error(module);
  }});
  database.prepare("INSERT INTO network_devices(id,device_type,branch_id,pop_id,ip_address) VALUES(7,'switch',1,12,'192.0.2.8')").run();
  const addCandidate=database.prepare("INSERT INTO network_discovery_candidates(router_id,neighbor_key,source,device_type_hint,identity,management_ip) VALUES(?,?,'lldp_mndp','switch','Edge switch',?)");
  const approve=async (id,port)=>{
    const form=new FormData();form.set('op','approve');form.set('candidate_id',String(id));
    if(port!==undefined)form.set('management_port',String(port));
    return action({context:{cloudflare:{env:{DB:db}}},request:new Request('https://example.invalid/api/network-discovery',{method:'POST',body:form})});
  };
  const candidate=addCandidate.run(routerId,'single','192.0.2.8').lastInsertRowid;
  assert.equal((await approve(candidate)).status,200);
  const approved=database.prepare('SELECT device_id FROM network_discovery_candidates WHERE id=?').get(candidate).device_id;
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
  // The unified Add path creates an identity, never adopts a same-name record.
  const createNew=async(user,name,branch,pop,registration=null)=>{
    const result=await registerScopedHttpsRouter(db,user,name,branch,pop,registration,false,true);
    return {status:result.status,...await result.json()};
  };
  const noLocation=await createNew(admin,'New API Bridge',null,null);
  assert.equal(noLocation.status,200);
  assert.equal(noLocation.already_registered,false);
  const savedId=noLocation.router.mikrotik_router_id;
  const savedRow=database.prepare('SELECT host,port,username,password_ciphertext,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?').get(savedId);
  assert.equal(savedRow.branch_id,null);assert.equal(savedRow.pop_id,null);assert.equal(savedRow.port,0);
  assert.equal(savedRow.password_ciphertext,'');
  const countNew=scalar('SELECT count(*) FROM erp_mikrotik_routers');
  assert.equal((await createNew(admin,'new api bridge',null,null)).status,409);
  assert.equal((await createNew(staff(7),'No scope',null,null)).status,403);
  assert.equal((await createNew(admin,'Invalid location',null,11)).status,403);
  assert.equal((await createNew(admin,'Legacy',2,21,40)).status,400);
  assert.equal(scalar('SELECT count(*) FROM erp_mikrotik_routers'),countNew);
  assert.deepEqual(database.prepare('SELECT host,port,username,password_ciphertext,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=?').get(savedId),savedRow);
  const scopedNew=await createNew(staff(7),'Scoped new bridge',1,11);
  assert.equal(scopedNew.status,200);assert.equal((await createNew(staff(7),'Scoped new bridge',1,11)).status,409);
  assert.equal((await createNew(staff(8),'Other scope blocked',1,11)).status,403);
  database.exec(read('migrations/0039_mikrotik_live_telemetry.sql'));
  database.prepare("INSERT INTO network_router_telemetry(router_id,event_id,identity,board_name,routeros_version,uptime,cpu_load,free_memory,total_memory,source_timestamp) VALUES(?,?,?,?,?,?,?,?,?,?)").run(noLocation.router.id,'fixture-event','Fixture Router','CCR','7.24','1d',10,1024,2048,'2026-11-26T00:00:00Z');
  const enriched=await withRouterTelemetryMetadata(db,[{is_active:1,telemetry_router_id:noLocation.router.id},{is_active:1,telemetry_router_id:scopedNew.router.id},{is_active:0,telemetry_router_id:noLocation.router.id}]);
  assert.equal(enriched[0].reported_metadata.identity,'Fixture Router');
  assert.equal(enriched[0].reported_metadata.routeros_version,'7.24');
  assert.equal(enriched[1].reported_metadata,null);
  assert.equal(enriched[2].reported_metadata,null);
  const absent=await withRouterTelemetryMetadata({prepare(){throw Error('fixture storage unavailable')}},[{is_active:1,telemetry_router_id:1}]);
  assert.equal(absent[0].reported_metadata,null);
  // Auto location only uses the saved network inventory, with no external IP lookup.
  // Fixtures deliberately reuse a public/documentation host on different forwarded ports.
  const addLocationRouter=database.prepare("INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext,branch_id,pop_id) VALUES(?,?,?,?,?,?,?)");
  addLocationRouter.run('Location A','192.0.2.55',2207,'unique-router-user-a','',1,11);
  addLocationRouter.run('Location B','192.0.2.55',2208,'unique-router-user-b','',2,21);
  addLocationRouter.run('Location C','192.0.2.56',2207,'unique-router-user-c','',1,11);
  addLocationRouter.run('Location D','192.0.2.57',2207,'shared-user','',1,12);
  addLocationRouter.run('Location E','192.0.2.58',2207,'shared-user','',2,21);
  addLocationRouter.run('Invalid POP','192.0.2.59',2207,'invalid-pop-user','',2,22);
  const detect=input=>detectRouterLocation(db,admin,input);
  assert.deepEqual(await detect({host:'192.0.2.55',port:2207}),{branch_id:1,pop_id:11,source:'endpoint'});
  assert.deepEqual(await detect({host:'192.0.2.55',port:2208}),{branch_id:2,pop_id:21,source:'endpoint'});
  assert.equal(await detect({host:'192.0.2.55',port:9999}),null);
  assert.deepEqual(await detect({host:'192.0.2.56',port:9999}),{branch_id:1,pop_id:11,source:'host'});
  assert.deepEqual(await detect({username:'unique-router-user-b'}),{branch_id:2,pop_id:21,source:'username'});
  assert.equal(await detect({host:'192.0.2.56',port:9999,username:'unique-router-user-b'}),null);
  assert.equal(await detect({username:'shared-user'}),null);
  assert.equal(await detect({username:'invalid-pop-user'}),null);
  assert.equal(await detect({host:'192.0.2.250',username:'unknown-user'}),null);
  assert.equal(await detect({username:'router-agent'}),null);
  assert.equal(await detectRouterLocation(db,staff(7),{host:'192.0.2.55',port:2208}),null);
  assert.equal(await detectRouterLocation({prepare(){throw Error('offline inventory')}},admin,{host:'192.0.2.55'}),null);
  console.log('PASS optional router location from exact endpoint or unique saved inventory evidence; conflicts and missing evidence stay unassigned');
  console.log('PASS scoped reported router metadata; missing snapshots do not hide inventory');
  console.log('PASS new-only identity registration: optional admin location, scope, duplicate denial and unchanged existing credentials');
  console.log('PASS discovery router inventory survives legacy/missing metadata; scoped and truthful diagnostics');
  console.log('PASS scoped registration, retry/rollback, legacy placement, isolated discovery and device write permissions');
}

async function testScopedClientSync(){
  const local=new DatabaseSync(':memory:');
  local.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,protocol_type TEXT DEFAULT 'pppoe');
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,connection_mode TEXT);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,status_source TEXT,offline_since TEXT,last_online_at TEXT,last_checked_at TEXT,last_session_id TEXT,updated_at TEXT,online_since TEXT);
    CREATE TABLE customer_bulk_audit(actor_staff_id INTEGER,actor_name TEXT,actor_email TEXT,action TEXT CHECK(action IN ('set-status','set-box','assign-employee','extend-expiry')),summary TEXT,target_ids_json TEXT,affected_count INTEGER);
    CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,after_json TEXT);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,last_seen_at TEXT);
    INSERT INTO erp_mikrotik_routers VALUES(1,'Scoped router',1,11,1,'api_ssl'),(2,'Other router',2,21,1,'api_ssl'),(3,'Unreachable router',1,11,1,'api_ssl'),(4,'Outbound router',1,11,1,'router_agent');
    INSERT INTO staff_branch_scopes VALUES(7,1,11);
    INSERT INTO packages VALUES(1,2),(2,1);
    INSERT INTO customers(id,username,package_id,mikrotik_router_id,archived_at) VALUES(61,'foreign',1,2,NULL),(62,'unmapped',NULL,NULL,NULL),(63,'conflict',2,1,NULL),(64,'archived',2,1,'2026-11-01'),(65,'unreachable',NULL,3,NULL);
    INSERT INTO customer_network_devices VALUES(63,2,'active');
    INSERT INTO customer_connection_state(customer_id,connection_status,last_checked_at) VALUES(65,'online','2026-11-01 00:00:00');
  `);
  for(let id=1;id<=60;id++)local.prepare('INSERT INTO customers(id,username,package_id,mikrotik_router_id,archived_at) VALUES(?,?,?,?,NULL)').run(id,'client'+id,id===1?1:2,id===1?1:null);
  const calls=[];
  class LocalStatement{
    constructor(sql,args=[]){this.sql=sql;this.args=args;}
    bind(...args){assert.ok(args.length<=100);return new LocalStatement(this.sql,args);}
    async first(){return local.prepare(this.sql).get(...this.args)??null;}
    async all(){return {results:local.prepare(this.sql).all(...this.args)};}
  }
  const localDb={prepare:sql=>new LocalStatement(sql),batch:async statements=>{
    local.exec('BEGIN');try{
      for(const s of statements){
        assert.match(s.sql,/^INSERT INTO (customer_connection_state|erp_audit_logs)\b/);
        local.prepare(s.sql).run(...s.args);
      }
      local.exec('COMMIT');return [];
    }catch(error){local.exec('ROLLBACK');throw error;}
  }};
  const worker=read('workers/app.ts');
  const scope=compiled(read('app/lib/customer-branch-scope.server.ts')).STAFF_CUSTOMER_SCOPE_SQL;
  const handler=worker.slice(worker.indexOf('async function networkBranchPopAllowed('),worker.indexOf('async function handleMikrotikInterfaceStatus('));
  const {handleMikrotikSelectedClientSync:sync}=compiled(handler+'\nexport {handleMikrotikSelectedClientSync};',{
    STAFF_CUSTOMER_SCOPE_SQL:scope,isSameOrigin:req=>req.headers.get('Origin')==='https://erp.example.invalid',
    hasPermission:(actor,key)=>actor.permissions.includes(key),
    fetchRouterActivePppSessions:async(_env,routerId)=>{
      calls.push(routerId);if(routerId===3)throw Error('Fixture router unavailable');
      return [{name:routerId===1?'client1':'foreign','session-id':'fixture-active'}];
    }
  });
  const allowed={role:'staff',staffId:7,name:'Scoped',email:'fixture@example.invalid',permissions:['network.mikrotik.manage']};
  const invoke=async(body,actor=allowed,origin='https://erp.example.invalid')=>{
    const response=await sync(new Request('https://erp.example.invalid/api/mikrotik/sync-selected-clients',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)}),{DB:localDb},actor);
    return {status:response.status,...await response.json()};
  };
  try{
    assert.equal((await invoke({mode:'selected',ids:[1,61]})).status,404);
    assert.equal((await invoke({mode:'selected',ids:[63]})).status,404);
    assert.equal((await invoke({mode:'selected',ids:[1]}, {...allowed,permissions:[]})).status,403);
    assert.equal((await invoke({mode:'all'},allowed,'https://foreign.example.invalid')).status,403);
    assert.equal((await invoke({mode:'all',after_id:1})).status,400);
    assert.deepEqual(calls,[],'Denied requests cannot contact a router');
    const first=await invoke({mode:'all'});
    assert.equal(first.status,200);assert.equal(first.processed,50);assert.equal(first.synced,50);
    assert.equal(first.online,1);assert.equal(first.offline,49);assert.equal(first.done,false);
    const last=await invoke({mode:'all',after_id:first.next_after_id,upper_id:first.upper_id});
    assert.equal(last.processed,11);assert.equal(last.synced,10);assert.equal(last.failed_customers,1);assert.equal(last.done,true);
    assert.deepEqual(calls,[1,1,3],'Each request queries only its permitted router groups');
    assert.equal(local.prepare('SELECT connection_status FROM customer_connection_state WHERE customer_id=65').get().connection_status,'online','Router failure never marks customers offline');
    assert.equal(local.prepare('SELECT last_checked_at FROM customer_connection_state WHERE customer_id=65').get().last_checked_at,'2026-11-01 00:00:00');
    assert.equal(local.prepare('SELECT COUNT(*) n FROM customer_connection_state WHERE customer_id BETWEEN 61 AND 64').get().n,0,'Foreign, ambiguous and archived clients never receive status writes');
    const selected=await invoke({ids:[1,2]});
    assert.equal(selected.synced,2);assert.equal(selected.online,1);assert.equal(selected.offline,1);
    const adminResult=await invoke({mode:'selected',ids:[62,63]}, {...allowed,role:'admin'});
    assert.equal(adminResult.unmapped,2);assert.equal(adminResult.synced,0);
    assert.equal(local.prepare("SELECT COUNT(*) n FROM customer_bulk_audit").get().n,0,'Do not use the legacy restricted audit action');
    assert.ok(local.prepare("SELECT COUNT(*) n FROM erp_audit_logs WHERE action='mikrotik.status.sync'").get().n>0);
    local.exec(`
     INSERT INTO customers(id,username,mikrotik_router_id) VALUES(70,'agent-online',4),(71,'agent-offline',4),(72,'agent-stale',4),(73,'agent-unknown',4);
     INSERT INTO mikrotik_router_agent_tokens VALUES(4,1,datetime('now','-30 seconds'));
     INSERT INTO customer_connection_state(customer_id,connection_status,status_source,last_checked_at) VALUES
       (70,'online','mikrotik',datetime('now','-45 seconds')),(71,'offline','mikrotik',datetime('now','-50 seconds')),(72,'online','mikrotik',datetime('now','-30 minutes'));
    `);
    const before=local.prepare('SELECT * FROM customer_connection_state WHERE customer_id>=70 ORDER BY customer_id').all();
    const callCount=calls.length;
    const agent=await invoke({mode:'selected',ids:[70,71,72,73]});
    assert.equal(agent.status,200);assert.equal(agent.agent_verified,2);assert.equal(agent.live_updated,0);
    assert.equal(agent.online,1);assert.equal(agent.offline,1);assert.equal(agent.failed_customers,2);
    assert.equal(calls.length,callCount,'No direct inbound login for outbound agent');
    assert.deepEqual(local.prepare('SELECT * FROM customer_connection_state WHERE customer_id>=70 ORDER BY customer_id').all(),before,'Agent observations retain original timestamps; missing observations are not fabricated');
    local.exec("UPDATE mikrotik_router_agent_tokens SET last_seen_at=datetime('now','-30 minutes') WHERE router_id=4");
    assert.equal((await invoke({mode:'selected',ids:[70]})).status,502);
    assert.equal(calls.length,callCount);
    // Exercise real constraint failure and verify JSON + atomic rollback.
    local.exec("CREATE TRIGGER reject_sync_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
    const beforeFailure=local.prepare('SELECT * FROM customer_connection_state WHERE customer_id=1').get();
    const failed=await invoke({ids:[1]});assert.equal(failed.status,500);assert.equal(failed.code,'CLIENT_STATUS_SYNC_ERROR');
    assert.deepEqual(local.prepare('SELECT * FROM customer_connection_state WHERE customer_id=1').get(),beforeFailure);
    console.log('PASS scoped client sync: all-page cursor, selected IDs, explicit router precedence, unmapped/conflict handling, authorization and router-error preservation');
  }finally{local.close();}
}
test().then(testScopedClientSync).catch(error=>{console.error(error);process.exitCode=1;});
