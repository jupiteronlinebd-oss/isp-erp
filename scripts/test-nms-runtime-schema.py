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

# Execute actual Oracle control functions using a synthetic D1 adapter (no network).
import subprocess
subprocess.run(["node","--input-type=commonjs","-e",r"""
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript"),crypto=require("node:crypto");
const source=fs.readFileSync("app/lib/nms-snmp-secret.server.ts","utf8");
const mod={exports:{}};
const auth={digestHex:async v=>crypto.createHash("sha256").update(v).digest("hex"),safeSecretEqual:(a,b)=>a===b};
new Function("require","module","exports",ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>{assert.equal(n,"./auth.server");return auth},mod,mod.exports);
const {encryptNmsSnmpCredential,oracleSyncAdmin,oracleSyncMachine,oracleRouterAdmin,oracleRouterMachine}=mod.exports;
const kv=new Map(),rows=new Map(),routers=new Map();
function statement(sql,args=[]){
 return {bind(...a){return statement(sql,a)},async first(){
  if(sql.startsWith("SELECT value FROM settings"))return kv.has(args[0])?{value:kv.get(args[0])}:null;
  if(sql.includes("FROM network_devices d LEFT JOIN nms_device_settings"))return rows.get(args[0])||null;
  if(sql.includes("FROM erp_mikrotik_routers r JOIN network_ingest_routers t"))return routers.get(args[0])||null;
  assert.fail(sql);
 },async run(){
  let changes=0;
  if(sql.startsWith("INSERT OR IGNORE INTO settings")){if(!kv.has(args[0])){kv.set(args[0],args[1]);changes=1}}
  else if(sql.startsWith("UPDATE settings SET value=")){if(kv.get(args[1])===args[2]&&(!sql.includes("EXISTS")||kv.get(args[3])===args[4])){kv.set(args[1],args[0]);changes=1}}
  else if(sql.startsWith("INSERT INTO nms_audit_logs")){assert.ok(!JSON.stringify(args).includes("fixture-credential"));changes=1}
  else assert.fail(sql);
  return {meta:{changes}};
 }};
}
const db={prepare:sql=>statement(sql),batch:async xs=>{const r=[];for(const x of xs)r.push(await x.run());return r}};
(async()=>{
 const env={DB:db,NID_ENCRYPTION_KEY:"ab".repeat(32)};
 const ciphertext=await encryptNmsSnmpCredential({community:"fixture-credential"},env.NID_ENCRYPTION_KEY);
 rows.set(7,{id:7,kind:"switch",host:"10.44.0.2",port:161,version:"v2c",mode:"wireguard_snmp",ciphertext,branch_id:1,pop_id:1,status:"unknown",polling_enabled:0});
 rows.set(8,{...rows.get(7),id:8});
 const admin=(op,extra={})=>oracleSyncAdmin(env,1,{operation:op,device_id:7,...extra});
 const key=(await (await admin("oracle_sync_create_key")).json()).oracle_config_token;
 assert.match(key,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify([...kv]).includes(key));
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
 assert.equal((await ra("oracle_router_stage",{...stage,transport:"api"})).status,400);
 assert.equal((await ra("oracle_router_stage",{...stage,source_restriction_confirmed:false})).status,400);
 assert.equal((await ra("oracle_router_stage",stage)).status,200);
 const firstRouter=await (await rm()).json();
 assert.equal(firstRouter.result,"pending");assert.equal(firstRouter.port,2208);assert.equal(firstRouter.credential.password,"fixture-router-pass");
 assert.equal((await rm(4)).status,403);assert.equal((await rm(3,null,"f".repeat(64))).status,401);
 const browser=await (await ra("oracle_router_status")).json();
 assert.equal(browser.state,"pending");assert.equal(browser.credential,undefined);assert.equal(browser.ciphertext,undefined);
 assert.ok(!JSON.stringify([...kv]).includes("fixture-router-pass"));
 const a={revision:firstRouter.revision,result:"passed",reason:"verified"};
 assert.equal((await rm(3,a)).status,200);
 assert.equal((await rm(3,a)).status,200);
 assert.equal((await rm(3,{...a,result:"failed",reason:"tcp_unreachable"})).status,409);
 const passed=await (await rm()).json();assert.equal(passed.result,"passed");assert.equal(passed.credential,undefined);assert.equal(passed.erp_ingest_verified,false);
 assert.equal((await ra("oracle_router_stage",{...stage,host:"1.1.1.1",port:3329})).status,200);
 const moved=await (await rm()).json();assert.equal(moved.port,3329);assert.notEqual(moved.revision,firstRouter.revision);
 assert.equal((await rm(3,a)).status,409);
 routers.get(3).pop_id=2;assert.equal((await rm()).status,403);
 assert.equal((await ra("oracle_router_stage",{...stage,host:"10.1.0.2",transport:"api",private_route_confirmed:true})).status,200);
 assert.equal((await ra("oracle_router_revoke")).status,200);assert.equal((await rm()).status,403);
 console.log("Oracle router candidate encrypted, dynamic IP/port, mapping, stale ACK and revocation checks passed");
})().catch(e=>{console.error(e);process.exitCode=1});
"""],check=True)
