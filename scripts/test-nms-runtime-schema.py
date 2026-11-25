#!/usr/bin/env python3
"""Exercise the additive NMS migration against a minimal SQLite D1 fixture."""
from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]
SQL = (ROOT / "migrations/0144_nms_runtime_schema.sql").read_text(encoding="utf-8")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript(
    """
    CREATE TABLE staff(id INTEGER PRIMARY KEY);
    CREATE TABLE branches(id INTEGER PRIMARY KEY);
    CREATE TABLE pops(id INTEGER PRIMARY KEY);
    CREATE TABLE network_devices(
      id INTEGER PRIMARY KEY, name TEXT NOT NULL,
      branch_id INTEGER REFERENCES branches(id), pop_id INTEGER REFERENCES pops(id)
    );
    CREATE TABLE customers(
      id INTEGER PRIMARY KEY, branch_id INTEGER REFERENCES branches(id),
      pop_id INTEGER REFERENCES pops(id), username TEXT
    );
    CREATE TABLE roles(id INTEGER PRIMARY KEY, role_key TEXT NOT NULL UNIQUE);
    CREATE TABLE permissions(
      id INTEGER PRIMARY KEY, permission_key TEXT NOT NULL UNIQUE,
      module TEXT NOT NULL, action TEXT NOT NULL, description TEXT NOT NULL
    );
    CREATE TABLE role_permissions(
      role_id INTEGER NOT NULL REFERENCES roles(id),
      permission_id INTEGER NOT NULL REFERENCES permissions(id),
      allowed INTEGER NOT NULL, PRIMARY KEY(role_id, permission_id)
    );
    INSERT INTO branches(id) VALUES (1);
    INSERT INTO pops(id) VALUES (2);
    INSERT INTO staff(id) VALUES (3);
    INSERT INTO network_devices(id,name,branch_id,pop_id) VALUES (4,'kept-router',1,2);
    INSERT INTO customers(id,branch_id,pop_id,username) VALUES (5,1,2,'kept-customer');
    INSERT INTO roles(id,role_key) VALUES (1,'admin'),(2,'network_engineer'),(3,'manager'),(4,'support_staff');
    """
)

for _ in range(2):
    db.executescript(SQL)

tables = {
    row[0]
    for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")
}
expected_tables = {
    "nms_device_settings", "nms_agent_registrations", "nms_agent_device_map",
    "nms_ingest_events", "nms_metric_samples", "nms_metric_hourly", "nms_metric_daily",
    "nms_discovered_interfaces", "nms_olt_onus", "nms_olt_onu_previous_snapshots",
    "nms_onu_pppoe_mappings", "nms_splitters", "nms_onu_paths", "nms_alert_rules",
    "nms_alert_events", "nms_audit_logs",
}
require(expected_tables <= tables, f"missing NMS tables: {sorted(expected_tables - tables)}")

def columns(table: str) -> set[str]:
    return {row[1] for row in db.execute(f"PRAGMA table_info({table})")}


require(
    {"snmp_credential_ciphertext", "connection_mode", "polling_enabled"} <= columns("nms_device_settings"),
    "NMS settings schema does not match current agent-config route",
)
require(
    {"client_code", "user_name", "client_name", "ip_address", "olt_port", "olt_label"} <= columns("nms_olt_onus"),
    "NMS ONU detail schema does not match current ingest route",
)
require({"entity_kind", "entity_key"} <= columns("nms_alert_events"), "entity-level alerts are missing")

db.execute(
    "INSERT INTO nms_device_settings(device_id,snmp_credential_ciphertext) VALUES(4,'ciphertext-only')"
)
agent_id = db.execute(
    "INSERT INTO nms_agent_registrations(router_device_id,token_hash) VALUES(4,'hash-1')"
).lastrowid
db.execute("INSERT INTO nms_agent_device_map(agent_id,device_id) VALUES(?,4)", (agent_id,))
db.execute(
    "INSERT INTO nms_ingest_events(event_id,agent_id,event_type,source_timestamp,payload_hash) VALUES('event-1',?,'heartbeat','2026-11-22T00:00:00Z','hash')",
    (agent_id,),
)
db.execute(
    "INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,source_timestamp,agent_id) VALUES(4,'interface','wan1','rx_bps',100,'2026-11-22T00:00:00Z',?)",
    (agent_id,),
)
db.execute(
    "INSERT INTO nms_discovered_interfaces(device_id,if_index,if_name,last_sample_at) VALUES(4,1,'wan1','2026-11-22T00:00:00Z')"
)
onu_id = db.execute(
    "INSERT INTO nms_olt_onus(olt_device_id,pon_port_key,onu_key,status,client_code,user_name,ip_address,olt_port) VALUES(4,'pon1','onu1','online','C1','client','192.0.2.1','1/1')"
).lastrowid
db.execute(
    "INSERT INTO nms_olt_onu_previous_snapshots(onu_id,snapshot_at,snapshot_json) VALUES(?, '2026-11-22T00:00:00Z','{}')",
    (onu_id,),
)
db.execute(
    "INSERT INTO nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence) VALUES(?,5,'kept-customer','manual')",
    (onu_id,),
)
splitter_id = db.execute(
    "INSERT INTO nms_splitters(branch_id,pop_id,parent_olt_device_id,parent_pon_key,name,split_ratio) VALUES(1,2,4,'pon1','splitter-1','1:8')"
).lastrowid
db.execute(
    "INSERT INTO nms_onu_paths(onu_id,leaf_splitter_id) VALUES(?,?)", (onu_id, splitter_id)
)
rule_id = db.execute(
    "INSERT INTO nms_alert_rules(branch_id,pop_id,rule_type) VALUES(1,2,'device_down')"
).lastrowid
db.execute(
    "INSERT INTO nms_alert_events(rule_id,device_id,entity_kind,entity_key,severity,message) VALUES(?,4,'interface','wan1','critical','down')",
    (rule_id,),
)
db.execute(
    "INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id) VALUES(3,'created','nms_splitters','1')"
)

