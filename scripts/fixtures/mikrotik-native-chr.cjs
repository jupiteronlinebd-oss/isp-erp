// Test-only real TCP/TLS bridge for the Cloudflare adapters. The outer Python
// harness supplies only isolated loopback forwards and an ephemeral test CA.
// No Node TCP implementation is imported into production application code.
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {DatabaseSync}=require("node:sqlite");
const net=require("node:net"),tls=require("node:tls"),https=require("node:https");
const {Duplex,Readable}=require("node:stream");
const Module=require("node:module");
const ts=require("typescript");
const config=JSON.parse(readFileSync(process.argv[2],"utf8"));
const ca=readFileSync(config.ca);
assert.equal(config.host,"native.fixture.example");
assert(Object.values(config.ports).every(port=>Number.isInteger(port)&&port>1024&&port<=65535));
require.extensions[".ts"]=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,"utf8"),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);

let rejectTls=false,networkCalls=0,applicationWrites=0;
const originalLoad=Module._load;
Module._load=function(request,...args){
  if(request!=="cloudflare:sockets")return originalLoad.call(this,request,...args);
  return {connect(address,options){
    assert([config.host,"changed.fixture.example"].includes(address.hostname),"Only named disposable fixture routes are permitted");
    const secure=options.secureTransport==="on";
    assert.equal(address.port,config.ports[secure?"api_ssl":"api"],"Protocol must use its explicit saved port");
    assert.equal(options.allowHalfOpen,false);networkCalls++;
    const socket=secure?tls.connect({host:"127.0.0.1",port:address.port,servername:address.hostname,
      ca:rejectTls?undefined:ca,rejectUnauthorized:true}):net.connect({host:"127.0.0.1",port:address.port});
    const opened=new Promise((resolve,reject)=>{socket.once(secure?"secureConnect":"connect",resolve);socket.once("error",reject);});
    const closed=new Promise(resolve=>socket.once("close",resolve));
    const streams=Duplex.toWeb(socket),writer=streams.writable.getWriter();
    const writable=new WritableStream({write(bytes){applicationWrites++;return writer.write(bytes);},close(){return writer.close();},abort(reason){return writer.abort(reason);}});
    return {opened,closed,readable:streams.readable,writable,async close(){socket.destroy();await closed;}};
  }};
};
const originalFetch=global.fetch;
global.fetch=(url,options={})=>{
  const target=new URL(url);
  assert.equal(target.protocol,"https:");assert.equal(target.hostname,config.host);
  assert.equal(Number(target.port),config.ports.rest);assert.equal(options.redirect,"error");networkCalls++;
  return new Promise((resolve,reject)=>{
    const request=https.request({host:"127.0.0.1",port:config.ports.rest,servername:target.hostname,ca:rejectTls?undefined:ca,
      rejectUnauthorized:true,method:options.method??"GET",path:target.pathname+target.search,headers:options.headers,signal:options.signal},response=>{
      const headers=new Headers();for(const [key,value] of Object.entries(response.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(","):value);
      const status=response.statusCode;
      resolve(new Response(status===204?null:Readable.toWeb(response),{status,headers}));
    });
    request.once("error",reject);request.end(options.body);
  });
};

const sql=new DatabaseSync(":memory:");
const db={prepare(query){const statement=sql.prepare(query);let values=[];return {
  bind(...args){values=args;return this;},async first(column){const row=statement.get(...values);return column?row?.[column]??null:row??null;},
  async all(){return {results:statement.all(...values)};},async run(){const results=statement.all(...values);return {results,meta:{changes:sql.prepare("SELECT changes() n").get().n}};},
};},async batch(statements){sql.exec("BEGIN");try{const out=[];for(const statement of statements)out.push(await statement.run());sql.exec("COMMIT");return out;}catch(error){sql.exec("ROLLBACK");throw error;}}};
sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
  INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,port INTEGER,username TEXT,password_ciphertext TEXT,timeout_seconds INTEGER,connection_mode TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
  CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER UNIQUE,endpoints_json TEXT,created_operation TEXT,revision INTEGER);
  CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER);
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
  CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,version INTEGER);
  CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
  INSERT INTO customers VALUES(11,'fixture-session','pppoe',NULL,1,NULL,NULL,NULL);
  INSERT INTO customer_connection_control VALUES(11,2);`);
sql.exec(readFileSync("migrations/0157_mikrotik_connection_mode_health.sql","utf8"));
const tenant="owner_standalone",created="11111111-1111-4111-8111-111111111111";
const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:"31".repeat(32)};
const actor={staffId:21,role:"admin"};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function main(){
  const {encryptRouterPassword,routerEndpointCredentialScope}=require("../../app/lib/mikrotik-credentials.server.ts");
  const {legacyPolicy}=require("../../app/lib/mikrotik-workspace.ts");
  const {withNativeApi}=require("../../app/lib/mikrotik-native.server.ts");
  const {routerFor,modesFor,withRest}=require("../../app/lib/mikrotik-cascade.server.ts");
  const {verifyTransportIdentity}=require("../../app/lib/mikrotik-transport-identity.server.ts");
  const {directClientSessions,kickDirectSession,directSessionUptime}=require("../../app/lib/mikrotik-direct-operations.server.ts");
  const {dispatchPppoe}=require("../../app/lib/mikrotik-cascade.server.ts");
  const endpoints={};
  for(const mode of ["api","api_ssl","direct_rest"]){
    const cipher=await encryptRouterPassword(config.password,env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,mode));
    endpoints[mode]={host:config.host,port:String(config.ports[mode==="direct_rest"?"rest":mode]),username:config.username,cipher,tlsVerify:mode!=="api"};
  }
  sql.prepare("INSERT INTO erp_mikrotik_routers VALUES(1,'Isolated CHR','unused.example',1,'unused','unused',45,'router_agent',1,NULL,NULL)").run();
  sql.prepare("INSERT INTO mikrotik_managed_routers VALUES(?,?,?,?,1)").run(tenant,1,JSON.stringify(endpoints),created);
  const policy=legacyPolicy([{mode_key:"direct_rest",enabled:1,priority:3}],"api");
  for(const route of policy.routes)route.enabled=["api","api_ssl","direct_rest"].includes(route.key);
  sql.prepare("INSERT INTO mikrotik_sync_policy VALUES(?,?,?,1)").run(tenant,1,JSON.stringify(policy));
  sql.prepare("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,rest_username,rest_ciphertext) VALUES(1,'direct_rest',1,3,?,?,?)")
    .run(`https://${config.host}:${config.ports.rest}/rest`,config.username,endpoints.direct_rest.cipher);
  const use=async(mode,work,options={})=>{
    if(mode!=="direct_rest")return withNativeApi(env,1,work,{mode,tenantId:tenant,...options});
    const router=await routerFor(db,1,tenant),route=(await modesFor(db,1,tenant)).find(row=>row.mode_key===mode);
    return withRest(env,router,route,work,tenant,options);
  };
  const secret=name=>({name,password:config.sessionPassword,service:"pppoe",profile:"fixture-profile",disabled:"false",comment:"disposable native integration"});
  // An actual authenticated write succeeds without a mandatory manual hardware
  // enrollment step. It must not quietly establish that optional binding.
  await use("api",call=>call("/ppp/secret","PUT",secret("fixture-session")));
  assert.equal(sql.prepare("SELECT count(*) n FROM settings").get().n,0);
  for(const mode of ["api","api_ssl","direct_rest"]){
    const resource=await use(mode,async call=>{
      const identity=await verifyTransportIdentity(env,tenant,1,mode,call,{enrollActorId:actor.staffId});
      assert(identity&&identity.kind==="system-id","The actual fixture CHR must provide a valid System ID, including its opaque alphabet");
      return call("/system/resource?.proplist=version,board-name");
    });
    const resourceRow=Array.isArray(resource)?resource[0]:resource;
    assert(new RegExp("^"+config.expectedVersion.replaceAll(".","\\.")+"(?:\\s|$)").test(resourceRow.version));assert(/^CHR(?:\s|$)/.test(resourceRow["board-name"]));
    const name="fixture-"+mode;
    await use(mode,async call=>{
      const interfaces=await call("/interface?.proplist=.id,name,type,running,rx-byte,tx-byte");
      assert(interfaces.some(row=>row.name==="ether1")&&interfaces.some(row=>row.name==="ether2"));
      const queues=await call("/queue/simple?.proplist=.id,name,target,max-limit,rate,disabled");
      assert(queues.some(row=>row.name==="fixture-queue"&&typeof row.rate==="string"));
      const profiles=await call("/ppp/profile?.proplist=name,local-address,remote-address,rate-limit");
      assert(profiles.some(row=>row.name==="fixture-profile"));
      if(mode!=="direct_rest"){
        const routes=await call("/ip/route?.proplist=dst-address,gateway,immediate-gw,active&dst-address=0.0.0.0/0");assert(Array.isArray(routes));
        const ping=await call("/ping?address=10.0.2.19&count=4");assert(ping.length>0&&ping.length<=5);
        assert.equal(Number(ping.at(-1).received),4,"Actual fixture self-ping must confirm all four packets");
        const traffic=await call("/interface/monitor-traffic?interface=ether1&once=true");assert.equal(traffic.length,1);
        for(const field of ["rx-bits-per-second","tx-bits-per-second","rx-packets-per-second","tx-packets-per-second"]){assert(Object.hasOwn(traffic[0],field));assert(Number.isFinite(Number(traffic[0][field]))&&Number(traffic[0][field])>=0);}
      }
      await call("/ppp/secret","PUT",secret(name));
      const rows=await call("/ppp/secret?.proplist=.id,name,service,profile,disabled&name="+name);
      assert.equal(rows.length,1);assert.equal(rows[0].profile,"fixture-profile");
      const id=rows[0][".id"];assert(/^\*[A-F0-9]+$/i.test(id));
      for(const disabled of ["true","false"]){
        await call("/ppp/secret/"+encodeURIComponent(id),"PATCH",{disabled});
        const current=await call("/ppp/secret?.proplist=.id,name,disabled&name="+name);
        assert.equal(current[0].disabled,disabled);
      }
      await assert.rejects(call("/ppp/secret","PUT",secret(name)));
      assert.equal((await call("/ppp/secret?.proplist=name&name="+name)).length,1,"Actual rejected duplicate must not desynchronize the next API reply");
      await call("/ppp/secret/"+encodeURIComponent(id),"DELETE");
      assert.equal((await call("/ppp/secret?.proplist=name&name="+name)).length,0);
    });
    console.log("PASS real RouterOS "+mode+": authenticated identity/resource, interfaces/queues/profile, create/disable/enable/readback/delete");
  }

  for(const mode of ["api_ssl","direct_rest"]){
    const before=applicationWrites;rejectTls=true;
    try{await assert.rejects(use(mode,call=>call("/system/identity?.proplist=name")));}finally{rejectTls=false;}
    assert.equal(applicationWrites,before,"Untrusted TLS must fail before any native API credential is sent");
    console.log("PASS real RouterOS "+mode+": untrusted TLS certificate rejected");
  }
  const before=networkCalls;
  await assert.rejects(withNativeApi(env,1,async()=>{}, {mode:"api",tenantId:"foreign_tenant"}),/tenant mismatch/);
  assert.equal(networkCalls,before,"Wrong tenant fails before actual network access");
  sql.prepare("INSERT INTO erp_mikrotik_routers SELECT 2,name,host,port,username,password_ciphertext,timeout_seconds,connection_mode,is_active,branch_id,pop_id FROM erp_mikrotik_routers WHERE id=1").run();
  await assert.rejects(use("api",call=>verifyTransportIdentity(env,tenant,2,"api",call,{enrollActorId:actor.staffId})),/does not match/,
    "A real physical CHR already confirmed for router 1 cannot silently enroll as router 2");
  const saved=endpoints.api.cipher;
  endpoints.api.cipher=endpoints.api_ssl.cipher;
  sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=? WHERE router_id=1").run(JSON.stringify(endpoints));
  const beforeCipher=networkCalls;
  await assert.rejects(use("api",async()=>{}));assert.equal(networkCalls,beforeCipher);
  endpoints.api.cipher=saved;endpoints.api.host="changed.fixture.example";
  sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(endpoints));
  assert.equal((await use("api",call=>call("/system/identity?.proplist=name"),{verifyIdentity:true}))[0].name,"Phase1-API-Fixture");
  console.log("PASS actual adapter tenant/scoped-credential fences, physical identity collision and changed route hostname");

  const client={id:11,name:"fixture-session",control_version:2};
  for(const mode of ["api","api_ssl","direct_rest"]){
    const focused={...policy,routes:policy.routes.map(route=>({...route,enabled:route.key===mode}))};
    sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(focused));
    const deadline=Date.now()+90000;let seen;
    while(Date.now()<deadline){
      const caps=await directClientSessions(env,tenant,1,focused,actor.staffId,[client]);
      if(caps.rows[0]?.api_session){seen=caps;break;}
      await delay(1000);
    }
    assert(seen?.rows[0]?.api_session,"A genuine isolated PPPoE session with measured uptime must be present before Kick");
    assert.equal(seen.directOperations.transport,mode);
    const observed=await use(mode,call=>call("/ppp/active?.proplist=.id,name,service,session-id,uptime,address,caller-id&name=fixture-session"));
    assert.equal(observed.length,1);assert.equal(observed[0].service,"pppoe");
    assert(directSessionUptime(observed[0].uptime)>=3);assert(observed[0]["caller-id"]&&observed[0].address);
    const request={op:"pppoe-kick",customer_id:11,expected_version:2,request_id:crypto.randomUUID(),api_session_proof:seen.rows[0].api_session.proof};
    const response=await kickDirectSession(env,tenant,1,focused,actor,false,request);
    if(response.status!==200){
      const proof=JSON.parse(Buffer.from(request.api_session_proof.split(".")[1],"base64url").toString());
      const beforeUptime=directSessionUptime(observed[0].uptime);
      const result=await response.json();
      const early=await use(mode,call=>call("/ppp/active?.proplist=.id,session-id,uptime&name=fixture-session"));
      await delay(1500);
      const later=await use(mode,call=>call("/ppp/active?.proplist=.id,session-id,uptime&name=fixture-session"));
      console.error("FIXTURE KICK DIAGNOSTIC",JSON.stringify({mode,result,proofUptime:proof.uptime,beforeUptime,
        elapsed:Math.floor((Date.now()-proof.observedAt)/1000),early,later,
        audit:sql.prepare("SELECT after_json FROM erp_audit_logs WHERE action='router.api.kick.unconfirmed'").all()}));
    }
    assert.equal(response.status,200,"The real exact-session Kick must finish and verify removal");
    const after=await use(mode,call=>call("/ppp/active?.proplist=.id,name,service,session-id,uptime&name=fixture-session"));
    assert(!after.some(row=>row[".id"]===observed[0][".id"]&&row["session-id"]===observed[0]["session-id"]),"The original actual session must be gone; a new reconnect is a different session");
    const requestsBeforeReplay=networkCalls;
    assert.equal((await kickDirectSession(env,tenant,1,focused,actor,false,request)).status,200);
    assert.equal(networkCalls,requestsBeforeReplay,"Idempotent receipt must not issue another real Kick");
    console.log("PASS real RouterOS "+mode+": actual PPPoE uptime, scoped signed exact-session Kick/removal and no replay");
    // Exercise the exact production ON/OFF orchestration as well as the raw
    // adapter: Agent OFF, one direct mode, an actual connected PPPoE peer.
    const reconnectDeadline=Date.now()+60000;let reconnected=false;
    while(Date.now()<reconnectDeadline){
      const current=await use(mode,call=>call("/ppp/active?.proplist=.id,name,service,session-id&name=fixture-session&service=pppoe"));
      if(current.length===1){reconnected=true;break;}await delay(500);
    }
    assert(reconnected,"The real PPPoE peer must reconnect before testing Internet OFF");
    const dispatchRouter=await routerFor(db,1,tenant),dispatchRoutes=await modesFor(db,1,tenant),failures=[];
    const change=enabled=>dispatchPppoe(env,dispatchRouter,dispatchRoutes,{customerId:11,username:"fixture-session",enabled,create:false},
      async()=>assert.fail("Agent OFF cannot accept a direct command"),focused,{onFailure:failure=>failures.push(failure)});
    assert.equal(await change(false),"applied","Direct disable must confirm the secret and all active session removals: "+JSON.stringify(failures));
    assert.equal((await use(mode,call=>call("/ppp/secret?.proplist=name,disabled&name=fixture-session")))[0].disabled,"true");
    assert.equal((await use(mode,call=>call("/ppp/active?.proplist=.id,name,service&name=fixture-session&service=pppoe"))).length,0);
    assert.equal(await change(true),"applied","Direct enable must be read back without Agent enrollment");
    assert.equal((await use(mode,call=>call("/ppp/secret?.proplist=name,disabled&name=fixture-session")))[0].disabled,"false");
    assert.equal(failures.length,0);
    console.log("PASS real RouterOS "+mode+" dispatcher: Agent OFF, secret disable + exact active removals + zero-session readback, enable readback");

    const writableEndpoint={...endpoints[mode]};
    const readOnlyCipher=await encryptRouterPassword(config.readOnlyPassword,env.NID_ENCRYPTION_KEY,routerEndpointCredentialScope(tenant,1,created,mode));
    endpoints[mode]={...writableEndpoint,username:config.readOnlyUsername,cipher:readOnlyCipher};
    sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(endpoints));
    if(mode==="direct_rest")sql.prepare("UPDATE mikrotik_router_connection_modes SET rest_username=?,rest_ciphertext=? WHERE router_id=1 AND mode_key='direct_rest'").run(config.readOnlyUsername,readOnlyCipher);
    const readOnlyFailures=[];
    assert.equal(await dispatchPppoe(env,await routerFor(db,1,tenant),await modesFor(db,1,tenant),{customerId:11,username:"fixture-session",enabled:false,create:false},
      async()=>assert.fail("A read-only credential failure cannot enqueue an Agent command"),focused,{onFailure:failure=>readOnlyFailures.push(failure)}),"failed",
      "A genuine read-only RouterOS credential must never return applied");
    assert.equal(readOnlyFailures.length,1);
    // RouterOS 7.24.5 reports this genuine REST permission trap as HTTP 500.
    // Preserve the actual status while requiring the explicit permission reason.
    assert.match(readOnlyFailures[0].message,mode==="direct_rest"?/Router REST HTTP (?:400|403|500): permission denied/:/Router API permission denied: \/ppp\/secret\/set/);
    assert(!JSON.stringify(readOnlyFailures).includes(config.readOnlyPassword));
    endpoints[mode]=writableEndpoint;
    sql.prepare("UPDATE mikrotik_managed_routers SET endpoints_json=?,revision=revision+1 WHERE router_id=1").run(JSON.stringify(endpoints));
    if(mode==="direct_rest")sql.prepare("UPDATE mikrotik_router_connection_modes SET rest_username=?,rest_ciphertext=? WHERE router_id=1 AND mode_key='direct_rest'").run(writableEndpoint.username,writableEndpoint.cipher);
    assert.equal((await use(mode,call=>call("/ppp/secret?.proplist=name,disabled&name=fixture-session")))[0].disabled,"false","A rejected read-only command leaves the real secret enabled");
    console.log("PASS real RouterOS "+mode+": read-only credential failure identified, secret unchanged and no false applied result");
  }
  assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='router.api.kick.verified'").get().n,3);
  assert(!JSON.stringify(sql.prepare("SELECT * FROM erp_audit_logs").all()).includes(config.password));
}

main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  global.fetch=originalFetch;Module._load=originalLoad;sql.close();
});
