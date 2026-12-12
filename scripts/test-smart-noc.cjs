// In-memory SQLite and a local fetch stub exercise the real Worker projections and relay checks.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");

const posts = [];
const modules = {
  "./support-assistant.server": {supportError(status) {throw new Response(null,{status});}},
  "./auth.server": {digestHex:async value=>createHash("sha256").update(value).digest("hex")},
  "./installation-identity.server": {},
};
function load(name) {
  if (modules[name]) return modules[name];
  const source = fs.readFileSync("app/lib/"+name+".ts", "utf8");
  const js = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = modules[name] = {};
  Function("require","exports","fetch",js)(load,exports,async (url,opts)=>{
    posts.push([url,opts]);
    return Response.json({accepted:true});
  });
  return exports;
}
const {smartNocRequest} = load("./smart-noc.server");
const sql = new DatabaseSync(":memory:");
sql.exec(`
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT NOT NULL UNIQUE);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT NOT NULL,router_id INTEGER NOT NULL UNIQUE);
 CREATE TABLE pops(id PRIMARY KEY,branch_id,status);
 CREATE TABLE customers(id PRIMARY KEY,archived_at,username,package_id,mikrotik_router_id);
 CREATE TABLE packages(id PRIMARY KEY,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id PRIMARY KEY,branch_id,pop_id,is_active);
 CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,pon_port_key,status,rx_power_dbm,last_seen_at,learned_mac);
 CREATE TABLE nms_onu_pppoe_mappings(onu_id,customer_id,confidence,pppoe_username,caller_id_mac);
 CREATE TABLE nms_onu_paths(onu_id,leaf_splitter_id);
 CREATE TABLE nms_splitters(id PRIMARY KEY,branch_id,pop_id);
 CREATE TABLE network_devices(id PRIMARY KEY,branch_id,pop_id,status);
 CREATE TABLE network_device_router_links(device_id,router_id,removed_at);
 CREATE TABLE network_ingest_device_map(device_id,router_id);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id,is_active);
 CREATE TABLE customer_network_devices(customer_id,status,router_id);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE support_onu_transitions(onu_id,offline_at);
 CREATE TABLE network_router_ping_samples(id INTEGER PRIMARY KEY,router_id,target_key,packet_loss,source_timestamp,received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE network_custom_ping_samples(id INTEGER PRIMARY KEY,router_id,target_key,target_address,packet_loss,source_timestamp,received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE network_ping_targets(target_key,address,updated_at,is_enabled);
 CREATE TABLE nms_alert_rules(id INTEGER PRIMARY KEY,is_enabled,branch_id,pop_id,webhook_kind,webhook_url,rule_type);
 INSERT INTO reseller_wallet_installation VALUES(1,'fixture');
 INSERT INTO pops VALUES(1,5,'active'),(2,6,'active');
 INSERT INTO network_devices VALUES(23,5,1,'online'),(24,6,2,'online');
 INSERT INTO erp_mikrotik_routers VALUES(10,5,1,1),(11,6,2,1);
 INSERT INTO customers VALUES(101,NULL,'private1',NULL,10),(102,NULL,'private2',NULL,10),
 (103,NULL,'private3',NULL,11),(104,NULL,'private4',NULL,10),(105,NULL,'private5',NULL,10);
 INSERT INTO nms_splitters VALUES(9,5,1);
 INSERT INTO nms_onu_paths VALUES(1,9),(2,9);
 INSERT INTO nms_olt_onus VALUES(1,23,'1/1','offline',NULL,datetime('now'),NULL),(2,23,'1/1','los',NULL,datetime('now'),NULL),
 (3,24,'1/1','online',-26,datetime('now'),NULL),(4,23,'1/1','online',-25,datetime('now','-1 hour'),NULL),
 (5,23,'1/1','online',-23,datetime('now'),NULL);
 INSERT INTO nms_onu_pppoe_mappings SELECT id,id+100,'manual','private'||id,NULL FROM nms_olt_onus;
 INSERT INTO support_onu_transitions VALUES(1,datetime('now','-1 minute')),(2,datetime('now','-30 seconds'));
 INSERT INTO network_ingest_routers VALUES(17,10,1),(18,11,1);
 INSERT INTO network_router_ping_samples(id,router_id,target_key,packet_loss,source_timestamp) VALUES(1,17,'google',0,datetime('now','-30 seconds')),
 (2,17,'google',16,datetime('now')),(3,18,'youtube',45,datetime('now')),(4,17,'gateway',100,datetime('now','-4 minutes'));
 INSERT INTO network_custom_ping_samples(id,router_id,target_key,target_address,packet_loss,source_timestamp) VALUES(1,17,'custom_live','current',12,datetime('now')),(2,17,'custom_old','former',50,datetime('now'));
 INSERT INTO network_ping_targets VALUES('custom_live','current',datetime('now','-2 minutes'),1),('custom_old','new',datetime('now','-1 minute'),1);
 INSERT INTO nms_alert_rules VALUES(1,1,5,1,'telegram','https://relay.example.org/a','group_power_drop'),
 (2,1,5,1,'whatsapp','https://relay.example.org/b','device_down'),
 (3,0,5,1,'telegram','https://relay.example.org/c','onu_power'),
 (4,1,6,2,'whatsapp','https://relay.example.org/d','device_down'),
 (5,1,NULL,NULL,'telegram','https://relay.example.org/e','onu_power'),
 (6,1,NULL,NULL,'generic','https://relay.example.org/f','onu_power');
 PRAGMA query_only=ON;`);
