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
const env = {
  CACHE: { get: async key => key === "auth:session:" + token ? JSON.stringify({staffId:1,createdAt:Date.now()}) : null },
  DB: { prepare(sql) {
    return {
      bind(){return this;},
      async first() {
        if (sql.includes("FROM staff s LEFT JOIN hrm_staff_account_controls")) {
          return {id:1, role:"staff", name:"Test", email:"test@example.test", is_active:1, login_enabled:1, revoked_after_ms:0};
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
for (const page of ["/customers?status=active", "/billing/list", "/my-profile"]) {
  const response=await request(page);
  assert.equal(response.status,302);
  assert.equal(response.headers.get("Location"),origin+"/login");
}
for (const [path,login] of [
  ["/_root.data","/login"], ["/customers.data?status=active","/login"], ["/billing/list.data","/login"],
  ["/client.data","/client/login"], ["/client/usage.data","/client/login"]
]) {
  const res=await request(path);
  assert.equal(res.status,204,path);
  assert.equal(res.headers.get("X-Remix-Redirect"),login,path);
  assert.equal(res.headers.get("X-Remix-Reload-Document"),"true");
  assert.equal(await res.text(),"");
}
// The legacy client login URL now redirects to the same unified /login page.
// In React Router single-fetch transport that redirect uses status 202,
// unlike the other public pages which return a normal 200 data response.
const clientLoginAlias=await request("/client/login.data");
assert.equal(clientLoginAlias.status,202,"/client/login.data");
assert.match(clientLoginAlias.headers.get("content-type")||"",/text\/x-script/);
assert.match(await clientLoginAlias.text(),/\/login/);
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

