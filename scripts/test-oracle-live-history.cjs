/** Real signed TypeScript -> Python history requests on producer-built fixtures.
 * The fetch shim changes only transport plumbing; authentication, archive/tail
 * validation, legacy SQL, paging and response parsing run production code. */
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {webcrypto}=require("node:crypto");
const {readFileSync}=require("node:fs");
const path=require("node:path");
const {createInterface}=require("node:readline");
const {runInNewContext}=require("node:vm");
const ts=require("typescript");

const repository=path.resolve(__dirname,"..");
const python=String.raw`
import json,sys,traceback
from pathlib import Path
sys.path.insert(0,str(Path(sys.argv[1])/"tools/oracle-receiver"))
from test_history_live import HistoryLiveTests as Fixture
Fixture.setUpClass()
case=Fixture()
case.setUp()
try:
    case.live_fixture(traffic_rows=2890,large_pings=42)
    print(json.dumps({"ready":True,"tenant":case.config["tenant_id"],"source":case.config["source_db_id"],
                      "key":case.key.decode(),"minimum":case.minima,"routers":case.routers,
                      "targets":case.targets,"now":case.now_ms}),flush=True)
    for line in sys.stdin:
        command=json.loads(line)
        try:
            if command["operation"]=="stop":
                print(json.dumps({"id":command["id"],"result":{"stopped":True}}),flush=True)
                break
            headers=command["headers"]
            try:
                result=case.store.execute(command["body"].encode(),headers["X-Jupiter-History-Timestamp"],
                    headers["X-Jupiter-History-Nonce"],headers["X-Jupiter-History-Signature"])
                status=200
            except case.history.HistoryError as error:
                result={"success":False,"error":error.code};status=error.status
            print(json.dumps({"id":command["id"],"result":{"status":status,"body":result}}),flush=True)
        except BaseException as error:
            traceback.print_exc(file=sys.stderr)
            print(json.dumps({"id":command["id"],"error":str(error)}),flush=True)
finally:
    case.tearDown();Fixture.tearDownClass()
`;

const child=spawn(process.env.PYTHON||"python3",["-u","-c",python,repository],{stdio:["pipe","pipe","pipe"]});
const pending=new Map();
let sequence=0,stderr="",resolveReady,rejectReady,metadata;
const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-12000);});
createInterface({input:child.stdout}).on("line",line=>{
  let value;
  try{value=JSON.parse(line);}catch(error){rejectReady(error);return;}
  if(value.ready){resolveReady(value);return;}
  const task=pending.get(value.id);
  if(!task)return;
  pending.delete(value.id);clearTimeout(task.timeout);
  if(value.error)task.reject(new Error(value.error));else task.resolve(value.result);
});
child.on("error",rejectReady);
const exited=new Promise(resolve=>child.on("exit",(code,signal)=>{
  const error=new Error("History fixture exited: "+(signal||code)+"\n"+stderr);
  rejectReady(error);
  for(const task of pending.values()){clearTimeout(task.timeout);task.reject(error);}
  pending.clear();resolve(code);
}));
function control(fields){
  const id=++sequence;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{pending.delete(id);reject(new Error("History fixture timed out"));},15000);
    pending.set(id,{resolve,reject,timeout});
    child.stdin.write(JSON.stringify({id,...fields})+"\n");
  });
}