require(db.execute("SELECT name FROM network_devices WHERE id=4").fetchone()[0] == "kept-router", "router inventory changed")
require(db.execute("SELECT username FROM customers WHERE id=5").fetchone()[0] == "kept-customer", "customer data changed")
require(db.execute("SELECT COUNT(*) FROM nms_ingest_events WHERE event_id='event-1'").fetchone()[0] == 1, "event round-trip failed")
require(db.execute("SELECT COUNT(*) FROM nms_alert_events WHERE entity_key='wan1'").fetchone()[0] == 1, "entity alert round-trip failed")
require(db.execute("SELECT COUNT(*) FROM role_permissions").fetchone()[0] > 0, "NMS role permissions were not installed")

try:
    db.execute("INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,source_timestamp) VALUES(4,'invalid','wan1','rx_bps','2026-11-22T00:00:00Z')")
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError("NMS metric entity CHECK constraint did not reject invalid input")

upper_sql = SQL.upper()
require("DROP TABLE" not in upper_sql and "DELETE FROM" not in upper_sql and "TRUNCATE" not in upper_sql, "migration contains destructive SQL")
print("PASS: NMS migration is repeatable, route-compatible, constrained, and preserves existing customer/router rows")


# Existing NMS settings endpoint and encrypted secret store, not a parallel collector.
nms_ui=Path("app/routes/nms.tsx").read_text(encoding="utf-8")
nms_api=Path("app/routes/api.nms.tsx").read_text(encoding="utf-8")
assert 'data-section-key="nms-device-connection-settings"' in nms_ui
assert 'name="auth_password" type="password"' in nms_ui
assert 'name="privacy_password" type="password"' in nms_ui
assert 'name="community" type="password"' in nms_ui
assert 'prompt("SNMPv3 authentication password")' not in nms_ui
assert 'connection_edit:true' in nms_ui
assert 'connection_verified:false,oracle_sync_verified:false' in nms_api
assert 'COALESCE(excluded.snmp_credential_ciphertext,nms_device_settings.snmp_credential_ciphertext)' in nms_api
assert 'Save changed connection settings with polling paused' in nms_api
assert 'Enter read-only credentials for a new host or SNMP version' in nms_api
print("NMS connection editor preserves encrypted credentials and does not claim live sync")

# The machine route is distinct from old router-agent token handling.
secret_source=(ROOT/"app/lib/nms-snmp-secret.server.ts").read_text(encoding="utf-8")
agent_config=(ROOT/"app/routes/api.nms.agent-config.tsx").read_text(encoding="utf-8")
assert 'manageOracleSync:admin(session)' in nms_api
assert 'if(!admin(session))return json({success:false,error:"Administrator permission required for Oracle grants"}' in nms_api
assert 'if(operation?.startsWith("oracle_sync_")){' in nms_api
assert 'if(operation?.startsWith("oracle_router_")){' in nms_api
assert '!admin(session)||!hasPermission(session,"network.mikrotik.manage")' in nms_api
assert 'data-section-key="oracle-config-permission"' in nms_ui
assert 'oracle_sync_revoke' in secret_source and 'oracle_sync_authorize' in secret_source
assert 'token_hash:await digestHex(token)' in secret_source
assert 'c.revision!==g.revision' in secret_source
assert 'g.generation!==reg.generation' in secret_source
assert 'fresh(g.verified_at)' in secret_source
assert 'collector")==="oracle"' in agent_config
assert "nms_agent_registrations WHERE token_hash=?" in agent_config
assert 'nms.oracle.sync.device.v1.' in secret_source
print("PASS Oracle permission and exact-revision config sync contracts (no network)")

# Exercise new pagination and heartbeat SQL with real SQLite, including duplicate links.
import re
manifest_sql=re.search(r'prepare\("(SELECT r\.id,t\.id AS telemetry_router_id,r\.branch_id,r\.pop_id,s\.value AS grant_value[^\"]+)"\)',secret_source).group(1)
heartbeat_sql=re.search(r'prepare\("(INSERT INTO settings\(key,value,updated_at\) SELECT[^\"]+)"\)',secret_source).group(1)
control_db=sqlite3.connect(":memory:")
control_db.executescript("""
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
INSERT INTO settings(key,value) VALUES ('nms.oracle.sync.registration.v1','unchanged-registry');
INSERT INTO erp_mikrotik_routers VALUES (1,1,2,1),(2,1,2,0),(3,1,2,1),(4,1,2,1);
INSERT INTO network_ingest_routers VALUES (10,1,1),(11,1,1),(20,2,1),(30,3,0),(40,4,1);
INSERT INTO settings(key,value) VALUES ('nms.oracle.sync.router.v1.1','candidate-one'),('nms.oracle.sync.router.v1.2','inactive-inventory'),('nms.oracle.sync.router.v1.3','inactive-link');
""")
assert control_db.execute(manifest_sql,("nms.oracle.sync.router.v1.",0)).fetchall()==[(1,10,1,2,"candidate-one")]
assert control_db.execute(manifest_sql,("nms.oracle.sync.router.v1.",1)).fetchall()==[]
assert control_db.execute(heartbeat_sql,("nms.oracle.sync.host.v1","first-heartbeat","nms.oracle.sync.registration.v1","unchanged-registry")).rowcount==1
assert control_db.execute(heartbeat_sql,("nms.oracle.sync.host.v1","later-heartbeat","nms.oracle.sync.registration.v1","unchanged-registry")).rowcount==1
assert control_db.execute(heartbeat_sql,("nms.oracle.sync.host.v1","stale-heartbeat","nms.oracle.sync.registration.v1","replaced-registry")).rowcount==0
assert control_db.execute("SELECT value FROM settings WHERE key='nms.oracle.sync.host.v1'").fetchone()[0]=="later-heartbeat"
assert control_db.execute("SELECT value FROM settings WHERE key='nms.oracle.sync.registration.v1'").fetchone()[0]=="unchanged-registry"
print("PASS bounded active-link manifest and separate generation-guarded heartbeat SQL")

