import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {parseLogFilters,logQuery,rowCells,logCsv,LOG_HEADERS} from "../app/lib/cloud-ip-log-query.ts";
const f=parseLogFilters(new URLSearchParams({from:"2026-11-01T04:36:28",to:"2026-11-01T04:36:33",source:"flows"}));
assert.equal(f.start,"2026-10-31T22:36:28.000Z");
assert.throws(()=>parseLogFilters(new URLSearchParams({from:"2026-02-30T00:00",to:"2026-03-01T00:00"})));
assert.throws(()=>parseLogFilters(new URLSearchParams({from:"2026-11-01T00:00",to:"2026-11-03T00:00"})));
assert.throws(()=>parseLogFilters(new URLSearchParams({nat_port:"65536"})));
assert.throws(()=>logQuery(parseLogFilters(new URLSearchParams()),true,1,50,0));
const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE network_ingest_routers(id INTEGER,name TEXT,mikrotik_router_id INTEGER);CREATE TABLE erp_mikrotik_routers(id INTEGER,branch_id INTEGER,pop_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);CREATE TABLE network_pppoe_sessions(router_id INTEGER,session_id TEXT,pppoe_username TEXT,remote_ip TEXT,nas_ip TEXT,caller_id TEXT,started_at TEXT,last_seen_at TEXT,ended_at TEXT,UNIQUE(router_id,session_id));CREATE TABLE network_flow_records(id INTEGER,router_id INTEGER,session_id TEXT,pppoe_username TEXT,source_ip TEXT,source_port INTEGER,destination_ip TEXT,destination_port INTEGER,protocol TEXT,first_seen_at TEXT,translated_source_ip TEXT,translated_source_port INTEGER);CREATE TABLE network_nat_mappings(id INTEGER,router_id INTEGER,session_id TEXT,pppoe_username TEXT,private_ip TEXT,private_port INTEGER,destination_ip TEXT,destination_port INTEGER,protocol TEXT,mapping_started_at TEXT,public_ip TEXT,public_port INTEGER);INSERT INTO network_ingest_routers VALUES(1,'one',1),(2,'two',2);INSERT INTO erp_mikrotik_routers VALUES(1,1,1),(2,2,2);INSERT INTO staff_branch_scopes VALUES(7,1,1);");
const t="2026-10-31T22:36:30.000Z";
const start="2026-10-31T22:30:00.000Z",end="2026-10-31T23:00:00.000Z";
db.prepare("INSERT INTO network_pppoe_sessions VALUES(1,'s','demo','10.0.0.1','192.0.2.1','AA:BB:CC:DD:EE:FF',?,?,NULL)").run(start,end);
const add=db.prepare("INSERT INTO network_flow_records VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
for(const [id,router,sess,ip] of [[1,1,"s","10.0.0.1"],[2,2,"s","10.0.0.1"],[3,1,"s","10.0.0.2"],[4,1,"s","10.0.0.1"]])add.run(id,router,sess,"demo",ip,0,"198.51.100.1",443,"tcp",t,"203.0.113.1",60000);
db.prepare("INSERT INTO network_nat_mappings VALUES(1,1,'s','demo','10.0.0.1',0,'198.51.100.1',443,'tcp',?,'203.0.113.1',60000)").run(t);
function run(filters=f,admin=false){const q=logQuery(filters,admin,7,51,0);return db.prepare(q.sql).all(...q.values);}
const rows=run();assert.equal(rows.length,3);assert.equal(rows[0].id,4);assert.equal(rows[1].mac,null);assert.equal(rows[0].mac,"AA:BB:CC:DD:EE:FF");assert.equal(run(f,true).length,4);
assert.equal(run({...f,mac:"aa:bb:cc:dd:ee:ff"}).length,2);assert.equal(run({...f,nat_port:"60000"}).length,3);assert.equal(run({...f,router_id:"2"}).length,0);assert.equal(run({...f,user:"' OR 1=1 --"}).length,0);
const nat=run({...f,source:"nat"});assert.equal(nat.length,1);assert.equal(rowCells(nat[0])[10],60000);assert.equal(rowCells(nat[0])[6],0);assert.equal(rowCells(nat[0])[0],"2026-11-01 04:36:30");
// Add the existing schema's customer associations to this legacy fixture.
db.exec("ALTER TABLE network_pppoe_sessions ADD COLUMN customer_id INTEGER; ALTER TABLE network_flow_records ADD COLUMN customer_id INTEGER; ALTER TABLE network_nat_mappings ADD COLUMN customer_id INTEGER;");
db.exec("UPDATE network_pppoe_sessions SET customer_id=10 WHERE router_id=1; UPDATE network_flow_records SET customer_id=10 WHERE id IN(1,2,3); UPDATE network_flow_records SET customer_id=20 WHERE id=4; UPDATE network_nat_mappings SET customer_id=10 WHERE id=1;");
assert.deepEqual(run({...f,customer_id:"10"}).map(x=>x.id),[1],"Same historical router, username, IP, time and customer ID are required");
assert.equal(run({...f,customer_id:"20"}).length,0,"A mismatched customer association is not verified");
assert.equal(run({...f,customer_id:"10",router_id:"2"}).length,0,"Different router scope remains denied");
assert.equal(run({...f,source:"nat",customer_id:"10"}).length,1);
assert.throws(()=>parseLogFilters(new URLSearchParams({customer_id:"1 OR 1=1"})));
assert.throws(()=>parseLogFilters(new URLSearchParams({customer_id:"9007199254740992"})));
assert.equal(parseLogFilters(new URLSearchParams({customer_id:"10"})).customer_id,"10");
assert.equal(LOG_HEADERS.length,11);assert.match(logCsv([{...rows[0],username:"=1+1"}]),/"'=1\+1"/);assert.equal(logCsv(rows).split("\r\n").length,4);
db.close();console.log("PASS Cloud IP log projection: 11 columns, Dhaka bounds, scoped routers, verified session evidence, distinct records, port 0 and safe CSV.");

 // Execute the actual authenticated accounting handler against isolated
 // SQLite. No production connection, router command or token is involved.
{
 const {readFileSync}=await import("node:fs");
 const {createHash,webcrypto}=await import("node:crypto");
 const {runInNewContext}=await import("node:vm");
 const {default:ts}=await import("typescript");
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const worker=read("workers/app.ts");
 const range=(a,b)=>{const i=worker.indexOf(a),j=worker.indexOf(b,i);assert.ok(i>=0&&j>i);return worker.slice(i,j)};
 const source=range("function ingestHex(","async function handleNetworkIngestCredentials(")+range("function acctText(","// Local Hotspot uses")+"\nexports.ingest=handleNetworkAccountingIngest;";
 const exports={};
 runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
  {exports,crypto:webcrypto,TextEncoder,TextDecoder,Request,Response,Date});
 const sql=new DatabaseSync(":memory:");
 sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,client_code TEXT); CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,is_active INTEGER,last_seen_at TEXT); CREATE TABLE network_ingest_credentials(router_id INTEGER PRIMARY KEY,token_hash TEXT,last_seen_at TEXT,updated_at TEXT); CREATE TABLE btrc_accounting_router_settings(router_id INTEGER PRIMARY KEY,accounting_enabled INTEGER,session_enabled INTEGER,usage_enabled INTEGER,flow_enabled INTEGER,nat_enabled INTEGER,dns_enabled INTEGER); INSERT INTO network_ingest_routers VALUES(1,1,NULL),(2,1,NULL); INSERT INTO btrc_accounting_router_settings VALUES(1,1,1,1,1,1,0),(2,1,1,1,1,1,0);");
 for(const name of ["0048_client_usage_btrc_accounting.sql","0049_accounting_ingest_controls.sql","0050_accounting_event_retry_safety.sql"])sql.exec(read("migrations/"+name));
 const token="a".repeat(64), hash=value=>createHash("sha256").update(value).digest("hex");
 sql.prepare("INSERT INTO network_ingest_credentials(router_id,token_hash) VALUES(?,?)").run(1,hash(token));
 sql.prepare("INSERT INTO network_ingest_credentials(router_id,token_hash) VALUES(?,?)").run(2,hash("b".repeat(64)));
 let revoke=false,lost=false;
 const DB={
  prepare(query){return {values:[],bind(...values){this.values=values;return this},async first(){return sql.prepare(query).get(...this.values)??null},async all(){return {results:sql.prepare(query).all(...this.values)}},async run(){return {meta:sql.prepare(query).run(...this.values)}}}},
  async batch(statements){if(revoke){sql.exec("UPDATE btrc_accounting_router_settings SET nat_enabled=0 WHERE router_id=1");revoke=false}
   sql.exec("BEGIN");let result;try{result=[];for(const stmt of statements)result.push(await stmt.run());sql.exec("COMMIT")}catch(e){sql.exec("ROLLBACK");throw e}
   if(lost){lost=false;throw Error("synthetic response loss after commit")}return result}
 };
 const stamp=new Date().toISOString(),row={private_ip:"10.0.0.1",private_port:123,public_ip:"203.0.113.5",public_port:60000,protocol:"tcp",mapping_started_at:stamp};
 const payload=(id,records=[row])=>JSON.stringify({event_id:"cloudlog:"+id.repeat(64),event_type:"nat_mapping_batch",timestamp:stamp,records});
 const send=async(body,{exact=true,router=1,auth=token}={})=>{const headers={Authorization:"Bearer "+auth,"Content-Type":"application/json"};if(exact)headers["X-Jupiter-Accounting-Receipt"]="sha256-v1";const res=await exports.ingest(new Request("https://fixture.invalid/",{method:"POST",headers,body}),{DB},router);return {status:res.status,body:await res.json()}};
 const count=table=>sql.prepare("SELECT COUNT(*) AS n FROM "+table).get().n;
 try{
  assert.equal((await send(payload("a"))).status,503,"missing receipt migration fails closed");
  assert.equal(count("network_nat_mappings"),0);
  assert.equal((await send(payload("b"),{exact:false})).status,200,"legacy protocol works without migration");
  sql.exec(read("migrations/2026-11-29-dnsb-exact-receipt.sql"));
  assert.equal((await send(payload("b"))).status,409,"historical event has no proven digest");
  assert.equal((await send(payload("a"),{router:2})).status,401);
  assert.equal((await send(payload("a",[{...row,pppoe_username:"foreign"}]))).status,400);
  const original=payload("a"), fresh=await send(original);
  assert.equal(fresh.status,200);assert.equal(fresh.body.payload_sha256,hash(original));assert.equal(fresh.body.record_count,1);assert.equal(fresh.body.router_id,1);
  assert.equal(fresh.body.event_id,"cloudlog:"+"a".repeat(64));
  const dup=await send(original);assert.equal(dup.body.duplicate,true);assert.equal(dup.body.accepted,0);assert.equal(dup.body.payload_sha256,hash(original));
  assert.equal((await send(payload("a",[{...row,private_port:124}]))).status,409);
  assert.equal(count("network_nat_mappings"),2,"duplicate and changed payload never insert another row");
  sql.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON network_nat_mappings BEGIN SELECT RAISE(ABORT,'fixture insert failure'); END;");
  assert.equal((await send(payload("c"))).status,503);assert.equal(count("network_accounting_events"),2);
  sql.exec("DROP TRIGGER fixture_fail;");
  revoke=true;assert.equal((await send(payload("c"))).status,503);assert.equal(count("network_accounting_events"),2);
  sql.exec("UPDATE btrc_accounting_router_settings SET nat_enabled=1 WHERE router_id=1");
  lost=true;const recovered=await send(payload("c"));assert.equal(recovered.status,200);assert.equal(recovered.body.duplicate,true);assert.equal(recovered.body.payload_sha256,hash(payload("c")));
  assert.equal(count("network_nat_mappings"),3);
  assert.equal((await send(payload("c"),{router:2,auth:"b".repeat(64)})).status,200,"receipt identity remains router-scoped");
  assert.equal(count("network_nat_mappings"),4);
 }finally{sql.close()}
 console.log("PASS DNSB exact receipt: atomic log and digest, legacy compatibility, rollback, revoke, lost response and router scope.");
}
