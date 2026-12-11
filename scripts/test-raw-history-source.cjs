/** Isolated complete retained-source transfer, actual D1-style SQLite batches,
 * real Agent handler and signed publisher-to-receiver integration. */
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {createHash,webcrypto}=require("node:crypto");
const {readFileSync}=require("node:fs");
const path=require("node:path");
const {createInterface}=require("node:readline");
const {DatabaseSync}=require("node:sqlite");
const {runInNewContext}=require("node:vm");
const ts=require("typescript");
const root=path.resolve(__dirname,"..");
const canonical=value=>Array.isArray(value)?"["+value.map(canonical).join(",")+"]":value!==null&&typeof value==="object"?
  "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonical(value[key])).join(",")+"}":JSON.stringify(value);
const sha=value=>createHash("sha256").update(value).digest("hex");
const plain=value=>JSON.parse(JSON.stringify(value));
const python=String.raw`
import json,re,shutil,sqlite3,sys,time,traceback
from contextlib import closing
from pathlib import Path
sys.dont_write_bytecode=True
root=Path(sys.argv[1]);sys.path.insert(0,str(root/"tools/oracle-receiver"))
from test_history import HistoryRuntimeTests as Fixture
Fixture.setUpClass();case=Fixture();case.setUp()
try:
    # Use the real raw table DDL/defaults: the base archive fixture deliberately
    # omits received_at defaults, whereas actual ingress relies on those defaults.
    case.store.close()
    previous=case.source;case.source=case.root/"writer-source.sqlite"
    with closing(sqlite3.connect(previous)) as old, closing(sqlite3.connect(case.source)) as db:
        db.execute("CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY)")
        db.executemany("INSERT INTO network_ingest_routers VALUES(?)",old.execute("SELECT id FROM network_ingest_routers"))
        db.execute("CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY NOT NULL)")
        db.executemany("INSERT INTO network_ping_targets VALUES(?)",old.execute("SELECT target_key FROM network_ping_targets"))
        for table,migration in (("network_traffic_samples","0029_network_traffic_samples.sql"),("network_router_ping_samples","0039_mikrotik_live_telemetry.sql"),("network_custom_ping_samples","0062_packet_loss_sites.sql")):
            sql=re.search(r"CREATE TABLE IF NOT EXISTS "+table+r" \(.*?\);",(root/"migrations"/migration).read_text(),re.S).group()
            db.execute(sql)
            if table=="network_router_ping_samples":
                db.execute("ALTER TABLE network_router_ping_samples ADD COLUMN raw_payload TEXT")
                for column in ("source_ip","destination_ip","wan_interface","gateway_ip"):
                    db.execute("ALTER TABLE network_router_ping_samples ADD COLUMN "+column+" TEXT")
            columns=[row[1] for row in old.execute("PRAGMA table_info("+table+")")]
            db.executemany("INSERT INTO "+table+"("+",".join(columns)+") VALUES("+",".join("?" for _ in columns)+")",old.execute("SELECT "+",".join(columns)+" FROM "+table))
            for (sql,) in old.execute("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",(table,)):
                db.execute(sql)
            db.execute("UPDATE sqlite_sequence SET seq=? WHERE name=?",(old.execute("SELECT seq FROM sqlite_sequence WHERE name=?",(table,)).fetchone()[0],table))
        db.commit()
    case.source.chmod(0o600)
    archive=case.root/"writer-archive";runtime=case.root/"writer-runtime"
    archive.mkdir(mode=0o700);runtime.mkdir(mode=0o700)
    source_hash=case.stage.file_hash(case.source)
    ping=case.stage.stage_ping_history(case.source,archive/"ping-history.sqlite",{table:1 for table in case.stage.PING_TABLES},source_hash)
    graph=case.stage.stage_graph_history(case.source,archive/"graph-history.sqlite",{"network_traffic_samples":2},source_hash)
    case.config.update(source_sha256=source_hash,archive_dir=str(archive),runtime_dir=str(runtime),ping_archive_sha256=ping["archive_sha256"],graph_archive_sha256=graph["archive_sha256"])
    case.save_config();case.store=case.history.HistoryStore(case.config_file);case.receiver.HISTORY_SERVICE=case.store
    sys.path.insert(0,str(root/"tools/disaster-recovery"))
    import raw_history_source as raw
    policy={"version":1,"tenant_id":case.config["tenant_id"],"source_db_id":case.config["source_db_id"],
        "source_sha256":case.config["source_sha256"],"archive_sha256":{kind:case.config[kind+"_archive_sha256"] for kind in ("ping","graph")},
        "baseline_verification_sha256":"a"*64,"prefixes":{table:{"through_id":spec["cutoff"],"row_count":spec["prefix_rows"],
        "source_sequence":spec["sequence"],"row_sha256":spec["row_sha256"]} for table,spec in case.store.info.items()}}
    target=case.root/"raw-source.sqlite"
    qualification=dict(expected_source_sha256=case.config["source_sha256"],publication_policy=policy,
        target_database_id="11111111-1111-4111-8111-111111111111",generation_id="22222222-2222-4222-8222-222222222222",
        allocation_approval_sha256="b"*64,capacity_acceptance_sha256="c"*64,writer_quiescence_sha256="d"*64,final_delta_sha256="e"*64,
        capacity_bytes=1000000,capacity_limit_bytes=400000000)
    transferred=raw.stage(case.source,target,**qualification)
    case.store.clock=time.time
    print(json.dumps({"ready":True,"path":str(target),"source":str(case.source),"policy":policy,"receipt":transferred["receipt"],
        "tenant":case.config["tenant_id"],"source_id":case.config["source_db_id"],"key":case.key.decode()}),flush=True)
    for line in sys.stdin:
        command=json.loads(line)
        try:
            if command["operation"]=="stop":
                print(json.dumps({"id":command["id"],"result":{"stopped":True}}),flush=True);break
            if command["operation"]=="verify":
                result=raw.verify(case.source,target,expected_source_sha256=case.config["source_sha256"],publication_policy=policy)
            elif command["operation"]=="public_parent":
                public=case.root/"public";public.mkdir();public.chmod(0o755)
                try:
                    result=raw.stage(case.source,public/"must-not-exist.sqlite",**qualification)
                finally:
                    assert not (public/"must-not-exist.sqlite").exists()
            elif command["operation"]=="verify_missing_old_row":
                # An independently verified copy must reject a missing old ID
                # even when MAX/sequence/control and restored guard DDL match.
                broken=case.root/"missing-old-row.sqlite";shutil.copyfile(target,broken);broken.chmod(0o600)
                definition=next(item for item in json.loads(raw.CONTRACT.read_text())["objects"] if item["name"]=="jupiter_raw_history_network_router_ping_samples_delete")
                with closing(sqlite3.connect(broken)) as db:
                    db.execute("DROP TRIGGER "+definition["name"])
                    db.execute("DELETE FROM network_router_ping_samples WHERE id=1")
                    db.execute(definition["sql"]);db.commit()
                result=raw.verify(case.source,broken,expected_source_sha256=case.config["source_sha256"],publication_policy=policy)
            else:
                headers=command["headers"]
                try:
                    body=case.store.execute(command["body"].encode(),headers["X-Jupiter-History-Timestamp"],headers["X-Jupiter-History-Nonce"],headers["X-Jupiter-History-Signature"])
                    result={"status":200,"body":body}
                except case.history.HistoryError as error:
                    result={"status":error.status,"body":{"success":False,"error":error.code}}
            print(json.dumps({"id":command["id"],"result":result}),flush=True)
        except BaseException as error:
            print(json.dumps({"id":command["id"],"error":str(error)}),flush=True)
finally:
    case.tearDown();Fixture.tearDownClass()
`;
const child=spawn(process.env.PYTHON||"python3",["-u","-c",python,root],{stdio:["pipe","pipe","pipe"]});
let sequence=0,resolveReady,rejectReady,stderr="",metadata,rawSqlite,business,raw,businessDb;
const pending=new Map(),ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-12000);});
createInterface({input:child.stdout}).on("line",line=>{
  const value=JSON.parse(line);
  if(value.ready){resolveReady(value);return;}
  const task=pending.get(value.id);if(!task)return;
  pending.delete(value.id);clearTimeout(task.timeout);
  if(value.error)task.reject(Error(value.error));else task.resolve(value.result);
});
child.on("error",rejectReady);
const exited=new Promise(resolve=>child.on("exit",code=>{
  const error=Error("Raw fixture exited: "+code+"\n"+stderr);rejectReady(error);
  for(const task of pending.values()){clearTimeout(task.timeout);task.reject(error);}pending.clear();resolve(code);
}));
function control(fields){return new Promise((resolve,reject)=>{
  const id=++sequence,timeout=setTimeout(()=>{pending.delete(id);reject(Error("Raw fixture timed out"));},15000);
  pending.set(id,{resolve,reject,timeout});child.stdin.write(JSON.stringify({id,...fields})+"\n");
});}