# Execute actual Oracle control functions using a synthetic D1 adapter (no network).
import subprocess
subprocess.run(["node","--input-type=commonjs","-e",r"""
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript"),crypto=require("node:crypto");
const source=fs.readFileSync("app/lib/nms-snmp-secret.server.ts","utf8");
const mod={exports:{}};
const auth={digestHex:async v=>crypto.createHash("sha256").update(v).digest("hex"),safeSecretEqual:(a,b)=>a===b};
const fixtureBundle={schema:1,version:"c".repeat(64),capabilities:["router-api-test"],files:[{name:"oracle-api-ssl-probe.py",sha256:"a".repeat(64),content:"# fixture probe"},{name:"oracle-host-controller.py",sha256:"b".repeat(64),content:"# fixture controller"}]};
new Function("require","module","exports",ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>{if(n==="./auth.server")return auth;assert.equal(n,"./oracle-host-bundle.server");return {getOracleHostBundle:async()=>fixtureBundle}},mod,mod.exports);
const {encryptNmsSnmpCredential,decryptNmsSnmpCredential,oracleSyncAdmin,oracleSyncMachine,oracleRouterAdmin,oracleRouterMachine,withOracleRouterTestStatuses}=mod.exports;
const kv=new Map(),rows=new Map(),routers=new Map(),audits=[];
let lastChanges=0,batchQueue=Promise.resolve();
function statement(sql,args=[]){
 return {bind(...a){return statement(sql,a)},async first(){
  if(sql.startsWith("SELECT value FROM settings"))return kv.has(args[0])?{value:kv.get(args[0])}:null;
  if(sql.includes("FROM network_devices d LEFT JOIN nms_device_settings"))return rows.get(args[0])||null;
  if(sql.includes("FROM erp_mikrotik_routers r JOIN network_ingest_routers t"))return routers.get(args[0])||null;
  assert.fail(sql);
 },async all(){
  if(sql.startsWith("SELECT key,value FROM settings WHERE key IN ("))return {results:args.filter(k=>kv.has(k)).map(key=>({key,value:kv.get(key)}))};
  assert.ok(sql.includes("s.value AS grant_value")&&sql.includes("LIMIT 51"));
  return {results:[...routers.values()].filter(r=>r.id>args[1]&&kv.has(args[0]+r.id)).sort((a,b)=>a.id-b.id).slice(0,51).map(r=>({...r,grant_value:kv.get(args[0]+r.id)}))};
 },async run(){
  let changes=0;
  if(sql.startsWith("INSERT OR IGNORE INTO settings")){if(!kv.has(args[0])){kv.set(args[0],args[1]);changes=1}}
  else if(sql.startsWith("INSERT INTO settings(key,value,updated_at) SELECT")){if(kv.get(args[2])===args[3]){kv.set(args[0],args[1]);changes=1}}
  else if(sql.startsWith("UPDATE settings SET value=")){if(kv.get(args[1])===args[2]&&(!sql.includes("EXISTS")||kv.get(args[3])===args[4])){kv.set(args[1],args[0]);changes=1}}
  else if(sql.startsWith("INSERT INTO nms_audit_logs")){assert.ok(!JSON.stringify(args).includes("fixture-credential"));if(lastChanges===1){audits.push(args);changes=1}}
  else assert.fail(sql);
  lastChanges=changes;
  return {meta:{changes}};
 }};
}
const db={prepare:sql=>statement(sql),batch:xs=>{const result=batchQueue.then(async()=>{const r=[];for(const x of xs)r.push(await x.run());return r});batchQueue=result.then(()=>{},()=>{});return result}};
(async()=>{
 const env={DB:db,NID_ENCRYPTION_KEY:"ab".repeat(32)};
 const ciphertext=await encryptNmsSnmpCredential({community:"fixture-credential"},env.NID_ENCRYPTION_KEY);
 rows.set(7,{id:7,kind:"switch",host:"10.44.0.2",port:161,version:"v2c",mode:"wireguard_snmp",ciphertext,branch_id:1,pop_id:1,status:"unknown",polling_enabled:0});
 rows.set(8,{...rows.get(7),id:8});
 const admin=(op,extra={})=>oracleSyncAdmin(env,1,{operation:op,device_id:7,...extra});
 const globalStatus=()=>oracleSyncAdmin(env,1,{operation:"oracle_sync_status"});
 const initialStatus=await globalStatus();assert.match(initialStatus.headers.get("Cache-Control"),/no-store/);
 assert.deepEqual(await initialStatus.json(),{success:true,registered:false,host:{connected:false,last_seen_at:null,version:null}});
 for(const device_id of [null,0,-1,"7"])assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_status",device_id})).status,400);
 const key=(await (await oracleSyncAdmin(env,1,{operation:"oracle_sync_create_key"})).json()).oracle_config_token;
 assert.match(key,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify([...kv]).includes(key));
 assert.deepEqual(await (await globalStatus()).json(),{success:true,registered:true,host:{connected:false,last_seen_at:null,version:null}});
 const originalRegistration=kv.get("nms.oracle.sync.registration.v1");
 assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_create_key"})).status,409);
 assert.equal(kv.get("nms.oracle.sync.registration.v1"),originalRegistration);
 const scopedStatus=await (await admin("oracle_sync_status")).json();assert.equal(scopedStatus.registered,true);assert.equal(scopedStatus.authorized,false);assert.equal(scopedStatus.configured,false);
 const machine=(id,body,token=key)=>oracleSyncMachine(new Request("https://erp.jupiterbd.net/api/nms/agent-config?collector=oracle&device_id="+id,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})}),env);
 const authorize=()=>admin("oracle_sync_authorize",{expected_sys_name:"fixture",expected_sys_object_id:"1.3.6.1.4.1.99999"});
 assert.equal((await machine(7)).status,403);assert.equal((await authorize()).status,200);
 const first=await (await machine(7)).json();assert.equal(first.approved,false);assert.equal(first.credential.community,"fixture-credential");
 assert.equal((await machine(8)).status,403);assert.equal((await machine(7,null,"f".repeat(64))).status,401);
 assert.equal((await admin("oracle_sync_approve")).status,409);
 assert.equal((await machine(7,{revision:first.revision,result:"passed"})).status,200);
 assert.equal((await admin("oracle_sync_approve")).status,200);
 assert.equal((await (await machine(7)).json()).approved,true);
 assert.equal((await admin("oracle_sync_revoke")).status,200);assert.equal((await machine(7)).status,403);
 assert.equal((await authorize()).status,200);
 const second=await (await machine(7)).json();assert.notEqual(second.revision,first.revision);
 assert.equal((await machine(7,{revision:first.revision,result:"passed"})).status,409);
 assert.equal((await admin("oracle_sync_approve")).status,409);
 rows.get(7).host="10.44.0.3";assert.equal((await machine(7)).status,409);
 assert.equal((await authorize()).status,200);rows.get(7).pop_id=2;assert.equal((await machine(7)).status,409);
 // Both versions remain supported; public v2c and weak v3 are denied.
 const v3={security_name:"fixture-v3",security_level:"authPriv",auth_protocol:"SHA1",privacy_protocol:"AES",auth_password:"fixture-auth-password",privacy_password:"fixture-priv-password"};
 const v3Cipher=await encryptNmsSnmpCredential(v3,env.NID_ENCRYPTION_KEY);
 rows.set(7,{...rows.get(7),host:"8.8.8.8",port:1161,version:"v2c",mode:"direct_snmp",ciphertext});
 assert.equal((await authorize()).status,409);
 rows.set(7,{...rows.get(7),version:"v3",ciphertext:v3Cipher});
 assert.equal((await authorize()).status,200);
 const publicConfig=await (await machine(7)).json();
 assert.equal(publicConfig.version,"v3");assert.equal(publicConfig.port,1161);assert.equal(publicConfig.path_mode,"dst_nat");assert.equal(publicConfig.approved,false);
 assert.equal(publicConfig.credential.security_name,"fixture-v3");
 assert.equal((await admin("oracle_sync_approve")).status,409);
 assert.equal((await machine(7,{revision:publicConfig.revision,result:"passed"})).status,200);
 assert.equal((await admin("oracle_sync_approve")).status,200);
 rows.get(7).port=2161;assert.equal((await machine(7)).status,409);
 rows.set(7,{...rows.get(7),host:"10.44.0.2",mode:"wireguard_snmp"});
 assert.equal((await authorize()).status,200);assert.equal((await (await machine(7)).json()).path_mode,"private");
 rows.get(7).ciphertext=await encryptNmsSnmpCredential({...v3,security_level:"authNoPriv"},env.NID_ENCRYPTION_KEY);
 assert.equal((await authorize()).status,409);
 assert.ok(!JSON.stringify([...kv]).includes("fixture-credential"));
 assert.ok(!JSON.stringify([...kv]).includes("fixture-auth-password"));
 console.log("Oracle machine/admin behavioral tests: scope, revoke, reauthorization replay, settings changes and approval gate passed");
 // Real router control functions, separate exact-ID test candidate and mapping.
 routers.set(3,{id:3,telemetry_router_id:30,branch_id:1,pop_id:1});
 const ra=(op,extra={})=>oracleRouterAdmin(env,1,{operation:op,router_id:3,...extra});
 const rm=(id=3,body,token=key)=>oracleRouterMachine(new Request("https://erp.example.net/api/nms/agent-config?collector=oracle-router&router_id="+id,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})}),env);
 const stage={host:"8.8.8.8",port:2208,transport:"api-ssl",expected_routerboard_serial:"TEST-SERIAL",username:"fixture-router-user",password:"fixture-router-pass",read_only_confirmed:true,source_restriction_confirmed:true};
 assert.equal((await rm()).status,403);
 const plainPublic=await ra("oracle_router_stage",{...stage,transport:"api"});
 assert.equal(plainPublic.status,400);assert.match((await plainPublic.json()).error,/credentials unencrypted/);
 const unconfirmedPublic=await ra("oracle_router_stage",{...stage,source_restriction_confirmed:false});
 assert.equal(unconfirmedPublic.status,400);assert.match((await unconfirmedPublic.json()).error,/source-restricted access/);
 const invalidPort=await ra("oracle_router_stage",{...stage,port:65536});
 assert.equal(invalidPort.status,400);assert.match((await invalidPort.json()).error,/between 1 and 65535/);
 const unconfirmedPrivate=await ra("oracle_router_stage",{...stage,host:"10.1.0.2",transport:"api",private_route_confirmed:false});
 assert.equal(unconfirmedPrivate.status,400);assert.match((await unconfirmedPrivate.json()).error,/protected private route/);
 // Public plain API is an explicit read-only candidate, not active monitoring.
 const publicPlain={...stage,transport:"api",host:"1.1.1.1",port:4011,public_plain_api_confirmed:true};
 assert.equal((await ra("oracle_router_stage",{...publicPlain,source_restriction_confirmed:false})).status,400);
 assert.equal((await ra("oracle_router_stage",publicPlain)).status,200);
 const publicCandidate=await (await rm()).json();
 assert.equal(publicCandidate.host,"1.1.1.1");assert.equal(publicCandidate.port,4011);
 assert.equal(publicCandidate.transport,"api");assert.equal(publicCandidate.access_mode,"dst_nat");
 assert.equal(publicCandidate.public_plain_api_confirmed,true);assert.equal(publicCandidate.source_restriction_confirmed,true);
 assert.equal(publicCandidate.collection_active,false);assert.equal(publicCandidate.erp_ingest_verified,false);
 const storedPlain=kv.get("nms.oracle.sync.router.v1.3");
 kv.set("nms.oracle.sync.router.v1.3",JSON.stringify({...JSON.parse(storedPlain),public_plain_api_confirmed:false}));
 assert.equal((await rm()).status,403);
 kv.set("nms.oracle.sync.router.v1.3",storedPlain);
 assert.equal((await ra("oracle_router_stage",stage)).status,200);
 // Existing exact revision can retain encrypted credentials; changed endpoints,
 // changed identity pins, changed usernames and stale revisions require new credentials.
 const savedBeforeEdit=await (await rm()).json();
 const blank={...stage,username:"",password:"",expected_revision:savedBeforeEdit.revision};
 assert.equal((await ra("oracle_router_stage",{...blank,host:"1.1.1.1"})).status,400);
 assert.equal((await ra("oracle_router_stage",{...blank,port:3329})).status,400);
 assert.equal((await ra("oracle_router_stage",{...blank,expected_routerboard_serial:"OTHER-SERIAL"})).status,400);
 assert.equal((await ra("oracle_router_stage",{...blank,username:"different-user"})).status,400);
 assert.equal((await ra("oracle_router_stage",{...blank,expected_revision:"f".repeat(64)})).status,409);
 assert.equal((await ra("oracle_router_stage",{...blank,expected_revision:undefined})).status,400);
 assert.equal((await ra("oracle_router_stage",{...blank,expected_routerboard_serial:null})).status,200);
 const retained=await (await rm()).json();
 assert.notEqual(retained.revision,savedBeforeEdit.revision);
 assert.equal(retained.credential.username,"fixture-router-user");
 assert.equal(retained.credential.password,"fixture-router-pass");
 assert.equal(retained.expected_routerboard_serial,"TEST-SERIAL");
 assert.equal((await ra("oracle_router_stage",{...blank,expected_revision:retained.revision,password:"fixture-new-pass"})).status,200);
 const rotated=await (await rm()).json();
 assert.equal(rotated.credential.username,"fixture-router-user");
 assert.equal(rotated.credential.password,"fixture-new-pass");
 const retainedBrowser=await (await ra("oracle_router_status")).json();
 assert.equal(retainedBrowser.credential,undefined);
 assert.ok(!JSON.stringify(retainedBrowser).includes("fixture-new-pass"));
 assert.equal((await ra("oracle_router_stage",stage)).status,200);
 const firstRouter=await (await rm()).json();
 assert.equal(firstRouter.result,"pending");assert.equal(firstRouter.port,2208);assert.equal(firstRouter.credential.password,"fixture-router-pass");assert.equal(firstRouter.expected_routerboard_serial,"TEST-SERIAL");
 assert.equal((await rm(4)).status,403);assert.equal((await rm(3,null,"f".repeat(64))).status,401);
 const browser=await (await ra("oracle_router_status")).json();
 assert.equal(browser.state,"pending");assert.equal(browser.credentials_saved,true);assert.equal(browser.credential,undefined);assert.equal(browser.ciphertext,undefined);assert.equal(browser.serial_verification,"not_tested");
 assert.ok(!JSON.stringify([...kv]).includes("fixture-router-pass"));
 const a={revision:firstRouter.revision,result:"passed",reason:"verified"};
 assert.equal((await rm(3,a)).status,200);
 assert.equal((await rm(3,a)).status,200);
 assert.equal((await rm(3,{...a,result:"failed",reason:"tcp_unreachable"})).status,409);
 const passed=await (await rm()).json();assert.equal(passed.result,"passed");assert.equal(passed.credential,undefined);assert.equal(passed.erp_ingest_verified,false);
 assert.equal((await (await ra("oracle_router_status")).json()).serial_verification,"matched");
 const inventory=[{...routers.get(3),is_active:1},{id:8,telemetry_router_id:80,branch_id:2,pop_id:2,is_active:1}];
 let statusRows=await withOracleRouterTestStatuses(db,inventory,true);
 assert.equal(statusRows[0].oracle_test.state,"passed");
 assert.equal(statusRows[0].oracle_test.port,2208);
 assert.equal(statusRows[0].oracle_test.transport,"api-ssl");
 assert.equal(statusRows[1].oracle_test.state,"not_configured");
 for(const field of ["ciphertext","credential","revision","generation","binding","token_hash"])assert.equal(statusRows[0].oracle_test[field],undefined);
 assert.ok(!JSON.stringify(statusRows).includes("fixture-router-pass"));
 statusRows=await withOracleRouterTestStatuses({prepare(){assert.fail("Restricted view must not read grants")}},inventory,false);
 assert.ok(statusRows.every(row=>row.oracle_test.state==="restricted"));
 statusRows=await withOracleRouterTestStatuses(db,[{...inventory[0],pop_id:999}],true);
 assert.deepEqual(statusRows[0].oracle_test,{state:"stale_or_revoked"});
 statusRows=await withOracleRouterTestStatuses({prepare(){throw Error("D1 unavailable")}},inventory,true);
 assert.ok(statusRows.every(row=>row.oracle_test.state==="unavailable"));
 assert.equal((await ra("oracle_router_stage",{...stage,host:"1.1.1.1",port:3329})).status,200);
 statusRows=await withOracleRouterTestStatuses(db,inventory,true);
 assert.equal(statusRows[0].oracle_test.state,"pending");
 assert.equal(statusRows[0].oracle_test.port,3329);
 const moved=await (await rm()).json();assert.equal(moved.port,3329);assert.notEqual(moved.revision,firstRouter.revision);
 assert.equal((await rm(3,a)).status,409);
 routers.get(3).pop_id=2;assert.equal((await rm()).status,403);
 assert.equal((await ra("oracle_router_stage",{...stage,host:"10.1.0.2",transport:"api",private_route_confirmed:true})).status,200);
 assert.equal((await ra("oracle_router_revoke")).status,200);assert.equal((await rm()).status,403);
 console.log("Oracle router candidate encrypted, dynamic IP/port, mapping, stale ACK and revocation checks passed");
 // Serial is optional for connection tests; omitted identity cannot be claimed matched.
 const {expected_routerboard_serial:omittedSerial,...withoutSerial}=stage;
 let unpinned;
 for(const candidate of [withoutSerial,...[null,""," \t "].map(serial=>({...stage,expected_routerboard_serial:serial}))]){
  assert.equal((await ra("oracle_router_stage",candidate)).status,200);
  unpinned=await (await rm()).json();assert.equal(unpinned.expected_routerboard_serial,null);
  assert.equal(JSON.parse(kv.get("nms.oracle.sync.router.v1.3")).expected_routerboard_serial,null);
  assert.equal((await (await ra("oracle_router_status")).json()).serial_verification,"not_tested");
  assert.equal((await rm(3,{revision:unpinned.revision,result:"passed",reason:"verified"})).status,200);
  const status=await (await ra("oracle_router_status")).json();
  assert.equal(status.state,"passed");assert.equal(status.serial_verification,"not_checked");
  assert.equal(status.collection_active,false);assert.equal(status.erp_ingest_verified,false);
  assert.equal((await (await rm()).json()).credential,undefined);
 }
 for(const serial of ["X","bad serial","TEST/BOARD",42,false,{}]){
  assert.equal((await ra("oracle_router_stage",{...stage,expected_routerboard_serial:serial})).status,400);
  assert.equal((await (await ra("oracle_router_status")).json()).revision,unpinned.revision);
 }
 assert.equal((await ra("oracle_router_stage",{...withoutSerial,transport:"api"})).status,400);
 assert.equal((await ra("oracle_router_stage",stage)).status,200);
 const repinned=await (await rm()).json();assert.equal(repinned.expected_routerboard_serial,"TEST-SERIAL");assert.notEqual(repinned.revision,unpinned.revision);
 assert.equal((await rm(3,{revision:unpinned.revision,result:"passed",reason:"verified"})).status,409);
 assert.equal((await rm(3,{revision:repinned.revision,result:"passed",reason:"verified"})).status,200);
 assert.equal((await (await ra("oracle_router_status")).json()).serial_verification,"matched");
 assert.equal((await ra("oracle_router_stage",withoutSerial)).status,200);
 const removed=await (await rm()).json();assert.notEqual(removed.revision,repinned.revision);
 assert.equal((await rm(3,{revision:repinned.revision,result:"passed",reason:"verified"})).status,409);
 // Legacy stored absence normalizes to null; malformed stored pins stay unavailable.
 const routerKey="nms.oracle.sync.router.v1.3",stored=JSON.parse(kv.get(routerKey));
 delete stored.expected_routerboard_serial;kv.set(routerKey,JSON.stringify(stored));
 assert.equal((await (await rm()).json()).expected_routerboard_serial,null);
 kv.set(routerKey,JSON.stringify({...stored,expected_routerboard_serial:"bad serial"}));assert.equal((await rm()).status,403);
 kv.set(routerKey,JSON.stringify(stored));
 assert.equal((await rm(3,{revision:removed.revision,result:"failed",reason:"tcp_unreachable"})).status,200);
 assert.equal((await (await ra("oracle_router_status")).json()).serial_verification,"not_tested");
 const privateUnpinned={...withoutSerial,host:"10.1.0.2",port:8728,transport:"api"};
 assert.equal((await ra("oracle_router_stage",privateUnpinned)).status,400);
 assert.equal((await ra("oracle_router_stage",{...privateUnpinned,private_route_confirmed:true})).status,200);
 const privateTest=await (await rm()).json();assert.equal(privateTest.expected_routerboard_serial,null);assert.equal(privateTest.transport,"api");
 assert.equal((await rm(3,{revision:privateTest.revision,result:"passed",reason:"verified"})).status,200);
 assert.equal((await (await ra("oracle_router_status")).json()).serial_verification,"not_checked");
 console.log("Oracle optional serial normalization, supplied-pin validation, honest status and stale ACK checks passed");
 // First ordinary save sets up the existing global registry, only after validation.
 const registrationKey="nms.oracle.sync.registration.v1";
 kv.delete(registrationKey);
 assert.equal((await ra("oracle_router_stage",{...withoutSerial,transport:"api"})).status,400);
 assert.equal(kv.has(registrationKey),false);
 assert.equal((await oracleRouterAdmin({...env,NID_ENCRYPTION_KEY:undefined},1,{operation:"oracle_router_stage",router_id:3,...withoutSerial})).status,503);
 assert.equal(kv.has(registrationKey),false);
 kv.set(registrationKey,"malformed-existing-registration");
 assert.equal((await ra("oracle_router_stage",withoutSerial)).status,409);
 assert.equal(kv.get(registrationKey),"malformed-existing-registration");
 assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_installer"})).status,409);
 kv.delete(registrationKey);
 routers.set(4,{id:4,telemetry_router_id:40,branch_id:1,pop_id:2});
 const keyAudits=()=>audits.filter(a=>a[1]==="oracle_sync_create_key").length;
 const beforeSetupAudits=keyAudits();
 const initialized=await Promise.all([ra("oracle_router_stage",withoutSerial),oracleRouterAdmin(env,1,{operation:"oracle_router_stage",router_id:4,...withoutSerial})]);
 assert.deepEqual(initialized.map(r=>r.status),[200,200]);
 const automaticRaw=kv.get(registrationKey),automatic=JSON.parse(automaticRaw);
 assert.equal(keyAudits(),beforeSetupAudits+1);
 assert.ok(automatic.token_ciphertext.startsWith("nms1."));
 assert.equal(JSON.parse(kv.get("nms.oracle.sync.router.v1.3")).generation,automatic.generation);
 assert.equal(JSON.parse(kv.get("nms.oracle.sync.router.v1.4")).generation,automatic.generation);
 for(const response of initialized){const safe=await response.json();assert.equal(safe.registered,true);assert.equal(safe.oracle_key,undefined);assert.equal(safe.oracle_config_token,undefined);assert.equal(safe.token_hash,undefined);assert.equal(safe.token_ciphertext,undefined)}
 const bootstrap=()=>oracleSyncAdmin(env,1,{operation:"oracle_sync_installer"});
 const download=await bootstrap();assert.equal(download.status,200);assert.match(download.headers.get("Cache-Control"),/no-store/);
 const installer=(await download.json()).installer,automaticToken=installer.oracle_key;
 assert.match(automaticToken,/^[a-f0-9]{64}$/);assert.equal(installer.key_from_existing_host_required,false);
 assert.equal(automatic.token_hash,await auth.digestHex(automaticToken));
 assert.equal((await decryptNmsSnmpCredential(automatic.token_ciphertext,env.NID_ENCRYPTION_KEY)).oracle_config_token,automaticToken);
 assert.equal((await rm(3,undefined,automaticToken)).status,200);
 assert.equal((await (await bootstrap()).json()).installer.oracle_key,automaticToken);
 assert.equal((await ra("oracle_router_stage",withoutSerial)).status,200);
 assert.equal(kv.get(registrationKey),automaticRaw);assert.equal(keyAudits(),beforeSetupAudits+1);
 assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_create_key"})).status,409);
 for(const safe of [await (await globalStatus()).json(),await (await ra("oracle_router_status")).json(),audits,[...kv]]){
  const text=JSON.stringify(safe);assert.ok(!text.includes(automaticToken));assert.ok(!text.includes("fixture-router-pass"));
 }
 // Hash-only installations remain usable without rotating or inventing a key.
 const {token_ciphertext:encryptedKey,...legacy}=automatic,legacyRaw=JSON.stringify(legacy);
 kv.set(registrationKey,legacyRaw);
 const legacyInstaller=(await (await bootstrap()).json()).installer;
 assert.equal(legacyInstaller.oracle_key,null);assert.equal(legacyInstaller.key_from_existing_host_required,true);
 assert.equal((await rm(3,undefined,automaticToken)).status,200);
 assert.equal((await ra("oracle_router_stage",withoutSerial)).status,200);
 assert.equal(kv.get(registrationKey),legacyRaw);
 // Recovery fails closed for damaged ciphertext or a key whose hash does not match.
 for(const token_ciphertext of ["nms1.invalid.ciphertext",await encryptNmsSnmpCredential({oracle_config_token:"e".repeat(64)},env.NID_ENCRYPTION_KEY)]){
  const damaged=JSON.stringify({...automatic,token_ciphertext});kv.set(registrationKey,damaged);
  const rejected=await bootstrap();assert.equal(rejected.status,503);assert.equal((await rejected.json()).installer,undefined);
  assert.equal(kv.get(registrationKey),damaged);assert.equal((await rm(3,undefined,automaticToken)).status,200);
 }
 kv.delete(registrationKey);
 const noWrappingKey={...env,NID_ENCRYPTION_KEY:undefined};
 assert.equal((await oracleSyncAdmin(noWrappingKey,1,{operation:"oracle_sync_installer"})).status,503);assert.equal(kv.has(registrationKey),false);
 const oldCreate=await oracleSyncAdmin(noWrappingKey,1,{operation:"oracle_sync_create_key"});assert.equal(oldCreate.status,200);
 assert.equal(JSON.parse(kv.get(registrationKey)).token_ciphertext,undefined);
 assert.equal((await oracleSyncAdmin(noWrappingKey,1,{operation:"oracle_sync_create_key"})).status,409);
 assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_replace_key"})).status,400);
 const oldGeneration=JSON.parse(kv.get(registrationKey)).generation;
 assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_replace_key",confirm_replace:true})).status,200);
 assert.notEqual(JSON.parse(kv.get(registrationKey)).generation,oldGeneration);
 assert.ok(JSON.parse(kv.get(registrationKey)).token_ciphertext.startsWith("nms1."));
 // A one-time host setup can also initialize before the first router exists.
 kv.delete(registrationKey);
 const initialHost=await bootstrap();assert.equal(initialHost.status,200);
 const hostToken=(await initialHost.json()).installer.oracle_key;
 assert.equal((await (await bootstrap()).json()).installer.oracle_key,hostToken);
 console.log("Oracle automatic global initialization, concurrent reuse, protected installer download, legacy recovery and no-rotation checks passed");
 // SNI follows the candidate revision; omission uses normal IP certificate checks.
 for(const tls_server_name of [undefined,null,""," \t "]){
  assert.equal((await ra("oracle_router_stage",{...withoutSerial,tls_server_name})).status,200);
  assert.equal((await (await rm(3,undefined,hostToken)).json()).tls_server_name,null);
 }
 assert.equal((await ra("oracle_router_stage",{...withoutSerial,tls_server_name:"router.example.net"})).status,200);
 const namedTls=await (await rm(3,undefined,hostToken)).json();assert.equal(namedTls.tls_server_name,"router.example.net");
 assert.equal((await (await ra("oracle_router_status")).json()).tls_server_name,undefined);
 assert.equal((await ra("oracle_router_stage",{...withoutSerial,tls_server_name:"router2.example.net"})).status,200);
 const changedTls=await (await rm(3,undefined,hostToken)).json();assert.notEqual(changedTls.revision,namedTls.revision);
 assert.equal((await rm(3,{revision:namedTls.revision,result:"passed",reason:"verified"},hostToken)).status,409);
 for(const tls_server_name of ["localhost","bad/name","-router.example.net","router..net","x".repeat(64)+".example.net",42,false]){
  assert.equal((await ra("oracle_router_stage",{...withoutSerial,tls_server_name})).status,400);
  assert.equal((await (await rm(3,undefined,hostToken)).json()).revision,changedTls.revision);
 }
 assert.equal((await ra("oracle_router_stage",{...privateUnpinned,private_route_confirmed:true,tls_server_name:"router.example.net"})).status,400);
 const tlsStored=kv.get(routerKey),legacyTls=JSON.parse(tlsStored);delete legacyTls.tls_server_name;
 kv.set(routerKey,JSON.stringify(legacyTls));assert.equal((await (await rm(3,undefined,hostToken)).json()).tls_server_name,null);
 kv.set(routerKey,JSON.stringify({...legacyTls,tls_server_name:"bad/name"}));assert.equal((await rm(3,undefined,hostToken)).status,403);
 kv.set(routerKey,tlsStored);
 // Discovery lists only authorized current active links, bounded across pages.
 const hostRequest=(query,token=hostToken,method="GET")=>oracleRouterMachine(new Request("https://erp.example.net/api/nms/agent-config?collector=oracle-router&"+query,{method,headers:{Authorization:"Bearer "+token}}),env);
 assert.equal((await hostRequest("host_manifest=1","f".repeat(64))).status,401);
 assert.equal((await hostRequest("host_bundle=1","f".repeat(64))).status,401);
 assert.equal((await hostRequest("host_manifest=1",hostToken,"POST")).status,405);
 assert.equal((await hostRequest("host_bundle=1",hostToken,"POST")).status,405);
 for(const query of ["host_manifest=1&host_bundle=1","host_manifest=1&router_id=3","host_manifest=1&cursor=-1","host_manifest=1&cursor=no","host_manifest=1&cursor=9007199254740992","host_manifest=1&controller_version=unknown"]){assert.equal((await hostRequest(query)).status,400)}
 const hostBundle=await hostRequest("host_bundle=1&path=/etc/passwd&url=https://untrusted.invalid");
 assert.match(hostBundle.headers.get("Cache-Control"),/no-store/);assert.deepEqual(await hostBundle.json(),{success:true,bundle:fixtureBundle});
 const goodGrant=JSON.parse(kv.get(routerKey));
 const putCandidate=(id,patch={})=>{const row={id,telemetry_router_id:id*10,branch_id:1,pop_id:2};routers.set(id,row);kv.set("nms.oracle.sync.router.v1."+id,JSON.stringify({...goodGrant,binding:JSON.stringify([id,row.telemetry_router_id,row.branch_id,row.pop_id]),...patch}))};
 putCandidate(4,{binding:"stale-mapping"});putCandidate(5,{revoked:true,generation:"invalid"});putCandidate(6,{generation:"d".repeat(64)});putCandidate(7,{expected_routerboard_serial:"bad serial"});putCandidate(8,{tls_server_name:"bad/name"});
 for(let id=10;id<=62;id++)putCandidate(id);
 // A grant without an active inventory/telemetry link must never be listed.
 kv.set("nms.oracle.sync.router.v1.9",JSON.stringify({...goodGrant,binding:"unlinked"}));
 const beforeHeartbeat=kv.get(registrationKey),manifestVersion=fixtureBundle.version;
 const firstPageResponse=await hostRequest("host_manifest=1&controller_version="+manifestVersion);
 assert.equal(firstPageResponse.status,200);assert.match(firstPageResponse.headers.get("Cache-Control"),/no-store/);
 const firstPage=await firstPageResponse.json();assert.ok(firstPage.routers.length<=50);assert.ok(Number.isSafeInteger(firstPage.next_cursor));
 assert.equal(firstPage.generation,JSON.parse(beforeHeartbeat).generation);assert.equal(firstPage.version,manifestVersion);assert.deepEqual(firstPage.capabilities,["router-api-test"]);
 assert.equal(firstPage.collection_active,false);assert.equal(firstPage.erp_ingest_verified,false);
 const secondPage=await (await hostRequest("host_manifest=1&cursor="+firstPage.next_cursor+"&controller_version="+manifestVersion)).json();
 assert.equal(secondPage.next_cursor,null);
 const listed=[...firstPage.routers,...secondPage.routers];assert.deepEqual(listed.map(r=>r.router_id),[3,...Array.from({length:53},(_,i)=>i+10)]);
 assert.equal(listed[0].tls_server_name,"router2.example.net");assert.equal(listed[0].expected_routerboard_serial,null);
 for(const item of listed){assert.deepEqual(Object.keys(item).sort(),["router_id","telemetry_router_id","revision","result","host","port","transport","access_mode","expected_routerboard_serial","tls_server_name"].sort())}
 assert.equal(kv.get(registrationKey),beforeHeartbeat);
 const connected=(await (await globalStatus()).json()).host;assert.equal(connected.connected,true);assert.equal(connected.version,manifestVersion);assert.ok(Number.isFinite(Date.parse(connected.last_seen_at)));
 const heartbeatKey="nms.oracle.sync.host.v1",heartbeat=JSON.parse(kv.get(heartbeatKey));
 kv.set(heartbeatKey,JSON.stringify({...heartbeat,last_seen_at:new Date(Date.now()-20*60_000).toISOString()}));
 assert.equal((await (await globalStatus()).json()).host.connected,false);
 kv.set(heartbeatKey,JSON.stringify(heartbeat));
 // A host check-in changes no registry/grant raw value and cannot break a valid ACK.
 assert.equal((await rm(3,{revision:changedTls.revision,result:"passed",reason:"verified"},hostToken)).status,200);
 assert.equal((await (await rm(3,undefined,hostToken)).json()).credential,undefined);
 assert.ok(!JSON.stringify([firstPage,secondPage,connected,audits]).includes(hostToken));
 assert.ok(!JSON.stringify([firstPage,secondPage,connected,audits]).includes("fixture-router-pass"));
 // Execute the existing API action to verify the installer inherits its guards.
 const routeMod={exports:{}};let routeSession=null,sameOrigin=true;
 const routeAuth={...auth,getStaffSession:async()=>routeSession,hasPermission:(s,p)=>(s.permissions||[]).includes(p),isSameOrigin:()=>sameOrigin};
 new Function("require","module","exports",ts.transpileModule(fs.readFileSync("app/routes/api.nms.tsx","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>{
  if(n==="../lib/auth.server")return routeAuth;if(n==="../lib/nms-snmp-secret.server")return mod.exports;
  assert.ok(["../lib/customer-branch-scope.server","../lib/online-client-monitoring.server","../lib/verified-customer-onu.server"].includes(n));return {};
 },routeMod,routeMod.exports);
 const routeCall=body=>routeMod.exports.action({request:new Request("https://erp.example.net/api/nms",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),context:{cloudflare:{env}}});
 const bootstrapBody={operation:"oracle_sync_installer"},guardedRegistry=kv.get(registrationKey);
 assert.equal((await routeCall(bootstrapBody)).status,401);
 routeSession={staffId:1,role:"network_engineer",permissions:["network.mikrotik.manage"]};assert.equal((await routeCall(bootstrapBody)).status,403);
 routeSession={staffId:1,role:"admin",permissions:[]};sameOrigin=false;assert.equal((await routeCall(bootstrapBody)).status,403);
 sameOrigin=true;assert.equal((await routeCall({operation:"oracle_router_stage",router_id:3,...withoutSerial})).status,403);
 assert.equal(kv.get(registrationKey),guardedRegistry);
 assert.equal((await routeCall(bootstrapBody)).status,200);assert.equal(kv.get(registrationKey),guardedRegistry);
 assert.equal((await oracleSyncAdmin(env,1,{operation:"oracle_sync_replace_key",confirm_replace:true})).status,200);
 assert.equal((await hostRequest("host_manifest=1")).status,401);
 assert.deepEqual((await (await globalStatus()).json()).host,{connected:false,last_seen_at:null,version:null});
 console.log("Oracle global host discovery pagination, fixed bundle auth, heartbeat/ACK isolation, TLS binding and API permission checks passed");
})().catch(e=>{console.error(e);process.exitCode=1});
"""],check=True)
