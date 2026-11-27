// Regression coverage for saved ping target address normalization and metadata reporting.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";
import {normalizePingTargetAddress} from "../app/lib/network-ping-target-address.ts";

const normalize=normalizePingTargetAddress;
assert.equal(normalize(" EXAMPLE.COM "),"example.com");
assert.equal(normalize("198.51.100.42"),"198.51.100.42");
assert.equal(normalize("2001:0DB8:0000:0000:0000:0000:0000:0001"),"2001:db8::1");
assert.equal(normalize("::ffff:192.0.2.1"),"::ffff:c000:201");
for(const invalid of ["","https://example.com","not a host","example-.com","256.1.1.1","2001:db8:::1","2001:db8::1/64","fe80::1%ether1","[2001:db8::1]"]){
  assert.equal(normalize(invalid),null,`must reject ${invalid}`);
}

const route=readFileSync(new URL("../workers/app.ts",import.meta.url),"utf8");
const page=readFileSync(new URL("../app/routes/network.packet-loss.tsx",import.meta.url),"utf8");
assert.ok(route.includes("import { normalizePingTargetAddress } from \"../app/lib/network-ping-target-address\""));
assert.ok(route.includes("const address=normalizePingTargetAddress(body?.address)"));
assert.ok(route.includes("Valid domain, IPv4, or IPv6 address"));
assert.ok(route.includes("wan_interfaces:Number(coverage?.wan_interfaces||0)"));
assert.ok(page.includes("const normalized=normalizePingTargetAddress(address);return normalized&&(normalized.includes(\":\")"));
assert.ok(page.includes("Domain, IPv4, or IPv6 address"));
assert.ok(page.includes("sample.wan_interface||\"Not recorded\""));
assert.ok(page.includes("p.wan_interface||\"Not Recorded\""));
assert.ok(page.includes("\"WAN interface\""));
// Failed saves must never look like a successful, router-synced target.
assert.ok(page.includes('[siteSaveError,setSiteSaveError]=useState(false)'));
assert.ok(page.includes('setSiteSaveError(true);setSiteMessage(e.message||"Save failed")'));
assert.ok(page.includes('role={siteSaveError?"alert":"status"}'));
assert.ok(page.includes('color:siteSaveError?"#b91c1c":"#14532d"'));
assert.ok(page.includes('Router sync is pending until acknowledged'));
// A successful POST/PATCH does not prove that the updated list can be read.
// Keep successful feedback visible only after the GET confirmation succeeds;
// if GET fails, retain its error and retry instruction instead of a false toast.
assert.ok(page.includes('setSavedSites(data.targets);setSiteSaveError(false);setSiteMessage("");return true;'));
assert.ok(page.includes('setSiteMessage(error instanceof Error?error.message:"Unable to load saved sites");return false;'));
const saveStart=page.indexOf("const addSite=async()=>");
const saveEnd=page.indexOf("// Recent built-in ping samples", saveStart);
const saveHandler=page.slice(saveStart,saveEnd);
assert.ok(saveHandler.includes("const reloaded=await loadSites();"));
assert.ok(saveHandler.includes('if(reloaded)setSiteMessage(isEdit?"Site updated.'));
assert.ok(saveHandler.indexOf("const reloaded=await loadSites();") < saveHandler.indexOf("if(reloaded)setSiteMessage("), "Show save confirmation only after successful list reload");

