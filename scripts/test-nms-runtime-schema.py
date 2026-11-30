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
# Exercise the exact alert SELECT and existing scope on the real isolated migration.
# NULL-device (including deleted-device) events have no current scoped device.
import re
alert_scope = re.search(r'const restricted=!admin\(session\), scope="([^"]+)";', nms_api).group(1)
alert_select = re.search(r'prepare\(`(SELECT e.id,e.severity,CASE WHEN .*?FROM nms_alert_events.*?)`\)', nms_api).group(1).replace("${scope}", alert_scope)
db.execute("SAVEPOINT alert_scope_fixture")
db.execute("CREATE TABLE staff_branch_scopes(staff_id INTEGER, branch_id INTEGER, pop_id INTEGER)")
db.execute("INSERT INTO staff_branch_scopes VALUES(3,1,2)")
db.execute("INSERT INTO pops(id) VALUES(9)")
db.execute("INSERT INTO network_devices(id,name,branch_id,pop_id) VALUES(9,'other-pop',1,9),(10,'removed-device',1,2)")
db.execute("INSERT INTO nms_alert_events(rule_id,device_id,severity,message) VALUES(NULL,NULL,'critical','fixture global diagnostic'),(?,9,'warning','fixture other pop'),(?,10,'critical','fixture removed diagnostic'),(NULL,4,'warning','fixture unknown diagnostic')", (rule_id,rule_id))
db.execute("DELETE FROM network_devices WHERE id=10")
def alerts(raw, unrestricted, staff):
    return db.execute(alert_select, (raw, unrestricted, staff)).fetchall()
