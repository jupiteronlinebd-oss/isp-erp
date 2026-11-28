import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {runInThisContext} from "node:vm";
import {createHash} from "node:crypto";
import ts from "typescript";
const db=new DatabaseSync(":memory:");
db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE nms_connection_tenant(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO nms_connection_tenant VALUES(1,'alpha');
 CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT,status TEXT);
 INSERT INTO branches VALUES(1,'East','active'),(2,'West','active');
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
 INSERT INTO staff VALUES(1,'Fixture Admin',1),(2,'Fixture Employee',1),(3,'Unscoped Staff',1);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO staff_branch_scopes VALUES(2,1,NULL),(3,2,NULL);
 CREATE TABLE hrm_attendance_devices(id INTEGER PRIMARY KEY,device_name TEXT,device_uid TEXT,serial_number TEXT,vendor TEXT,branch_name TEXT,location_name TEXT,device_token_hash TEXT,ingest_enabled INTEGER,status TEXT,last_sync_at TEXT,updated_at TEXT);
 INSERT INTO hrm_attendance_devices VALUES(7,'Terminal','UID-7','ZK-A','ZKTeco','East',NULL,NULL,0,'pending',NULL,NULL),
  (8,'Other Terminal','UID-8','WEB-B','Other','East',NULL,NULL,0,'pending',NULL,NULL);
 CREATE TABLE hrm_device_employee_mappings(device_id INTEGER,external_employee_id TEXT,staff_id INTEGER,created_by INTEGER,created_at TEXT,UNIQUE(device_id,external_employee_id),UNIQUE(device_id,staff_id));
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE payroll(id INTEGER PRIMARY KEY,staff_id INTEGER,month TEXT,status TEXT);
 CREATE TABLE employee_attendance(id INTEGER PRIMARY KEY,staff_id INTEGER,date TEXT,status TEXT);
 CREATE TABLE hrm_attendance_events(id INTEGER PRIMARY KEY,device_id INTEGER,external_event_id TEXT,staff_id INTEGER,occurred_at TEXT,punch_type TEXT,source TEXT,raw_payload_json TEXT,processing_status TEXT,UNIQUE(device_id,external_event_id));`);
db.exec(readFileSync("migrations/2026-11-28_secure_physical_attendance.sql","utf8"));
db.exec(readFileSync("migrations/2026-11-28_secure_physical_attendance.sql","utf8"));
class Statement{
 constructor(sql,args=[]){this.sql=sql;this.args=args;}
 bind(...a){return new Statement(this.sql,a);}
 async first(){return db.prepare(this.sql).get(...this.args)??null;}
 async all(){return {results:db.prepare(this.sql).all(...this.args)};}
 runNow(){const m=db.prepare(this.sql).run(...this.args);return {meta:{...m,last_row_id:m.lastInsertRowid}};}
 async run(){return this.runNow();}
}
const D1={prepare:s=>new Statement(s),async batch(x){db.exec("BEGIN");try{const r=x.map(a=>a.runNow());db.exec("COMMIT");return r;}catch(e){db.exec("ROLLBACK");throw e;}}};
const hash=x=>createHash("sha256").update(x).digest("hex");
let staffRole="admin",hasRights=true,coreReconciles=0;
const auth={getStaffSession:async()=>({staffId:1,role:staffRole}),hasPermission:()=>hasRights,isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin,digestHex:async v=>hash(v)};
const canonical={
 readHrmTimeZone:async()=>"Asia/Dhaka",
 attendancePunchDay:async(_db,_staff,_type,ms)=>new Date(ms+21600000).toISOString().slice(0,10),
 reconcileAttendanceDay:async()=>{coreReconciles++;return {reconciled:true};}
};
const mod={};
const run=(path,requires)=>{const code=ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const o={};runInThisContext("(function(require,exports){"+code+"\n})")(p=>{assert.ok(requires[p],p);return requires[p]},o);return o;};
const core=run("app/lib/hrm-device-ingest.server.ts",{"./auth.server":auth,"./hrm-attendance-reconcile.server":canonical,"./hrm-punch-state":{hrmLocalStamp:ms=>new Date(ms).toISOString()}});
const connector=run("app/lib/hrm-device-connector.server.ts",{"./auth.server":auth,"./hrm-attendance-reconcile.server":canonical,"./hrm-device-ingest.server":core,"../../workers/lib/gateway-credential-vault":{readGatewayTenant:async()=>db.prepare("SELECT tenant_id FROM nms_connection_tenant").get().tenant_id}});
const api=run("app/routes/api.hrm.device-connectors.ts",{"../lib/auth.server":auth,"../lib/hrm-device-connector.server":connector});
const mapApi=run("app/routes/api.hrm.device-enrollment.tsx",{"../lib/auth.server":auth});
const origin="https://tenant-a.example.test";
const env={DB:D1,ATTENDANCE_CONNECTOR_ORIGIN:origin,ATTENDANCE_CONNECTOR_TENANT_ID:"alpha"};
const context={cloudflare:{env}};
const adminPost=(route,body,originHeader=origin)=>new Request(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:originHeader},body:JSON.stringify(body)});
const config=(body,originHeader)=>api.action({context,request:adminPost("/api/hrm/device-connectors",body,originHeader)});
const mapping=(id,staff,external)=>mapApi.action({context,request:adminPost("/api/hrm/device-enrollment",{operation:"map",device_id:id,staff_id:staff,external_employee_id:external})});
const register=(id,protocol,serial)=>config({operation:"configure",device_id:id,protocol,serial_number:serial,branch_id:1});
const setActive=(id,enabled)=>config({operation:"set_active",device_id:id,enabled});
const inData=(sn,user="101",at=new Date().toISOString())=>({device_sn:sn,device_user_id:user,punched_at:at,punch_type:"check_in"});
const post=(token,b,host=origin)=>connector.serveAttendanceConnector(new Request(host+connector.connectorEndpoint,{method:"POST",headers:{"X-Device-Token":token,"Content-Type":"application/json"},body:JSON.stringify(b)}),env);
const adms=(p,o={})=>connector.serveAttendanceConnector(new Request(origin+p,o),env);
assert.equal(connector.admsTimestamp("2026-11-29 00:01:00","Asia/Dhaka"),"2026-11-28T18:01:00.000Z");
assert.equal(connector.admsTimestamp("2026-11-01 01:40:00","America/New_York"),null);
assert.equal(connector.admsTimestamp("2026-03-08 02:15:00","America/New_York"),null);
assert.equal(connector.admsTimestamp("2026-02-30 10:00:00","Asia/Dhaka"),null);
assert.equal(connector.parseAdmsAttendance("101\t2026-11-28 11:45:30\tconstructor","Asia/Dhaka"),null);
staffRole="manager";assert.equal((await register(7,"ZKTECO_ADMS","ZK-A")).status,403);staffRole="admin";
hasRights=false;assert.equal((await register(7,"ZKTECO_ADMS","ZK-A")).status,403);hasRights=true;
assert.equal((await config({operation:"rotate",device_id:7},"https://another.example.test")).status,403);
const reg=await (await register(7,"ZKTECO_ADMS","ZK-A")).json(),token=reg.token;
assert.match(token,/^[a-f0-9]{64}$/);assert.equal(reg.setup.adms_tokenized,origin+"/iclock/cdata/"+token);
assert.equal(db.prepare("SELECT device_token_hash FROM biometric_attendance_devices WHERE device_id=7").get().device_token_hash,hash(token));
assert.equal((await setActive(7,true)).status,409);
assert.equal((await adms("/iclock/cdata/"+token+"?SN=ZK-A")).status,401);
assert.equal((await mapping(7,3,"102")).status,403);
assert.equal((await mapping(7,2,"101")).status,200);
assert.equal((await setActive(7,true)).status,200);
assert.equal((await adms("/iclock/cdata?SN=ZK-A")).status,401);
assert.equal((await adms("/iclock/cdata?SN=ZK-A",{headers:{"X-Device-Token":token}})).status,401);
assert.equal((await adms("/iclock/getrequest/"+token+"?SN=WEB-B")).status,401);
assert.equal((await adms("/iclock/getrequest/"+token+"?SN=ZK-A&SN=ZK-A")).status,401);
assert.equal((await adms("/iclock/getrequest/"+token+"?SN=ZK-A")).status,200);
assert.equal(db.prepare("SELECT last_heartbeat_at FROM biometric_attendance_devices WHERE device_id=7").get().last_heartbeat_at>0,true);
const now=new Date(),local=new Date(now.getTime()+21600000).toISOString().slice(0,19).replace("T"," ");
const lift="/iclock/cdata/"+token+"?SN=ZK-A&table=ATTLOG";
assert.equal(await (await adms(lift,{method:"POST",body:"101\t"+local+"\t0"})).text(),"OK: 1");
assert.equal(await (await adms(lift,{method:"POST",body:"101\t"+local+"\t0"})).text(),"OK: 1");
assert.equal(db.prepare("SELECT count(*) n FROM hrm_attendance_events").get().n,1);
assert.equal(coreReconciles,1);
assert.equal((await post(token,inData("WEB-B"))).status,401);
assert.equal((await post(token,inData("ZK-A"),"https://tenant-b.example.test")).status,401);
const web=await (await register(8,"GENERIC_WEBHOOK","WEB-B")).json();
assert.equal((await mapping(8,2,"101")).status,200);
assert.equal((await setActive(8,true)).status,200);
assert.equal((await post(web.token,{...inData("WEB-B"),punch_type:undefined})).status,422);
assert.equal((await post(web.token,[inData("WEB-B"),inData("ZK-A")])).status,401);
assert.equal((await post(web.token,inData("WEB-B"))).status,200);
assert.equal(db.prepare("SELECT source FROM hrm_attendance_events WHERE device_id=8").get().source,"BIOMETRIC_DEVICE");
const listed=await api.loader({context,request:new Request(origin+"/api/hrm/device-connectors")});
assert.equal(listed.status,200);
const publicText=await listed.text();assert.ok(!publicText.includes(token));assert.ok(!publicText.includes(web.token));
const revised=await (await config({operation:"rotate",device_id:7})).json();
assert.notEqual(revised.token,token);
assert.equal((await adms("/iclock/getrequest/"+token+"?SN=ZK-A")).status,401);
assert.equal((await adms("/iclock/getrequest/"+revised.token+"?SN=ZK-A")).status,200);
assert.equal((await setActive(7,false)).status,200);
assert.equal((await adms("/iclock/getrequest/"+revised.token+"?SN=ZK-A")).status,401);
const logs=JSON.stringify(db.prepare("SELECT * FROM hrm_biometric_connector_rejections").all());
assert.ok(!logs.includes("ZK-A")&&!logs.includes("WEB-B")&&!logs.includes(token));
assert.equal(db.prepare("SELECT count(*) n FROM staff").get().n,3);
assert.equal(db.prepare("SELECT sum(ingest_enabled) n FROM hrm_attendance_devices").get().n,0);
console.log("PASS: real SQLite setup/activation, serial+token auth, revocation, tenant and branch isolation, ADMS time, legacy punch handoff, replay, redacted logs");