// Isolated SQLite proof: a valid event from one router cannot mark a globally
// configured site as synced for every active router. Confirm the raw ping
// destination and receipt time, not a DB-side fallback or stale sample.
const bt=String.fromCharCode(96);
const ackStart="const allRouterPingConfigAcked = "+bt;
const ackPos=route.indexOf(ackStart);
const ackEnd=route.indexOf(bt+";",ackPos+ackStart.length);
assert.ok(ackPos>=0 && ackEnd>ackPos,"Shared per-router ACK predicate must exist");
const ackPredicate=route.slice(ackPos+ackStart.length,ackEnd);
assert.ok(route.includes("AND "+String.fromCharCode(36)+"{allRouterPingConfigAcked}"),"Update and GET must use the same verification rule");
assert.ok(route.includes("WHEN t.sync_status='failed' THEN 'failed' ELSE 'pending'"),"Unverified targets must remain pending");
assert.ok(!route.includes("SET sync_status='synced',updated_at=CURRENT_TIMESTAMP"),"ACK must not move config version timestamp");
const db=new DatabaseSync(":memory:");
try {
  db.exec(`
    CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
    CREATE TABLE network_ping_targets(id INTEGER PRIMARY KEY,target_key TEXT,address TEXT,is_enabled INTEGER,sync_status TEXT,updated_at TEXT);
    CREATE TABLE network_custom_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER,target_key TEXT,received_at TEXT,raw_payload TEXT);
    INSERT INTO network_ingest_routers VALUES(1,1),(2,1),(3,0);
    INSERT INTO network_ping_targets VALUES(1,'custom_aaaaaaaaaaaaaaaaaaaaaaaa','example.com',1,'pending','2026-11-21 10:00:00');
  `);
  const status=db.prepare("SELECT CASE WHEN t.is_enabled=1 AND "+ackPredicate+" THEN 'synced' ELSE 'pending' END AS state FROM network_ping_targets t");
  const mark=db.prepare("UPDATE network_ping_targets AS t SET sync_status='synced' WHERE t.target_key=? AND t.is_enabled=1 AND t.sync_status!='synced' AND "+ackPredicate);
  const add=db.prepare("INSERT INTO network_custom_ping_samples(router_id,target_key,received_at,raw_payload) VALUES (?,?,?,?)");
  const target="custom_aaaaaaaaaaaaaaaaaaaaaaaa";
  const sample=(router,received,address,configured)=>add.run(router,target,received,JSON.stringify({target_address:address,...(configured?{configured_address:configured}:{})}));
  sample(1,"2026-11-21 10:01:00","example.com");
  assert.equal(status.get().state,"pending","A single router cannot ACK a global config");
  assert.equal(mark.run(target).changes,0);
  sample(2,"2026-11-21 10:01:05","example.com","old.example.com");
  assert.equal(status.get().state,"pending","Conflicting configured address must not count as ACK");
  sample(2,"2026-11-21 10:01:10","example.com","example.com");
  assert.equal(status.get().state,"synced","Both active routers actually report current address");
  assert.equal(mark.run(target).changes,1);
  assert.equal(db.prepare("SELECT updated_at FROM network_ping_targets").get().updated_at,"2026-11-21 10:00:00","ACK must not reset config timestamp");
  db.exec("UPDATE network_ping_targets SET address='new.example.com',sync_status='pending',updated_at='2026-11-21 10:02:00'");
  assert.equal(status.get().state,"pending","Editing destination invalidates historical ACK");
  sample(1,"2026-11-21 10:02:05","new.example.com","new.example.com");
  assert.equal(status.get().state,"pending");
  sample(2,"2026-11-21 10:02:15","new.example.com","new.example.com");
  assert.equal(status.get().state,"synced");
  assert.equal(mark.run(target).changes,1);
} finally { db.close(); }

