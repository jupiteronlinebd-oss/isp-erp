const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync("app/lib/collector-telemetry.server.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
new Function("module", "exports", "require", compiled)(mod, mod.exports, name => {
  assert.equal(name, "./installation-identity.server");
  return { installationTenant: env => env.testTenant };
});

const env = {
  testTenant: "tenant-a",
  COLLECTOR_TELEMETRY_MODE: "receiver-v1",
  COLLECTOR_TELEMETRY_TENANT: "tenant-a",
  COLLECTOR_TELEMETRY_ORIGIN: "https://collector.example.test",
  COLLECTOR_TELEMETRY_WRITE_TOKEN: "w".repeat(40),
  COLLECTOR_TELEMETRY_READ_TOKEN: "r".repeat(40),
};
const { readCollectorTelemetry, storeRouterTelemetry } = mod.exports;
const realFetch = global.fetch;

(async () => {
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    const headers = new Headers(options.headers);
    assert.equal(url.origin, "https://collector.example.test");
    assert.equal(url.pathname, "/telemetry");
    assert.equal(options.redirect, "error");
    assert.equal(headers.get("Authorization"), "Bearer " + (options.method === "POST"
      ? env.COLLECTOR_TELEMETRY_WRITE_TOKEN : env.COLLECTOR_TELEMETRY_READ_TOKEN));
    if (options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body), {
        family: "ping", source: "router:5", event_id: "event-01", payload: { latency_ms: 4 },
      });
      return Response.json({ ack: true, event_id: "event-01", duplicate: false });
    }
    assert.equal(url.searchParams.get("family"), "ping");
    assert.equal(url.searchParams.get("format"), "csv");
    return new Response("source\r\nrouter:5\r\n", { headers: { "Content-Type": "text/csv" } });
  };

  assert.equal((await storeRouterTelemetry(env, "ping", 5, "event-01", { latency_ms: 4 })).meta.changes, 1);
  const query = new URLSearchParams("telemetry=ping&format=csv");
  const result = await readCollectorTelemetry(env, query);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  assert.equal(result.headers.get("Content-Disposition"), 'attachment; filename="collector-ping.csv"');
  assert.equal(await result.text(), "source\r\nrouter:5\r\n");

  assert.equal((await readCollectorTelemetry({ ...env, testTenant: "tenant-b" }, query)).status, 503);
  assert.equal((await readCollectorTelemetry(env, new URLSearchParams("telemetry=ping&limit=501"))).status, 400);
  await assert.rejects(storeRouterTelemetry({ ...env, COLLECTOR_TELEMETRY_ORIGIN: "http://collector.example.test" },
    "ping", 5, "event-01", { latency_ms: 4 }));
  assert.equal(requests.length, 2);

  global.fetch = async () => Response.json({ ack: true, event_id: "different", duplicate: false });
  await assert.rejects(storeRouterTelemetry(env, "ping", 5, "event-01", {}), /receipt mismatch/);
  assert.equal((await readCollectorTelemetry(env, query)).status, 503);
  global.fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer " + env.COLLECTOR_TELEMETRY_READ_TOKEN);
    if (url.pathname === "/pppoe-usage") {
      assert.deepEqual(Object.fromEntries(url.searchParams), {customer:"11",days:"7"});
      return Response.json({rows:[{date:"2026-12-11",upload_bytes:5,download_bytes:10,total_bytes:15}]});
    }
    assert.equal(url.searchParams.get("family"),"switch");
    assert.equal(url.searchParams.get("source"),"device:11");
    return Response.json({family:"switch",rows:[]});
  };
  const totals = await mod.exports.readCollectorUsage(env,11,7);
  assert.equal(totals[0].total_bytes,15);
  const switchReply = await readCollectorTelemetry(env,new URLSearchParams("telemetry=switch&format=json&download=1"),"device:11");
  assert.equal(switchReply.headers.get("Content-Disposition"),'attachment; filename="collector-switch.json"');
  assert.deepEqual(await switchReply.json(),{family:"switch",rows:[]});

  const monthlySource = fs.readFileSync("workers/lib/btrc-dis-monthly.ts", "utf8");
  const monthlyCompiled = ts.transpileModule(monthlySource, {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
  }).outputText;
  const monthlyModule = { exports: {} };
  new Function("module", "exports", "require", monthlyCompiled)(monthlyModule, monthlyModule.exports, name => {
    assert.equal(name, "../../app/lib/collector-telemetry.server");
    return mod.exports;
  });
  const {generateMonthlyBtrcDisReport} = monthlyModule.exports;
  const archived = [];
  global.fetch = async (url, options) => {
    if (options.method === "POST") {
      const event = JSON.parse(options.body);
      assert.equal(event.family,"btrc");
      assert.equal(event.source,"dis-monthly");
      archived.push(event);
      return Response.json({ack:true,event_id:event.event_id,duplicate:false});
    }
    if(url.pathname==="/dis-participants"){
      assert.equal(url.searchParams.get("after"),"0");
      assert.equal(url.searchParams.get("start"),"2026-10-31T18:00:00.000Z");
      return Response.json({rows:[{customer_id:1,session_count:2}]});
    }
    assert.equal(url.searchParams.get("source"), "dis-monthly");
    const month = url.searchParams.get("event_id");
    return Response.json({rows:archived.filter(event => event.event_id === month)});
  };
  const reportDb = {prepare(sql) {
    if(sql.startsWith("SELECT report_month")) return {bind(){return {all:async()=>({results:[]})};}};
    assert.match(sql,/JOIN json_each/);
    assert.doesNotMatch(sql,/network_pppoe_sessions/);
    return {bind() {return {all:async()=>({results:[{client_username:"subscriber-1",session_count:2}]})};}};
  }};
  assert.equal((await generateMonthlyBtrcDisReport(reportDb,"2026-11",env)).created,true);
  assert.equal(archived[0].payload.rows[0].client_username,"subscriber-1");
  assert.equal((await generateMonthlyBtrcDisReport(reportDb,"2026-11",env)).reason,"already_exists");
  assert.equal(archived.length,1);
  const delivered = [];
  const alert = {id:3,rule_id:9,device_id:4,severity:"critical",message:"temperature",detected_at:"2026-12-11T12:00:00Z"};
  let claimed = false;
  global.fetch = async (url, options) => {
    const body=JSON.parse(options.body);
    if(url.hostname==="collector.example.test"){
      assert.equal(url.pathname,"/nms-webhook-delivery");
      assert.equal(options.headers.Authorization,"Bearer "+env.COLLECTOR_TELEMETRY_WRITE_TOKEN);
      if(body.op==="list") return Response.json({rows:claimed?[]:[alert]});
      if(body.op==="claim"){assert.equal(claimed,false);claimed=true;return Response.json({changed:true});}
      assert.equal(body.op,"finish");
      assert.equal(body.state,"unknown");
      return Response.json({changed:true});
    }
    assert.equal(url.hostname,"hooks.example.org");
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(claimed,true);
    delivered.push(body);
    throw Error("Simulated transport timeout");
  };
  const deliveryEnv={...env,DB:{prepare(sql){
    assert.match(sql,/nms_alert_rules/);
    return {bind(device,rule){assert.equal(device,4);assert.equal(rule,9);return {
      first:async()=>({webhook_url:"https://hooks.example.org/alerts"}),
    };}};
  }}};
  await mod.exports.deliverReceiverNmsAlerts(deliveryEnv);
  await mod.exports.deliverReceiverNmsAlerts(deliveryEnv);
  assert.equal(delivered.length,1);
  const {DatabaseSync}=require("node:sqlite");
  const topologyDb=new DatabaseSync(":memory:");
  try{
    topologyDb.exec(`
      CREATE TABLE nms_olt_onus(id INTEGER,olt_device_id INTEGER,pon_port_key TEXT,onu_key TEXT);
      CREATE TABLE nms_onu_paths(onu_id INTEGER,leaf_splitter_id INTEGER);
      CREATE TABLE nms_splitters(id INTEGER,parent_splitter_id INTEGER);
      INSERT INTO nms_olt_onus VALUES(1,4,'1','a'),(2,4,'1','b'),(3,9,'3','c');
      INSERT INTO nms_splitters VALUES(10,20),(11,20),(20,NULL);
      INSERT INTO nms_onu_paths VALUES(1,10),(2,10),(3,11);
    `);
    const source=fs.readFileSync("app/routes/api.nms.ingest.tsx","utf8");
    const topology=source.match(/const topology=await env.DB.prepare\(`([\s\S]+?)`\)\.bind\(deviceId,deviceId\)/)?.[1];
    assert.ok(topology,"ERP topology query must remain executable");
    const rows=topologyDb.prepare(topology).all(4,4);
    assert.deepEqual(rows.map(row=>[row.group_id,row.pon,row.onu]),[[10,"1","a"],[10,"1","b"]]);
  }finally{topologyDb.close();}
  console.log("PASS collector telemetry tenant pinning, distinct credentials, receipt validation and streamed CSV");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => { global.fetch = realFetch; });
