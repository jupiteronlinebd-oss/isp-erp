// Exercise production modules against SQLite and synthetic RouterOS REST responses.
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {readFileSync}=require("node:fs");
const ts=require("typescript");
require.extensions[".ts"]=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,"utf8"),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const {agentOnline,modesFor,dispatchPppoe,probeModes,endpointUrl,exposedModes,withCustomerDispatch}=require("../app/lib/mikrotik-cascade.server.ts");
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
  const installer=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22);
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
  console.log("PASS migrations, scoped ONU correlation, conflicts, manual mapping, RX thresholds, heartbeat, priority, create, toggle, active path, locking and two-script installer");
}
main().catch(e=>{console.error(e);process.exitCode=1});