// Compare the actual scoped latest-ping query to the previous window ranking
// on synthetic history. Preserve every legacy key and source-time tie.
const latestPingStart=route.indexOf("function networkLatestPingSql(");
const latestPingEnd=route.indexOf("async function handleNetworkIngestStatus(",latestPingStart);
assert.ok(latestPingStart>=0&&latestPingEnd>latestPingStart);
const latestPingSql=runInNewContext(stripTypeScriptTypes(route.slice(latestPingStart,latestPingEnd)+"\nnetworkLatestPingSql"));
assert.ok(route.includes("prepare(networkLatestPingSql(routerMarks)).bind(...visibleRouterIds)"),"Actual status handler must bind only scoped router IDs");
const latestPingDb=new DatabaseSync(":memory:");
try {
 latestPingDb.exec(`
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT NOT NULL);
 CREATE TABLE network_router_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER NOT NULL,target_key TEXT NOT NULL,source_timestamp TEXT NOT NULL,received_at TEXT NOT NULL,status TEXT NOT NULL);
 CREATE INDEX idx_network_router_ping_latest ON network_router_ping_samples(router_id,target_key,source_timestamp DESC);
 INSERT INTO network_ingest_routers VALUES(1,'One'),(2,'Two'),(3,'Empty'),(4,'Four');
 `);
 const insert=latestPingDb.prepare("INSERT INTO network_router_ping_samples VALUES(?,?,?,?,?,?)");
 const routerIds=[1,2,4,999],keys=["google","facebook","gateway","legacy_unknown","Äbc","äbc",""];
 for(let i=1;i<=3500;i++){
  insert.run(i,routerIds[i%4],keys[i%7],"2026-11-20T00:"+String(i%60).padStart(2,"0")+":00Z","2026-11-27 01:"+String((i*3)%60).padStart(2,"0")+":00",i%2?"online":"offline");
 }
 insert.run(3501,1,"tie","2026-11-24T00:00:00Z","2026-11-24 00:00:00","online");
 insert.run(3502,1,"tie","2026-11-24T00:00:00Z","2026-11-23 00:00:00","offline");
 const allIds=[1,2,3,4,999];
 let compared=0;
 for(let mask=1;mask<(1<<allIds.length);mask++){
  const ids=allIds.filter((_,i)=>mask&(1<<i)),marks=ids.map(()=>"?").join(",");
  const reference="SELECT p.*,r.name AS router_name FROM (SELECT samples.*,ROW_NUMBER() OVER(PARTITION BY router_id,target_key ORDER BY source_timestamp DESC,id DESC) AS sample_rank FROM network_router_ping_samples samples WHERE samples.router_id IN ("+marks+")) p JOIN network_ingest_routers r ON r.id=p.router_id WHERE p.sample_rank=1 ORDER BY p.router_id,p.target_key";
  const before=latestPingDb.prepare(reference).all(...ids),after=latestPingDb.prepare(latestPingSql(marks)).all(...ids);
  assert.deepEqual(after,before,"Exact latest sample projection for scope "+ids.join(","));
  compared++;
 }
 const latest=latestPingDb.prepare(latestPingSql("?")).all(1);
 assert.equal(latest.find(row=>row.target_key==="tie").id,3502,"Same source timestamp resolves to the larger original row ID");
 assert.equal(latest.find(row=>row.target_key==="tie").status,"offline");
 assert.ok(latest.some(row=>row.target_key==="legacy_unknown"));
 assert.ok(latest.every(row=>row.router_id===1));
 const plan=latestPingDb.prepare("EXPLAIN QUERY PLAN "+latestPingSql("?")).all(1);
 assert.ok(plan.some(row=>row.detail.includes("idx_network_router_ping_latest")&&row.detail.includes("target_key>?")),"Existing index must support distinct target range seeks");
 console.log("PASS latest ping indexed target walk: "+compared+" exact scope comparisons, legacy targets, empty and orphan routers, source-time and ID ties");
} finally {latestPingDb.close();}

