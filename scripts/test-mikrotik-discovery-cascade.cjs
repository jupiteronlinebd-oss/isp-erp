// Exercise production modules against SQLite and synthetic RouterOS REST responses.
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {readFileSync}=require("node:fs");
const ts=require("typescript");
require.extensions[".ts"]=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,"utf8"),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const {agentOnline,modesFor,dispatchPppoe,probeModes,endpointUrl,exposedModes,withCustomerDispatch,queueCascade}=require("../app/lib/mikrotik-cascade.server.ts");
const {recordBridgeObservations}=require("../app/lib/onu-bridge.server.ts");
const {parseUniversalOltOpticalPower:parse}=require("../app/lib/universal-olt-optical-parser.ts");
const {encryptRouterPassword}=require("../app/lib/mikrotik-credentials.server.ts");
const {encryptPppoeSecret}=require("../app/lib/pppoe-secret.server.ts");
const {buildMikrotikRouterAgentInstaller}=require("../app/lib/mikrotik-router-agent-installer.ts");
const sql=new DatabaseSync(":memory:");
const db={prepare(query){
  const stmt=sql.prepare(query);let args=[];
  return {bind(...values){args=values;return this},all(){return {results:stmt.all(...args)}},first(){return stmt.get(...args)},
    run(){return {meta:{changes:stmt.run(...args).changes}}}};
},batch(stmts){sql.exec("BEGIN");try{const out=stmts.map(s=>s.run());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}};
async function testLivePon(){
  const {readLivePon,readFreshConnectorOnus,observationAgeMinutes,legacyOltPolicy,OLT_DEVICE_SCOPE_SQL,OLT_CUSTOMER_SCOPE_SQL}=require("../app/lib/olt-live-pon.server.ts");
  const {VERIFIED_CUSTOMER_ONU_SQL}=require("../app/lib/verified-customer-onu.server.ts");
  const fixture=new DatabaseSync(":memory:");
  fixture.exec(`
   CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,type,device_type,status,branch_id,pop_id);
   CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
   CREATE TABLE customers(id INTEGER PRIMARY KEY,name,username,archived_at,mikrotik_router_id,package_id);
   CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
   CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id);
   CREATE TABLE customer_network_devices(customer_id,router_id,status);
   CREATE TABLE network_device_router_links(device_id,router_id,removed_at);
   CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id,is_active);
   CREATE TABLE network_ingest_device_map(device_id,router_id);
   CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,pon_port_key,onu_key,serial_number,learned_mac,status,rx_power_dbm,tx_power_dbm,last_seen_at);
   CREATE TABLE nms_onu_pppoe_mappings(onu_id,customer_id,confidence,pppoe_username,caller_id_mac);
   INSERT INTO network_devices VALUES(8,'OLT A','olt','olt','online',2,3),(9,'OLT B','olt','olt','online',4,3),(10,'Archive','olt','olt','archived',2,3);
   INSERT INTO staff_branch_scopes VALUES(5,2,3);
   INSERT INTO erp_mikrotik_routers VALUES(1,1,2,3),(2,1,4,3);
   INSERT INTO customers VALUES(11,'Local client','local-user',NULL,1,NULL),(12,'Private other','foreign-user',NULL,2,NULL);
   INSERT INTO nms_olt_onus VALUES
    (1,8,'pon1','onu1','HWTC1','00:11:22:33:44:51','online',-19,2,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minutes')),
    (2,8,'pon1','onu2','HWTC2','00:11:22:33:44:52','los',-35,0,strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 minutes')),
    (3,8,'pon1','onu3','HWTC3','00:11:22:33:44:53','los',NULL,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minutes')),
    (4,8,'pon1','onu4','HWTC4','00:11:22:33:44:54','offline',-18,1,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')),
    (5,9,'pon1','onu5','HWTC5','00:11:22:33:44:55','online',-15,1,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minutes')),
    (6,10,'pon1','onu6','HWTC6','00:11:22:33:44:56','online',-15,1,strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minutes'));
   INSERT INTO nms_onu_pppoe_mappings VALUES(1,11,'manual','local-user',NULL),(3,12,'manual','foreign-user',NULL);
  `);
  const d1={prepare(query){const statement=fixture.prepare(query);return {bind(...args){return {all:async()=>({results:statement.all(...args)})};}};}};
  const scope={staffId:5,allBranches:false,customerDetails:true};
  const actor=(permissions,role="staff")=>({staffId:5,role,permissions,name:"Synthetic",email:"fixture@example.invalid"});
  assert.equal(legacyOltPolicy(actor(["network.view"]),false),null);
  assert.equal(legacyOltPolicy(actor(["network.olt.view"]),true),null);
  assert.equal(legacyOltPolicy(actor(["network.olt.manage"]),false),null);
  assert.deepEqual(legacyOltPolicy(actor(["network.olt.view"]),false),{args:[0,5],customerDetails:false});
  assert.deepEqual(legacyOltPolicy(actor(["network.olt.manage","customers.view"]),true),{args:[0,5],customerDetails:true});
  assert.deepEqual(legacyOltPolicy(actor([],"admin"),true),{args:[1,5],customerDetails:true});
  assert.deepEqual(fixture.prepare("SELECT d.id FROM network_devices d WHERE "+OLT_DEVICE_SCOPE_SQL+" ORDER BY d.id").all(0,5).map(r=>r.id),[8]);
  assert.deepEqual(fixture.prepare("SELECT d.id FROM network_devices d WHERE "+OLT_DEVICE_SCOPE_SQL+" ORDER BY d.id").all(1,5).map(r=>r.id),[8,9]);
  assert.deepEqual(fixture.prepare("SELECT c.id FROM customers c WHERE "+OLT_CUSTOMER_SCOPE_SQL+" ORDER BY c.id").all(0,5).map(r=>r.id),[11]);
  assert.deepEqual(fixture.prepare("SELECT c.id FROM customers c WHERE "+OLT_CUSTOMER_SCOPE_SQL+" ORDER BY c.id").all(1,5).map(r=>r.id),[11,12]);
  const read=(device=8,pon="pon1",q="",actor=scope)=>readLivePon(d1,actor,device,pon,q,VERIFIED_CUSTOMER_ONU_SQL);
  const result=await read();
  assert.equal(result.pons[0].known,4);
  assert.equal(result.pons[0].fresh,2);
  assert.equal(result.pons[0].online,1);
  assert.equal(result.pons[0].los,1);
  assert.equal(result.pons[0].offline,0);
  assert.equal(result.pons[0].avg_rx_dbm,-19);
  assert.equal(result.rows.find(row=>row.id===2).status,"unknown");
  assert.equal(result.rows.find(row=>row.id===2).rx_power_dbm,null);
  assert.equal(result.rows.find(row=>row.id===3).customer_id,null);
  assert.equal(result.rows.find(row=>row.id===1).pppoe_username,"local-user");
  assert.equal((await read(8,"pon1","foreign-user")).rows.length,0);
  assert.equal((await read(8,"pon1","local-user")).rows.length,1);
  assert.equal((await read(8,"pon1","",{...scope,customerDetails:false})).rows.every(row=>row.customer_id===null),true);
  assert.equal((await read(8,"pon1","local-user",{...scope,customerDetails:false})).rows.length,0);
  assert.equal((await read(9)).pons.length,0);
  assert.equal((await read(10)).pons.length,0);
  assert.equal((await read(8,"unknown")).rows.length,0);

  // Durable delivery can arrive late or out of order. Future source clocks
  // cannot replace the latest eligible observation or mark a connector online.
  fixture.exec(`CREATE TABLE olt_connector_samples(id INTEGER PRIMARY KEY,device_id,item_key,status,source_timestamp,sample_type);
   INSERT INTO olt_connector_samples VALUES
   (1,8,'a','online',datetime('now','-1 minutes'),'onu'),(2,8,'a','offline',datetime('now','-4 minutes'),'onu'),(3,8,'a','los',datetime('now','+1 minutes'),'onu'),
   (4,8,'b','online',datetime('now','-7 minutes'),'onu'),(5,8,'c','online',datetime('now','+1 minutes'),'onu'),
   (6,8,'d','online',datetime('now','-2 minutes'),'onu'),(7,8,'d','los',datetime('now','-2 minutes'),'onu'),
   (8,9,'a','online',datetime('now','-1 minutes'),'onu'),(9,8,'e','online',datetime('now','-1 minutes'),'pon'),(10,8,'f','online','invalid','onu');`);
  assert.deepEqual((await readFreshConnectorOnus(d1,[8])).map(r=>[r.item_key,r.status]),[['a','online'],['d','los']]);
  assert.equal((await readFreshConnectorOnus(d1,[9])).length,1);
  assert.equal((await readFreshConnectorOnus(d1,[])).length,0);
  const now=Date.parse('2026-11-29T00:00:00Z');
  assert.equal(observationAgeMinutes('2026-11-28 23:55:00',now),5);
  assert.equal(observationAgeMinutes('2026-11-28T23:59:00Z',now),1);
  assert.equal(observationAgeMinutes('2026-11-29T06:00:00+06:00',now),0);
  assert.equal(observationAgeMinutes('2026-11-29T00:00:01Z',now),Infinity);
  assert.equal(observationAgeMinutes('invalid',now),Infinity);
  assert.equal(observationAgeMinutes(null,now),Infinity);
  fixture.close();
  console.log("PASS: fresh PON drilldown, stale/future exclusion, scoped verified subscriber mapping, permission-safe search and ordered connector observations");
}
async function testUnifiedSettings(){
  const {unifiedPathSettings}=require("../app/lib/unified-device-path-settings.server.ts");
  const f=new DatabaseSync(":memory:");
  f.exec("PRAGMA foreign_keys=ON");
  f.exec(`
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
    CREATE TABLE network_devices(id INTEGER PRIMARY KEY,type TEXT,device_type TEXT,status TEXT,branch_id INTEGER,pop_id INTEGER,mikrotik_router_id INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE nms_agent_registrations(id INTEGER PRIMARY KEY);
    CREATE TABLE nms_audit_logs(actor_staff_id INTEGER,action TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    CREATE TABLE customers(id INTEGER PRIMARY KEY);
    INSERT INTO erp_mikrotik_routers VALUES(1,2,3,1),(7,2,3,1);
    INSERT INTO network_devices VALUES(8,'router','mikrotik','online',2,3,1),(9,'olt','olt','online',4,3,NULL),(7,'olt','olt','online',2,3,NULL),(18,'router','mikrotik','online',2,3,7),(19,'router','mikrotik','online',2,3,7);
    INSERT INTO staff_branch_scopes VALUES(5,2,3);
  `);
  f.exec(readFileSync("migrations/0157_mikrotik_connection_mode_health.sql","utf8"));
  for(const id of [1,7])for(const [mode,rank,endpoint] of [["direct_rest",1,"https://direct.example/rest"],["tunnel_rest",2,"https://tunnel.example/rest"],["outbound_agent",3,null]]){
    f.prepare("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,rest_ciphertext) VALUES(?,?,1,?,?,?)").run(id,mode,rank,endpoint,"legacy-fixture-secret");
  }
  f.exec(readFileSync("migrations/2026-11-27-unified-device-path-settings.sql","utf8"));
  f.exec("INSERT INTO nms_connection_tenant VALUES(1,'fixture-isp')");
  let beforeBatch=null;
  const db={prepare(sql){const stmt=f.prepare(sql);let args=[];return {bind(...v){args=v;return this;},first:async()=>stmt.get(...args)??null,all:async()=>({results:stmt.all(...args)}),run:async()=>({meta:{changes:stmt.run(...args).changes}})};},
    async batch(stmts){if(beforeBatch){const fn=beforeBatch;beforeBatch=null;fn();}f.exec("BEGIN");try{const out=[];for(const stmt of stmts)out.push(await stmt.run());f.exec("COMMIT");return out;}catch(e){f.exec("ROLLBACK");throw e;}}};
  const env={DB:db,NMS_CONNECTION_TENANT_ID:"fixture-isp"},staff={staffId:5,role:"staff",permissions:["network.nms.view","network.nms.devices.manage"]};
  const call=(id,op,body)=>unifiedPathSettings(env,staff,id,op,body);
  assert.equal((await unifiedPathSettings({...env,NMS_CONNECTION_TENANT_ID:"wrong-isp"},staff,8,"initialize")).status,503);
  assert.equal((await call(9,"initialize")).status,404);
  const loaded=await (await call(8,"initialize")).json();
  assert.equal(loaded.paths.length,3);assert.equal(loaded.policy.unified_enabled,0);
  assert.ok(loaded.paths.every(p=>p.is_enabled===0));assert.ok(!JSON.stringify(loaded).includes("legacy-fixture-secret"));
  assert.equal((await (await call(8,"initialize")).json()).paths.length,3);
  assert.equal((await (await call(7,"initialize")).json()).paths.length,0,"Same integer ID must not infer mapping");
  assert.equal((await (await call(18,"initialize")).json()).paths.length,0,"Ambiguous mapping must not import");
  const extra={expected_revision:loaded.policy.policy_revision,protocol:"snmp_v3",transport_via:"lan_collector",task_scope:"monitoring_only",endpoint:"192.168.1.2",endpoint_port:161};
  const added=await (await call(8,"add",extra)).json();
  assert.equal(added.paths.length,4);assert.equal(added.paths.at(-1).is_enabled,0);
  assert.equal((await call(8,"add",extra)).status,409,"Stale config is rejected");
  assert.equal((await call(8,"add",{...extra,expected_revision:added.policy.policy_revision,transport_via:"direct_public"})).status,400);
  const save={expected_revision:added.policy.policy_revision,connection_mode:"auto",action_routing_mode:"split",path_order:added.paths.map(p=>p.id).reverse(),pinned_path_id:null,monitoring_path_id:null,provisioning_path_id:null};
  assert.equal((await call(8,"save",{...save,connection_mode:"manual",pinned_path_id:added.paths[0].id})).status,400,"Disabled path may not be pinned");
  assert.equal((await call(8,"save",{...save,path_order:[...save.path_order.slice(0,3),"foreign-path"]})).status,400);
  const saved=await (await call(8,"save",save)).json();
  assert.equal(saved.success,true);assert.deepEqual(saved.paths.map(p=>p.id),save.path_order);
  assert.deepEqual(saved.paths.map(p=>p.priority),[1,2,3,4]);
  assert.equal(saved.policy.action_routing_mode,"split");
  assert.equal((await call(8,"save",save)).status,409);
  // A previously verified config revision cannot authorize a new pin after
  // failed identity/health checks. Use only synthetic device observations.
  const direct=saved.paths.find(p=>p.transport_via==="direct_public"),snmp=saved.paths.find(p=>p.protocol==="snmp_v3");
  const pin={...save,expected_revision:saved.policy.policy_revision,connection_mode:"manual",action_routing_mode:"auto",pinned_path_id:direct.id};
  f.prepare("UPDATE device_connection_paths SET is_enabled=1,verified_revision=config_revision,last_check_status='online',observed_fingerprint='fixture-fingerprint' WHERE id=?").run(direct.id);
  assert.equal((await call(8,"save",pin)).status,400,"No expected device identity yet");
  f.exec("UPDATE nms_device_connection_policy SET expected_fingerprint='fixture-fingerprint' WHERE device_id=8");
  for(const status of ["untested","degraded","offline","identity_mismatch","pending"]){
    f.prepare("UPDATE device_connection_paths SET last_check_status=? WHERE id=?").run(status,direct.id);
    assert.equal((await call(8,"save",pin)).status,400,"Failed or non-online status cannot pin");
  }
  f.prepare("UPDATE device_connection_paths SET last_check_status='online',observed_fingerprint='other-device' WHERE id=?").run(direct.id);
  assert.equal((await call(8,"save",pin)).status,400,"Different observed identity cannot pin");
  f.prepare("UPDATE device_connection_paths SET observed_fingerprint='fixture-fingerprint' WHERE id=?").run(direct.id);
  beforeBatch=()=>f.prepare("UPDATE device_connection_paths SET last_check_status='offline' WHERE id=?").run(direct.id);
  assert.equal((await call(8,"save",pin)).status,409,"Health changed during pin transaction");
  f.prepare("UPDATE device_connection_paths SET last_check_status='online' WHERE id=?").run(direct.id);
  beforeBatch=()=>f.prepare("UPDATE device_connection_paths SET observed_fingerprint='foreign-device' WHERE id=?").run(direct.id);
  assert.equal((await call(8,"save",pin)).status,409,"Identity changed during pin transaction");
  f.prepare("UPDATE device_connection_paths SET observed_fingerprint='fixture-fingerprint' WHERE id=?").run(direct.id);
  const pinned=await (await call(8,"save",pin)).json();
  assert.equal(pinned.success,true);assert.equal(pinned.policy.forced_connection_id,direct.id);
  f.exec("INSERT INTO nms_agent_registrations VALUES(17);INSERT INTO collector_nodes(id,tenant_id,nms_agent_id,node_type,enabled,network_boundary_ref) VALUES('fixture-node','fixture-isp',17,'lan_collector',1,'fixture-boundary')");
  f.prepare("UPDATE device_connection_paths SET is_enabled=1,collector_node_id='fixture-node',verified_revision=config_revision,last_check_status='online',observed_fingerprint='fixture-fingerprint' WHERE id=?").run(snmp.id);
  const cap=f.prepare("INSERT INTO nms_connection_path_capabilities(tenant_id,device_id,path_id,config_revision,capability) SELECT tenant_id,device_id,id,config_revision,? FROM device_connection_paths WHERE id=?");
  cap.run("identity",snmp.id);cap.run("pppoe_set_enabled",direct.id);
  const split={...save,expected_revision:pinned.policy.policy_revision,connection_mode:"auto",action_routing_mode:"split_by_capability",monitoring_path_id:snmp.id,provisioning_path_id:direct.id};
  // Even an incorrectly labelled plaintext or read-only path cannot become a write pin.
  cap.run("pppoe_set_enabled",snmp.id);
  f.prepare("UPDATE device_connection_paths SET task_scope='all' WHERE id=?").run(snmp.id);
  for(const protocol of ["snmp_v3","telnet","binary_api"]){
    f.prepare("UPDATE device_connection_paths SET protocol=? WHERE id=?").run(protocol,snmp.id);
    assert.equal((await call(8,"save",{...split,monitoring_path_id:snmp.id,provisioning_path_id:snmp.id})).status,400);
  }
  f.prepare("UPDATE device_connection_paths SET protocol='snmp_v3' WHERE id=?").run(snmp.id);
  beforeBatch=()=>f.prepare("UPDATE device_connection_paths SET last_check_status='identity_mismatch' WHERE id=?").run(snmp.id);
  assert.equal((await call(8,"save",split)).status,409,"Monitoring pin identity lost during transaction");
  f.prepare("UPDATE device_connection_paths SET last_check_status='online' WHERE id=?").run(snmp.id);
  const splitSaved=await (await call(8,"save",split)).json();
  assert.equal(splitSaved.success,true);assert.equal(splitSaved.policy.provisioning_path_id,direct.id);
  assert.equal(splitSaved.policy.monitoring_path_id,snmp.id);
  assert.equal(f.prepare("SELECT count(*) n FROM mikrotik_router_connection_modes WHERE enabled=1").get().n,6,"Legacy active paths unchanged");
  assert.equal(f.prepare("SELECT count(*) n FROM nms_device_connection_policy WHERE unified_enabled<>0").get().n,0);
  assert.equal(f.prepare("PRAGMA foreign_key_check").all().length,0);
  const pathUi=readFileSync("app/routes/nms.tsx","utf8");
  assert.ok(pathUi.includes('p.last_check_status==="online"&&p.identity_matches===1'));
  assert.ok(pathUi.includes('["https_rest","api_ssl","ssh","netconf","outbound_agent"].includes(p.protocol)'));
  assert.ok(pathUi.includes("disabled={!dirty||invalidSelection}"));
  f.close();console.log("PASS: scoped review path import, 4+ ranks, health and identity pin guards, safe provisioning protocol pins and CAS races");
}
async function testLegacyOltRoutes(){
  const fixture=new DatabaseSync(':memory:');
  fixture.exec(`CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,type,device_type,status,branch_id,pop_id,ip_address);
    CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name,phone,archived_at,mikrotik_router_id,package_id);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active,branch_id,pop_id);
    CREATE TABLE customer_network_devices(customer_id,router_id,status);
    CREATE TABLE olt_pon_ports(id INTEGER PRIMARY KEY,device_id,pon_number,pon_name,board_type,total_ont_ports,available_ont_ports,used_ont_ports,tx_power_dbm,rx_power_dbm,status,updated_at);
    CREATE TABLE pon_port_customers(id INTEGER PRIMARY KEY,pon_port_id,device_id,customer_id,ont_name,ont_serial,ont_status,ont_rx_power_dbm,vlan_id,ip_address);
    CREATE TABLE pon_power_logs(id INTEGER PRIMARY KEY,pon_port_id,device_id,tx_power_dbm,rx_power_dbm,avg_ont_rx_power,min_ont_rx_power,max_ont_rx_power,online_ont_count,offline_ont_count,total_ont_count,checked_at DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO network_devices VALUES(8,'A','olt','olt','online',2,3,'synthetic-a'),(9,'B','olt','olt','online',2,4,'synthetic-b'),(10,'Archived','olt','olt','archived',2,3,'synthetic-c'),(11,'Switch','switch','switch','online',2,3,'synthetic-d');
    INSERT INTO staff_branch_scopes VALUES(5,2,3);
    INSERT INTO erp_mikrotik_routers VALUES(1,1,2,3),(2,1,2,4);
    INSERT INTO customers VALUES(11,'Local','111',NULL,1,NULL),(12,'Foreign','222',NULL,2,NULL),(13,'New local','333',NULL,1,NULL);
    INSERT INTO olt_pon_ports(id,device_id,pon_number,pon_name,tx_power_dbm,rx_power_dbm) VALUES(1,8,1,'PON-1',1,-20),(2,9,1,'PON-1',2,-21),(3,10,1,'PON-1',3,-22),(4,11,1,'PON-1',4,-23);
    INSERT INTO pon_port_customers VALUES(1,1,8,11,'local','S1','online',-20,NULL,NULL),(2,1,8,12,'foreign','S2','offline',-21,NULL,NULL),(3,1,9,11,'mismatch','S3','online',-22,NULL,NULL),(4,2,9,12,'remote','S4','online',-23,NULL,NULL);
    INSERT INTO pon_power_logs(pon_port_id,device_id,tx_power_dbm) VALUES(1,8,1),(1,9,99),(2,9,2);`);
  const db={prepare(query){const stmt=fixture.prepare(query);let args=[];return {bind(...values){args=values;return this},all(){return {results:stmt.all(...args)}},first(){return stmt.get(...args)},run(){return {meta:{changes:stmt.run(...args).changes}}}};},batch(statements){fixture.exec('BEGIN');try{const out=statements.map(s=>s.run());fixture.exec('COMMIT');return out;}catch(e){fixture.exec('ROLLBACK');throw e;}}};
  const auth=require('../app/lib/auth.server.ts'),original=auth.getStaffSession;
  const actor=(permissions,role='staff')=>({staffId:5,role,permissions,name:'Synthetic',email:'fixture@example.invalid'});
  let session=null,sessionError=false;
  auth.getStaffSession=async()=>{if(sessionError)throw Error('synthetic storage failure');return session;};
  const oldTsx=require.extensions['.tsx'];
  require.extensions['.tsx']=require.extensions['.ts'];
  try{
    const power=require('../app/routes/api.olt-pon-power.tsx'),pons=require('../app/routes/api.olt-pons.tsx'),mapping=require('../app/routes/api.olt-port-db.tsx');
    const invoke=async(route,query='',body,origin='https://fixture.example.invalid')=>{
      const request=new Request('https://fixture.example.invalid/api/test'+query,body===undefined?{}:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
      let response;try{response=await route[body===undefined?'loader':'action']({request,context:{cloudflare:{env:{DB:db}}}});}catch(e){if(!(e instanceof Response))throw e;response=e;}
      return {status:response.status,data:await response.json(),cache:response.headers.get('Cache-Control')};
    };
    for(const route of [power,pons,mapping]){
      assert.equal((await invoke(route)).status,401);
      assert.equal((await invoke(route,'',{})).status,401);
    }
    sessionError=true;assert.equal((await invoke(power)).status,503);sessionError=false;
    session=actor(['network.view']);
    for(const route of [power,pons,mapping])assert.equal((await invoke(route)).status,403);
    session=actor(['network.olt.view']);
    for(const route of [power,pons,mapping]){
      const listed=await invoke(route);assert.equal(listed.status,200);assert.equal(listed.cache,'private, no-store');assert.equal(listed.data.data.length,1);
      assert.equal((await invoke(route,'',{})).status,403);
    }
    assert.equal((await invoke(power,'?pon_port_id=2')).status,404);
    assert.equal((await invoke(power,'?pon_port_id=3')).status,404);
    assert.equal((await invoke(pons,'?device_id=9')).data.data.length,0);
    assert.equal((await invoke(pons,'?device_id=11')).data.data.length,0);
    assert.equal((await invoke(power,'?pon_port_id=0')).status,400);
    assert.equal((await invoke(mapping,'?customer_id=11')).status,403);
    assert.equal((await invoke(mapping,'?pon_port_id=1')).data.data.customers.length,0);
    assert.ok((await invoke(power,'?pon_port_id=1')).data.data.ontPowers.every(row=>row.customer_name===null));
    session=actor(['network.olt.view','customers.view']);
    const detail=(await invoke(power,'?pon_port_id=1')).data.data;
    assert.equal(detail.logs.length,1);assert.equal(detail.ontPowers.length,2);
    assert.equal(detail.ontPowers.find(r=>r.ont_name==='local').customer_name,'Local');
    assert.equal(detail.ontPowers.find(r=>r.ont_name==='foreign').customer_name,null);
    assert.deepEqual((await invoke(mapping,'?pon_port_id=1')).data.data.customers.map(r=>r.customer_id),[11]);
    assert.equal((await invoke(mapping,'?customer_id=12')).data.data,null);
    assert.equal((await invoke(mapping,'?pon_port_id=2')).status,404);
    session=actor(['network.olt.manage','customers.view']);
    const readPower=()=>fixture.prepare('SELECT rx_power_dbm FROM olt_pon_ports WHERE id=1').get().rx_power_dbm;
    const logs=()=>fixture.prepare('SELECT COUNT(*) n FROM pon_power_logs').get().n;
    assert.equal((await invoke(power,'',{pon_port_id:1,device_id:8,rx_power_dbm:0},'https://other.example.invalid')).status,403);
    assert.equal((await invoke(power,'',{pon_port_id:1,device_id:9,rx_power_dbm:0})).status,404);
    assert.equal((await invoke(power,'',{pon_port_id:2,device_id:9,rx_power_dbm:0})).status,404);
    assert.equal((await invoke(power,'',{pon_port_id:1,device_id:8,online_ont_count:-1})).status,400);
    assert.equal(logs(),3);assert.equal(readPower(),-20);
    assert.equal((await invoke(power,'',{pon_port_id:1,device_id:8,tx_power_dbm:0,rx_power_dbm:0})).status,200);
    assert.equal(logs(),4);assert.equal(readPower(),0);
    assert.equal(fixture.prepare('SELECT tx_power_dbm FROM pon_power_logs ORDER BY id DESC LIMIT 1').get().tx_power_dbm,0);
    assert.equal((await invoke(pons,'',{action:'update_power',pon_port_id:1,device_id:9,rx_power_dbm:-9})).status,404);
    assert.equal((await invoke(pons,'',{action:'update_power',pon_port_id:2,rx_power_dbm:-9})).status,404);
    assert.equal((await invoke(pons,'',{action:'update_power',pon_port_id:1,rx_power_dbm:-9})).status,200);assert.equal(readPower(),-9);
    assert.equal((await invoke(pons,'',{device_id:9,pon_number:2})).status,404);
    assert.equal((await invoke(pons,'',{device_id:10,pon_number:2})).status,404);
    assert.equal((await invoke(pons,'',{device_id:11,pon_number:2})).status,404);
    assert.equal((await invoke(pons,'',{device_id:8,pon_number:2})).status,200);
    assert.equal((await invoke(mapping,'',{action:'assign',pon_port_id:1,device_id:8,customer_id:12})).status,409);
    assert.equal((await invoke(mapping,'',{action:'assign',pon_port_id:1,device_id:9,customer_id:13})).status,409);
    assert.equal((await invoke(mapping,'',{action:'assign',pon_port_id:1,device_id:8,customer_id:11})).status,409);
    assert.equal((await invoke(mapping,'',{action:'assign',pon_port_id:1,device_id:8,customer_id:13})).status,200);
    const added=fixture.prepare('SELECT id,ont_status FROM pon_port_customers WHERE customer_id=13').get();assert.equal(added.ont_status,'unknown');
    assert.equal((await invoke(mapping,'',{action:'assign',pon_port_id:1,device_id:8,customer_id:13})).status,409);
    for(const id of [2,3,4])assert.equal((await invoke(mapping,'',{action:'unassign',mapping_id:id})).status,404);
    assert.equal((await invoke(mapping,'',{action:'unassign',mapping_id:added.id})).status,200);
    assert.equal(fixture.prepare('SELECT COUNT(*) n FROM pon_port_customers').get().n,4);
    session=actor(['network.olt.manage']);assert.equal((await invoke(mapping,'',{action:'unassign',mapping_id:1})).status,403);
    session=actor(['network.olt.view','network.olt.manage','customers.view']);fixture.exec('DELETE FROM staff_branch_scopes');
    assert.equal((await invoke(pons)).data.data.length,0);assert.equal((await invoke(power,'',{pon_port_id:1,device_id:8,rx_power_dbm:-10})).status,404);
    assert.equal(readPower(),-9);assert.equal(logs(),4);
    session=actor([],'admin');assert.equal((await invoke(pons)).data.data.length,3);
    assert.equal((await invoke(power,'?pon_port_id=3')).status,404);
    assert.equal(fixture.prepare('SELECT rx_power_dbm FROM olt_pon_ports WHERE id=2').get().rx_power_dbm,-21);
  }finally{
    auth.getStaffSession=original;
    if(oldTsx)require.extensions['.tsx']=oldTsx;else delete require.extensions['.tsx'];
    fixture.close();
  }
  console.log('PASS legacy OLT API authorization, exact scoped reads/writes, customer redaction and mapping protection');
}

async function main(){
  await testUnifiedSettings();
  await testLivePon();
  await testLegacyOltRoutes();
  sql.exec(`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
    CREATE TABLE network_devices(id INTEGER PRIMARY KEY,branch_id,pop_id,status);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,username,protocol_type,archived_at,mikrotik_router_id,package_id);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
    CREATE TABLE network_device_router_links(router_id,device_id,removed_at);
    CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,learned_mac);
    CREATE TABLE nms_onu_pppoe_mappings(onu_id INTEGER PRIMARY KEY,customer_id,pppoe_username,caller_id_mac,confidence,last_confirmed_at);
    INSERT INTO erp_mikrotik_routers VALUES(1,2,3,1);
    INSERT INTO network_devices VALUES(8,2,3,'online'),(9,4,3,'online');
    INSERT INTO network_device_router_links VALUES(1,8,NULL),(1,9,NULL);
    INSERT INTO customers VALUES(11,'sample','pppoe',NULL,1,NULL),(12,'second','pppoe',NULL,1,NULL);
    INSERT INTO nms_olt_onus VALUES(1,8,'02:00:00:00:00:10'),(2,9,'02:00:00:00:00:10');`);
  for(const f of ["0155_network_device_pon_port_count","0156_mikrotik_pppoe_bridge_observations","0157_mikrotik_connection_mode_health","0158_nms_onu_router_port_evidence"])
    sql.exec(readFileSync("migrations/"+f+".sql","utf8"));
  const sample={pppoe_username:"sample",caller_id_mac:"02:00:00:00:00:10",bridge_interface:"ether2",vlan_id:"40"};
  assert.equal(await recordBridgeObservations(db,1,[sample,sample]),1);
  assert.equal(sql.prepare("SELECT router_vlan_id FROM nms_onu_pppoe_mappings WHERE onu_id=1").get().router_vlan_id,40);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM nms_onu_pppoe_mappings").get().n,1);
  sql.exec("UPDATE nms_onu_pppoe_mappings SET confidence='manual',customer_id=12,router_vlan_id=8");
  await recordBridgeObservations(db,1,[{...sample,vlan_id:"9"}]);
  assert.equal(sql.prepare("SELECT router_vlan_id FROM nms_onu_pppoe_mappings").get().router_vlan_id,8);
  sql.exec("DELETE FROM nms_onu_pppoe_mappings");
  await recordBridgeObservations(db,1,[{...sample,pppoe_username:"second"}]);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM nms_onu_pppoe_mappings").get().n,0);
  assert.deepEqual(parse("0200.0000.0010 RX -27 dBm\n02-00-00-00-00-12 TX -2 dBm RX -27.01 dBm\n02:00:00:00:00:14 -30.0 dBm\n02:00:00:00:00:15 TX -30 dBm").map(r=>r.status),["online","high_loss_warning","fiber_los"]);
  assert.equal(parse("MAC  TX  RX\n0200.0000.0010  -2.3  -31.0")[0].rx_power_dbm,-31);
  const authPath=require.resolve("../app/lib/auth.server.ts");
  let permission="network.olt.manage";
  require.cache[authPath]={exports:{getStaffSession:async()=>({role:"staff",staffId:5}),
    hasPermission:(_,key)=>key===permission,isSameOrigin:()=>true}};
  require.extensions[".tsx"]=require.extensions[".ts"];
  const {action:importPower}=require("../app/routes/api.universal-olt.tsx");
  sql.exec("ALTER TABLE network_devices ADD COLUMN device_type TEXT DEFAULT 'olt'; ALTER TABLE nms_olt_onus ADD COLUMN rx_power_dbm REAL; CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id); INSERT INTO staff_branch_scopes VALUES(5,2,3);");
  const save=(id,raw)=>importPower({request:new Request("https://erp.example/api/universal-olt?action=parse_olt_power",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({apply:true,olt_device_id:id,raw_output:raw})}),context:{cloudflare:{env:{DB:db}}}});
  const reading="0200.0000.0010 RX -30 dBm";
  assert.equal((await (await save(8,reading)).json()).updated,1);
  assert.equal((await save(9,reading)).status,404);
  assert.equal((await (await save(8,reading+"\\n0200.0000.0010 RX -19 dBm")).json()).updated,0);
  assert.equal(sql.prepare("SELECT rx_power_dbm FROM nms_olt_onus WHERE id=1").get().rx_power_dbm,-30);
  permission="network.olt.view";
  assert.equal((await save(8,reading)).status,403);
  const now=Date.now();assert.ok(agentOnline(new Date(now-45000).toISOString(),now));
  assert.ok(!agentOnline(new Date(now-45001).toISOString(),now));assert.equal(endpointUrl("http://router.example/rest"),null);
  const key="12".repeat(32);
  const cipher=await encryptRouterPassword("test-only",key);
  for (const [mode,priority,endpoint] of [["direct_rest",1,"https://direct.example/rest"],["tunnel_rest",2,"https://tunnel.example/rest"],["outbound_agent",3,null]])
    sql.prepare("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,rest_username,rest_ciphertext) VALUES(1,?,1,?,?,?,?)").run(mode,priority,endpoint,"fixture",cipher);
  const env={DB:db,NID_ENCRYPTION_KEY:key,PPPOE_ENCRYPTION_KEY:Buffer.alloc(32,9).toString("base64")};
  const router={id:1,host:"direct.example",username:"fixture",password_ciphertext:cipher,connection_mode:"router_agent",agent_last_seen:new Date().toISOString()};
  const visited=[];let secret=null,queued=0;
  global.fetch=async(url,options)=>{
    const u=new URL(url);visited.push(u.hostname);
    if(u.hostname==="direct.example")throw Error("unavailable");
    if(u.pathname.endsWith("/system/resource"))return Response.json([{version:"7.19"}]);
    if(options.method==="PUT"){assert.equal(JSON.parse(options.body).password,"subscriber-fixture");secret={...JSON.parse(options.body),".id":"*A"};}
    if(options.method==="PATCH")secret={...secret,...JSON.parse(options.body)};
    if(u.pathname.endsWith("/ppp/active"))return Response.json([]);
    return Response.json(options.method==="GET"?(secret?[secret]:[]):secret);
  };
  const rows=await modesFor(db,1);
  await probeModes(env,router,rows);
  assert.equal(exposedModes(await modesFor(db,1),router).filter(m=>m.is_active_route).length,0);
  const subject={customerId:11,username:"sample",enabled:true,create:true,profile:"sample-plan",ciphertext:await encryptPppoeSecret("subscriber-fixture",env.PPPOE_ENCRYPTION_KEY)};
  const queue=async()=>{queued++;return true;};
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"applied");
  assert.equal((await modesFor(db,1)).find(m=>m.is_active_route).mode_key,"tunnel_rest");
  assert.equal(queued,0);
  assert.equal(await dispatchPppoe(env,router,rows,{...subject,create:false,enabled:false},queue),"applied");assert.equal(secret.disabled,"true");
  rows.find(m=>m.mode_key==="outbound_agent").priority=0;
  const before=visited.length;assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"queued");assert.equal(visited.length,before);
  router.agent_last_seen="2000-01-01 00:00:00";
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"applied");assert.equal(queued,1);
  await withCustomerDispatch(db,11,async()=>{assert.equal((await withCustomerDispatch(db,11,async()=>assert.fail())).status,409);return new Response();});
  // A mutation may already have reached the router even if the response or
  // readback fails. Never replay via the secondary REST route or HTTPS agent.
  // Keep the earlier pre-write failure/failover test intact.
  const safetyRows=rows.map(row=>({...row,priority:row.mode_key==="direct_rest"?1:row.mode_key==="tunnel_rest"?2:3}));
  const safetyRouter={...router,agent_last_seen:new Date().toISOString()};
  const originalFetch=global.fetch;
  const safetyQueueBefore=queued;
  try{
    for(const phase of ["lost_create_response","lost_update_response","invalid_readback","lost_kick_response"]){
      const routes=[];let writeCount=0,reads=0;
      const creating=phase==="lost_create_response";
      const disabling=phase==="lost_kick_response";
      const selected={...subject,create:creating,enabled:!disabling};
      const account={".id":"*B",name:subject.username,service:"pppoe",profile:subject.profile,comment:"JupiterBD ERP customer "+subject.customerId,disabled:"true"};
      global.fetch=async(url,opts)=>{
        const u=new URL(url);routes.push(u.hostname);
        assert.equal(u.hostname,"direct.example","uncertain write reached fallback route");
        const method=opts.method;
        if(method!=="GET"){
          writeCount++;
          if(phase!=="invalid_readback")throw Error("fixture response lost after mutation");
          return Response.json({...account,disabled:"false"});
        }
        if(u.pathname.endsWith("/ppp/active"))return Response.json([{".id":"*C",name:subject.username,service:"pppoe"}]);
        reads++;
        if(creating)return Response.json([]);
        if(phase==="invalid_readback"&&reads>1)return Response.json([]);
        return Response.json([account]);
      };
      assert.equal(await dispatchPppoe(env,safetyRouter,safetyRows,selected,queue),"failed");
      assert.equal(writeCount,1,"exactly one mutation attempt");
      assert.ok(routes.length>=2&&routes.every(host=>host==="direct.example"));
      assert.equal(queued,safetyQueueBefore,"no agent enqueue after uncertain REST write");
      const health=await modesFor(db,1);
      assert.equal(health.find(m=>m.mode_key==="direct_rest").last_error,"Router write outcome unconfirmed; verify before retry");
    }
  }finally{global.fetch=originalFetch;}
  // Actual cascade functions must refuse Oracle-owned versions even if the
  // router remains reachable and an agent would accept a queued command.
  // The full journal/queue trigger migration is independently tested by the
  // SQLite connection-queue regression; this minimal isolated fixture tests
  // the real dispatch boundary without making any device calls.
  sql.exec("CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,version INTEGER); CREATE TABLE mikrotik_oracle_command_attempts(customer_id INTEGER,control_version INTEGER,outcome TEXT); INSERT INTO customer_connection_control VALUES(11,6),(12,1); INSERT INTO mikrotik_oracle_command_attempts VALUES(11,6,NULL)");
  const priorVisits=visited.length,priorQueue=queued;
  let entered=false;
  for(const phase of ["reserved","remapped","uncertain","terminal_same_version"]){
    if(phase==="remapped")sql.exec("UPDATE customer_connection_control SET version=7 WHERE customer_id=11");
    if(phase==="uncertain")sql.exec("UPDATE mikrotik_oracle_command_attempts SET outcome='write_outcome_unconfirmed'");
    if(phase==="terminal_same_version")sql.exec("UPDATE mikrotik_oracle_command_attempts SET outcome='rejected_before_write'; UPDATE customer_connection_control SET version=6 WHERE customer_id=11");
    assert.equal(await dispatchPppoe(env,safetyRouter,safetyRows,subject,queue),"failed",phase);
    assert.equal(await queueCascade(db,1,11),false,phase);
    if(phase!=="terminal_same_version"){
      assert.equal((await withCustomerDispatch(db,11,async()=>{entered=true;return new Response()})).status,409);
      assert.equal(entered,false);
      assert.equal(sql.prepare("SELECT count(*) AS n FROM mikrotik_dispatch_locks WHERE customer_id=11").get().n,0);
    }
  }
  assert.equal(visited.length,priorVisits);
  assert.equal(queued,priorQueue);
  sql.exec("UPDATE customer_connection_control SET version=8 WHERE customer_id=11");
  assert.equal((await withCustomerDispatch(db,11,async()=>new Response())).status,200);
  assert.equal((await withCustomerDispatch(db,12,async()=>new Response())).status,200);
  sql.exec("DROP TABLE mikrotik_oracle_command_attempts; DROP TABLE customer_connection_control");
  console.log("PASS actual cascade Oracle ownership fence: pending, remapped, uncertain, terminal version, no network/queue, released locks");
  // Execute the actual UI rank reducer with TS transpilation, not a duplicate.
  const prioritySource=readFileSync("app/components/RouterFailoverSettings.tsx","utf8");
  const priorityJs=ts.transpileModule(prioritySource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const priorityExports={};
  require("node:vm").runInNewContext(priorityJs,{exports:priorityExports,require:()=>({})});
  const reorder=priorityExports.reorderRouterModes;
  const base=[{mode_key:"direct_rest",priority:1,enabled:1},{mode_key:"tunnel_rest",priority:2,enabled:0},{mode_key:"outbound_agent",priority:3,enabled:1}];
  for(const target of base)for(const rank of [1,2,3]){
    const next=reorder(base,target.mode_key,rank);
    assert.equal(next.find(row=>row.mode_key===target.mode_key).priority,rank);
    assert.equal(new Set(next.map(row=>row.priority)).size,3);
    assert.equal(next.every(row=>row.enabled===base.find(b=>b.mode_key===row.mode_key).enabled),true);
  }
  assert.equal(base[1].priority,2,"Unsaved changes never mutate live rows");
  assert.equal(reorder(base,"tunnel_rest",0)[1].priority,2);
  assert.ok(prioritySource.includes("Cloudflare Zero Trust / Tunnel REST")&&prioritySource.includes("orderedModes.map"));
  assert.ok(prioritySource.includes("Saving priorities does not verify or establish a connection"));
  const installer=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22);
  // Explicit monitor-only selection must fail closed when the telemetry link is absent.
  const scopeKey="josmt_"+"a".repeat(64),scopeOrigin="https://erp.example";
  for(const missing of [undefined,null]){
    assert.throws(()=>buildMikrotikRouterAgentInstaller(scopeKey,scopeOrigin,missing,"monitor"),/linked telemetry router/);
    assert.equal(buildMikrotikRouterAgentInstaller(scopeKey,scopeOrigin,missing,"both"),buildMikrotikRouterAgentInstaller(scopeKey,scopeOrigin,missing,"pppoe"),"Keep the legacy unlinked control-only default");
  }
  assert.throws(()=>buildMikrotikRouterAgentInstaller(scopeKey,scopeOrigin,22,"invalid"),/Invalid Router Agent installer role/);
  const agent=installer.slice(installer.indexOf(':local scriptName "jos-erp-router-agent"'));
  assert.ok(installer.includes("jbdBridgeOffset") && !agent.includes("jbdBridgeOffset"));
  const monitor=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"monitor");
  const pppoe=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"pppoe");
  assert.equal(installer,monitor+"\n\n"+pppoe);
  for(const part of [monitor,pppoe]){
    assert.equal(part.split(":local newSource (").length,2);
    const chunks=part.split(":local newSource (")[1].split(");\n  :local checkedProgram")[0];
    const decoded=chunks.split(" . "+String.fromCharCode(92,10)+"    ").map(l=>JSON.parse(l.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
    assert.ok(decoded.includes(':local token "josmt_') && decoded.includes("check-certificate=yes"));
    assert.equal(part.split("source=$newSource").length,3);
  }
  assert.ok(monitor.includes("/ip neighbor print") && !pppoe.includes("/ip neighbor print"));
  assert.ok(agent.includes("interval=15s") && agent.includes("/ack"));
  const intervalOptions={pppoeSeconds:20,monitorSeconds:120,updateExistingIntervals:true};
  const customMonitor=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"monitor",intervalOptions);
  const customPppoe=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"pppoe",intervalOptions);
  assert.ok(customMonitor.includes("interval=120s")&&!customMonitor.includes("interval=20s"));
  assert.ok(customPppoe.includes("interval=20s")&&!customPppoe.includes("interval=120s"));
  assert.ok(customMonitor.includes("/system scheduler set [:pick $schedulerIds 0] interval=120s"));
  assert.ok(customPppoe.includes("/system scheduler set [:pick $schedulerIds 0] interval=20s"));
  assert.ok(!monitor.includes("/system scheduler set [:pick $schedulerIds 0] interval="));
  assert.ok(!pppoe.includes("/system scheduler set [:pick $schedulerIds 0] interval="));
  assert.equal(buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"both",intervalOptions),customMonitor+"\n\n"+customPppoe);
  assert.ok(buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"pppoe",{pppoeSeconds:10}).includes("interval=10s"));
  assert.ok(monitor.includes("interval=45s disabled=no"));
  assert.ok(pppoe.includes("interval=15s disabled=no"));
  const keyForInterval="josmt_"+"a".repeat(64), originForInterval="https://erp.example";
  const buildInterval=(part,seconds,updateExistingIntervals=false)=>buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,part,{...(part==="monitor"?{monitorSeconds:seconds}:{pppoeSeconds:seconds}),updateExistingIntervals});
  for(const part of ["monitor","pppoe"]){
    for(const seconds of [1,9,11,45,61,999,86400,2147483647]){
      const custom=buildInterval(part,seconds);
      assert.ok(custom.includes("interval="+seconds+"s disabled=no"));
      assert.ok(custom.includes('[:totime "'+seconds+'s"]'));
    }
    const manual=buildInterval(part,0,true);
    assert.ok(manual.includes("/system scheduler add name=$schedulerName interval=0s disabled=yes"));
    assert.ok(manual.includes("/system scheduler set [:pick $schedulerIds 0] interval=0s disabled=yes"));
    assert.ok(!buildInterval(part,0).includes("/system scheduler set [:pick $schedulerIds 0]"));
    assert.ok(buildInterval(part,45,true).includes("/system scheduler set [:pick $schedulerIds 0] interval=45s disabled=no"));
    for(const invalid of [-1,2147483648,NaN,Infinity,10.5,"10s; /system reboot",null]){
      assert.throws(()=>buildInterval(part,invalid),/Unsupported scheduler interval/);
    }
  }
  const {parseInstallSeconds}=require("../app/lib/mikrotik-router-agent-installer.ts");
  for(const [raw,expected] of [["0",0],["15",15],["45",45],["999",999],["2147483647",2147483647],["",undefined],["-1",undefined],["1.5",undefined],["1e5",undefined],["2147483648",undefined]]){
    assert.equal(parseInstallSeconds(raw),expected);
  }
  const {getRouterAgentScriptNames}=require("../app/lib/mikrotik-router-agent-installer.ts");
  assert.equal(getRouterAgentScriptNames("JupiterBD ERP").pppoe,"jupiterbd-erp-pppoe");
  assert.equal(getRouterAgentScriptNames("Other ISP").monitor,"other-isp-monitor");
  assert.equal(getRouterAgentScriptNames("Other ISP").installer,"other-isp-installer.rsc");
  assert.match(getRouterAgentScriptNames('বাংলা ISP " ; $').pppoe,/^[a-z0-9-]+$/);
  assert.match(getRouterAgentScriptNames("বাংলা").monitor,/^isp-[a-f0-9]{8}-monitor$/);
  const branded=buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,"both",{brandName:"Other ISP",pppoeSeconds:15,monitorSeconds:45,updateExistingIntervals:true});
  assert.ok(branded.includes(':local desiredName "other-isp-pppoe"')&&branded.includes(':local desiredName "other-isp-monitor"'));
  assert.ok(branded.includes(':local legacyName "jos-erp-router-agent"')&&branded.includes(':local legacyName "jos-erp-telemetry-heartbeat"'));
  assert.ok(branded.includes('erp-managed:https%3A%2F%2Ferp.example:22:pppoe')&&branded.includes('erp-managed:https%3A%2F%2Ferp.example:22:monitor'));
  assert.ok(branded.includes("Ambiguous ERP scripts; no changes made")&&branded.includes("Another scheduler references this script; no changes made"));
  assert.ok(branded.includes('script=[:jobname]')&&branded.includes('source=$newSource comment=$ownerMarker'));
  assert.ok(!branded.includes("/system script remove")&&!branded.includes("/system scheduler remove"));
  const brandedPppoe=buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,"pppoe",{brandName:"Other ISP"});
  const brandedMonitor=buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,"monitor",{brandName:"Other ISP"});
  // A branded both-role installer rejects invalid PPPoE ownership BEFORE
  // touching monitoring. Standalone roles stay independent and unchanged.
  assert.ok(branded.startsWith('{\n  :local desiredName "other-isp-pppoe"'),
    "PPPoE ownership preflight must precede the monitor installer");
  for(const text of [
    "Combined installer: ambiguous PPPoE scripts",
    "Combined installer: ambiguous PPPoE schedulers",
    "Combined installer: orphaned PPPoE scheduler",
    "Combined installer: PPPoE scheduler ownership mismatch",
    "Combined installer: PPPoE endpoint mismatch",
    "Combined installer: PPPoE registration mismatch",
    "Combined installer: unsupported PPPoE source",
    "Combined installer: PPPoE token declaration missing",
    "Combined installer: ambiguous PPPoE token",
    "Combined installer: PPPoE token is unquoted",
    "Combined installer: PPPoE token closing quote missing",
    "Combined installer: PPPoE token format mismatch",
  ]){
    assert.ok(branded.includes(text),"Missing combined-install preflight: "+text);
    assert.ok(branded.indexOf(text)<branded.indexOf(':local desiredName "other-isp-monitor"'),
      "PPPoE preflight must run before monitoring writes: "+text);
  }
  // Both roles must be read-only preflighted before any source replacement:
  // an existing monitor with an unknown identity must not strand PPPoE changes.
  const monitorWrite=branded.indexOf(':local newSource (');
  assert.ok(monitorWrite>0,"Combined installer must contain a monitored source payload");
  // RouterOS conversion can reject an application-valid interval. Both role
  // conversions must be checked before either installer starts mutating state.
  for(const [pppoeSeconds,monitorSeconds] of [[15,45],[0,120],[27,0],[2147483647,19]]){
    const paired=buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,"both",
      {brandName:"Other ISP",pppoeSeconds,monitorSeconds,updateExistingIntervals:true});
    const firstSource=paired.indexOf(':local newSource (');
    assert.ok(firstSource>0);
    const beforeWrite=paired.slice(0,firstSource);
    for(const seconds of [pppoeSeconds,monitorSeconds]){
      assert.ok(beforeWrite.includes(`[:typeof [:totime "${seconds}s"]]!="time"`),
        `Both RouterOS interval conversions must precede source mutation: ${seconds}`);
    }
  }
  for(const guard of [
    "Combined installer: ambiguous monitor scripts",
    "Combined installer: ambiguous monitor schedulers",
    "Combined installer: orphaned monitor scheduler",
    "Combined installer: monitor scheduler ownership mismatch",
    "Combined installer: monitor endpoint mismatch",
    "Combined installer: unsupported monitor source",
    "Combined installer: ambiguous monitor token",
  ]){
    const at=branded.indexOf(guard);
    assert.ok(at>=0&&at<monitorWrite,"Missing read-only monitor preflight before writes: "+guard);
  }
  assert.ok(!monitor.includes("Combined installer:")&&!pppoe.includes("Combined installer:"),
    "Standalone role installers must keep their independent guards");
  const brandedPairedOptions={brandName:"Other ISP",pppoeSeconds:15,monitorSeconds:45,updateExistingIntervals:true};
  const brandedPairedMonitor=buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,"monitor",brandedPairedOptions);
  const brandedPairedPppoe=buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,22,"pppoe",brandedPairedOptions);
  assert.ok(branded.endsWith(brandedPairedMonitor+"\n\n"+brandedPairedPppoe),
    "Successful both-role order remains monitor then PPPoE with identical interval options");
  assert.ok(!brandedMonitor.includes("Combined installer:")&&!brandedPppoe.includes("Combined installer:"),
    "Standalone roles must not inherit combined-only preflight");
  // Preflight is not a transactional rollback: any runtime failure after
  // monitor mutation still blocks real RouterOS rollout until recovery tests.

  const decodedSource=part=>part.split(":local newSource (")[1].split(");\n  :local checkedProgram")[0]
    .split(" . "+String.fromCharCode(92,10)+"    ").map(l=>JSON.parse(l.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
  const controlSource=decodedSource(brandedPppoe),monitorSource=decodedSource(brandedMonitor);
  // The actual generated guard must distinguish linked router IDs that share a prefix.
  const expectedEndpoint=part=>JSON.parse(part.match(/:local expectedEndpoint (.+);/)[1]);
  const strictEndpoint=expectedEndpoint(brandedMonitor), legacyEndpoint=expectedEndpoint(monitor);
  assert.equal(strictEndpoint,':local endpoint "https://erp.example/api/network-ingest/22"');
  assert.equal(legacyEndpoint,'/api/network-ingest/22"');
  assert.ok(monitorSource.includes(strictEndpoint));
  for(const needle of [strictEndpoint,legacyEndpoint]){
    assert.ok((':local endpoint "https://erp.example/api/network-ingest/22"').includes(needle));
    for(const id of [2,220,221,2222])assert.ok(!(':local endpoint "https://erp.example/api/network-ingest/'+id+'"').includes(needle));
  }
  assert.ok(!(':local endpoint "https://another.example/api/network-ingest/22"').includes(strictEndpoint));
  assert.ok(!(':local unrelated "https://erp.example/api/network-ingest/22"').includes(strictEndpoint));
  const expectedAgentEndpoint=JSON.parse(brandedPppoe.match(/:local expectedAgentEndpoint (.+);/)[1]);
  const expectedProfileKey=JSON.parse(brandedPppoe.match(/:local expectedProfileKey (.+);/)[1]);
  assert.equal(expectedAgentEndpoint,':local api "https://erp.example/api/mikrotik/agent"');
  assert.equal(expectedProfileKey,':local profilePollKey "erp-managed:https%3A%2F%2Ferp.example:22:pppoe"');
  assert.ok(controlSource.includes(expectedAgentEndpoint)&&controlSource.includes(expectedProfileKey));
  for(const wrong of [':local api "https://erp.example/api/mikrotik/agent-other"',':local unrelated "https://erp.example/api/mikrotik/agent"',':local api "https://another.example/api/mikrotik/agent"'])assert.ok(!wrong.includes(expectedAgentEndpoint));
  for(const id of [2,220,221])assert.ok(!(':local profilePollKey "erp-managed:https%3A%2F%2Ferp.example:'+id+':pppoe"').includes(expectedProfileKey));
  assert.ok(!(':local profilePollKey "erp-managed:https%3A%2F%2Ferp.example:22:monitor"').includes(expectedProfileKey));
  assert.ok(brandedPppoe.indexOf("Existing split Router Agent belongs to a different or unknown registration")<brandedPppoe.indexOf("/system script set $scriptId source=$newSource"));
  assert.ok(controlSource.includes("1.23")&&controlSource.includes("agent_role")&&controlSource.includes("/ack"));
  const ackLine=program=>program.split("\n").find(line=>line.startsWith("  :local ackBody "));
  const roleAckPrefix=JSON.stringify(JSON.stringify({agent_version:"1.23",agent_role:"pppoe"}).slice(0,-1)+',"results":');
  assert.equal(ackLine(controlSource),'  :local ackBody ('+roleAckPrefix+' . $resultsJson . "}")');
  assert.equal(ackLine(decodedSource(pppoe)).includes("agent_role"),false,"Legacy ACK envelope must remain unchanged");

  assert.ok(controlSource.includes("/ppp profile print")&&controlSource.includes(">=5m"));
  assert.ok(controlSource.includes("/ppp secret set")&&controlSource.includes("Only PPPoE commands are permitted"));
  for(const forbidden of ["active_sessions","accounting_due","accounting_endpoint","ipam_binding","/ip neighbor print","/interface print stats","/ping address","/discovery","/ip dhcp-server lease make-static"])assert.ok(!controlSource.includes(forbidden),"PPPoE-only source leaked "+forbidden);
  assert.ok(monitorSource.includes("active_sessions")&&monitorSource.includes("accounting_due")&&monitorSource.includes("agent_role"));
  for(const forbidden of ["/ppp secret set","/ppp secret add","/ppp active remove","/ip dhcp-server lease make-static","ipam_binding","/ack"])assert.ok(!monitorSource.includes(forbidden),"Monitor source can perform writes: "+forbidden);
  assert.ok(brandedPppoe.includes("Existing Router Agent does not match the supported 1.17+ source"));
  assert.throws(()=>buildMikrotikRouterAgentInstaller(keyForInterval,originForInterval,null,"pppoe",{brandName:"Other ISP"}),/linked router registration/);
  console.log("PASS migrations, scoped ONU correlation, conflicts, manual mapping, RX thresholds, heartbeat, priority, create, toggle, active path, locking and two-script installer");
}
main().catch(e=>{console.error(e);process.exitCode=1});