let queries=[],beforeBatch=null,beforeRead=null,publishHook=null,importsCount=0;
function adapter(sqlite,label){
  const db={prepare(sql){
    function prepared(values=[]){return {sql,values,bind(...args){return prepared(args);},
      async all(){if(beforeRead)beforeRead(label,sql);queries.push({label,sql});return {success:true,results:sqlite.prepare(sql).all(...values),meta:{rows_read:0}};},
      async first(){return (await this.all()).results[0]??null;},
      async run(){queries.push({label,sql});const result=sqlite.prepare(sql).run(...values);return {success:true,results:[],meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};
    }
    return prepared();
  },withSession(mode){assert.equal(mode,"first-primary");return db;},async batch(statements){
    if(beforeBatch)beforeBatch(label);
    sqlite.exec("BEGIN");try{const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec("COMMIT");return results;}
    catch(error){sqlite.exec("ROLLBACK");throw error;}
  }};return db;
}
const modules=new Map();
function load(relative,selected){
  if(!selected&&modules.has(relative))return modules.get(relative);
  let source=readFileSync(path.join(root,relative),"utf8");
  if(selected){
    const ast=ts.createSourceFile(relative,source,ts.ScriptTarget.Latest,true);
    source=ast.statements.filter(statement=>ts.isFunctionDeclaration(statement)&&selected.includes(statement.name?.text)||
      ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(declaration=>selected.includes(declaration.name.getText(ast))))
      .map(statement=>statement.getFullText(ast)).join("\n");
    source='const {parseCollection,effectiveInventoryCollectionSql:inventoryCollectionSql}=require("../../app/lib/mikrotik-collection.server");\n'+
      'const modesFor=()=>{throw Error("Unexpected non-agent transport");};\n'+source;
  }
  const compiled=ts.transpileModule(source,{fileName:relative,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true},reportDiagnostics:true});
  assert.equal((compiled.diagnostics||[]).filter(row=>row.category===ts.DiagnosticCategory.Error).length,0);
  const exports={};if(!selected)modules.set(relative,exports);
  runInNewContext(compiled.outputText,{exports,module:{exports},URL,Request,Response,Headers,TextEncoder,TextDecoder,AbortController,Date,console,setTimeout,clearTimeout,crypto:webcrypto,
    fetch:async(url,options)=>{
      assert.equal(url,"https://retained-history.example.test/history/v1");
      const reply=await control({operation:"read",body:options.body,headers:options.headers});
      if(publishHook)publishHook(JSON.parse(options.body),reply);
      return Response.json(reply.body,{status:reply.status});
    },require(name){
      importsCount++;
      const resolved=path.posix.normalize(path.posix.join(path.posix.dirname(relative),name));
      if(resolved.endsWith(".json"))return JSON.parse(readFileSync(path.join(root,resolved),"utf8"));
      return load(resolved+".ts");
    }},{filename:relative,timeout:10000});
  return exports;
}
const tables=["network_traffic_samples","network_router_ping_samples","network_custom_ping_samples"];
const rowCounts=()=>Object.fromEntries(tables.map(table=>[table,rawSqlite.prepare("SELECT count(*) AS n FROM "+table).get().n]));
const schemaContract=JSON.parse(readFileSync(path.join(root,"app/lib/raw-history-source.schema.json"),"utf8"));
const schemaJson=()=>JSON.stringify(rawSqlite.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL ORDER BY type,name").all().map(row=>[row.type,row.name,row.tbl_name,row.sql])
  .filter(row=>!schemaContract.provider_metadata.some(provider=>canonical(row)===canonical(provider))));
const rawPing=(db,router,event)=>db.prepare("INSERT OR IGNORE INTO network_router_ping_samples(router_id,event_id,target_key,target_label,status,source_timestamp) VALUES(?,?,'google','Google','online',?)").bind(router,event,new Date().toISOString());

(async()=>{
  try{
    metadata=await ready;
    rawSqlite=new DatabaseSync(metadata.path);rawSqlite.exec("PRAGMA foreign_keys=ON");
    business=new DatabaseSync(":memory:");business.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE tenant_installation_state(tenant_id TEXT NOT NULL);
      CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
      CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
      CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY,is_enabled INTEGER);
      CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER,connection_mode TEXT);
      CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,token_hash TEXT,pending_token_hash TEXT,is_active INTEGER,profiles_synced_at TEXT);
      INSERT INTO network_ingest_routers VALUES(1,'Allowed',101,1,NULL),(2,'Other',102,1,NULL),(3,'New',103,1,NULL),(4,'Race',104,1,NULL);
      INSERT INTO erp_mikrotik_routers VALUES(101,'Agent',1,'router_agent');
    `);
    business.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(metadata.tenant);
    business.prepare("INSERT INTO network_ping_targets VALUES(?,1)").run("custom_"+"a".repeat(24));
    business.prepare("INSERT INTO network_ping_targets VALUES(?,1)").run("custom_"+"b".repeat(24));
    raw=adapter(rawSqlite,"raw");businessDb=adapter(business,"business");
    const env={DB:businessDb,DB_RAW_HISTORY:raw,RAW_HISTORY_SOURCE_MODE:"retained-source-v1",RAW_HISTORY_SOURCE_POLICY:JSON.stringify(metadata.receipt),
      ORACLE_HISTORY_MODE:"pinned-v1",ORACLE_HISTORY_PUBLISH_MODE:"verified-append-only-v1",ORACLE_HISTORY_PUBLISH_POLICY:JSON.stringify(metadata.policy),
      ORACLE_HISTORY_SOURCE_ID:metadata.source_id,ORACLE_HISTORY_URL:"https://retained-history.example.test/history/v1",ORACLE_HISTORY_HMAC_KEY:metadata.key,
      PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:metadata.tenant,PAYMENT_POLICY_DB:{}};
    const source=load("app/lib/raw-history-source.server.ts");
    const initialImports=importsCount,initialQueries=queries.length;
    assert.equal(await source.resolveRawHistorySource({DB:businessDb}),businessDb);
    assert.equal(await source.resolveRawHistorySource({...env,RAW_HISTORY_SOURCE_MODE:"disabled",RAW_HISTORY_SOURCE_POLICY:"bad"}),businessDb);
    assert.equal(importsCount,initialImports);assert.equal(queries.length,initialQueries);
    assert.equal(await source.resolveRawHistorySource(env),raw);
    rawSqlite.exec(schemaContract.provider_metadata[0][3]);
    assert.equal(await source.resolveRawHistorySource(env),raw,"Reserved provider metadata is outside the application schema contract");
    rawSqlite.exec("ALTER TABLE _cf_KV ADD COLUMN unexpected TEXT");
    await assert.rejects(source.resolveRawHistorySource(env),/unavailable/);
    rawSqlite.exec("DROP TABLE _cf_KV");rawSqlite.exec(schemaContract.provider_metadata[0][3]);
    assert.equal((await control({operation:"verify"})).complete_retained_row_id_sequence_parity,true);
    await assert.rejects(control({operation:"verify_missing_old_row"}),/parity/);
    await assert.rejects(control({operation:"public_parent"}),/private owner/);
    for(const change of [{RAW_HISTORY_SOURCE_MODE:"typo"},{DB_RAW_HISTORY:undefined},{DB_RAW_HISTORY:businessDb},
      {ORACLE_HISTORY_MODE:"disabled"},{ORACLE_HISTORY_PUBLISH_MODE:"disabled"},{RAW_HISTORY_SOURCE_POLICY:"{}"},
      {PAYMENT_POLICY_TENANT_ID:"foreign"},{ORACLE_HISTORY_SOURCE_ID:"another-source"},{ORACLE_HISTORY_PUBLISH_POLICY:"{}"}])
      await assert.rejects(source.resolveRawHistorySource({...env,...change}),/unavailable/);
    for(const field of ["allocation_approval_sha256","capacity_acceptance_sha256","transfer_verification_sha256","writer_quiescence_sha256","final_delta_sha256","schema_sha256"])
      await assert.rejects(source.resolveRawHistorySource({...env,RAW_HISTORY_SOURCE_POLICY:JSON.stringify({...metadata.receipt,[field]:""})}),/unavailable/);
    rawSqlite.exec("PRAGMA foreign_keys=OFF");await assert.rejects(source.resolveRawHistorySource(env),/unavailable/);rawSqlite.exec("PRAGMA foreign_keys=ON");
    for(const table of tables){
      assert.throws(()=>rawSqlite.exec("DELETE FROM "+table+" WHERE id=1"),/append_only/);
      assert.throws(()=>rawSqlite.exec("UPDATE "+table+" SET event_id='changed' WHERE id=1"),/append_only/);
    }
    for(const sql of ["DELETE FROM network_ingest_routers WHERE id=1","UPDATE network_ingest_routers SET id=999 WHERE id=1",
      "INSERT OR REPLACE INTO network_ingest_routers(id) VALUES(1)","DELETE FROM network_ping_targets",
      "UPDATE network_ping_targets SET target_key='changed'","INSERT OR REPLACE INTO network_ping_targets SELECT target_key FROM network_ping_targets",
      "UPDATE jupiter_raw_history_source SET receipt_json='{}'","INSERT OR REPLACE INTO jupiter_raw_history_source VALUES(1,'{}')"])
      assert.throws(()=>rawSqlite.exec(sql),/retained_|FOREIGN KEY|immutable|append_only/);
    assert.equal((await control({operation:"verify"})).complete_retained_row_id_sequence_parity,true);
    console.log("PASS retained source qualification: disabled no IO/imports, real full-copy preflight, identity/policy/schema/guards and immutable old rows/parents");

    const before=rowCounts();
    beforeBatch=label=>{if(label==="raw")rawSqlite.exec("CREATE INDEX fixture_race ON network_router_ping_samples(event_id)");};
    await assert.rejects(source.runRawHistoryBatch(env,{routerId:4,targetKeys:[]},db=>[rawPing(db,4,"race-event")]),/unavailable/);
    beforeBatch=null;rawSqlite.exec("DROP INDEX fixture_race");
    assert.deepEqual(rowCounts(),before);assert.equal(rawSqlite.prepare("SELECT id FROM network_ingest_routers WHERE id=4").get(),undefined);
    const originalSequence=rawSqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name='network_router_ping_samples'").get().seq;
    beforeBatch=label=>{if(label==="raw")rawSqlite.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='network_router_ping_samples'").run(BigInt(Number.MAX_SAFE_INTEGER));};
    await assert.rejects(source.runRawHistoryBatch(env,{routerId:4,targetKeys:[]},db=>[rawPing(db,4,"overflow-event")]),/unavailable/);
    beforeBatch=null;rawSqlite.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='network_router_ping_samples'").run(BigInt(originalSequence));
    assert.deepEqual(rowCounts(),before);assert.equal(rawSqlite.prepare("SELECT id FROM network_ingest_routers WHERE id=4").get(),undefined);
    await assert.rejects(source.runRawHistoryBatch(env,{routerId:3,targetKeys:[]},db=>[db.prepare("INSERT INTO network_router_ping_samples(router_id,event_id) VALUES(3,'broken')")]),/unavailable/);
    assert.equal(rawSqlite.prepare("SELECT id FROM network_ingest_routers WHERE id=3").get(),undefined,"Failed original INSERT rolls back new parent and anchor");
    const inserted=await source.runRawHistoryBatch(env,{routerId:3,targetKeys:[]},db=>[rawPing(db,3,"new-router-event")]);
    assert.equal(inserted.length,1);assert.equal(inserted[0].meta.changes,1);
    assert.equal(rawSqlite.prepare("SELECT parent_id FROM _erp_retained_key_network_ingest_routers WHERE parent_id=3").get().parent_id,3);
    const key="custom_"+"b".repeat(24);
    const custom=db=>[db.prepare("INSERT OR IGNORE INTO network_custom_ping_samples(router_id,event_id,target_key,target_label,status,source_timestamp) VALUES(3,'custom-new',?,'Current','online',?)").bind(key,new Date().toISOString())];
    assert.equal((await source.runRawHistoryBatch(env,{routerId:3,targetKeys:[key]},custom))[0].meta.changes,1);
    business.prepare("UPDATE network_ping_targets SET is_enabled=0 WHERE target_key=?").run(key);
    await assert.rejects(source.runRawHistoryBatch(env,{routerId:3,targetKeys:[key]},custom),/unavailable/);
    business.exec("UPDATE network_ingest_routers SET is_active=0 WHERE id=3");
    await assert.rejects(source.runRawHistoryBatch(env,{routerId:3,targetKeys:[]},db=>[rawPing(db,3,"inactive-event")]),/unavailable/);
    business.exec("UPDATE network_ingest_routers SET is_active=1 WHERE id=3");
    console.log("PASS retained source writes: source drift aborts whole batch, failed raw insert rolls back parents, current canonical scope alone permits propagation");

    const agent=load("workers/lib/mikrotik-agent.ts",["toHex","hashMikrotikToken","outboundEnabled","routerAgentUnauthorizedHeaders","missingOptionalAgentSchema","authenticateMikrotikAgentRequest","handleMikrotikAgentPing"]);
    const token="josmt_"+"d".repeat(64);
    business.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,?,NULL,1,NULL)").run(101,await agent.hashMikrotikToken(token));
    const pingRequest=()=>new Request("https://erp.example.test/api/mikrotik/agent/ping",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({timestamp:new Date().toISOString(),samples:[{target_key:"google",target_address:"google.com",event_id:"raw-agent-event",status:"online",packet_loss:0,sent:3,received:3}]})});
    const sequenceBefore=rawSqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name='network_router_ping_samples'").get().seq;
    const accepted=await (await agent.handleMikrotikAgentPing(pingRequest(),env)).json();
    assert.equal(accepted.accepted,1);
    assert.equal(rawSqlite.prepare("SELECT id FROM network_router_ping_samples WHERE event_id='raw-agent-event'").get().id,sequenceBefore+1);
    assert.equal((await (await agent.handleMikrotikAgentPing(pingRequest(),env)).json()).accepted,0);
    assert.equal(rawSqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name='network_router_ping_samples'").get().seq,sequenceBefore+2,"INSERT OR IGNORE keeps original sequence consumption");
    assert.ok(business.prepare("SELECT last_seen_at FROM network_ingest_routers WHERE id=1").get().last_seen_at);
    assert.equal(business.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('network_router_ping_samples','network_custom_ping_samples','network_traffic_samples')").get().n,0);
    business.exec("UPDATE mikrotik_router_agent_tokens SET is_active=0");
    assert.equal((await agent.handleMikrotikAgentPing(pingRequest(),env)).status,401);
    business.exec("UPDATE mikrotik_router_agent_tokens SET is_active=1");
    business.prepare("INSERT INTO settings VALUES(?,?)").run("network.collector.device.inventory.101","0");
    assert.equal((await (await agent.handleMikrotikAgentPing(pingRequest(),env)).json()).paused,true);
    business.exec("DELETE FROM settings");
    console.log("PASS actual Agent ping handler: canonical authentication/policy/mapping, retained-only raw batch, duplicate sequence and Business metadata");

    const publisher=load("app/lib/oracle-history-publish.server.ts");
    queries=[];
    const publication=await publisher.runOracleHistoryPublisher(env);
    assert.equal(publication.enabled,true);assert.equal(publication.tables.length,3);
    assert.ok(publication.tables.every(row=>row.up_to_date));
    assert.equal(queries.some(row=>row.label==="business"&&row.sql.includes("__history_retained_count")),false);
    assert.equal(queries.filter(row=>row.label==="raw"&&row.sql.includes("__history_retained_count")).length,3);
    const contract=JSON.parse(readFileSync(path.join(root,"app/lib/raw-history-source.schema.json"),"utf8"));
    const guard=contract.objects.find(row=>row.table==="network_traffic_samples"&&row.type==="trigger");
    let altered=false;
    publishHook=(request,reply)=>{
      if(request.operation==="publisher_status"&&reply.status===200&&!altered){
        rawSqlite.exec("DROP TRIGGER "+guard.name);
        rawSqlite.exec(guard.sql.replace("raw_history_append_only","different-guard"));altered=true;
      }
    };
    await assert.rejects(publisher.runOracleHistoryPublisher(env),/unavailable/);
    publishHook=null;assert.ok(altered);
    await assert.rejects(source.resolveRawHistorySource(env),/unavailable/);
    const repinned={...metadata.receipt,schema_sha256:sha(schemaJson())};
    // Even matching a changed schema digest cannot qualify a changed guard.
    rawSqlite.exec("DROP TRIGGER jupiter_raw_history_source_update");
    rawSqlite.prepare("UPDATE jupiter_raw_history_source SET receipt_json=?").run(canonical(repinned));
    rawSqlite.exec(contract.objects.find(row=>row.name==="jupiter_raw_history_source_update").sql);
    await assert.rejects(source.resolveRawHistorySource({...env,RAW_HISTORY_SOURCE_POLICY:JSON.stringify(repinned)}),/unavailable/);
    console.log("PASS retained publisher: real signed Oracle append, original logical lineage, exact new guard SQL checked per window, altered same-count guard rejected");
  }finally{
    beforeBatch=beforeRead=publishHook=null;
    if(rawSqlite)rawSqlite.close();if(business)business.close();
    if(child.exitCode===null){await control({operation:"stop"});child.stdin.end();}
    assert.equal(await exited,0,stderr);
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
