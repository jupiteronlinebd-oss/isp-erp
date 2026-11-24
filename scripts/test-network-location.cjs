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
const {registerScopedHttpsRouter, listTelemetryRegistrations} = compiled(read('app/lib/mikrotik-telemetry-registrations.server.ts'),{require:()=>controls});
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

  console.log('PASS scoped registration, retry/rollback, legacy placement, isolated discovery and device write permissions');
}
test().catch(error=>{console.error(error);process.exitCode=1;});
