/** Actual generic route/transport against a real HTTP receiver and actual
 * producer-built archive/tail. The legacy route supplies the parity oracle. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHash,webcrypto} from "node:crypto";
import {readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const repository=fileURLToPath(new URL("../",import.meta.url));
const plain=value=>JSON.parse(JSON.stringify(value));
const python=String.raw`
import datetime,importlib.util,json,os,sqlite3,sys,threading,traceback
from pathlib import Path
from contextlib import closing
path=Path(sys.argv[1])/"tools/oracle-receiver/test_history.py"
spec=importlib.util.spec_from_file_location("series_fixture",path)
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
Fixture=module.HistoryRuntimeTests;Fixture.setUpClass();receiver=Fixture.receiver;case=None
class QuietHandler(receiver.Handler):
    def log_message(self,*_args): pass
server=receiver.ThreadingHTTPServer(("127.0.0.1",0),QuietHandler)
thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
def reset():
    global case
    if case is not None: case.tearDown()
    case=Fixture();case.setUp()
    with closing(sqlite3.connect(case.source)) as db:
        db.executescript("""
          ALTER TABLE network_ingest_routers ADD COLUMN name TEXT;
          ALTER TABLE network_ingest_routers ADD COLUMN mikrotik_router_id INTEGER;
          UPDATE network_ingest_routers SET name='Allowed Router',mikrotik_router_id=70 WHERE id=1;
          UPDATE network_ingest_routers SET name='Other Router',mikrotik_router_id=80 WHERE id=2;
          CREATE TABLE tenant_installation_state(tenant_id TEXT NOT NULL);
          CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER);
          CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
          CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
          CREATE TABLE network_router_link_state(router_id INTEGER,link_type TEXT,interface_name TEXT);
          CREATE TABLE network_graph_definitions(id INTEGER PRIMARY KEY AUTOINCREMENT,device_type TEXT,device_id INTEGER,
            interface_name TEXT,graph_title TEXT,enabled INTEGER DEFAULT 1,created_by INTEGER,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT,UNIQUE(device_type,device_id,interface_name));
          CREATE TABLE network_graph_btrc_shares(graph_id INTEGER PRIMARY KEY,granted_by INTEGER,granted_at TEXT);
          CREATE TABLE network_graph_folders(id INTEGER PRIMARY KEY,staff_id INTEGER,device_type TEXT,name TEXT);
          CREATE TABLE network_graph_favorites(id INTEGER PRIMARY KEY,folder_id INTEGER,staff_id INTEGER,device_type TEXT,device_id INTEGER,interface_name TEXT);
          CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
          CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,device_type TEXT,branch_id INTEGER,pop_id INTEGER);
          CREATE TABLE olt_connector_samples(id INTEGER PRIMARY KEY,device_id INTEGER,item_key TEXT,sample_type TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,received_at TEXT);
          INSERT INTO erp_mikrotik_routers VALUES(70,1,10),(80,2,20);
          INSERT INTO staff_branch_scopes VALUES(4,1,10);
          INSERT INTO network_router_link_state VALUES(1,'interface','live-only'),(1,'interface','wan'),(2,'interface','private-link');
          INSERT INTO network_graph_definitions(id,device_type,device_id,interface_name,graph_title,created_by,created_at)
            VALUES(1,'mikrotik',1,'wan','Allowed WAN',4,'2026-12-07T00:00:00Z'),(2,'mikrotik',2,'private-link','Other WAN',4,'2026-12-07T00:00:00Z');
          INSERT INTO network_graph_btrc_shares VALUES(1,4,'2026-12-07T00:00:00Z');
          INSERT INTO network_graph_folders VALUES(1,4,'mikrotik','Fixture graphs');
          INSERT INTO network_graph_favorites VALUES(1,1,4,'mikrotik',1,'wan'),(2,1,4,'mikrotik',2,'private-link');
          INSERT INTO network_devices VALUES(9,'OLT Fixture','olt',1,10),(10,'Switch Fixture','switch',1,10);
        """)
        db.execute("INSERT INTO tenant_installation_state VALUES(?)",(case.config["tenant_id"],))
        db.executemany("INSERT INTO mikrotik_managed_routers VALUES(?,?)",[(70,case.config["tenant_id"]),(80,case.config["tenant_id"])])
        now=datetime.datetime.fromtimestamp(case.now,datetime.timezone.utc)
        def stamp(days=0,seconds=0): return (now-datetime.timedelta(days=days,seconds=seconds)).isoformat().replace("+00:00","Z")
        rows=[(11,1,'late11','wan',30,60,'2026-12-07T18:10:00Z',stamp()),
              (12,1,'late12','wan',80,160,'2026-12-07T18:20:00Z',stamp()),
              (13,1,'recent13','wan',100,200,stamp(seconds=600),stamp()),
              (14,1,'gap14','wan',60,120,stamp(days=3),stamp()),
              (15,1,'delayed15','wan',40,80,stamp(days=900),stamp()),
              (16,1,'aggregate16','aggregate',125,250,stamp(seconds=60),stamp()),
              (17,2,'foreign17','private-link',9999,9999,stamp(seconds=60),stamp())]
        ident=20
        for port,days in [('minute-span',.01),('hour-span',20),('day-span',100),('month-span',800)]:
            for offset in (0,days):
                rows.append((ident,1,'bucket'+str(ident),port,10.123456789012345,20.125,stamp(days=offset),stamp()))
                ident+=1
        db.executemany("INSERT INTO network_traffic_samples VALUES(?,?,?,?,?,?,?,?)",rows)
        db.execute("INSERT INTO olt_connector_samples VALUES(1,9,'pon1','pon',111,222,?,?)",(stamp(seconds=60),stamp()))
        db.commit()
    case.call(case.window('traffic'))
    os.environ['HISTORY_CONFIG']=str(case.config_file)
    return {'port':server.server_port,'source':str(case.source),'key':case.key.decode(),'config':case.config,'now_ms':case.now*1000,
            'archives':[str(path) for path in case.store.archives.values()],'tail':str(case.store.tail)}
def seed_primary_fixture():
    # Synthetic journal seed only; no product initialization or accepted handoff.
    for family in ("router_ping", "custom_ping"):
        case.call(case.window(family))
    store=case.store
    state=store._validated_state()
    state["primary"]={"generation":"fixture-generation","seal":"a"*64,"digest":"b"*64,"pending":None}
    with store.lock, closing(store._tail_connection()) as db:
        db.execute("BEGIN IMMEDIATE")
        store._save_state(db,state)
        db.commit()
    store._state_cache=None
    return {"generation":"fixture-generation","seal":"a"*64,"digest":"b"*64,"vector":store._primary_vector(state)}
print(json.dumps({'ready':True}),flush=True)
try:
    for line in sys.stdin:
        request=json.loads(line)
        try:
            if request['operation']=='reset': result=reset()
            elif request['operation']=='seed_primary_fixture': result=seed_primary_fixture()
            elif request['operation']=='stop': result={'stopped':True}
            else: raise ValueError('Unknown fixture command')
            print(json.dumps({'id':request['id'],'result':result}),flush=True)
            if request['operation']=='stop': break
        except BaseException as error:
            traceback.print_exc(file=sys.stderr)
            print(json.dumps({'id':request['id'],'error':str(error)}),flush=True)
finally:
    server.shutdown();server.server_close();thread.join()
    if case is not None:case.tearDown()
    Fixture.tearDownClass()
`;
const child=spawn(process.env.PYTHON||"python3",["-u","-c",python,repository],{stdio:["pipe","pipe","pipe"]});
let stderr="",sequence=0,readyResolve,readyReject;
const pending=new Map(),ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-16000);});
const lines=createInterface({input:child.stdout});
lines.on("line",line=>{
  const value=JSON.parse(line);if(value.ready){readyResolve();return;}
  const task=pending.get(value.id);if(!task)return;pending.delete(value.id);clearTimeout(task.timeout);
  if(value.error)task.reject(Error(value.error));else task.resolve(value.result);
});
child.on("error",readyReject);
const exited=new Promise(resolve=>child.on("exit",(code,signal)=>{
  const error=Error("Receiver fixture exited: "+(signal||code)+"\n"+stderr);readyReject(error);
  for(const task of pending.values()){clearTimeout(task.timeout);task.reject(error);}pending.clear();resolve({code,signal});
}));
function control(operation){return new Promise((resolve,reject)=>{
  const id=++sequence,timeout=setTimeout(()=>{pending.delete(id);reject(Error("Fixture timed out"));},15000);
  pending.set(id,{resolve,reject,timeout});child.stdin.write(JSON.stringify({id,operation})+"\n");
});}

let fixture,source,env,session,requests=[],queries=[],responseHook=null,denyRawHistory=false,rawAttempts=0;
const host="https://series.example.test/history/v1",realFetch=globalThis.fetch;
const principal={staffId:4,name:"Fixture",role:"employee",permissions:["network.mikrotik.view","network.olt.view","network.switch.view",
  "network.graphs.export","network.graphs.configure","network.graphs.folders.manage","network.graphs.share"]};
class FixtureDate extends Date {static now(){return fixture?.now_ms??Date.now();}}
function load(path,imports={}){
  const result=ts.transpileModule(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{fileName:path,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
  assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
  const exports={};runInNewContext(result.outputText,{exports,module:{exports},URL,Request,Response,Headers,TextEncoder,TextDecoder,
    AbortController,Date:FixtureDate,console,setTimeout,clearTimeout,crypto:webcrypto,
    async fetch(url,options){
      assert.equal(url,host);const body=JSON.parse(options.body);requests.push(body);
      const response=await realFetch("http://127.0.0.1:"+fixture.port+"/history/v1",options);
      return responseHook?responseHook(body,response):response;
    },require(name){assert.ok(Object.hasOwn(imports,name),"Unexpected import "+name);return imports[name];}
  },{filename:path,timeout:5000});return exports;
}
const policy=load("app/lib/payment-tenant-policy.server.ts");
const installation=load("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":policy});
const transport=load("app/lib/oracle-history.server.ts");
const series=load("app/lib/oracle-traffic-series.server.ts",{"./oracle-history.server":transport});
const route=load("app/routes/api.traffic-graphs.tsx",{
  "../lib/auth.server":{getStaffSession:async()=>session,hasPermission:(s,p)=>s.permissions.includes(p),isSameOrigin:()=>true},
  "../lib/installation-identity.server":installation,"../lib/oracle-history.server":transport,
  "../lib/oracle-traffic-series.server":series
});
function adapter(){
  return {withSession(mode){assert.equal(mode,"first-primary");return this;},prepare(sql){
    if(denyRawHistory&&/\bnetwork_traffic_samples\b/.test(sql)){rawAttempts++;throw Error("Primary route attempted raw history SQL");}
    // Only the clock is fixed for source-vs-receiver comparisons; execute the
    // production route's actual SQL and every original parameter unchanged.
    const clock=new Date(fixture.now_ms).toISOString();
    const statement=source.prepare(sql.replaceAll("'now'","'"+clock+"'"));let parameters=[];
    return {bind(...values){parameters=values;return this;},async all(){queries.push(sql);return{success:true,results:statement.all(...parameters)};},
      async first(){queries.push(sql);return statement.get(...parameters)||null;},async run(){queries.push(sql);const meta=statement.run(...parameters);return{success:true,meta:{changes:meta.changes,last_row_id:meta.lastInsertRowid}};}};
  },async batch(statements){source.exec("BEGIN IMMEDIATE");try{const results=[];for(const s of statements)results.push(await s.run());source.exec("COMMIT");return results;}catch(error){source.exec("ROLLBACK");throw error;}}};
}
async function reset(){
  if(source)source.close();fixture=await control("reset");source=new DatabaseSync(fixture.source);
  session=structuredClone(principal);requests=[];queries=[];responseHook=null;denyRawHistory=false;rawAttempts=0;
  env={DB:adapter(),PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:fixture.config.tenant_id,
    PAYMENT_POLICY_DB:{prepare(){throw Error("No registry access");}},ORACLE_HISTORY_MODE:"pinned-v1",
    ORACLE_HISTORY_URL:host,ORACLE_HISTORY_SOURCE_ID:fixture.config.source_db_id,ORACLE_HISTORY_HMAC_KEY:fixture.key};
}
const invoke=(query="",selectedEnv=env)=>route.loader({context:{cloudflare:{env:selectedEnv}},
  request:new Request("https://erp.example.test/api/network-traffic-graphs?type=mikrotik&device_id=1&interface=wan&"+query)});
const action=body=>route.action({context:{cloudflare:{env}},request:new Request("https://erp.example.test/api/network-traffic-graphs",{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})});
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const pins=()=>Object.fromEntries([fixture.source,fixture.tail,...fixture.archives].map(path=>[path,hash(path)]));
const json=async response=>{assert.equal(response.status,200,await response.clone().text());return response.json();};
let complete=false;
try{
  await ready;await reset();const initial=pins();
  const cases=["range=hour","range=six","range=day","range=week","range=month","range=quarter","range=half","range=lifetime",
    "range=custom&from=2026-12-08&to=2026-12-08","range=custom&from=2026-12-01&to=2026-12-08",
    "range=custom&from=2026-11-01&to=2026-12-08"];
  for(const query of cases){
    const expected=await json(await invoke(query,{...env,ORACLE_HISTORY_MODE:"disabled"}));
    queries=[];const actual=await json(await invoke(query));
    assert.deepEqual(actual,expected,"Actual legacy/Oracle route parity: "+query);
    assert.equal(queries.filter(sql=>/FROM network_traffic_samples/.test(sql)).length,1,"Oracle route reads only the current source MAX id");
    assert.ok(actual.samples.every(row=>!Object.hasOwn(row,"raw_payload")));
  }
  for(const [port,unit] of [["minute-span","minute"],["hour-span","hour"],["day-span","day"],["month-span","month"]]){
    const query="interface="+port+"&range=lifetime";
    const request=new Request("https://erp.example.test/api/network-traffic-graphs?type=mikrotik&device_id=1&"+query);
    const expected=await json(await route.loader({context:{cloudflare:{env:{...env,ORACLE_HISTORY_MODE:"disabled"}}},request}));
    const actual=await json(await route.loader({context:{cloudflare:{env}},request}));
    assert.deepEqual(actual,expected);assert.ok(actual.samples.every(row=>row.bucket_unit===unit));
  }
  assert.deepEqual(pins(),initial,"Graph reads leave source, archives and tail unchanged");
  assert.ok((await json(await invoke("range=day"))).interfaces.includes("live-only"));
  assert.equal((await json(await invoke("range=day"))).interfaces.includes("private-link"),false);
  console.log("PASS actual generic route parity: all ranges, four lifetime bucket units, delayed prefix/tail values, discovery and gaps");

  const legacyCsv=await invoke("range=lifetime&format=csv",{...env,ORACLE_HISTORY_MODE:"disabled"});
  const oracleCsv=await invoke("range=lifetime&format=csv");
  assert.equal(oracleCsv.status,200);assert.equal(await oracleCsv.text(),await legacyCsv.text());
  assert.equal(source.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='network.graphs.export'").get().n,2);
  session={...principal,permissions:principal.permissions.filter(x=>x!=="network.graphs.export")};const beforeDenied=requests.length;
  assert.equal((await invoke("range=lifetime&format=csv")).status,403);assert.equal(requests.length,beforeDenied);
  session=structuredClone(principal);
  const expected=await json(await invoke("range=lifetime"));
  responseHook=async(_body,response)=>{const v=await response.json();v.rows=v.rows.map(row=>({...row,raw_payload:"private",secret:"hidden"}));return Response.json(v);};
  assert.deepEqual(await json(await invoke("range=lifetime")),expected,"Private response fields never enter the report DTO");
  console.log("PASS CSV/export and projection: identical recorded evidence, canonical audit, denied export before IO and private-field removal");

  await reset();session={...principal,role:"admin"};
  responseHook=async(_body,response)=>{session={...principal,permissions:["network.mikrotik.view"]};return response;};
  const downgraded=await json(await invoke("range=lifetime"));
  assert.deepEqual(downgraded.devices.map(d=>d.id),[1]);assert.deepEqual(downgraded.favorites.map(f=>f.id),[1]);
  assert.deepEqual(downgraded.allowed,["mikrotik"]);assert.equal(downgraded.canConfigure,false);assert.equal(downgraded.canExport,false);
  await reset();responseHook=async(_body,response)=>{session=null;return response;};assert.equal((await invoke()).status,403);
  await reset();responseHook=async(_body,response)=>{source.exec("UPDATE staff_branch_scopes SET branch_id=2 WHERE staff_id=4");return response;};
  assert.equal((await invoke()).status,403);
  await reset();session={...principal,role:"admin"};responseHook=async(_body,response)=>{
    source.exec("DELETE FROM erp_mikrotik_routers WHERE id=70; UPDATE mikrotik_managed_routers SET tenant_id='foreign' WHERE router_id=70");return response;};
  assert.equal((await invoke()).status,403,"Missing inventory join cannot hide foreign canonical ownership");
  await reset();responseHook=async(_body,response)=>{source.exec("UPDATE tenant_installation_state SET tenant_id='foreign'");return response;};
  assert.equal((await invoke()).status,403);
  console.log("PASS current authority: role downgrade, selectors/favorites/controls, session/branch/tenant and orphaned-owner revocation");

  await reset();queries=[];responseHook=async()=>{throw Error("private outage detail");};
  const outage=await invoke();assert.equal(outage.status,503);assert.doesNotMatch(await outage.text(),/private outage/);
  assert.equal(queries.filter(sql=>/FROM network_traffic_samples/.test(sql)).length,1,"Outage cannot fall back to partial D1 graph data");
  responseHook=null;for(const bad of ["constructor","__proto__","toString","unknown"]){assert.equal((await invoke("range="+bad)).status,400);}
  for(const type of ["olt","switch"]){
    const before=requests.length,id=type==="olt"?9:10;
    const request=new Request(`https://erp.example.test/api/network-traffic-graphs?type=${type}&device_id=${id}&interface=pon1&range=day`);
    const actual=await json(await route.loader({context:{cloudflare:{env}},request}));
    const legacy=await json(await route.loader({context:{cloudflare:{env:{...env,ORACLE_HISTORY_MODE:"disabled"}}},request}));
    assert.deepEqual(actual,legacy);assert.equal(requests.length,before,"Unarchived OLT/switch sources stay on their existing path");
  }
  responseHook=async(_body,response)=>{const data=await response.json();data.router_id=2;return Response.json(data);};assert.equal((await invoke()).status,503);
  responseHook=async(_body,response)=>{const data=await response.json();data.rows[0].id=999999999;return Response.json(data);};assert.equal((await invoke("range=lifetime")).status,503);
  console.log("PASS failure/default scope: no fallback, malformed echo/data refusal, inherited-name range rejection and explicit legacy OLT/switch paths");

  await reset();const creation={type:"mikrotik",operation:"create_graphs",device_id:1,interfaces:["minute-span"]};
  const rawBefore=source.prepare("SELECT count(*) n FROM network_traffic_samples").get().n;
  assert.equal((await action(creation)).status,200);
  assert.equal(source.prepare("SELECT count(*) n FROM network_graph_definitions WHERE device_id=1 AND interface_name='minute-span'").get().n,1);
  assert.equal(source.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='network.graphs.configure'").get().n,1);
  assert.equal(source.prepare("SELECT count(*) n FROM network_traffic_samples").get().n,rawBefore);
  assert.equal((await action({...creation,interfaces:["phantom"]})).status,400);
  await reset();responseHook=async(_body,response)=>{session={...principal,permissions:["network.mikrotik.view"]};return response;};
  assert.equal((await action(creation)).status,403);assert.equal(source.prepare("SELECT count(*) n FROM network_graph_definitions").get().n,2);
  assert.equal(source.prepare("SELECT count(*) n FROM erp_audit_logs").get().n,0);
  await reset();responseHook=async()=>{throw Error("outage");};assert.equal((await action(creation)).status,503);
  assert.equal(source.prepare("SELECT count(*) n FROM network_graph_definitions").get().n,2);
  console.log("PASS graph configuration discovery: recorded Oracle interfaces, unchanged canonical batch/audit and revoked/outage refusal before writes");

  // Use the existing real Python receiver, original fixture archives, actual
  // Worker transport, canonical SQLite DDL and actual loader/action.
  await reset();
  const primaryExpected=[];
  for(const query of cases)primaryExpected.push(await json(await invoke(query,{...env,ORACLE_HISTORY_MODE:"disabled"})));
  const primary=await control("seed_primary_fixture");
  source.exec(transport.ORACLE_PRIMARY_FRONTIER_SCHEMA);
  for(const [index,family] of ["router_ping","custom_ping","traffic"].entries())
    source.prepare("INSERT INTO jupiter_history_frontier VALUES(?,?,?,?,?,?,?,?)").run(
      family,fixture.config.tenant_id,fixture.config.source_db_id,primary.generation,...primary.vector[index],primary.digest);
  env={...env,ORACLE_HISTORY_MODE:"disabled",ORACLE_HISTORY_PRIMARY_MODE:"sealed-v1",
    ORACLE_HISTORY_PRIMARY_GENERATION_ID:primary.generation,ORACLE_HISTORY_PRIMARY_SEAL:primary.seal};
  denyRawHistory=true;queries=[];requests=[];
  const primaryPins=pins();
  for(const [index,query] of cases.entries()){
    assert.deepEqual(await json(await invoke(query)),primaryExpected[index],"Sealed route parity: "+query);
    const sent=requests.at(-1);
    assert.equal(sent.operation,"primary_read");
    assert.equal(sent.read.operation,"traffic_series");
    assert.equal(sent.read.minimum_through_id,primary.vector[2][0]);
    assert.deepEqual(sent.canonical_vector,primary.vector);
    assert.equal(sent.canonical_digest,primary.digest);
  }
  assert.equal(rawAttempts,0);
  assert.deepEqual(pins(),primaryPins,"Primary graph reads do not modify source, archives or tail");
  const noIO=requests.length;
  for(const patch of [
    {ORACLE_HISTORY_PRIMARY_GENERATION_ID:undefined},{ORACLE_HISTORY_PRIMARY_SEAL:undefined},
    {ORACLE_HISTORY_MODE:"pinned-v1"},{ORACLE_HISTORY_PUBLISH_MODE:"verified-append-only-v1"},
    {RAW_HISTORY_SOURCE_MODE:"retained-source-v1"},{ORACLE_HISTORY_PRIMARY_MODE:"disabled"},
    {ORACLE_HISTORY_PRIMARY_MODE:"unknown"}
  ]){
    assert.equal((await invoke("",{...env,...patch})).status,503);
    assert.equal(requests.length,noIO,"Invalid/conflicting modes must not contact receiver");
  }
  assert.equal((await invoke("",{...env,ORACLE_HISTORY_PRIMARY_SEAL:"e".repeat(64)})).status,503);
  source.exec("UPDATE jupiter_history_frontier SET receipt_sha256='"+ "c".repeat(64)+"'");
  assert.equal((await invoke()).status,503);
  source.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run(primary.digest);
  responseHook=async(_body,response)=>{const out=await response.json();out.read_mac="0".repeat(64);return Response.json(out);};
  assert.equal((await invoke()).status,503);
  responseHook=async(_body,response)=>{source.exec("UPDATE jupiter_history_frontier SET receipt_sha256='"+ "d".repeat(64)+"'");return response;};
  assert.equal((await invoke()).status,503);
  source.prepare("UPDATE jupiter_history_frontier SET receipt_sha256=?").run(primary.digest);
  responseHook=async(_body,response)=>{session=null;return response;};
  assert.equal((await invoke()).status,403);
  session=structuredClone(principal);responseHook=null;
  const createCount=source.prepare("SELECT COUNT(*) n FROM network_graph_definitions").get().n;
  assert.equal((await action(creation)).status,200);
  assert.equal(source.prepare("SELECT COUNT(*) n FROM network_graph_definitions").get().n,createCount+1);
  responseHook=async(_body,response)=>{session={...principal,permissions:["network.mikrotik.view"]};return response;};
  assert.equal((await action({...creation,interfaces:["hour-span"]})).status,403);
  assert.equal(source.prepare("SELECT COUNT(*) n FROM network_graph_definitions").get().n,createCount+1);
  assert.equal(rawAttempts,0,"Primary failure must not enter raw SQL fallback");
  console.log("PASS sealed graph caller parity, primary frontier, mode/tamper/drift/permission denial and configuration discovery");
  complete=true;
}finally{
  if(source)source.close();try{await control("stop");}finally{child.stdin.end();}
  const outcome=await exited;if(complete)assert.equal(outcome.code,0,stderr);lines.close();
}