restricted_alerts = alerts(0,0,3)
require(len(restricted_alerts)==2, "restricted alerts included unassigned or other-POP events")
require({row[2] for row in restricted_alerts}=={"Device connection alert","Network alert"}, "operational alert text leaks diagnostics")
require(all(row[5]=="kept-router" for row in restricted_alerts), "restricted alert lost device scope")
require(alerts(0,0,99)==[], "unassigned staff received alerts")
require({row[2] for row in alerts(1,0,3)}=={"down","fixture unknown diagnostic"}, "authorized technical scoped alerts changed")
require(len(alerts(0,1,3))==5 and all("fixture" not in row[2] for row in alerts(0,1,3)), "admin operations exposed technical alert text or lost history")
require(len(alerts(1,1,3))==5, "admin technical alert history changed")
require("fixture removed diagnostic" in {row[2] for row in alerts(1,1,3)}, "deleted-device history was lost")
db.execute("ROLLBACK TO alert_scope_fixture")
db.execute("RELEASE alert_scope_fixture")
assert 'data-section-key="nms-device-connection-settings"' in nms_ui
# One settings entry; review and existing active editor cannot mount together.
assert nms_ui.count('data-section-key="nms-device-connection-settings"') == 1
assert nms_ui.count('<UnifiedPathSettings ') == 1
assert 'connectionView==="review"?<UnifiedPathSettings' in nms_ui
assert 'canManage={true}/>:<form onSubmit={submit}' in nms_ui
assert 'useState<"active"|"review">("active")' in nms_ui
assert 'data-section-key="nms-unified-connection-paths"' not in nms_ui
assert 'selectedDevice&&!selectedIsMikroTik&&<DeviceConnectionSettings' in nms_ui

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
assert 'manageOracleHost:admin(session)' in nms_api
assert 'manageOracleGrant:oracleGrantManage(session)' in nms_api
assert 'approveOracleCollection:oracleGrantApprove(session)' in nms_api
assert 'canManageHost&&key&&' in nms_ui
assert 'Network Collector · Configuration Sync' in nms_ui
assert 'collectorDisplayText(notice)' in nms_ui
assert 'clipboard.writeText("JUPITER_ORACLE_CONFIG_TOKEN")' in nms_ui
assert 'canManageHost&&(!status.registered?' in nms_ui
assert 'canManageGrant&&status.configured&&' in nms_ui
assert 'canApprove&&<button' in nms_ui
# New permissions must be selectable but no existing role receives them by default.
before_permissions=db.execute("SELECT COUNT(*) FROM role_permissions").fetchone()[0]
oracle_permissions=(ROOT/"migrations/0163_oracle_device_grant_permissions.sql").read_text(encoding="utf-8")
for _ in range(2): db.executescript(oracle_permissions)
assert db.execute("SELECT COUNT(*) FROM permissions WHERE permission_key IN ('network.nms.oracle.grants.manage','network.nms.oracle.collection.approve')").fetchone()[0]==2
assert db.execute("SELECT COUNT(*) FROM role_permissions").fetchone()[0]==before_permissions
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
const scopes=new Map();
let beforeScopedWrite=null,beforeDeviceAck=null,beforeManagementWrite=null,beforeSnapshotRead=null,beforeRouterAck=null;
function inScope(staff,id,branch,pop,kind){
 const row=rows.get(id),scope=scopes.get(staff);
 return !!row&&!!scope&&row.branch_id===scope.branch&&(scope.pop===null||row.pop_id===scope.pop)&&
  (branch===undefined||(row.branch_id===branch&&row.pop_id===pop&&row.kind===kind));
}
let lastChanges=0,batchQueue=Promise.resolve();
function statement(sql,args=[]){
 return {bind(...a){return statement(sql,a)},async first(){
  if(sql.startsWith("SELECT 1 AS current_snapshot WHERE ")){
   if(beforeSnapshotRead){const cb=beforeSnapshotRead;beforeSnapshotRead=null;cb()}
   if(kv.get(args[0])!==args[1]||kv.get(args[2])!==args[3])return null;
   if(sql.includes("FROM network_devices d LEFT JOIN nms_device_settings")){
    const row=rows.get(args[4]);return row&&[row.id,row.kind,row.host,row.port,row.version,row.mode,row.ciphertext,row.branch_id,row.pop_id,row.status,row.polling_enabled].every((v,i)=>v===args[4+i])?{current_snapshot:1}:null;
   }
   assert.ok(sql.includes("SELECT min(t2.id)"));
   const row=routers.get(args[4]);
   return row&&[row.id,row.telemetry_router_id,row.branch_id,row.pop_id].every((v,i)=>v===args[4+i])?{current_snapshot:1}:null;
  }
  if(sql.startsWith("SELECT value FROM settings"))return kv.has(args[0])?{value:kv.get(args[0])}:null;
  if(sql.includes("FROM network_devices d LEFT JOIN nms_device_settings"))return (!sql.includes("staff_branch_scopes")||inScope(args[1],args[0]))?(rows.has(args[0])?{...rows.get(args[0])}:null):null;
  if(sql.includes("FROM erp_mikrotik_routers r JOIN network_ingest_routers t"))return routers.get(args[0])||null;
  assert.fail(sql);
 },async all(){
  if(sql.startsWith("SELECT key,value FROM settings WHERE key IN ("))return {results:args.filter(k=>kv.has(k)).map(key=>({key,value:kv.get(key)}))};
  assert.ok(sql.includes("s.value AS grant_value")&&sql.includes("LIMIT 51"));
  return {results:[...routers.values()].filter(r=>r.id>args[1]&&kv.has(args[0]+r.id)).sort((a,b)=>a.id-b.id).slice(0,51).map(r=>({...r,grant_value:kv.get(args[0]+r.id)}))};
 },async run(){
  let changes=0;
  const scoped=sql.includes("staff_branch_scopes");
  if(scoped&&beforeScopedWrite){const cb=beforeScopedWrite;beforeScopedWrite=null;cb()}
  const snapshotGuard=sql.includes("FROM network_devices d LEFT JOIN nms_device_settings");
  if(snapshotGuard&&beforeDeviceAck){const cb=beforeDeviceAck;beforeDeviceAck=null;cb()}
  const managementGuard=sql.includes("FROM erp_mikrotik_routers r JOIN network_ingest_routers t ON t.id=(SELECT min(t2.id)")&&sql.includes("EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)");
  if(managementGuard&&beforeManagementWrite){const cb=beforeManagementWrite;beforeManagementWrite=null;cb()}
  const routerAckGuard=!managementGuard&&sql.includes("SELECT min(t2.id)");
  if(routerAckGuard&&beforeRouterAck){const cb=beforeRouterAck;beforeRouterAck=null;cb()}
  function guards(start){
   if(routerAckGuard){
    if(kv.get(args[start])!==args[start+1])return false;
    const row=routers.get(args[start+2]);
    return !!row&&[row.id,row.telemetry_router_id,row.branch_id,row.pop_id].every((v,i)=>v===args[start+2+i]);
   }
   if(managementGuard){
    if(kv.get(args[start])!==args[start+1]||kv.get(args[start+2])!==args[start+3])return false;
    const row=routers.get(args[start+4]);
    return !!row&&[row.id,row.telemetry_router_id,row.branch_id,row.pop_id].every((v,i)=>v===args[start+4+i]);
   }
   if(scoped&&!inScope(...args.slice(start,start+5)))return false;
   const offset=start+(scoped?5:0);
   if(!snapshotGuard)return scoped||!sql.includes("EXISTS")||kv.get(args[offset])===args[offset+1];
   if(kv.get(args[offset])!==args[offset+1])return false;
   const row=rows.get(args[offset+2]);
   return !!row&&[row.id,row.kind,row.host,row.port,row.version,row.mode,row.ciphertext,row.branch_id,row.pop_id,row.status,row.polling_enabled].every((v,i)=>v===args[offset+2+i]);
  }
  if(sql.startsWith("INSERT OR IGNORE INTO settings")){if(!kv.has(args[0])&&guards(2)){kv.set(args[0],args[1]);changes=1}}
  else if(sql.startsWith("INSERT INTO settings(key,value,updated_at) SELECT")){if(kv.get(args[2])===args[3]){kv.set(args[0],args[1]);changes=1}}
  else if(sql.startsWith("UPDATE settings SET value=")){if(kv.get(args[1])===args[2]&&guards(3)){kv.set(args[1],args[0]);changes=1}}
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
 assert.equal((await machine(7)).status,403);
 const beforeAuthorizationAudits=audits.length;
 beforeDeviceAck=()=>{rows.get(7).port=1161};
 assert.equal((await authorize()).status,409);
 assert.equal(kv.has("nms.oracle.sync.device.v1.7"),false);
 assert.equal(audits.length,beforeAuthorizationAudits);
 rows.get(7).port=161;
 assert.equal((await authorize()).status,200);
 const first=await (await machine(7)).json();assert.equal(first.approved,false);assert.equal(first.credential.community,"fixture-credential");
 beforeSnapshotRead=()=>{rows.get(7).port=1161};
 const staleDevice=await machine(7);assert.equal(staleDevice.status,409);assert.equal((await staleDevice.json()).credential,undefined);
 rows.get(7).port=161;
 const collectionReceipt=(id,revision,token=key)=>oracleSyncMachine(new Request("https://erp.jupiterbd.net/api/nms/agent-config?collector=oracle&device_id="+id+"&receipt_only=1&revision="+revision,{headers:{Authorization:"Bearer "+token}}),env);
 assert.equal((await collectionReceipt(7,first.revision)).status,409);
 assert.equal((await collectionReceipt(8,first.revision)).status,403);
 assert.equal((await collectionReceipt(7,first.revision,"f".repeat(64))).status,401);
 assert.equal((await machine(8)).status,403);assert.equal((await machine(7,null,"f".repeat(64))).status,401);
 assert.equal((await admin("oracle_sync_approve")).status,409);
 // Change each candidate field at the ACK write, after candidate validation.
 // No stale test may become passed or authorize collection.
 const deviceGrantKey="nms.oracle.sync.device.v1.7",pendingGrant=kv.get(deviceGrantKey);
 for(const [field,value] of [["host","10.44.0.9"],["port",1161],["kind","olt"],["version","v3"],["mode","direct_snmp"],["ciphertext","changed"],["branch_id",2],["pop_id",2],["status","archived"],["polling_enabled",1]]){
   const saved={...rows.get(7)};
   beforeDeviceAck=()=>{rows.get(7)[field]=value};
   assert.equal((await machine(7,{revision:first.revision,result:"passed"})).status,409,field);
   assert.equal(kv.get(deviceGrantKey),pendingGrant,field);
   rows.set(7,saved);
 }
 // Whitespace in the unchanged stored registration is not a rotation.
 kv.set("nms.oracle.sync.registration.v1",JSON.stringify(JSON.parse(originalRegistration),null,2));
 assert.equal((await machine(7,{revision:first.revision,result:"passed"})).status,200);
 kv.set("nms.oracle.sync.registration.v1",originalRegistration);
 const verifiedGrant=kv.get(deviceGrantKey),beforeApprovalAudits=audits.length;
 beforeDeviceAck=()=>{rows.get(7).port=1161};
 assert.equal((await admin("oracle_sync_approve")).status,409);
 assert.equal(kv.get(deviceGrantKey),verifiedGrant);
 rows.get(7).port=161;
 beforeDeviceAck=()=>{kv.set("nms.oracle.sync.registration.v1","changed-registration")};
 assert.equal((await admin("oracle_sync_approve")).status,409);
 assert.equal(kv.get(deviceGrantKey),verifiedGrant);
 assert.equal(audits.length,beforeApprovalAudits);
 kv.set("nms.oracle.sync.registration.v1",originalRegistration);
 assert.equal((await admin("oracle_sync_approve")).status,200);
 assert.equal((await (await machine(7)).json()).approved,true);
 const managedConfig=await (await oracleSyncMachine(new Request("https://erp.jupiterbd.net/api/nms/agent-config?collector=oracle&device_id=7&collection=1",{headers:{Authorization:"Bearer "+key}}),env)).json();
 assert.match(managedConfig.ingest_token,/^[a-f0-9]{64}$/);assert.notEqual(managedConfig.ingest_token,key);
 assert.equal((await (await machine(7)).json()).ingest_token,undefined);
 beforeSnapshotRead=()=>{rows.get(7).status="archived"};
 const staleReceipt=await collectionReceipt(7,first.revision);assert.equal(staleReceipt.status,409);
 rows.get(7).status="unknown";
 beforeSnapshotRead=()=>{rows.get(7).pop_id=2};
 const staleCollection=await oracleSyncMachine(new Request("https://erp.jupiterbd.net/api/nms/agent-config?collector=oracle&device_id=7&collection=1",{headers:{Authorization:"Bearer "+key}}),env);
 assert.equal(staleCollection.status,409);const staleCollectionBody=await staleCollection.json();assert.equal(staleCollectionBody.credential,undefined);assert.equal(staleCollectionBody.ingest_token,undefined);
 rows.get(7).pop_id=1;
 const approvedReceipt=await collectionReceipt(7,first.revision);
 assert.equal(approvedReceipt.status,200);
 assert.deepEqual(await approvedReceipt.json(),{success:true,device_id:7,kind:"switch",revision:first.revision,approved:true});
 assert.equal((await collectionReceipt(7,"f".repeat(64))).status,409);
 assert.equal((await admin("oracle_sync_revoke")).status,200);assert.equal((await machine(7)).status,403);
 assert.equal((await collectionReceipt(7,first.revision)).status,403);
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
 // Execute the actual route action against the existing control functions, not
 // just string assertions. Every delegated grant is explicit and scoped.
 const apiSource=fs.readFileSync("app/routes/api.nms.tsx","utf8"),apiMod={exports:{}};
 let actor=null;
 const delegatedGrantRouteAuth={...auth,getStaffSession:async()=>actor,hasPermission:(s,p)=>s.permissions.includes("*")||s.permissions.includes(p),isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin};
 new Function("require","module","exports",ts.transpileModule(apiSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>{
  if(n==="../lib/auth.server")return delegatedGrantRouteAuth;
  if(n==="../lib/nms-snmp-secret.server")return mod.exports;
  if(n==="../lib/customer-branch-scope.server"||n==="../lib/online-client-monitoring.server"||n==="../lib/verified-customer-onu.server")return {};
  throw Error("Unexpected import "+n);
 },apiMod,apiMod.exports);
 const callOracle=(operation,extra={},origin="https://erp.example.net")=>apiMod.exports.action({context:{cloudflare:{env}},request:new Request("https://erp.example.net/api/nms",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({operation,device_id:8,...extra})})});
 rows.set(8,{...rows.get(8),host:"10.44.0.8",branch_id:1,pop_id:1});
 scopes.set(41,{branch:1,pop:1});
 scopes.set(42,{branch:1,pop:2});
 const core=["network.nms.view","network.nms.devices.manage","network.nms.snmp.manage"];
 const manager={staffId:41,role:"network_engineer",permissions:[...core,"network.nms.oracle.grants.manage"]};
 const approver={staffId:41,role:"manager",permissions:[...core,"network.nms.oracle.collection.approve"]};
 const identity={expected_sys_name:"fixture-8",expected_sys_object_id:"1.3.6.1.4.1.99999"};
 const registryBeforeDelegation=kv.get("nms.oracle.sync.registration.v1");
 assert.equal((await callOracle("oracle_sync_status")).status,401);
 actor={...manager,permissions:core};
 assert.equal((await callOracle("oracle_sync_authorize",identity)).status,403);
 actor=manager;
 for(const operation of ["oracle_sync_installer","oracle_sync_create_key","oracle_sync_replace_key","oracle_sync_unknown"]){
  assert.equal((await callOracle(operation,{confirm_replace:true})).status,403);
 }
 assert.equal((await callOracle("oracle_sync_status",{device_id:undefined})).status,403);
 assert.equal((await callOracle("oracle_sync_authorize",identity,"https://other.example.net")).status,403);
 assert.equal((await callOracle("oracle_sync_authorize",{...identity,device_id:"8"})).status,403);
 actor={...manager,staffId:42};
 assert.equal((await callOracle("oracle_sync_status")).status,404);
 assert.equal((await callOracle("oracle_sync_authorize",identity)).status,404);
 actor=manager;
 const beforeScopeRace=audits.length;
 beforeScopedWrite=()=>{rows.get(8).pop_id=2};
 assert.equal((await callOracle("oracle_sync_authorize",identity)).status,409);
 assert.equal(audits.length,beforeScopeRace);
 assert.equal(kv.has("nms.oracle.sync.device.v1.8"),false);
 rows.get(8).pop_id=1;
 assert.equal((await callOracle("oracle_sync_authorize",identity)).status,200);
 const deviceGrant=await (await machine(8)).json();
 assert.equal(deviceGrant.approved,false);
 const scopedView=await (await callOracle("oracle_sync_status")).json();
 assert.equal(scopedView.authorized,true);
 assert.equal(scopedView.credential,undefined);assert.equal(scopedView.oracle_config_token,undefined);
 assert.equal((await callOracle("oracle_sync_approve")).status,403);
 actor=approver;
 assert.equal((await callOracle("oracle_sync_authorize",identity)).status,403);
 assert.equal((await callOracle("oracle_sync_revoke")).status,403);
 assert.equal((await callOracle("oracle_sync_approve")).status,409);
 assert.equal((await machine(8,{revision:deviceGrant.revision,result:"passed"})).status,200);
 const beforeDelegatedApproval=audits.length;
 beforeDeviceAck=()=>{rows.get(8).host="10.44.0.9"};
 assert.equal((await callOracle("oracle_sync_approve")).status,409);
 assert.equal(audits.length,beforeDelegatedApproval);
 rows.get(8).host="10.44.0.8"; // restore the exact authorized host after the approval race
 assert.equal((await callOracle("oracle_sync_approve")).status,200);
 actor=manager;
 beforeScopedWrite=()=>{scopes.delete(41)};
 assert.equal((await callOracle("oracle_sync_revoke")).status,409);
 assert.equal((await (await machine(8)).json()).approved,true);
 scopes.set(41,{branch:1,pop:null});
 assert.equal((await callOracle("oracle_sync_revoke")).status,200);
 assert.equal((await machine(8)).status,403);
 assert.equal(kv.get("nms.oracle.sync.registration.v1"),registryBeforeDelegation);
 assert.equal((await oracleSyncAdmin(env,41,{operation:"oracle_sync_installer",device_id:8},true)).status,403);
 console.log("Oracle delegated grant and approval permissions, scope races, key isolation and explicit revoke passed");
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
 // Management operations cannot leak a pending read-only credential or
 // acknowledge a read-only test, even with the valid installation bearer.
 const mg=async(query,method="GET",body,attemptToken,installation=key)=>{
  const response=await oracleRouterMachine(new Request("https://erp.example.net/api/nms/agent-config?collector=oracle-router&router_id=3&"+query,{
   method,headers:{Authorization:"Bearer "+installation,"Content-Type":"application/json",...(attemptToken?{"X-Oracle-Attempt-Token":attemptToken}:{})},
   ...(method==="POST"?{body:JSON.stringify(body??{})}:{})}),env);
  const result=await response.json();
  assert.equal(result.credential,undefined);assert.equal(result.ciphertext,undefined);
  return response.status;
 };
 for(const mode of ["check","consume"]){
  const query="management_authorize="+mode;
  assert.equal(await mg(query),405);
  assert.equal(await mg(query,"POST",{}),403);
  assert.equal(await mg(query,"POST",{},"f".repeat(64)),400);
  assert.equal(await mg(query,"POST",{},"f".repeat(64),"f".repeat(64)),401);
  for(const extra of ["&measurements=1","&collection=1","&host_manifest=1","&management_ack=1","&"+query]){
   assert.equal(await mg(query+extra,"POST",{},"f".repeat(64)),400);
  }
 }
 assert.equal(await mg("management_authorize=unknown"),400);
 assert.equal(await mg("management_ack=1&measurements=1","POST",{},"f".repeat(64)),400);
 const firstRouter=await (await rm()).json();
 assert.equal(firstRouter.result,"pending");assert.equal(firstRouter.port,2208);assert.equal(firstRouter.credential.password,"fixture-router-pass");assert.equal(firstRouter.expected_routerboard_serial,"TEST-SERIAL");
 assert.equal(firstRouter.source_restriction_confirmed,true);assert.equal(firstRouter.private_route_confirmed,undefined);assert.equal(firstRouter.public_plain_api_confirmed,undefined);
 const storedTls=kv.get("nms.oracle.sync.router.v1.3");
 const {source_restriction_confirmed:removedAttestation,...legacyTlsWithoutSourceEvidence}=JSON.parse(storedTls);
 kv.set("nms.oracle.sync.router.v1.3",JSON.stringify(legacyTlsWithoutSourceEvidence));
 const legacyTlsReply=await (await rm()).json();
 assert.equal(legacyTlsReply.result,"pending");assert.equal(legacyTlsReply.source_restriction_confirmed,undefined);assert.equal(legacyTlsReply.collection_active,false);
 kv.set("nms.oracle.sync.router.v1.3",JSON.stringify({...JSON.parse(storedTls),source_restriction_confirmed:false}));
 assert.equal((await rm()).status,403);
 kv.set("nms.oracle.sync.router.v1.3",storedTls);
 assert.equal((await rm(4)).status,403);assert.equal((await rm(3,null,"f".repeat(64))).status,401);
 const browser=await (await ra("oracle_router_status")).json();
 assert.equal(browser.state,"pending");assert.equal(browser.credentials_saved,true);assert.equal(browser.credential,undefined);assert.equal(browser.ciphertext,undefined);assert.equal(browser.serial_verification,"not_tested");
 assert.ok(!JSON.stringify([...kv]).includes("fixture-router-pass"));
 const a={revision:firstRouter.revision,result:"passed",reason:"verified"};
 beforeSnapshotRead=()=>{routers.get(3).telemetry_router_id=29};
 const staleRouter=await rm();assert.equal(staleRouter.status,409);assert.equal((await staleRouter.json()).credential,undefined);
 routers.get(3).telemetry_router_id=30;
 beforeSnapshotRead=()=>kv.set("nms.oracle.sync.registration.v1","changed-registration");
 const staleRegistration=await rm();assert.equal(staleRegistration.status,409);assert.equal((await staleRegistration.json()).credential,undefined);
 kv.set("nms.oracle.sync.registration.v1",originalRegistration);
 beforeRouterAck=()=>{routers.get(3).telemetry_router_id=29};
 assert.equal((await rm(3,a)).status,409);assert.equal(kv.get("nms.oracle.sync.router.v1.3"),storedTls);
 routers.get(3).telemetry_router_id=30;
 assert.equal((await rm(3,a)).status,200);
 beforeSnapshotRead=()=>{routers.get(3).pop_id=99};
 assert.equal((await rm(3,a)).status,409);routers.get(3).pop_id=1;
 assert.equal((await rm(3,a)).status,200);
 assert.equal((await rm(3,{...a,result:"failed",reason:"tcp_unreachable"})).status,409);
 const passed=await (await rm()).json();assert.equal(passed.result,"passed");assert.equal(passed.credential,undefined);assert.equal(passed.erp_ingest_verified,false);
 assert.equal((await (await ra("oracle_router_status")).json()).serial_verification,"matched");
 const managementKey="nms.oracle.sync.router.management.v1.3",testKey="nms.oracle.sync.router.v1.3";
 const manageBody={test_revision:firstRouter.revision,management_confirmed:true,username:"fixture-write-user",password:"fixture-write-password"};
 const managementOptions=await (await ra("oracle_router_management_status")).json();
 assert.equal(managementOptions.can_stage,true);
 assert.equal(managementOptions.test_revision,firstRouter.revision);
 assert.equal(managementOptions.management_enabled,false);
 assert.equal(managementOptions.credential_verified,false);
 assert.equal((await ra("oracle_router_management_stage",{...manageBody,management_confirmed:false})).status,400);
 assert.equal((await ra("oracle_router_management_stage",{...manageBody,test_revision:"a".repeat(64)})).status,409);
 const originalProtected=kv.get(testKey);
 for(const unsafe of [
  {...JSON.parse(originalProtected),expected_routerboard_serial:null},
  {...JSON.parse(originalProtected),transport:"api",public_plain_api_confirmed:true},
  {...JSON.parse(originalProtected),verified_at:"2020-01-01T00:00:00Z"},
  {...JSON.parse(originalProtected),source_restriction_confirmed:undefined}
 ]){
  kv.set(testKey,JSON.stringify(unsafe));
  const unsafeManagement=await (await ra("oracle_router_management_status")).json();
  assert.equal(unsafeManagement.can_stage,false);assert.equal(unsafeManagement.test_revision,undefined);
  assert.equal((await ra("oracle_router_management_stage",manageBody)).status,409);
  assert.equal(kv.has(managementKey),false);
 }
 kv.set(testKey,originalProtected);
 beforeManagementWrite=()=>{routers.get(3).pop_id=999};
 assert.equal((await ra("oracle_router_management_stage",manageBody)).status,409);
 assert.equal(kv.has(managementKey),false);routers.get(3).pop_id=1;
 beforeManagementWrite=()=>kv.set(testKey,JSON.stringify({...JSON.parse(originalProtected),revision:"b".repeat(64)}));
 assert.equal((await ra("oracle_router_management_stage",manageBody)).status,409);
 assert.equal(kv.has(managementKey),false);kv.set(testKey,originalProtected);
 const stagedManagement=await ra("oracle_router_management_stage",manageBody);
 assert.equal(stagedManagement.status,200);
 const managementReceipt=await stagedManagement.json();
 assert.equal(managementReceipt.state,"credential_staged");
 assert.equal(managementReceipt.credential_verified,false);assert.equal(managementReceipt.management_enabled,false);
 assert.equal(kv.get(testKey),originalProtected);
 assert.equal((await decryptNmsSnmpCredential(JSON.parse(kv.get(managementKey)).ciphertext,env.NID_ENCRYPTION_KEY)).password,"fixture-write-password");
 for(const output of [managementReceipt,await (await ra("oracle_router_management_status")).json(),await (await rm()).json(),audits,[...kv]]){
  assert.ok(!JSON.stringify(output).includes("fixture-write-password"));assert.ok(!JSON.stringify(output).includes("fixture-write-user"));
 }
 assert.equal((await ra("oracle_router_management_revoke")).status,200);
 assert.equal((await (await ra("oracle_router_management_status")).json()).state,"stale_or_revoked");
 assert.equal((await rm()).status,200);assert.equal(kv.get(testKey),originalProtected);
 console.log("PASS Oracle protected management credential enrollment: exact test and mapping, races, encrypted isolation and revoke; execution disabled");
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
 assert.equal((await ra("oracle_router_management_stage",manageBody)).status,200);
 assert.equal((await ra("oracle_router_stage",{...stage,host:"1.1.1.1",port:3329})).status,200);
 assert.equal((await (await ra("oracle_router_management_status")).json()).state,"stale_or_revoked");
 statusRows=await withOracleRouterTestStatuses(db,inventory,true);
 assert.equal(statusRows[0].oracle_test.state,"pending");
 assert.equal(statusRows[0].oracle_test.port,3329);
 const moved=await (await rm()).json();assert.equal(moved.port,3329);assert.notEqual(moved.revision,firstRouter.revision);
 assert.equal((await rm(3,a)).status,409);
 routers.get(3).pop_id=2;assert.equal((await rm()).status,403);
 assert.equal((await ra("oracle_router_stage",{...stage,host:"10.1.0.2",transport:"api",private_route_confirmed:true})).status,200);
 const privateCandidate=await (await rm()).json();
 assert.equal(privateCandidate.private_route_confirmed,true);assert.equal(privateCandidate.source_restriction_confirmed,undefined);assert.equal(privateCandidate.collection_active,false);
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
 // Phase-specific sanitized failures must remain terminal, exact and non-credential-bearing.
 for(const reason of ["api_login_failed","api_identity_failed","api_resource_failed","api_identity_or_resource_failed"]){
  assert.equal((await ra("oracle_router_stage",stage)).status,200);
  const candidate=await (await rm()).json();
  const failure={revision:candidate.revision,result:"failed",reason};
  assert.equal((await rm(3,{...failure,result:"passed"})).status,409);
  assert.equal((await rm(3,{...failure,reason:"PRIVATE-REMOTE-DETAIL"})).status,409);
  assert.equal((await rm(3,failure)).status,200);
  assert.equal((await rm(3,failure)).status,200);
  const terminal=await (await rm()).json();
  assert.equal(terminal.reason,reason);assert.equal(terminal.result,"failed");
  assert.equal(terminal.credential,undefined);assert.equal(terminal.collection_active,false);
  assert.equal((await (await ra("oracle_router_status")).json()).reason,reason);
 }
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
 assert.equal(listed[0].tls_server_name,"router2.example.net");assert.equal(listed[0].expected_routerboard_serial,null);assert.equal(listed[0].source_restriction_confirmed,true);
 for(const item of listed){assert.deepEqual(Object.keys(item).sort(),["router_id","telemetry_router_id","revision","result","host","port","transport","access_mode","expected_routerboard_serial","tls_server_name","source_restriction_confirmed"].sort())}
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


# Protected Oracle router measurements: actual existing route functions and
# transactional SQLite fixtures. No live router, host, schema or token changes.
subprocess.run(["node","--input-type=commonjs","-e",r"""
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript"),crypto=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const auth={digestHex:async v=>crypto.createHash("sha256").update(v).digest("hex"),safeSecretEqual:(a,b)=>a===b};
const mod={exports:{}};
new Function("require","module","exports",ts.transpileModule(fs.readFileSync("app/lib/nms-snmp-secret.server.ts","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>n==="./auth.server"?auth:n==="./oracle-host-bundle.server"?{getOracleHostBundle:async()=>({schema:1,version:"a".repeat(64),capabilities:["router-api-test"],files:[]})}:assert.fail(n),mod,mod.exports);
const {encryptNmsSnmpCredential,oracleRouterAdmin,oracleRouterMachine}=mod.exports;
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);"+
 "CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);"+
 "CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);"+
 "CREATE TABLE network_devices(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,device_type TEXT,type TEXT,branch_id INTEGER,pop_id INTEGER,status TEXT);"+
 "CREATE TABLE nms_audit_logs(actor_staff_id INTEGER,action TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);"+
 "CREATE TABLE nms_metric_samples(id INTEGER PRIMARY KEY,device_id INTEGER,entity_kind TEXT,entity_key TEXT,metric_key TEXT,metric_value REAL,metric_text TEXT,source_timestamp TEXT,agent_id INTEGER,UNIQUE(device_id,entity_kind,entity_key,metric_key,source_timestamp));"+
 "INSERT INTO erp_mikrotik_routers VALUES(3,1,1,2),(4,1,1,2);INSERT INTO network_ingest_routers VALUES(30,3,1),(40,4,1);"+
 "INSERT INTO network_devices VALUES(7,3,'mikrotik',NULL,1,2,'online'),(8,4,'mikrotik',NULL,1,2,'online'),(9,3,'mikrotik',NULL,1,9,'online')");
let beforeBatch=null,mutateReceiptResult=null;
function statement(sql,args=[]){return {bind(...a){return statement(sql,a)},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return sql.startsWith("SELECT ")?{success:true,results:db.prepare(sql).all(...args)}:{success:true,meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
const env={NID_ENCRYPTION_KEY:"e".repeat(64),DB:{prepare:statement,async batch(stmts){
 if(beforeBatch){const f=beforeBatch;beforeBatch=null;f()}
 db.exec("BEGIN");try{const out=[];for(const s of stmts)out.push(await s.run());const mutate=mutateReceiptResult;mutateReceiptResult=null;const returned=mutate?mutate(out):out;db.exec("COMMIT");return returned}catch(e){db.exec("ROLLBACK");throw e}
}}};
const host="b".repeat(64),testRevision="a".repeat(64),generation="c".repeat(64),regKey="nms.oracle.sync.registration.v1",testKey="nms.oracle.sync.router.v1.3",collectKey="nms.oracle.sync.router.collection.v1.3";
const put=(key,value)=>db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key,JSON.stringify(value));
const count=()=>db.prepare("SELECT COUNT(*) AS n FROM nms_metric_samples").get().n;
const admin=(operation,extra={})=>oracleRouterAdmin(env,1,{router_id:3,operation,...extra});
const machine=(query,token=host,body)=>oracleRouterMachine(new Request("https://erp.example.test/api/nms/agent-config?collector=oracle-router&router_id=3&"+query,{method:body===undefined?"GET":"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);
(async()=>{
 const registration={generation,token_hash:await auth.digestHex(host)};
 const test={generation,revision:testRevision,binding:JSON.stringify([3,30,1,2]),host:"10.44.0.2",port:2208,transport:"api-ssl",access_mode:"private",expected_routerboard_serial:"TEST-SERIAL",tls_server_name:null,private_route_confirmed:true,ciphertext:await encryptNmsSnmpCredential({username:"fixture-reader",password:"fixture-password"},env.NID_ENCRYPTION_KEY),last_result:"passed",reason:"verified",verified_at:new Date().toISOString()};
 put(regKey,registration);put(testKey,test);
 // A pending read-only candidate can legitimately return its test credential.
 // An unsupported management claim must never inherit that route, even with
 // valid installation authentication or another otherwise valid selector.
 put(testKey,{...test,last_result:"pending",reason:null});
 const pendingControl=await machine("unused=1");assert.equal(pendingControl.status,200);assert.equal((await pendingControl.json()).credential.username,"fixture-reader");
 const settingsBefore=db.prepare("SELECT key,value FROM settings ORDER BY key").all();
 for(const query of ["management_claim=1","management_claim=0","management_claim=1&collection=1","management_claim=1&measurements=1","management_claim=1&management_authorize=check","management_claim=1&management_ack=1","management_unknown=1"]){
   const rejected=await machine(query);assert.equal(rejected.status,400);assert.deepEqual(await rejected.json(),{success:false,error:"Unsupported Oracle management operation"});
 }
 assert.deepEqual(db.prepare("SELECT key,value FROM settings ORDER BY key").all(),settingsBefore);assert.equal(count(),0);
 put(testKey,test);
 db.exec("ALTER TABLE network_devices ADD COLUMN name TEXT;UPDATE network_devices SET name='Fixture router' WHERE id=7");
 const opts=await (await admin("oracle_router_collection_options")).json();
 assert.equal(opts.can_authorize,true);assert.equal(opts.test_revision,testRevision);assert.deepEqual(opts.devices,[{id:7,name:"Fixture router"}]);assert.equal(opts.credential,undefined);
 put(testKey,{...test,expected_routerboard_serial:null});
 const noOpts=await (await admin("oracle_router_collection_options")).json();assert.equal(noOpts.can_authorize,false);assert.deepEqual(noOpts.devices,[]);assert.equal(noOpts.test_revision,undefined);put(testKey,test);
 beforeBatch=()=>db.exec("UPDATE network_devices SET status='archived' WHERE id=7");
 assert.deepEqual((await (await admin("oracle_router_collection_options")).json()).devices,[]);db.exec("UPDATE network_devices SET status='online' WHERE id=7");
 beforeBatch=()=>put(testKey,{...test,last_result:"pending",reason:null});
 assert.equal((await admin("oracle_router_collection_options")).status,409);put(testKey,test);
 const grant={test_revision:testRevision,device_id:7,bandwidth_interface:"ether1",ping_enabled:true,ping_target:"192.0.2.9",collection_confirmed:true};
 for(const ping_target of [undefined,"","127.0.0.1","224.0.0.1","192.0.02.9","192.0.2.256","192.0.2.9\n"])assert.equal((await admin("oracle_router_collection_authorize",{...grant,ping_target})).status,400);
 assert.equal((await admin("oracle_router_collection_authorize",{...grant,ping_enabled:false})).status,400);
 assert.equal((await admin("oracle_router_collection_authorize",{...grant,collection_confirmed:false})).status,400);
 for(const device_id of [8,9])assert.equal((await admin("oracle_router_collection_authorize",{...grant,device_id})).status,409);
 put(testKey,{...test,expected_routerboard_serial:null});assert.equal((await admin("oracle_router_collection_authorize",grant)).status,409);put(testKey,test);
 beforeBatch=()=>db.exec("UPDATE network_devices SET pop_id=9 WHERE id=7");assert.equal((await admin("oracle_router_collection_authorize",grant)).status,409);db.exec("UPDATE network_devices SET pop_id=2 WHERE id=7");
 const approved=await admin("oracle_router_collection_authorize",grant);assert.equal(approved.status,200);const c=await approved.json();assert.equal(c.collection_active,false);assert.equal(c.ingest_token,undefined);
 const stored=db.prepare("SELECT value FROM settings WHERE key=?").get(collectKey).value;
 const readback=async()=>await (await admin("oracle_router_collection_status")).json();
 let observed=await readback();assert.equal(observed.measurement_state,"no_sample");assert.equal(observed.erp_ingest_verified,false);
 assert.equal(observed.last_measurement,undefined);assert.equal(observed.ingest_token,undefined);
 const configResponse=await machine("collection=1&revision="+c.revision);assert.equal(configResponse.status,200);const cfg=await configResponse.json();assert.equal(cfg.port,2208);assert.equal(cfg.device_id,7);assert.equal(cfg.ping_target,"192.0.2.9");assert.equal(cfg.credential.username,"fixture-reader");assert.notEqual(cfg.ingest_token,host);assert.equal(cfg.collection_active,false);
 const ordinary=await (await machine("unused=1")).json();assert.equal(ordinary.credential,undefined);assert.equal(ordinary.ingest_token,undefined);
 const manifest=async(extra="")=>oracleRouterMachine(new Request("https://erp.example.test/api/nms/agent-config?collector=oracle-router&host_manifest=1"+extra,{headers:{Authorization:"Bearer "+host}}),env);
 const plainManifest=await (await manifest()).json();assert.equal(plainManifest.routers[0].collection,undefined);
 const optedManifest=await (await manifest("&collections=1")).json();assert.deepEqual(optedManifest.routers[0].collection,{revision:c.revision,device_id:7,bandwidth_interface:"ether1",ping_enabled:true,ping_target:"192.0.2.9"});
 assert.equal(optedManifest.routers[0].credential,undefined);assert.equal(optedManifest.routers[0].ingest_token,undefined);
 // An already-enrolled legacy grant remains wire-compatible until explicitly
 // replaced; the newly required target is never synthesized into old manifests.
 const {ping_target:oldTarget,...legacy}=JSON.parse(stored);legacy.revision="d".repeat(64);put(collectKey,legacy);
 const oldManifest=await (await manifest("&collections=1")).json();assert.deepEqual(oldManifest.routers[0].collection,{revision:legacy.revision,device_id:7,bandwidth_interface:"ether1",ping_enabled:true});
 const oldConfig=await (await machine("collection=1&revision="+legacy.revision)).json();assert.equal(oldConfig.success,true);assert.equal(oldConfig.ping_target,undefined);
 db.prepare("UPDATE settings SET value=? WHERE key=?").run(stored,collectKey);
 assert.equal((await machine("collection=1&revision="+"f".repeat(64))).status,409);
 const sample={revision:c.revision,event_id:"f".repeat(64),source_timestamp:new Date().toISOString(),measured:{cpu_load_percent:15,memory_total_bytes:8192,memory_free_bytes:4096,active_pppoe_sessions:10,rx_bps:2500,tx_bps:1000,sample_seconds:3},ping:{target:"192.0.2.9",sent:3,received:2,packet_loss_percent:33.33,min_rtt_us:100,avg_rtt_us:150,max_rtt_us:200}};
 const send=(body=sample,token=cfg.ingest_token)=>machine("measurements=1",token,body);
 const misrouted=await machine("management_claim=1&measurements=1",cfg.ingest_token,sample);assert.equal(misrouted.status,400);assert.deepEqual(await misrouted.json(),{success:false,error:"Unsupported Oracle management operation"});assert.equal(count(),0);
 assert.equal((await send(sample,host)).status,401);assert.equal(count(),0);
 assert.equal((await send({...sample,measured:{...sample.measured,rx_bps:"2500"}})).status,422);
 assert.equal((await send({...sample,ping:{...sample.ping,packet_loss_percent:0}})).status,422);
 assert.equal((await send({...sample,ping:{...sample.ping,target:"192.0.2.10"}})).status,422);
 assert.equal((await send({...sample,source_timestamp:new Date(Date.now()-11*60000).toISOString()})).status,422);
 beforeBatch=()=>db.exec("UPDATE network_devices SET pop_id=9 WHERE id=7");assert.equal((await send()).status,409);assert.equal(count(),0);db.exec("UPDATE network_devices SET pop_id=2 WHERE id=7");
 beforeBatch=()=>put(collectKey,{revoked:true});assert.equal((await send()).status,409);assert.equal(count(),0);db.prepare("UPDATE settings SET value=? WHERE key=?").run(stored,collectKey);
 const first=await send();assert.equal(first.status,200);const receipt=await first.json();assert.equal(receipt.accepted_metrics,13);assert.equal(receipt.event_id,sample.event_id);assert.equal(count(),13);
 assert.deepEqual(await (await send()).json(),receipt);assert.equal(count(),13);
 const shifted=new Date(Date.parse(sample.source_timestamp)+1000).toISOString();
 assert.equal((await send({...sample,source_timestamp:shifted})).status,409);assert.equal(count(),13);
 assert.equal((await send({...sample,source_timestamp:shifted,measured:{...sample.measured,rx_bps:2501}})).status,409);assert.equal(count(),13);
 // Partial retained metric history must still fence a retimestamped event.
 db.prepare("DELETE FROM nms_metric_samples WHERE metric_key='cpu_load_percent'").run();
 assert.equal((await send({...sample,source_timestamp:shifted})).status,409);assert.equal(count(),12);
 assert.deepEqual(await (await send()).json(),receipt);assert.equal(count(),13);
 const exactQuery=(overrides={})=>"measurements=1&receipt_only=1&"+new URLSearchParams({revision:receipt.revision,event_id:receipt.event_id,source_timestamp:receipt.source_timestamp,payload_hash:receipt.payload_hash,...overrides});
 const lookup=(overrides={},token=cfg.ingest_token)=>machine(exactQuery(overrides),token);
 assert.deepEqual(await (await lookup()).json(),receipt);
 assert.equal((await lookup({},host)).status,401);
 assert.equal((await lookup({payload_hash:"0".repeat(64)})).status,409);
 db.prepare("INSERT INTO nms_metric_samples(device_id,entity_kind,entity_key,metric_key,metric_value,metric_text,source_timestamp,agent_id) VALUES(7,'device','oracle-router:3','foreign_extra',1,'foreign',?,9)").run(sample.source_timestamp);
 assert.equal((await lookup()).status,409);
 db.prepare("DELETE FROM nms_metric_samples WHERE metric_key='foreign_extra'").run();
 const absentStamp=new Date(Date.now()-12*60000).toISOString(),absent=await lookup({source_timestamp:absentStamp});assert.equal(absent.status,404);
 assert.deepEqual(await absent.json(),{success:false,receipt_state:"not_retained",error:"Exact receipt not retained",router_id:receipt.router_id,device_id:receipt.device_id,revision:receipt.revision,event_id:receipt.event_id,source_timestamp:absentStamp,payload_hash:receipt.payload_hash});assert.equal(count(),13);
 // Failed or missing SELECT evidence must never be converted to the exact
 // negative receipt that permits a host to archive an unconfirmed sample.
 for(const corrupt of [
  out=>out.slice(0,1),out=>[out[0],{success:false,results:[]}],
  out=>[out[0],{success:true}],out=>[out[0],{success:true,results:null}],
  out=>[out[0],{success:true,results:{}}],out=>[{results:out[0].results},out[1]],
  out=>[{success:true,results:[...out[0].results,...out[0].results]},out[1]],
  out=>[...out,out[1]]
 ]){
  mutateReceiptResult=corrupt;
  const incomplete=await lookup({source_timestamp:absentStamp});assert.equal(incomplete.status,503);
  assert.deepEqual(await incomplete.json(),{success:false,error:"Measurement storage unavailable"});
  assert.equal(count(),13);
 }
 assert.equal((await lookup({source_timestamp:absentStamp})).status,404);
 assert.equal((await machine(exactQuery(),cfg.ingest_token,sample)).status,405);
 beforeBatch=()=>db.exec("UPDATE network_devices SET pop_id=9 WHERE id=7");assert.equal((await lookup()).status,409);db.exec("UPDATE network_devices SET pop_id=2 WHERE id=7");
 assert.equal(count(),13);
 assert.equal((await send({...sample,measured:{...sample.measured,rx_bps:2501}})).status,409);assert.equal(count(),13);
 assert.equal(db.prepare("SELECT metric_value FROM nms_metric_samples WHERE entity_key='oracle-router:3' AND metric_key='rx_bps'").get().metric_value,2500);
 observed=await readback();assert.equal(observed.measurement_state,"fresh");assert.equal(observed.erp_ingest_verified,true);assert.equal(observed.collection_active,false);
 assert.equal(observed.last_measurement.source,"oracle-router");assert.equal(observed.last_measurement.source_timestamp,sample.source_timestamp);
 assert.equal(observed.last_measurement.metrics.find(m=>m.key==="rx_bps").value,2500);
 assert.equal(observed.ping_target,"192.0.2.9");assert.equal(observed.last_measurement.metrics.find(m=>m.key==="ping_192.0.2.9_received").value,2);
 assert.equal(observed.ingest_token,undefined);assert.equal(observed.credential,undefined);
 // A different source, a different revision, or a device scope change cannot
 // be read as the current Oracle grant's measurement.
 beforeBatch=()=>db.exec("UPDATE network_devices SET pop_id=9 WHERE id=7");
 assert.equal((await admin("oracle_router_collection_status")).status,409);
 db.exec("UPDATE network_devices SET pop_id=2 WHERE id=7");
 const existingMeta=db.prepare("SELECT metric_text FROM nms_metric_samples WHERE metric_key='rx_bps'").get().metric_text;
 db.prepare("UPDATE nms_metric_samples SET metric_value=999 WHERE metric_key='rx_bps'").run();
 observed=await readback();assert.equal(observed.measurement_state,"invalid");assert.equal(observed.last_measurement,undefined);
 db.prepare("UPDATE nms_metric_samples SET metric_value=2500 WHERE metric_key='rx_bps'").run();
 db.prepare("UPDATE nms_metric_samples SET metric_text=? WHERE metric_key='rx_bps'").run("foreign-source");
 observed=await readback();assert.equal(observed.measurement_state,"invalid");assert.equal(observed.erp_ingest_verified,false);
 db.prepare("UPDATE nms_metric_samples SET metric_text=? WHERE metric_key='rx_bps'").run(existingMeta);
 const now=Date.now;try{Date.now=()=>now()+11*60000;observed=await readback();assert.equal(observed.measurement_state,"stale");assert.equal(observed.erp_ingest_verified,false);assert.equal((await send()).status,422);assert.deepEqual(await (await lookup()).json(),receipt);assert.equal(count(),13)}finally{Date.now=now}
 assert.equal((await admin("oracle_router_collection_revoke")).status,200);assert.equal((await send()).status,403);assert.equal((await lookup()).status,403);assert.equal(count(),13);
 observed=await readback();assert.equal(observed.measurement_state,"unavailable");assert.equal(observed.last_measurement,undefined);
 console.log("Protected Oracle read-only metric authorization, exact receipts, transactional revoke/scope races and replay passed");
})().catch(e=>{console.error(e);process.exitCode=1});
"""],check=True)
assert 'Reserved measurement source' in Path("app/routes/api.nms.ingest.tsx").read_text()

# The tenant operational workspace must not receive infrastructure details.
assert 'data-section-key="nms-network-management"' in nms_ui
assert 'key={management?"management":"operations"}' in nms_ui
assert 'view:"operations"' in nms_ui
assert nms_ui.count('Generate / upgrade JOS agent script') == 1
assert nms_ui.count('<DeviceConnectionSettings ') == 1
subprocess.run(["node","--input-type=commonjs","-e",r"""
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript");
const mod={exports:{}};let actor=null;
const auth={getStaffSession:async()=>actor,hasPermission:(s,p)=>(s.permissions||[]).includes("*")||(s.permissions||[]).includes(p),isSameOrigin:()=>true};
new Function("require","module","exports",ts.transpileModule(fs.readFileSync("app/routes/api.nms.tsx","utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(n=>n==="../lib/auth.server"?auth:{},mod,mod.exports);
const device={id:7,name:"Fixture device",device_type:"olt",status:"online",management_host:"fixture-private-management-host",management_port:2208,connection_mode:"oracle_vpn",snmp_version:"v3",snmp_port:161,polling_enabled:1};
const agent={id:1,router_name:"Fixture device",agent_name:"fixture-internal-agent",last_error:"fixture-internal-error"};
const onu={id:2,olt_device_id:7,ip_address:"192.0.2.3",olt_ip_address:"fixture-private-management-host:2208",status:"online",previous_snapshot:JSON.stringify({status:"online",rx_power_dbm:-22,token:"fixture-secret"})};
const audit={id:3,after_json:"fixture-technical-audit"};
const alert={id:4,severity:"critical",message:"fixture-alert-technical-diagnostic",device_name:device.name};
const db={prepare(sql){let args=[];return {bind(...values){args=values;return this},async all(){return {results:sql.includes("FROM network_devices d LEFT JOIN nms_device_settings")?[device]:sql.includes("FROM nms_agent_registrations a")?[agent]:sql.includes("FROM nms_olt_onus o JOIN")?[onu]:sql.includes("FROM nms_audit_logs l")?[audit]:sql.includes("FROM nms_alert_events e")?[{...alert,message:args[0]===1?alert.message:"Device connection alert"}]:[]}}}}};
const load=(query="")=>mod.exports.loader({request:new Request("https://erp.example.test/api/nms"+query),context:{cloudflare:{env:{DB:db}}}});
(async()=>{
 assert.equal((await load("?view=network_management")).status,401);
 actor={role:"staff",staffId:4,permissions:[]};assert.equal((await load()).status,403);
 actor.permissions=["network.nms.view","network.nms.topology.manage"];
 assert.equal((await load("?view=network_management")).status,403);
 assert.equal((await load("?view=connection_paths&device_id=7")).status,403);
 for(const query of ["","?view=operations"]){const res=await load(query);assert.equal(res.status,200);const v=await res.json();assert.equal(v.permissions.manageNetworkSetup,false);assert.equal(v.permissions.manageTopology,true);assert.equal(v.devices[0].name,device.name);assert.equal(v.devices[0].management_host,undefined);assert.equal(v.devices[0].connection_mode,undefined);assert.deepEqual(v.agents,[]);assert.deepEqual(v.auditLogs,[]);assert.equal(v.onus[0].olt_ip_address,undefined);assert.deepEqual(JSON.parse(v.onus[0].previous_snapshot),{status:"online",rx_power_dbm:-22});assert.ok(!JSON.stringify(v).includes("fixture-secret"));assert.equal(v.alerts[0].message,"Device connection alert");assert.ok(!JSON.stringify(v).includes(alert.message))}
 actor.permissions.push("network.nms.devices.manage");const delegated=await (await load("?view=network_management")).json();assert.equal(delegated.permissions.manageNetworkSetup,true);assert.equal(delegated.devices[0].management_host,device.management_host);assert.deepEqual(delegated.auditLogs,[]);
 actor={role:"staff",staffId:4,permissions:["network.nms.view","network.nms.alerts.manage"]};const alertsOnly=await (await load("?view=network_management")).json();assert.equal(alertsOnly.permissions.manageNetworkSetup,true);assert.equal(alertsOnly.permissions.viewConnectionSetup,false);assert.equal(alertsOnly.devices[0].management_host,undefined);assert.deepEqual(alertsOnly.agents,[]);assert.deepEqual(alertsOnly.auditLogs,[]);assert.equal(alertsOnly.alerts[0].message,alert.message);
 actor={role:"staff",staffId:4,permissions:["network.nms.view","network.nms.audit.view"]};const auditOnly=await (await load("?view=network_management")).json();assert.equal(auditOnly.permissions.viewConnectionSetup,false);assert.equal(auditOnly.devices[0].management_host,undefined);assert.deepEqual(auditOnly.agents,[]);assert.equal(auditOnly.auditLogs[0].after_json,audit.after_json);
 actor={role:"admin",staffId:1,permissions:[]};const technical=await (await load("?view=network_management")).json();assert.equal(technical.devices[0].management_port,2208);assert.equal(technical.agents[0].last_error,agent.last_error);assert.equal(technical.auditLogs[0].after_json,audit.after_json);assert.equal(technical.alerts[0].message,alert.message);
 const operational=await (await load("?view=operations")).json();assert.equal(operational.permissions.manageNetworkSetup,true);assert.equal(operational.devices[0].management_port,undefined);assert.deepEqual(operational.agents,[]);assert.deepEqual(operational.auditLogs,[]);assert.equal(operational.alerts[0].message,"Device connection alert");assert.ok(!JSON.stringify(operational).includes(alert.message));
 console.log("NMS operational/management view permission and response separation passed");
})().catch(e=>{console.error(e);process.exitCode=1});
"""],check=True)

# Central Management uses the one canonical NMS configuration workspace.
root_nav=(ROOT/"app/root.tsx").read_text(encoding="utf-8")
network_nav=(ROOT/"app/components/NetworkManagementNav.tsx").read_text(encoding="utf-8")
assert root_nav.count('data-menu-key="central-network-management"') == 1
assert 'canAccessNetworkSettings&&<details' in root_nav
assert 'networkWorkspaceActive=isNetworkManagementPath(location.pathname)&&!centralNetworkSettingsActive' in root_nav
assert 'pathname,search))return null' in network_nav
subprocess.run(["node","--input-type=commonjs","-e",r"""
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript");
const nav=fs.readFileSync("app/components/NetworkManagementNav.tsx","utf8");
const helpers=nav.slice(nav.indexOf("export function canOpenNetworkSettings"),nav.indexOf("export function visibleNetworkSections"));
const m={exports:{}};new Function("module","exports",ts.transpileModule(helpers,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(m,m.exports);
const {canOpenNetworkSettings,isCentralNetworkSettingsPath,networkSettingsDestination}=m.exports;
const source=fs.readFileSync("app/routes/api.nms.tsx","utf8");
const policy=source.slice(source.indexOf("const admin="),source.indexOf("function operationalFields"));
const apiGate=new Function("hasPermission",ts.transpileModule(policy+"\nreturn networkSetupAllowed;",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)((s,p)=>s.permissions.includes("*")||s.permissions.includes(p));
const permissions=["network.nms.view","network.nms.devices.manage","network.nms.snmp.manage","network.nms.alerts.manage","network.nms.audit.view","network.nms.oracle.grants.manage","network.nms.oracle.collection.approve","network.nms.topology.manage","network.nms.graphs.view","*"];
for(const role of ["admin","super_admin","staff"])for(let mask=0;mask<(1<<permissions.length);mask++){
 const selected=permissions.filter((_,i)=>(mask&(1<<i))!==0);
 assert.equal(canOpenNetworkSettings(role,selected),apiGate({role,permissions:selected}),role+":"+selected.join(","));
}
assert.equal(canOpenNetworkSettings(null,["*"]),false);
assert.equal(networkSettingsDestination,"/network/nms?view=network_management");
assert.equal(isCentralNetworkSettingsPath("/network/nms","?view=network_management&device_id=8"),true);
assert.equal(isCentralNetworkSettingsPath("/network/nms","?view=operations"),false);
assert.equal(isCentralNetworkSettingsPath("/network","?view=network_management"),false);
console.log("Central network management navigation permission parity and canonical link passed");
"""],check=True)