let calls=0,hook=null,lastBody;
const endpoint="https://history-live.example.test/history/v1";
function load(relative,imports={}){
  const compiled=ts.transpileModule(readFileSync(path.join(repository,relative),"utf8"),{
    fileName:relative,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
  assert.equal((compiled.diagnostics||[]).filter(row=>row.category===ts.DiagnosticCategory.Error).length,0);
  const exports={};
  class FixtureDate extends Date {static now(){return metadata.now;}}
  runInNewContext(compiled.outputText,{exports,module:{exports},URL,Request,Response,Headers,TextEncoder,TextDecoder,
    AbortController,Date:FixtureDate,setTimeout,clearTimeout,crypto:webcrypto,
    fetch:async(url,options)=>{
      assert.equal(url,endpoint);assert.equal(options.redirect,"error");assert.equal(options.method,"POST");
      calls++;lastBody=JSON.parse(options.body);
      assert.ok(!options.body.includes(metadata.key));
      let reply=await control({operation:"read",body:options.body,headers:options.headers});
      if(hook)reply=await hook(reply,lastBody);
      return Response.json(reply.body,{status:reply.status});
    },require(name){assert.ok(Object.hasOwn(imports,name),"Unexpected import "+name);return imports[name];}
  },{filename:relative,timeout:5000});
  return exports;
}
const plain=value=>JSON.parse(JSON.stringify(value));

(async()=>{
  try{
    metadata=await ready;
    const history=load("app/lib/oracle-history.server.ts");
    const live=load("app/lib/oracle-live-history.server.ts",{"./oracle-history.server":history});
    const env={ORACLE_HISTORY_MODE:"pinned-v1",ORACLE_HISTORY_URL:endpoint,ORACLE_HISTORY_HMAC_KEY:metadata.key,ORACLE_HISTORY_SOURCE_ID:metadata.source};
    const workspace={tenant:metadata.tenant,routerIds:[1],targets:metadata.targets,minimum:metadata.minimum,asOfMs:metadata.now,ping:true,graph:true};
    const ipam={tenant:metadata.tenant,routerId:1,targets:metadata.targets,
      minimum:{network_router_ping_samples:metadata.minimum.network_router_ping_samples,network_custom_ping_samples:metadata.minimum.network_custom_ping_samples},cutoff:"2026-12-07T23:55:00.000Z"};
    const status={tenant:metadata.tenant,routers:metadata.routers,targets:[],minimum:{...metadata.minimum,network_custom_ping_samples:0},asOfMs:metadata.now,mode:"full"};
    const ping={...status,targets:metadata.targets,minimum:{...metadata.minimum,network_traffic_samples:0},mode:"ping"};
    const before=calls;
    await assert.rejects(live.readOracleWorkspaceLive({...env,ORACLE_HISTORY_MODE:"disabled"},workspace),/unavailable/);
    assert.equal(calls,before,"Disabled mode never contacts the receiver");
    const current=await live.readOracleWorkspaceLive(env,workspace);
    assert.equal(current.traffic.rx_bps,10);assert.equal(current.history.length,2);
    assert.equal(current.pings.find(row=>row.target_key==="gateway").latency_ms,0);
    assert.equal(current.pings.find(row=>row.target_key===metadata.targets[1].target_key).status,"unknown");
    const probes=await live.readOracleIpamProbes(env,ipam);
    assert.deepEqual(plain(probes.map(row=>row.latency_ms)),[0,66,55]);
    assert.ok(Date.parse(probes.at(-1).source_timestamp)>metadata.now,"IPAM keeps future samples admitted by the legacy lower bound");
    const full=await live.readOracleIngestStatus(env,status);
    assert.equal(full.trafficSamples.filter(row=>row.interface_name==="many").length,2881);
    assert.ok(full.trafficSamples.length>2881);
    assert.equal(full.trafficSamples.find(row=>row.id===9).previous_source_timestamp,"2026-12-06T23:59:00Z");
    assert.ok(full.pingHistory.some(row=>row.router_id===2),"Full mode does not prefilter inactive/policy-disabled IDs before history100");
    const callStart=calls,pingRows=await live.readOracleIngestStatus(env,ping);
    assert.equal(pingRows.pingSamples.length,47);assert.ok(calls-callStart>1,"Large raw payloads require complete bounded pages");
    assert.equal(pingRows.pingSamples.some(row=>row.router_id===1&&row.target_key===metadata.targets[0].target_key),false);
    const unicode=await live.readOracleIngestStatus(env,{...ping,routers:metadata.routers.map((row,index)=>({...row,name:index?"😀-router":"Ｊ-router"}))});
    assert.equal(unicode.pingSamples[0].router_name,"Ｊ-router","Validation uses SQLite UTF-8 order for canonical names");
    console.log("PASS live transport: actual signed receiver, producer archive/tail, workspace/IPAM semantics, fixed complete pages and Unicode names");

    for(const mutate of [
      reply=>{reply.body.next_offset=null;},
      reply=>{reply.body.next_offset++;},
      reply=>{reply.body.records.pop();},
      reply=>{reply.body.records[0].row.router_id=999;},
      reply=>{reply.body.records[0].row.router_name="Another router";},
      reply=>{reply.body.records[0].row.id=metadata.minimum.network_router_ping_samples+1;},
      reply=>{reply.body.coverage.network_router_ping_samples.through_id=0;},
      reply=>{reply.body.records[0].family="traffic";},
      reply=>{reply.body.records.reverse();}
    ]){
      hook=reply=>{mutate(reply);return reply;};
      await assert.rejects(live.readOracleIngestStatus(env,ping),/unavailable/);
    }
    for(const failure of ["missing","snapshot","counts","duplicate","empty"]){
      let first;
      hook=(reply,request)=>{
        if(request.offset===0){first=reply.body.records[0];return reply;}
        if(failure==="missing")return {status:503,body:{success:false}};
        if(failure==="snapshot"){
          reply.body.snapshot_through_ids.network_router_ping_samples++;
          reply.body.coverage.network_router_ping_samples.through_id++;
          reply.body.coverage.network_router_ping_samples.source_sequence++;
        }
        if(failure==="counts")reply.body.counts.pingSamples++;
        if(failure==="duplicate")reply.body.records[0]=first;
        if(failure==="empty")reply.body.records=[];
        return reply;
      };
      await assert.rejects(live.readOracleIngestStatus(env,ping),/unavailable/,failure);
    }
    hook=reply=>{for(const record of reply.body.records||[])record.row.unrecognized_secret="must-never-escape";return reply;};
    assert.equal(JSON.stringify(await live.readOracleIngestStatus(env,ping)).includes("must-never-escape"),false);
    hook=null;
    await assert.rejects(live.readOracleIngestStatus(env,{...ping,minimum:{...ping.minimum,network_router_ping_samples:999999}}),/unavailable/);
    for(const operation of [()=>live.readOracleWorkspaceLive(env,{...workspace,routerIds:[1,1]}),
      ()=>live.readOracleIpamProbes(env,{...ipam,routerId:0}),()=>live.readOracleIngestStatus(env,{...ping,targets:[...metadata.targets,...metadata.targets]})]){
      const start=calls;await assert.rejects(operation(),/unavailable/);assert.equal(calls,start);
    }
    console.log("PASS live transport rejection: missing/changed/duplicate/truncated pages, false scope/coverage, unknown fields and invalid inputs");
  }finally{
    hook=null;
    if(child.exitCode===null){await control({operation:"stop"});child.stdin.end();}
    assert.equal(await exited,0,stderr);
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