// The exact old and indexed history queries must return the same top 100,
// including received-time ties, old source timestamps and excluded routers.
const historyStart=route.indexOf("function networkPingHistorySql(");
const historyEnd=route.indexOf("async function handleNetworkIngestStatus(",historyStart);
assert.ok(historyStart>=0&&historyEnd>historyStart);
const historyApi=runInNewContext(stripTypeScriptTypes(route.slice(historyStart,historyEnd)+"\n({networkPingHistorySql,loadNetworkPingHistory})"));
assert.ok(route.includes("loadNetworkPingHistory(env.DB,visibleRouterIds)"),"Status uses the already authorized router scope");
const historyDb=new DatabaseSync(":memory:");
try{
 historyDb.exec("CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT);CREATE TABLE network_router_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER NOT NULL,received_at TEXT NOT NULL,source_timestamp TEXT NOT NULL,status TEXT);CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id INTEGER,customer_id INTEGER,status TEXT,last_error TEXT);INSERT INTO network_ingest_routers VALUES(1,'A'),(2,'B'),(3,'Empty'),(4,'C');");
 const ins=historyDb.prepare("INSERT INTO network_router_ping_samples VALUES(?,?,?,?,?)");
 for(let i=1;i<=12000;i++)ins.run(i,[1,2,4,999][i%4],"2026-11-"+String(1+(i%27)).padStart(2,"0")+" 10:"+String(i%60).padStart(2,"0")+":00","2026-11-01T00:00:00Z",i%2?"online":"offline");
 const cmd=historyDb.prepare("INSERT INTO mikrotik_agent_commands VALUES(?,?,?,?,?)");
 for(let i=1;i<=3000;i++)cmd.run(i,1+i%3,1+i%83,"completed","fixture");
 const historyReads=[];
 const adapter={prepare(sql){let params=[];return {bind(...p){params=p;return this;},first:async()=>{historyReads.push(sql);return historyDb.prepare(sql).get(...params)??null;},all:async()=>{historyReads.push(sql);return {results:historyDb.prepare(sql).all(...params)};}}}};
 const compare=(a,b)=>assert.deepEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)));
 const reference=(ids)=>historyDb.prepare(historyApi.networkPingHistorySql(ids.length,false)).all(...ids);
 const legacy=reference([1,2,3,4]);
 compare((await historyApi.loadNetworkPingHistory(adapter,[1,2,3,4,1])).results,legacy);
 assert.ok(!historyReads.some(s=>s.includes("INDEXED BY")),"Unmigrated schema retains old read path");
 const migration=readFileSync(new URL("../migrations/2026-11-27-network-read-indexes.sql",import.meta.url),"utf8");
 historyDb.exec(migration);historyDb.exec(migration);
 const ids=[1,2,3,4,999];
 let count=0;
 for(let mask=1;mask<(1<<ids.length);mask++){
  const scope=ids.filter((_,i)=>mask&(1<<i));
  compare(historyDb.prepare(historyApi.networkPingHistorySql(scope.length,true)).all(...scope),reference(scope));
  count++;
 }
 historyReads.length=0;
 compare((await historyApi.loadNetworkPingHistory(adapter,[1,2,3,4,1])).results,legacy);
 assert.ok(historyReads.some(s=>s.includes("INDEXED BY idx_network_router_ping_received_scope")));
 historyReads.length=0;compare((await historyApi.loadNetworkPingHistory(adapter,[])).results,[]);assert.equal(historyReads.length,0);
 assert.ok(!historyApi.networkPingHistorySql(81,true).includes("UNION ALL"),"Large scope retains legacy binding strategy");
 assert.equal(historyDb.prepare("SELECT COUNT(*) n FROM network_router_ping_samples").get().n,12000);
 assert.equal(historyDb.prepare("SELECT COUNT(*) n FROM mikrotik_agent_commands").get().n,3000);
 const plan=historyDb.prepare("EXPLAIN QUERY PLAN "+historyApi.networkPingHistorySql(2,true)).all(1,2);
 assert.ok(plan.some(row=>row.detail.includes("idx_network_router_ping_received_scope")));
 assert.ok(historyDb.prepare("EXPLAIN QUERY PLAN SELECT status,last_error FROM mikrotik_agent_commands WHERE router_id=? AND customer_id=? ORDER BY id DESC LIMIT 1").all(1,2).some(row=>row.detail.includes("idx_mikrotik_agent_command_customer_history")));
 console.log("PASS indexed ping history: "+count+" exact scope comparisons, legacy fallback, empty scope, idempotent indexes and preserved rows");
}finally{historyDb.close();}

