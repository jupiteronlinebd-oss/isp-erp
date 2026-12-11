// Integration regression against workerd's local D1 binding, with no remote bindings.
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"mikrotik-d1-"));
process.env.WRANGLER_REGISTRY_PATH=path.join(tmp,"registry");
process.env.WRANGLER_LOG_PATH=path.join(tmp,"logs");process.env.WRANGLER_SEND_METRICS="false";
// This local D1 fixture does not use request geolocation. Keep Miniflare's
// optional Request.cf metadata lookup offline as well as its remote bindings.
process.env.CLOUDFLARE_CF_FETCH_ENABLED="false";
const ts=require("typescript");
require.extensions[".ts"]=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
const {routerRecord}=require("../app/lib/mikrotik-router-records.server.ts");
const {emptyRouter,blankEndpoint}=require("../app/lib/mikrotik-router-form.ts");
const {getPlatformProxy}=require("wrangler");
const origin="https://erp.example.test",admin={role:"admin",staffId:1,permissions:["*"]};
const base=async(db,sql)=>{for(const q of sql.split(";").filter(s=>s.trim()))await db.prepare(q).run()};
const originalTable=(file,name)=>{const ddl=fs.readFileSync(file,"utf8").match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+"\\s*\\([^;]+;","i"))?.[0];assert.ok(ddl,name+" original DDL");return ddl;};
async function migration(db,name){
 const script=fs.readFileSync("migrations/"+name,"utf8").replace(/^\s*--[^\n]*/gm,"");
 for(const q of script.split(/\n(?=CREATE (?:TABLE|VIEW|TRIGGER|INDEX|UNIQUE INDEX))/i).filter(s=>s.trim()))await db.prepare(q.trim()).run();
}
(async()=>{
 const file=path.join(tmp,"wrangler.json");fs.writeFileSync(file,JSON.stringify({name:"mikrotik-record-tests",compatibility_date:"2026-08-01",d1_databases:[{binding:"DB",database_name:"fixture",database_id:crypto.randomUUID()}]}));
 const proxy=await getPlatformProxy({configPath:file,persist:false,remoteBindings:false});try{
 const db=proxy.env.DB,env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:"bc".repeat(32)};
 await base(db,`CREATE TABLE staff(id INTEGER PRIMARY KEY);INSERT INTO staff VALUES(1),(2);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE branches(id INTEGER PRIMARY KEY,status TEXT);CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT UNIQUE);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id,access_level);CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE scope_hardware_permissions(scope TEXT,grants_json TEXT);${originalTable("migrations/0012_rbac_payment_approvals.sql","erp_audit_logs")}
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY REFERENCES erp_mikrotik_routers(id),token_hash TEXT UNIQUE,is_active INTEGER,created_at TEXT,last_seen_at TEXT);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id,customer_id,operation,requested_at,claimed_at,completed_at,attempt_count,last_error,status);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username,archived_at,branch_id,pop_id,mikrotik_router_id,package_id,protocol_type);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);CREATE TABLE client_import_results(tenant_id,job_id,customer_id,username,decision);
 CREATE TABLE client_import_jobs(tenant_id,job_id,router_id,staff_id);INSERT INTO branches VALUES(1,'active'),(2,'active');INSERT INTO pops VALUES(5,1,'active');
 INSERT INTO staff_branch_scopes VALUES(2,2,NULL,'read')`);
 for(const file of ["0024_mikrotik_routers.sql","0028_network_ingest_routers.sql","0034_customer_network_devices.sql"])await migration(db,file);
 await base(db,`ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id INTEGER;ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id INTEGER;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT NOT NULL DEFAULT 'api_ssl';
 ALTER TABLE network_ingest_routers ADD COLUMN mikrotik_router_id INTEGER REFERENCES erp_mikrotik_routers(id);
 CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,token_hash TEXT NOT NULL,created_by INTEGER,last_seen_at TEXT);
 INSERT INTO erp_mikrotik_routers(name,host,port,username,password_ciphertext) VALUES('Existing fixture','old.invalid',0,'','');
 INSERT INTO mikrotik_router_agent_tokens VALUES(1,'fixture-existing-hash',1,'previous',NULL)`);
 await migration(db,"0157_mikrotik_connection_mode_health.sql");await migration(db,"2026-12-05-mikrotik-sync-workspace.sql");
 await migration(db,"2026-11-29-tenant-installation-state.sql");await migration(db,"2026-11-30-signed-package-limits.sql");
 const clockSql=fs.readFileSync("migrations/2026-12-10-router-verification-clock.sql","utf8").replace(/^\s*--[^\n]*/gm,"");
 await base(db,clockSql);
 await db.prepare("CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT,revision INTEGER,PRIMARY KEY(tenant_id,role))").run();
 const fixtureState={ack:null},recordedBatches=[];
 function observed(sql,raw=db.prepare(sql),bindCount=0){return {raw,sql,bindCount,
  bind(...args){return observed(sql,raw.bind(...args),args.length);},first(...args){return raw.first(...args);},all(...args){return raw.all(...args);},run(...args){return raw.run(...args);}};}
 env.DB={prepare:sql=>observed(sql),async batch(statements){
  recordedBatches.push(statements.map(s=>({sql:s.sql,bind_count:s.bindCount})));
  const results=await db.batch(statements.map(s=>s.raw));
  if(fixtureState.ack==="lost")throw Error("Fixture lost committed acknowledgement");
  if(fixtureState.ack==="truncated")return results.slice(0,-1);
  if(fixtureState.ack==="bad_receipt")results.at(-1).results=[{id:-1,revision:1}];
  return results;
 }};
 const call=(method,id,data,actor=admin,installer=false)=>routerRecord(new Request(origin+"/api/mikrotik/routers"+(id?"/"+id:"")+(installer?"/installer":""),{method,headers:{Origin:origin,"Content-Type":"application/json"},body:method==="GET"?undefined:JSON.stringify(data??{})}),env,actor,id,installer);
 const payload={...emptyRouter(),requestId:crypto.randomUUID(),name:"Branch fixture",role:"POP",branch_id:1,pop_id:5,timeout:20};
 payload.collection={discovery:false,ping:true,graph:false,monitoring:true};
 payload.policy.routes.forEach(r=>r.enabled=r.key==="outbound_agent");payload.policy.interval=27;payload.policy.retries=2;
 const parsed=async(p,status)=>{const r=await p,b=await r.json();assert.equal(r.status,status,JSON.stringify(b));return b};
 const {id}=await parsed(call("POST",null,payload),201);assert(id>1);
 const pair=await parsed(call("POST",id,null,admin,true),200);assert.notEqual(pair.agent,pair.monitor);
 assert.match(pair.agent,/^josmt_[0-9a-f]{64}$/);assert.match(pair.monitor,/^[0-9a-f]{64}$/);
 const first=await parsed(call("GET",id),200);assert.equal(first.name,payload.name);assert.equal(first.pop_id,5);assert.equal(first.revision,1);
 await require("./phase2-router-default-d1-cases.cjs")(db,call,parsed);
 assert.deepEqual(first.collection,payload.collection);
 await parsed(call("PATCH",id,{...first,collectionVersion:"stale",requestId:crypto.randomUUID()}),409);
 const unchanged=await db.prepare("SELECT token_hash FROM mikrotik_router_agent_tokens WHERE router_id=1").first("token_hash");assert.equal(unchanged,"fixture-existing-hash");
 await parsed(call("POST",null,payload),409);await parsed(call("GET",id,null,{...admin,role:"staff",staffId:2}),403);
 const capturedGroups=[];
 for(const collection of [false,true])for(const enrollment of [false,true]){
  const draft=structuredClone(payload);draft.name=`Creation variant ${Number(collection)} ${Number(enrollment)}`;draft.requestId=crypto.randomUUID();
  if(!collection)delete draft.collection;
  draft.policy.routes.forEach(r=>r.enabled=r.key===(enrollment?"outbound_agent":"api_ssl"));
  const saved=await parsed(call("POST",null,draft),201);
  capturedGroups.push({name:`router.record.new1.collection${Number(collection)}.enroll${Number(enrollment)}`,statements:recordedBatches.at(-1)});
  assert.equal(saved.enrolled,enrollment);assert.equal(saved.revision,1);
  const auditCount=await db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='router.record.create' AND entity_id=?").bind(String(saved.id)).first("n");assert.equal(auditCount,1);
  await parsed(call("POST",null,{...draft,name:draft.name+" replay"}),409);
  assert.equal(await db.prepare("SELECT count(*) n FROM erp_mikrotik_routers WHERE name=?").bind(draft.name+" replay").first("n"),0);
 }
 for(const group of capturedGroups)for(const statement of group.statements){assert.ok(statement.bind_count<=100);assert.ok(Buffer.byteLength(statement.sql)<=100000);}
 if(process.env.ISSUE524_SQL_CAPTURE)fs.writeFileSync(process.env.ISSUE524_SQL_CAPTURE,JSON.stringify(capturedGroups,null,2)+"\n",{mode:0o600});
 const tables=["erp_mikrotik_routers","mikrotik_managed_routers","mikrotik_sync_policy","mikrotik_router_connection_modes","settings","network_ingest_routers","network_ingest_credentials","mikrotik_router_agent_tokens","mikrotik_router_enrollment","erp_audit_logs","sqlite_sequence"];
 const snapshot=async()=>Promise.all(tables.map(async t=>[t,(await db.prepare('SELECT * FROM "'+t+'" ORDER BY rowid').all()).results]));
 await db.prepare("INSERT INTO tenant_installation_state(tenant_id,claim_id,signed_license,completed_at_ms) VALUES(?,?,?,?)").bind("owner_standalone",crypto.randomUUID(),"fixture-only-signed-license",Date.now()).run();
 await db.prepare("INSERT INTO tenant_signed_package_limits(tenant_id,issued_ms,routers) VALUES('owner_standalone',1,(SELECT count(*) FROM erp_mikrotik_routers))").run();
 const beforeQuota=await snapshot();
 await parsed(call("POST",null,{...payload,name:"Quota rejected",requestId:crypto.randomUUID()}),503);
 assert.deepEqual(await snapshot(),beforeQuota,"Original signed quota trigger still rejects the complete creation without side effects");
 await db.batch([db.prepare("DELETE FROM tenant_signed_package_limits WHERE tenant_id='owner_standalone'"),db.prepare("DELETE FROM tenant_installation_state WHERE tenant_id='owner_standalone'")]);
 for(const table of tables.filter(t=>t!=="sqlite_sequence"))for(const failure of ["ABORT","IGNORE"]){
  const before=await snapshot();
  const condition=table==="erp_audit_logs"?"WHEN NEW.action='router.record.create'":table==="settings"?"WHEN NEW.key LIKE 'network.mikrotik.collection.inventory.%'":"";
  await db.prepare(`CREATE TRIGGER fixture_failure BEFORE INSERT ON ${table} ${condition} BEGIN SELECT RAISE(${failure}${failure==="ABORT"?",'fixture rejected write'":""}); END;`).run();
  await parsed(call("POST",null,{...payload,name:"Atomic failure fixture",requestId:crypto.randomUUID()}),failure==="ABORT"?503:409);
  assert.deepEqual(await snapshot(),before,table+" "+failure+" rolls back all rows and sequence state");
  await db.prepare("DROP TRIGGER fixture_failure").run();
 }
 const concurrent={...payload,name:"Concurrent name",requestId:crypto.randomUUID()};
 const raced=await Promise.all([call("POST",null,concurrent),call("POST",null,{...concurrent,requestId:crypto.randomUUID()})]);
 assert.deepEqual(raced.map(r=>r.status).sort(),[201,409]);
 assert.equal(await db.prepare("SELECT count(*) n FROM erp_mikrotik_routers WHERE name=?").bind(concurrent.name).first("n"),1);
 for(const ack of ["lost","truncated","bad_receipt"]){
  const draft={...payload,name:"Acknowledgement "+ack,requestId:crypto.randomUUID()};fixtureState.ack=ack;
  await parsed(call("POST",null,draft),ack==="lost"?503:409);fixtureState.ack=null;
  assert.equal(await db.prepare("SELECT count(*) n FROM mikrotik_managed_routers WHERE created_operation=?").bind(draft.requestId).first("n"),1);
  await parsed(call("POST",null,draft),409);
  assert.equal(await db.prepare("SELECT count(*) n FROM erp_mikrotik_routers WHERE name=?").bind(draft.name).first("n"),1);
 }
 console.log("PASS router creation receipts: four variants, original audit DDL, ABORT/IGNORE rollback, concurrent names, stable request replay and lost/invalid committed ACK");
 await parsed(call("PATCH",id,{...first,tenant_id:"other",requestId:crypto.randomUUID()}),400);
 const full={...first,name:"Renamed fixture",requestId:crypto.randomUUID()};
 full.policy.routes.forEach(r=>r.enabled=true);full.policy.routes.reverse();
 for(const m of full.policy.routes.filter(r=>r.key!=="outbound_agent"))full.endpoints[m.key]={...blankEndpoint(),host:m.key+".example.test".replace("_","-"),port:"8473",username:"fixture",password:"fixture-password",community:"fixture-community"};
 for(const e of Object.values(full.endpoints))e.host=e.host.replaceAll("_","-");
 await parsed(call("PATCH",id,full),200);const after=await parsed(call("GET",id),200);assert.equal(after.name,"Renamed fixture");assert.deepEqual(after.policy.routes,full.policy.routes);
 assert(Object.values(after.endpoints).every(e=>e.hasSecret&&!e.password&&!e.community));
 const disk=await db.prepare("SELECT endpoints_json FROM mikrotik_managed_routers WHERE router_id=?").bind(id).first("endpoints_json");assert(!disk.includes("fixture-password")&&!disk.includes("fixture-community"));
 assert.deepEqual(await parsed(call("POST",id,null,admin,true),200),pair);
 await parsed(call("PATCH",id,full),409);
 const moved={...after,endpoints:structuredClone(after.endpoints),requestId:crypto.randomUUID()};moved.endpoints.api_ssl.host="different.example.test";await parsed(call("PATCH",id,moved),400);
 const wrongLoc={...after,branch_id:2,requestId:crypto.randomUUID()};await parsed(call("PATCH",id,wrongLoc),400);
 await db.prepare("CREATE TRIGGER reject_enrollment BEFORE INSERT ON network_ingest_credentials BEGIN SELECT RAISE(ABORT,'fixture simulated write failure'); END").run();
 await parsed(call("POST",null,{...payload,name:"Rolled back",requestId:crypto.randomUUID()}),503);
 assert.equal(await db.prepare("SELECT count(*) n FROM erp_mikrotik_routers WHERE name='Rolled back'").first("n"),0);
 await require("./mikrotik-credential-d1-cases.cjs")(db,env,admin,call,parsed,id);
 const {catalogRows,saveCatalog,canManageCollector}=require("../app/lib/collector-profiles.server.ts");
 const owner={...admin,role:"super_admin"};
 await base(db,fs.readFileSync("migrations/2026-12-08-collector-profile-catalog.sql","utf8"));
 const idProfile=crypto.randomUUID(),preset={name:"Lab switch",deviceType:"Aggregation",vendor:"Example",model:"S1",driver:"SWITCH",port:161,interval:60,transport:null,adapter:"",mappings:{"port.name":{oid:"1.3.6.1.2.1"}}};
 assert.equal(canManageCollector(env,admin),false);
 await assert.rejects(saveCatalog(env,admin,idProfile,0,true,preset),e=>e.status===403);
 await saveCatalog(env,owner,idProfile,0,false,preset);
 assert.equal((await catalogRows(env,true)).length,0);
 await saveCatalog(env,owner,idProfile,1,true,preset);
 await saveCatalog(env,owner,idProfile,2,false,{...preset,name:"Unpublished change"});
 assert.deepEqual((await catalogRows(env,true))[0].preset,preset);
 await assert.rejects(saveCatalog(env,owner,idProfile,2,true,preset),e=>e.status===409);
 await assert.rejects(saveCatalog(env,owner,idProfile,3,true,{...preset,token:"private"}),e=>e.status===400);
 await require("./network-device-d1-cases.cjs")(db,env,admin,base);
 await db.prepare("UPDATE reseller_wallet_installation SET tenant_id='other'").run();await parsed(call("GET",id),403);
 console.log("PASS real local D1: agent-only CREATE, all six modes PATCH/read, duplicate/revision/tenant/location guards, encrypted credentials, separate installer tokens, legacy preservation and atomic rollback.");
 }finally{await proxy.dispose()}
})().catch(err=>{console.error(err);process.exitCode=1});
