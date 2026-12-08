/** The production TypeScript publisher reads real SQLite through a read-only
 * D1 adapter and signs real HTTP requests to the production Python receiver.
 * All databases, keys, archives and listeners belong to isolated fixtures. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHash, webcrypto} from "node:crypto";
import {readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const repository=fileURLToPath(new URL("../",import.meta.url));
const families={network_traffic_samples:"traffic",network_router_ping_samples:"router_ping",network_custom_ping_samples:"custom_ping"};
const tableNames=Object.keys(families);
const digest=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const plain=value=>JSON.parse(JSON.stringify(value));

// Reuse the existing real archive producer fixture. This program does not
// duplicate the receiver's publication, cursor or request authentication logic.
const python=String.raw`
import importlib.util,json,os,sqlite3,sys,threading,traceback
from contextlib import closing
from pathlib import Path
path=Path(sys.argv[1])/"tools/oracle-receiver/test_history.py"
spec=importlib.util.spec_from_file_location("publisher_receiver_fixture",path)
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
Fixture=module.HistoryRuntimeTests
Fixture.setUpClass()
receiver=Fixture.receiver
case=None
class QuietHandler(receiver.Handler):
    def log_message(self,*_args): pass
server=receiver.ThreadingHTTPServer(("127.0.0.1",0),QuietHandler)
thread=threading.Thread(target=server.serve_forever,daemon=True)
thread.start()
def reset():
    global case
    if case is not None: case.tearDown()
    case=Fixture()
    case.setUp()
    # Exercise actual central installation identity reads as well as the
    # publication's primary source SELECT. The registry is never queried.
    with closing(sqlite3.connect(case.source)) as db:
        db.execute("CREATE TABLE tenant_installation_state(tenant_id TEXT NOT NULL)")
        db.execute("INSERT INTO tenant_installation_state VALUES(?)",(case.config["tenant_id"],))
        db.commit()
    case.store.clock=__import__("time").time
    os.environ["HISTORY_CONFIG"]=str(case.config_file)
    prefixes={name:{"through_id":item["cutoff"],"row_count":item["prefix_rows"],
                    "source_sequence":item["sequence"],"row_sha256":item["row_sha256"]}
              for name,item in case.store.info.items()}
    return {"port":server.server_port,"source":str(case.source),"key":case.key.decode(),
            "config":case.config,"prefixes":prefixes,
            "archives":{name:str(path) for name,path in case.store.archives.items()}}
def inspect():
    with closing(sqlite3.connect(case.store.tail)) as db:
        db.row_factory=sqlite3.Row
        rows={name:[dict(row) for row in db.execute('SELECT * FROM "'+name+'" ORDER BY id')]
              for name in case.store.info}
        state=json.loads(db.execute("SELECT payload FROM jupiter_history_state WHERE singleton=1").fetchone()[0])
    return {"rows":rows,"state":state}
def source_query_cost(sql):
    # Exercise the production-generated SELECT on a synthetic in-memory copy.
    # VM instructions measure local traversal, never Cloudflare billed rows.
    results=[]
    with closing(sqlite3.connect(":memory:")) as probe:
        with closing(sqlite3.connect(case.source.as_uri()+"?mode=ro",uri=True)) as original:
            original.backup(probe)
        def measured(statement,values):
            ticks=0
            def progress():
                nonlocal ticks
                ticks+=1
                return 0
            probe.set_progress_handler(progress,100)
            try:
                cursor=probe.execute(statement,values)
                columns=[item[0] for item in cursor.description]
                rows=[dict(zip(columns,row)) for row in cursor.fetchall()]
                return rows,ticks*100
            finally:
                probe.set_progress_handler(None,0)
        for pending in (0,512,513):
            probe.execute("DELETE FROM network_traffic_samples")
            probe.execute("""WITH RECURSIVE numbers(n) AS (
                SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<?)
                INSERT INTO network_traffic_samples
                SELECT CASE WHEN n<=60000 THEN 2*n ELSE 120000+3*(n-60000) END,
                1,'cost-fixture-'||n,'wan',1.0,2.0,'2026-12-07T20:00:00Z','2026-12-07T20:00:01Z'
                FROM numbers""",(60000+pending,))
            rows,steps=measured(sql,(120000,))
            baseline,baseline_steps=measured("SELECT COUNT(*) AS count FROM network_traffic_samples WHERE id<=?",(120000,))
            exact_count_opcode=any(row[1]=="Count" and row[4]==0 for row in probe.execute("EXPLAIN "+sql,(120000,)))
            probe.execute("DELETE FROM network_traffic_samples WHERE id=2")
            after,_=measured(sql,(120000,))
            results.append({"pending":pending,"vm_steps":steps,"range_count_vm_steps":baseline_steps,
                            "retained_count":rows[0]["__history_retained_count"],"expected_retained_count":baseline[0]["count"],
                            "after_prefix_delete":after[0]["__history_retained_count"],
                            "picked_rows":rows[0]["__history_picked_rows"],"exact_count_opcode":exact_count_opcode})
    return {"sqlite_version":sqlite3.sqlite_version,"cases":results}
print(json.dumps({"ready":True}),flush=True)
try:
    for line in sys.stdin:
        request=json.loads(line)
        try:
            operation=request["operation"]
            if operation=="reset": result=reset()
            elif operation=="inspect": result=inspect()
            elif operation=="source_query_cost": result=source_query_cost(request["sql"])
            elif operation=="restart":
                active=receiver.HISTORY_SERVICE
                if active is not None: active.close()
                receiver.HISTORY_SERVICE=None
                result={"restarted":True}
            elif operation=="stop": result={"stopped":True}
            else: raise ValueError("Unknown fixture command")
            print(json.dumps({"id":request["id"],"result":result}),flush=True)
            if operation=="stop": break
        except BaseException as error:
            traceback.print_exc(file=sys.stderr)
            print(json.dumps({"id":request["id"],"error":type(error).__name__+": "+str(error)}),flush=True)
finally:
    server.shutdown(); server.server_close(); thread.join()
    if case is not None: case.tearDown()
    Fixture.tearDownClass()
`;

const child=spawn(process.env.PYTHON||"python3",["-u","-c",python,repository],{stdio:["pipe","pipe","pipe"]});
let stderr="",sequence=0,readyResolve,readyReject;
const pending=new Map();
const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-16000);});
const lines=createInterface({input:child.stdout});
lines.on("line",line=>{
  let value;
  try{value=JSON.parse(line);}catch{readyReject(new Error("Unexpected receiver fixture output"));return;}
  if(value.ready){readyResolve();return;}
  const task=pending.get(value.id);
  if(!task)return;
  pending.delete(value.id);
  clearTimeout(task.timeout);
  if(value.error)task.reject(new Error(value.error));else task.resolve(value.result);
});
child.on("error",error=>readyReject(error));
const exited=new Promise(resolve=>child.on("exit",(code,signal)=>{
  const error=new Error("Receiver fixture exited: "+(signal||code)+"\n"+stderr);
  readyReject(error);
  for(const task of pending.values()){clearTimeout(task.timeout);task.reject(error);}
  pending.clear();resolve({code,signal});
}));
function control(operation,fields={}){
  const id=++sequence;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{pending.delete(id);reject(new Error("Receiver fixture command timed out: "+operation));},15000);
    pending.set(id,{resolve,reject,timeout});
    child.stdin.write(JSON.stringify({id,operation,...fields})+"\n");
  });
}

let fixture,source,env,policy,requests=[],queries=[],sessions=[],responseHook=null,resultHook=null;
const fixtureHost="https://history-publisher.example.test/history/v1";
const realFetch=globalThis.fetch;
function load(path,imports={}){
  const code=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const compiled=ts.transpileModule(code,{fileName:path,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
  assert.equal((compiled.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
  const exports={};
  runInNewContext(compiled.outputText,{exports,module:{exports},URL,Request,Response,Headers,TextEncoder,TextDecoder,
    AbortController,Date,console,setTimeout,clearTimeout,crypto:webcrypto,
    fetch:async(url,options)=>{
      assert.equal(url,fixtureHost,"Only the explicitly configured fixture HTTPS endpoint may be requested");
      const body=JSON.parse(options.body);
      assert.ok(Buffer.byteLength(options.body)<=1024*1024,"Every signed wire request stays within the receiver body bound");
      const record={body,nonce:options.headers["X-Jupiter-History-Nonce"],bytes:Buffer.byteLength(options.body)};
      requests.push(record);
      // The production transport still validates HTTPS and signs the original
      // bytes. Only this fixture shim maps that one URL to a loopback listener.
      const response=await realFetch("http://127.0.0.1:"+fixture.port+"/history/v1",options);
      return responseHook?responseHook(record,response):response;
    },require(name){assert.ok(Object.hasOwn(imports,name),"Unexpected import "+name);return imports[name];}
  },{filename:path,timeout:5000});
  return exports;
}
const identityPolicy=load("app/lib/payment-tenant-policy.server.ts");
const installation=load("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":identityPolicy});
const transport=load("app/lib/oracle-history.server.ts");
const publisher=load("app/lib/oracle-history-publish.server.ts",{
  "./installation-identity.server":installation,"./oracle-history.server":transport
});
function adapter(){
  const prepare=sql=>{
    assert.match(sql,/^\s*(SELECT|WITH)\b/i,"Publisher and identity lookups issue only SELECT statements");
    const statement=source.prepare(sql);
    let parameters=[];
    return {bind(...values){parameters=values;return this;},async all(){
      queries.push({sql,parameters:[...parameters]});
      const response={success:true,results:statement.all(...parameters),meta:{rows_read:0}};
      response.meta.rows_read=response.results.length;
      return resultHook?resultHook(sql,response):response;
    },async first(){queries.push({sql,parameters:[...parameters]});return statement.get(...parameters)||null;},
    async run(){throw new Error("Source mutations are forbidden");}};
  };
  return {prepare,withSession(mode){assert.equal(mode,"first-primary");sessions.push(mode);return{prepare};}};
}
async function reset(){
  if(source)source.close();
  fixture=await control("reset");
  source=new DatabaseSync(fixture.source,{readOnly:true});
  source.exec("PRAGMA query_only=ON");
  requests=[];queries=[];sessions=[];responseHook=null;resultHook=null;
  policy={version:1,tenant_id:fixture.config.tenant_id,source_db_id:fixture.config.source_db_id,
    source_sha256:fixture.config.source_sha256,
    archive_sha256:{ping:fixture.config.ping_archive_sha256,graph:fixture.config.graph_archive_sha256},
    baseline_verification_sha256:createHash("sha256").update(JSON.stringify(fixture.prefixes)).digest("hex"),
    prefixes:fixture.prefixes};
  env={DB:adapter(),PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:fixture.config.tenant_id,
    PAYMENT_POLICY_DB:{prepare(){throw Error("Publisher may not read or mutate a payment registry");}},
    ORACLE_HISTORY_PUBLISH_MODE:"verified-append-only-v1",ORACLE_HISTORY_PUBLISH_POLICY:JSON.stringify(policy),
    ORACLE_HISTORY_URL:fixtureHost,ORACLE_HISTORY_SOURCE_ID:fixture.config.source_db_id,ORACLE_HISTORY_HMAC_KEY:fixture.key};
}
function edit(sql,...parameters){
  const editor=new DatabaseSync(fixture.source);
  try{if(parameters.length)editor.prepare(sql).run(...parameters);else editor.exec(sql);}finally{editor.close();}
}
function snapshot(){return{source:digest(fixture.source),archives:Object.fromEntries(Object.entries(fixture.archives).map(([kind,path])=>[kind,digest(path)]))};}
function publications(){return requests.filter(item=>item.body.operation==="publish_window");}
function sourceRows(table,cutoff){return plain(source.prepare('SELECT * FROM "'+table+'" WHERE id>? ORDER BY id').all(cutoff));}
const run=(overrides={})=>publisher.runOracleHistoryPublisher({...env,...overrides});
const rejects=(overrides={})=>assert.rejects(run(overrides),/Oracle history publication unavailable/);
async function assertNoPublicationAfterFailure(action){
  const before=snapshot(),state=await control("inspect"),count=publications().length;
  await action();
  assert.equal(publications().length,count);
  assert.deepEqual(await control("inspect"),state);
  assert.deepEqual(snapshot(),before,"The publisher cannot change the canonical source or pinned archives");
}

let complete=false;
try{
  await ready;
  await reset();
  for(const change of [{ORACLE_HISTORY_PUBLISH_MODE:undefined},{ORACLE_HISTORY_PUBLISH_MODE:"disabled"},
    {ORACLE_HISTORY_PUBLISH_MODE:undefined,ORACLE_HISTORY_MODE:"pinned-v1"}]){
    assert.deepEqual(plain(await run(change)),{enabled:false});
  }
  assert.equal(requests.length,0);assert.equal(queries.length,0);
  for(const change of [{ORACLE_HISTORY_PUBLISH_MODE:"typo"},{ORACLE_HISTORY_PUBLISH_POLICY:undefined},
    {ORACLE_HISTORY_PUBLISH_POLICY:JSON.stringify({...policy,rows:[]})},
    {ORACLE_HISTORY_PUBLISH_POLICY:JSON.stringify({...policy,baseline_verification_sha256:""})},
    {ORACLE_HISTORY_PUBLISH_POLICY:JSON.stringify({...policy,source_db_id:"other-source"})},
    {PAYMENT_POLICY_TENANT_ID:"other-tenant"}])await assertNoPublicationAfterFailure(()=>rejects(change));
  assert.equal(requests.length,0,"Invalid activation/identity/policy never requests receiver status");
  console.log("PASS publication activation: separate read/write opt-ins, immutable policy and canonical installation identity");

  await reset();
  // A new source event exercises IEEE-754 precision and non-ASCII values. It
  // follows the retained AUTOINCREMENT sequence without renumbering old IDs.
  edit("INSERT INTO network_traffic_samples VALUES(11,1,?, ?, ?, ?, ?, ?)",
    'g11-"বাংলা',"wan-β",0.12345678901234566,123456789.01234567,"2026-12-07T20:00:00Z","2026-12-07T20:00:01Z");
  const before=snapshot(),first=plain(await run());
  assert.equal(transport.oracleHistoryEnabled(env),false,"Publishing can catch up before history reads are activated");
  assert.equal(first.enabled,true);assert.equal(first.tables.length,3);
  assert.equal(first.tables.every(item=>item.up_to_date),true);
  assert.deepEqual(sessions,["first-primary","first-primary","first-primary"]);
  assert.equal(queries.filter(item=>item.sql.includes("__history_retained_count")).length,3);
  const retained=await control("inspect");
  for(const table of tableNames){
    assert.deepEqual(retained.rows[table],sourceRows(table,policy.prefixes[table].through_id),"Every original field and source ID reaches "+table);
    const window=publications().find(item=>item.body.family===families[table]).body;
    assert.equal(window.after_id,policy.prefixes[table].through_id);
    assert.deepEqual(window.rows,retained.rows[table]);
  }
  assert.deepEqual(retained.rows.network_traffic_samples.map(row=>row.id),[7,11],"Existing ID gaps are not mistaken for lost rows or filled with synthetic rows");
  assert.equal(retained.rows.network_router_ping_samples[0].id,4);
  assert.equal(retained.rows.network_custom_ping_samples[0].id,4,"Ping families preserve independent overlapping IDs");
  assert.deepEqual(snapshot(),before);
  const reads={...env,ORACLE_HISTORY_MODE:"pinned-v1"};
  const graph=await transport.readOracleBtrcDaily(reads,{tenant:policy.tenant_id,routerId:1,interfaceName:"wan",from:"2026-12-08",to:"2026-12-08",minimumThroughId:11});
  assert.equal(graph.rows[0].samples,2);assert.equal(graph.rows[0].average_rx_bps,50);
  const packet=await transport.readOraclePacketLoss(reads,policy.tenant_id,[{id:1,name:"Router One"},{id:2,name:"Router Two"}],
    {routerId:0,target:"",fromMs:Date.parse("2026-12-08T00:00:00+06:00"),toMs:Date.parse("2026-12-08T00:00:00+06:00"),limit:100,offset:0},
    {network_router_ping_samples:4,network_custom_ping_samples:4});
  assert.equal(packet.total,4);assert.deepEqual(Array.from(packet.rows,row=>row.id).sort((a,b)=>a-b),[1,1,4,4]);
  assert.equal(packet.rows.some(row=>"raw_payload" in row),false);
  const count=publications().length,again=plain(await run());
  assert.equal(again.tables.every(item=>item.published_rows===0&&item.up_to_date),true);
  assert.equal(publications().length,count,"Caught-up sources do not republish acknowledged windows");
  assert.equal(new Set(requests.map(item=>item.nonce)).size,requests.length);
  assert.deepEqual(snapshot(),before);
  console.log("PASS real TS to Python receiver: primary snapshots, exact values/IDs, independent families, status coverage and downstream reads");

  await reset();
  const retryBefore=snapshot();
  let lost=false;
  responseHook=async(record,response)=>{
    if(record.body.operation==="publish_window"&&!lost){lost=true;await response.arrayBuffer();throw Error("Fixture lost committed ACK");}
    return response;
  };
  await rejects();
  assert.deepEqual((await control("inspect")).rows.network_traffic_samples.map(row=>row.id),[7]);
  await control("restart");
  responseHook=null;
  const resumed=plain(await run());
  assert.equal(resumed.tables.find(item=>item.table==="network_traffic_samples").published_rows,0);
  assert.equal(publications().filter(item=>item.body.family==="traffic").length,1,"Restart resumes the authenticated committed cursor after a lost ACK");
  assert.equal(resumed.tables.every(item=>item.up_to_date),true);
  assert.deepEqual(snapshot(),retryBefore);
  console.log("PASS durable retry: committed-but-lost ACK, receiver restart and cursor-based resume without duplicate rows");

  await reset();
  const statusChanges=[
    status=>{status.source_sha256="0".repeat(64);},
    status=>{status.archive_sha256.ping="0".repeat(64);},
    status=>{status.prefixes.network_traffic_samples.row_sha256="0".repeat(64);},
    status=>{status.prefixes.network_traffic_samples.columns[0][1]="TEXT";},
    status=>{status.coverage.network_traffic_samples.row_count=1;},
    status=>{status.source_db_id="other-source";},
  ];
  for(const change of statusChanges){
    responseHook=async(record,response)=>{const body=await response.json();if(record.body.operation==="publisher_status")change(body);return Response.json(body);};
    await assertNoPublicationAfterFailure(()=>rejects());
  }
  assert.equal(sessions.length,0,"Unqualified receiver status cannot select canonical source windows");
  responseHook=null;
  await assertNoPublicationAfterFailure(()=>rejects({DB:{prepare:env.DB.prepare}}));
  console.log("PASS publisher status: source/archive/digest/schema/cursor mismatch and missing primary sessions fail closed");

  // Each mutation belongs only to this fixture source. The production publisher
  // itself sees a read-only database and must reject drift before publication.
  for(const mutation of [
    "DELETE FROM network_traffic_samples WHERE id=1",
    "ALTER TABLE network_traffic_samples ADD COLUMN unexpected TEXT",
    "CREATE TRIGGER unexpected_history_mutation AFTER INSERT ON network_traffic_samples BEGIN SELECT 1; END",
    "UPDATE sqlite_sequence SET seq=6 WHERE name='network_traffic_samples'",
    "UPDATE network_traffic_samples SET rx_bps='invalid-real' WHERE id=7",
  ]){
    await reset();edit(mutation);
    await assertNoPublicationAfterFailure(()=>rejects());
  }
  await reset();await run();
  edit("DELETE FROM network_traffic_samples WHERE id=7");
  await assertNoPublicationAfterFailure(()=>rejects());
  await reset();
  edit("INSERT INTO network_traffic_samples VALUES(11,1,'g11','wan',1,2,'2026-12-07T20:00:00Z','2026-12-07T20:00:01Z')");
  resultHook=(sql,result)=>sql.includes("__history_retained_count")?{...result,results:result.results.slice(1)}:result;
  await assertNoPublicationAfterFailure(()=>rejects());
  console.log("PASS source drift: deleted prefix/acknowledged rows, changed schema/trigger/sequence/type and truncated source results");

  for(const pendingRows of [512,513]){
    await reset();
    edit(`WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM numbers WHERE n<${pendingRows-2})
      INSERT INTO network_traffic_samples SELECT 11+3*n,1,'count-window-'||n,'wan',1.0,2.0,
      '2026-12-07T20:00:00Z','2026-12-07T20:00:01Z' FROM numbers`);
    const before=snapshot(),expected=sourceRows("network_traffic_samples",2);
    assert.equal(expected.length,pendingRows);
    const first=plain(await run()).tables.find(item=>item.table==="network_traffic_samples");
    assert.equal(first.published_rows,512);
    assert.equal(first.up_to_date,pendingRows===512);
    await run();
    assert.deepEqual((await control("inspect")).rows.network_traffic_samples,expected);
    assert.deepEqual(snapshot(),before);
  }
  const sourceSql=queries.find(item=>item.sql.includes("__history_retained_count")&&item.sql.includes('FROM "network_traffic_samples"')).sql;
  const costBefore=snapshot(),cost=await control("source_query_cost",{sql:sourceSql});
  assert.deepEqual(snapshot(),costBefore,"Traversal measurements use only an isolated synthetic copy");
  for(const item of cost.cases){
    assert.equal(item.retained_count,60000);
    assert.equal(item.retained_count,item.expected_retained_count);
    assert.equal(item.after_prefix_delete,59999,"Both count paths must detect missing retained rows despite ID gaps");
    assert.equal(item.picked_rows,Math.min(item.pending,512));
    assert.equal(item.exact_count_opcode,true,"Whole-table count must remain exact, never the estimated Count opcode");
  }
  const [caughtUp,completeWindow,largerBacklog]=cost.cases;
  assert.ok(caughtUp.vm_steps<caughtUp.range_count_vm_steps/10);
  assert.ok(completeWindow.vm_steps<completeWindow.range_count_vm_steps);
  assert.ok(largerBacklog.vm_steps>completeWindow.vm_steps+50000,"A backlog beyond the bounded candidate retains full prefix traversal");
  console.log("PASS exact retained counts: 512/513-row publication, gapped IDs, deleted prefix and actual SQLite "+cost.sqlite_version+
    " VM steps "+cost.cases.map(item=>item.pending+"="+item.vm_steps).join(", ")+"; D1 metering unmeasured");

  await reset();
  let invalidAck=false;
  responseHook=async(record,response)=>{
    if(record.body.operation!=="publish_window"||invalidAck)return response;
    invalidAck=true;const body=await response.json();body.accepted_rows+=1;return Response.json(body);
  };
  await rejects();
  assert.equal(publications().length,1,"An invalid ACK stops this invocation before other families");
  responseHook=null;
  await run();
  for(const table of tableNames)assert.deepEqual((await control("inspect")).rows[table],sourceRows(table,policy.prefixes[table].through_id));
  console.log("PASS ACK validation: mismatched acceptance cannot claim completion and the next invocation reconciles actual committed state");

  await reset();
  // Large real payloads force byte-limited windows below the 512-row ceiling.
  const payload='"বাংলা\\'.repeat(14000);
  for(let id=11;id<31;id++)edit("INSERT INTO network_router_ping_samples SELECT ?,router_id,?,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,?,source_ip,destination_ip,wan_interface,gateway_ip FROM network_router_ping_samples WHERE id=4",id,"large-"+id,payload);
  const byteBefore=snapshot(),bounded=plain(await run());
  const pingWindow=publications().find(item=>item.body.family==="router_ping");
  assert.ok(pingWindow.body.rows.length>0&&pingWindow.body.rows.length<21);
  assert.ok(pingWindow.bytes<=1024*1024);
  assert.equal(bounded.tables.find(item=>item.table==="network_router_ping_samples").up_to_date,false);
  assert.deepEqual((await control("inspect")).rows.network_router_ping_samples,pingWindow.body.rows);
  assert.deepEqual(snapshot(),byteBefore);
  await reset();
  edit("UPDATE network_router_ping_samples SET raw_payload=? WHERE id=4","x".repeat(1024*1024));
  await rejects();
  assert.equal(publications().some(item=>item.body.family==="router_ping"),false,"An individually oversized row is never skipped or truncated to advance coverage");
  assert.deepEqual((await control("inspect")).rows.network_router_ping_samples,[]);
  console.log("PASS byte bounds: complete bounded windows preserve large Unicode payloads and oversized first rows cannot advance coverage");
  complete=true;
}finally{
  if(source)source.close();
  if(child.exitCode===null){
    try{await control("stop");}catch{child.kill("SIGTERM");}
  }
  const outcome=await exited;
  lines.close();
  if(complete)assert.equal(outcome.code,0,"Receiver fixture must shut down cleanly: "+stderr);
}