// Run the actual target handler and permission resolver. Only storage is faked:
// the real role, permission and origin helpers are evaluated with the route.
const auth=readFileSync(new URL("../app/lib/auth.server.ts",import.meta.url),"utf8");
const handlerStart=route.indexOf("async function handleNetworkPingTargets(");
const handlerEnd=route.indexOf("async function handlePacketLossHistory(",handlerStart);
const permissionsStart=route.indexOf("function requiredPermission(");
const permissionsEnd=route.indexOf("type InvoiceNoticeRow",permissionsStart);
assert.ok(handlerStart>=0&&handlerEnd>handlerStart&&permissionsStart>=0&&permissionsEnd>permissionsStart);
const helperLines=[
  route.split("\n").find(line=>line.startsWith("function networkIsAdmin(")),
  ...["hasPermission","isSameOrigin"].map(name=>auth.split("\n").find(line=>line.startsWith("export function "+name+"("))?.replace(/^export /,""))
];
assert.ok(helperLines.every(Boolean),"Authorization helpers must be loaded from real source");
const source=helperLines.join("\n")+"\n"+route.slice(handlerStart,handlerEnd)+"\n"+route.slice(permissionsStart,permissionsEnd)+"\n({handleNetworkPingTargets,requiredPermission})";
const runtime=runInNewContext(stripTypeScriptTypes(source),{
  Request,Response,URL,TextEncoder,crypto,normalizePingTargetAddress,allRouterPingConfigAcked:ackPredicate
});
const targetFixture={id:1,name:"Test site",address:"example.com",target_key:"custom_aaaaaaaaaaaaaaaaaaaaaaaa",is_enabled:1,sync_status:"pending"};
function storage(){
  const reads=[],writes=[];
  return {reads,writes,DB:{
    prepare(sql){
      reads.push(sql);
      const statement={sql,bind(){return statement;},
        async all(){return {results:[targetFixture]};},
        async first(){return sql.startsWith("SELECT id FROM")?null:targetFixture;}
      };
      return statement;
    },
    async batch(statements){writes.push(...statements);return statements.map(()=>({success:true}));}
  }};
}
const actor=(role,permissions)=>({staffId:101,role,permissions});
const request=(method,origin="https://erp.example.test")=>new Request("https://erp.example.test/api/network-ingest/ping-targets",{
  method,headers:{"Origin":origin,"Content-Type":"application/json"},
  ...(["GET","HEAD"].includes(method)?{}:{body:JSON.stringify({id:1,name:"Updated site",address:"example.com"})})
});
for(const role of ["manager","staff","reseller"]){
  for(const method of ["POST","PATCH"]){
    const env=storage();
    const response=await runtime.handleNetworkPingTargets(request(method),env,actor(role,["*"]));
    assert.equal(response.status,403,`${role} cannot change globally distributed targets, even with wildcard module permission`);
    assert.equal(env.reads.length,0,"A rejected global mutation must not access storage");
    assert.equal(env.writes.length,0);
  }
}
for(const method of ["GET","HEAD"]){
  const env=storage();
  assert.equal((await runtime.handleNetworkPingTargets(request(method),env,actor("staff",["network.mikrotik.view"]))).status,200);
  assert.equal(env.writes.length,0,"Read-only staff access must remain available");
}
assert.equal((await runtime.handleNetworkPingTargets(request("GET"),storage(),actor("staff",[]))).status,403);
for(const role of ["admin","super_admin"]){
  for(const method of ["POST","PATCH"]){
    const env=storage();
    const response=await runtime.handleNetworkPingTargets(request(method),env,actor(role,["*"]));
    assert.equal(response.status,method==="POST"?201:200,`${role} retains target management`);
    assert.equal(env.writes.length,2,"Target update and audit must both be included");
    const blocked=storage();
    assert.equal((await runtime.handleNetworkPingTargets(request(method,"https://untrusted.example"),blocked,actor(role,["*"]))).status,403);
    assert.equal(blocked.writes.length,0,"Administrator origin protection remains enforced");
  }
}
for(const method of ["GET","HEAD"])assert.equal(runtime.requiredPermission("/api/tickets",method),"customers.view");
for(const method of ["POST","PATCH","PUT","DELETE"])assert.equal(runtime.requiredPermission("/api/tickets",method),null,"Ticket writes retain the default administrator boundary");
assert.equal(runtime.requiredPermission("/api/tickets/1","GET"),null,"The ticket read exception must not expand to other routes");

console.log("Packet loss target normalization, ACK, administrator mutation, read access and ticket boundary regressions passed");
