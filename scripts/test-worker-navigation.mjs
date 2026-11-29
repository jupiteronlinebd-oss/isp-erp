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
const expiry=await request("/internet-expired",{headers:{Accept:"text/html"}});
assert.equal(expiry.status,200);
const expiryHtml=await expiry.text();
assert.ok(expiryHtml.includes("Bill Due")&&expiryHtml.includes("/client#billing-payment"));
assert.equal(expiry.headers.get("Location"),null);
assert.equal((await request("/internet-expired/other")).status,302);
assert.notEqual((await request("/internet-expired",{method:"POST"})).status,200);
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

// Standalone mode dispatches only installed, origin-bound monitoring requests
// through the same session, agent, and permission checks as integrated ERP.
let installation="fixture-monitor";
const isolated={...env,ISP_PRODUCT_MODE:"monitoring",ERP_INSTALL_ORIGIN:origin,PAYMENT_POLICY_MODE:"central_managed",
  PAYMENT_POLICY_TENANT_ID:"fixture-monitor",PAYMENT_POLICY_DB:{},DB:{prepare(sql){
    if(sql.includes("FROM tenant_installation_state"))return {all:async()=>({results:[{tenant_id:installation}]})};
    return env.DB.prepare(sql);
  }}};
const monitor=(path,opts={})=>worker.fetch(new Request(origin+path,opts),isolated,{});
assert.equal((await monitor("/")).headers.get("location"),origin+"/network/nms");
assert.equal((await monitor("/_root.data")).headers.get("X-Remix-Redirect"),"/network/nms");
for(const path of ["/billing/list","/billing/list.data","/client","/api/payments","/api/global-search"]){
  assert.equal((await monitor(path,{headers:{Authorization:"Bearer "+token}})).status,404,path);
}
assert.equal((await worker.fetch(new Request("https://other.test/network/nms"),isolated,{})).status,404);
assert.equal((await monitor("/api/nms")).status,401);
assert.equal((await monitor("/api/nms/ingest",{method:"POST"})).status,401);
installation="other";assert.equal((await monitor("/api/nms")).status,503);
console.log("PASS standalone monitoring origin and installation checks, product routes, agent and staff authentication.");
