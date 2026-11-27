// Exercise the built Worker at the HTTP boundary, including React Router's transport.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes } from "node:crypto";

registerHooks({resolve(id, context, next) {
  return id === "cloudflare:sockets"
    ? {url:"data:text/javascript,export function connect(){throw Error('Unexpected connection')}", shortCircuit:true}
    : next(id, context);
}});
const { default: worker } = await import("../build/server/index.js");
const origin = "https://erp.test";
const token = randomBytes(32).toString("hex");
let role = "staff";
const env = {
  CACHE: { get: async key => key === "auth:session:" + token ? JSON.stringify({staffId:1,createdAt:Date.now()}) : null },
  DB: { prepare(sql) {
    return {
      bind(){return this;},
      async first() {
        if (sql.includes("FROM staff s LEFT JOIN hrm_staff_account_controls")) {
          return {id:1, role, name:"Test", email:"test@example.test", is_active:1, login_enabled:1, revoked_after_ms:0};
        }
        if (sql.includes("erp_ui_publication") || sql.includes("FROM settings")) return null;
        throw Error("Unexpected query: " + sql);
      },
      async all() {
        if (sql.includes("staff_role_assignments") || sql.includes("hrm_staff_permission_overrides")) return {results:[]};
        throw Error("Unexpected query: " + sql);
      }
    };
  } }
};
const request = (path, options={}) => worker.fetch(new Request(origin+path, options),env,{});
for (const page of ["/customers?status=active", "/billing/list", "/my-profile", "/client", "/client/login"]) {
  const response=await request(page);
  assert.equal(response.status,302);
  assert.equal(response.headers.get("Location"),origin+"/login");
}
for (const [path,login] of [
  ["/_root.data","/login"], ["/customers.data?status=active","/login"], ["/billing/list.data","/login"],
  ["/client.data","/login"], ["/client/usage.data","/login"], ["/client/login.data","/login"]
]) {
  const res=await request(path);
  assert.equal(res.status,204,path);
  assert.equal(res.headers.get("X-Remix-Redirect"),login,path);
  assert.equal(res.headers.get("X-Remix-Reload-Document"),"true");
  assert.equal(await res.text(),"");
}
for (const path of ["/login.data", "/client/register.data", "/forgot-password.data"]) {
  const response=await request(path);
  assert.equal(response.status,200,path);
  assert.equal(response.headers.get("X-Remix-Response"),"yes");
  assert.match(response.headers.get("content-type"),/text\/x-script/);
  assert.ok((await response.text()).length);
}
const manifest=await request("/__manifest?paths=%2Fcustomers&version=old");
assert.equal(manifest.status,204);
assert.equal(manifest.headers.get("X-Remix-Reload-Document"),"true");
assert.equal((await request("/__manifest",{method:"POST"})).status,405);
assert.equal((await request("/api/dashboard")).status,401);
for (const [path,permission] of [["/_root.data","dashboard.view"],["/network/nms.data","network.nms.view"],["/customers.data","customers.view"]]) {
  const response=await request(path,{headers:{Authorization:"Bearer "+token}});
  assert.equal(response.status,403,path);
  assert.equal((await response.json()).required_permission,permission,path);
}
console.log("PASS Worker navigation: public login data, staff/client redirects, expired tabs, role checks, protected APIs.");


role="admin";
// Exercise the compiled routes: React Router wraps route exports with its own props.
for(const [path,section] of [
  ["/network","olt-topology-details"],
  ["/modules/mikrotik/telemetry/setup","mikrotik-agent-setup"],
  ["/modules/mikrotik/telemetry/live","mikrotik-operations"]
]){
  const response=await request(path,{headers:{Authorization:"Bearer "+token,Accept:"text/html"}});
  assert.equal(response.status,200,path);
  const html=await response.text();
  for(const marker of ["olt-topology-details","mikrotik-agent-setup","mikrotik-operations"]){
    assert.equal(html.includes('id="'+marker+'"'),marker===section,path+" renders "+marker);
  }
  assert.ok(!html.includes('class="mikrotik-workspace-tabs"'),"no second router navigation bar");
}
console.log("PASS compiled Worker renders distinct diagram, telemetry setup and live monitoring pages.");


// Actual built Worker boundary: a provider overload must not be treated as
// token revocation, a successful command/ingest, or an automatic write retry.
const originalPrepare=env.DB.prepare;
let fault=null, attempts=0;
env.DB.prepare=function(sql){
  if(fault&&sql.includes(fault)){
    return {bind(){return this;},async first(){attempts++;throw Error("D1_ERROR: D1 DB is overloaded. Synthetic private detail");},async all(){attempts++;throw Error("D1_ERROR: D1 DB is overloaded. Synthetic private detail");}};
  }
  return originalPrepare.call(this,sql);
};
try{
  const agent="josmt_"+randomBytes(32).toString("hex");
  for(const [path,match,authorization] of [
    ["/api/mikrotik/agent/poll","FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r","Bearer "+agent],
    ["/api/mikrotik/agent/accounting","FROM mikrotik_router_agent_tokens t JOIN erp_mikrotik_routers r","Bearer "+agent],
    ["/api/network-ingest/1","SELECT c.token_hash FROM network_ingest_credentials","Bearer "+token],
  ]){
    fault=match;attempts=0;
    const response=await request(path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:authorization},body:"{}"});
    assert.equal(response.status,503,path);
    assert.equal(response.headers.get("Cache-Control"),"no-store");
    assert.equal(response.headers.has("WWW-Authenticate"),false);
    assert.equal(response.headers.has("Retry-After"),false,"Unconfirmed write must not request an automatic retry");
    const body=await response.json();
    assert.equal(body.success,false);assert.equal(body.code,"NETWORK_STORAGE_OVERLOADED");
    assert.equal(body.outcome,"unconfirmed");assert.equal(body.retryable,undefined);
    assert.doesNotMatch(JSON.stringify(body),/Synthetic private detail|D1_ERROR/);
    assert.equal(attempts,1,"No replay or alternate provider invocation");
  }
  fault="FROM erp_mikrotik_routers WHERE is_active=1 ORDER BY name";attempts=0;
  const status=await request("/api/network-ingest/status",{headers:{Authorization:"Bearer "+token}});
  assert.equal(status.status,503);assert.equal(status.headers.get("Cache-Control"),"no-store");
  assert.equal(status.headers.get("Retry-After"),"30");assert.equal(status.headers.has("Location"),false);
  assert.deepEqual(await status.json(),{success:false,error:"Network storage temporarily unavailable.",code:"NETWORK_STORAGE_OVERLOADED",retryable:true});
  assert.equal(attempts,1);
  fault="FROM mikrotik_router_agent_tokens";attempts=0;
  const invalid=await request("/api/mikrotik/agent/poll",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  assert.equal(invalid.status,401,"Missing token is still denied");
  assert.equal(attempts,0,"No database query for absent agent token");
}finally{env.DB.prepare=originalPrepare;}
console.log("PASS Worker network overload boundary: sanitized 503, honest unconfirmed writes, no replay, retained read retry and token denial.");