const db = {prepare(source){
  const stmt=sql.prepare(source);
  return { bind(...args){return {all(){return {results:stmt.all(...args)};},first(){return stmt.get(...args);}};} };
}};
const run=body=>smartNocRequest(db,"fixture",1,body);
const read=feed=>run({op:"noc-snapshot",feed});
(async()=>{
  const [policy,onu,ping]=await Promise.all([read("rules"),read("optical"),read("ping")]);
  assert.deepEqual(policy.rows.map(r=>r.id),[1,2,5]);
  assert.deepEqual(onu.rows.map(r=>r.id),[1,2,5]);
  assert.deepEqual(ping.rows.map(r=>[r.id,r.target,r.loss]),[[17,"custom_live",12],[17,"google",16]]);
  assert(!/private|https:|policy|address/.test(JSON.stringify([policy,onu,ping])));
  for(const feed of ["rules","optical","ping"]) {
    const wrong=await smartNocRequest(db,"other",1,{op:"noc-snapshot",feed});
    assert.deepEqual(wrong.rows,[],feed+" installation fence");
  }
  const relay=(kind,rule,row)=>run({op:"noc-relay",kind,rule,id:row.id,device:row.device,stamp:row.stamp,
    target:row.target,message:"injected",url:"https://ignored.example.org/"});
  const risk=ping.rows[1];
  assert.equal((await relay("ping",4,risk)).state,"skipped");
  assert.equal((await relay("rx",3,onu.rows[2])).state,"skipped");
  assert.equal((await relay("ping",2,{...risk,stamp:risk.stamp-1})).state,"skipped");
  assert.equal((await relay("ping",2,{...risk,device:11})).state,"skipped");
  assert.equal(posts.length,0);
  assert.equal((await relay("pon",1,onu.rows[0])).state,"sent");
  assert.equal((await relay("ping",2,risk)).state,"sent");
  assert.equal((await relay("rx",5,onu.rows[2])).state,"sent");
  assert.match(posts[0][1].body,/2 subscribers.*splitter fault.*#9/);
  assert.match(posts[1][1].body,/whatsapp/);
  for (const [url,request] of posts){
    assert.equal(url.hostname,"relay.example.org");
    assert.equal(request.redirect,"error");
    assert.match(request.headers["Idempotency-Key"],/^noc-[0-9a-f]{64}$/);
    assert(!/injected|private/.test(request.body));
  }
  sql.exec(`PRAGMA query_only=OFF;
    UPDATE network_router_ping_samples SET received_at=datetime('now','-4 minutes');
    UPDATE network_custom_ping_samples SET received_at=datetime('now','-4 minutes');
    PRAGMA query_only=ON;`);
  assert.equal((await read("ping")).rows.length,0);
  assert.equal((await relay("ping",2,risk)).state,"skipped");
  assert.equal((await relay("ping",2,ping.rows[0])).state,"skipped");
  sql.exec(`PRAGMA query_only=OFF;
    UPDATE network_router_ping_samples SET received_at=datetime('now');
    UPDATE network_custom_ping_samples SET received_at=datetime('now');
    INSERT INTO mikrotik_managed_routers VALUES('other',10);
    PRAGMA query_only=ON;`);
  for(const feed of ["optical","ping"])assert.equal((await read(feed)).rows.length,0,feed+" same POP but different owner");
  assert.equal((await relay("pon",1,onu.rows[0])).state,"skipped");
  assert.equal((await relay("rx",5,onu.rows[2])).state,"skipped");
  assert.equal((await relay("ping",2,risk)).state,"skipped");
  sql.exec(`PRAGMA query_only=OFF;UPDATE mikrotik_managed_routers SET tenant_id='fixture';PRAGMA query_only=ON;`);
  assert.equal((await read("ping")).rows.length,2);
  assert.equal((await read("optical")).rows.length,3);
  sql.exec(`PRAGMA query_only=OFF;INSERT INTO settings VALUES('network.collector.device.inventory.10','0');
    INSERT INTO settings VALUES('network.collector.device.device.23','0'); PRAGMA query_only=ON;`);
  assert.equal((await read("ping")).rows.length,0);
  assert.equal((await read("optical")).rows.length,0);
  assert.equal((await relay("pon",1,onu.rows[0])).state,"skipped");
  assert.equal(posts.length,3);
  console.log("PASS Oracle Smart NOC read-only SQL, POP, freshness, target revision, policy pause and simulated NMS relays");
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>sql.close());
