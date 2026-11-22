import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {webcrypto} from "node:crypto";
const ts=createRequire(import.meta.url)("typescript");
function load(path,imports={}){
 const code=ts.transpileModule(readFileSync(path,"utf8"),{fileName:path,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};
 runInNewContext(code,{exports,require(id){assert.ok(Object.hasOwn(imports,id),id);return imports[id]},crypto:webcrypto,TextEncoder,Date,Request,Response,URL,console},{filename:path,timeout:5000});
 return exports;
}
const auth=load("app/lib/auth.server.ts"),token="e".repeat(64),key="auth:session:"+token,now=Date.now();
const cache=new Map(),events=[];let mode="alert",verified=now-120000;
const restore=()=>cache.set(key,JSON.stringify({staffId:9,createdAt:now-600000,geoEnforced:true,rememberMe:false}));
const env={CACHE:{get:async k=>cache.get(k)??null,put:async(k,v)=>{cache.set(k,v)},delete:async k=>{cache.delete(k)}},
 DB:{prepare(sql){return{bind(...p){return{
  first:async()=>{
   if(sql.includes("FROM staff_geo_login_policies"))return {mode};
   if(sql.includes("SELECT last_verified_ms"))return verified?{last_verified_ms:verified}:null;
   if(sql.includes("FROM staff s LEFT JOIN hrm_staff_account_controls"))return {id:9,name:"Employee",email:"staff@example.test",role:"staff",is_active:1,login_enabled:1,revoked_after_ms:0};
   throw Error("Unexpected first SQL "+sql);
  },
  all:async()=>{
   if(sql.includes("FROM hrm_attendance_locations"))return{results:[{id:1,name:"Office",latitude:23,longitude:90,radius_m:100}]};
   if(sql.includes("staff_role_assignments")||sql.includes("hrm_staff_permission_overrides"))return{results:[]};
   throw Error("Unexpected all SQL "+sql);
  },
  run:async()=>{
   if(sql.startsWith("UPDATE staff_geo_active_sessions")){if(sql.includes("AND last_verified_ms>=")&&verified<now-60000)return{meta:{changes:0}};verified=Date.now();return{meta:{changes:1}};}
   if(sql.startsWith("DELETE FROM staff_geo_active_sessions")){verified=0;return{meta:{changes:1}};}
   if(sql.startsWith("INSERT INTO erp_audit_logs")){events.push("timeout");return{meta:{changes:1}};}
   if(sql.includes("INSERT INTO staff_geo_session_checkpoints")){events.push(String(p[1]));return{meta:{changes:1}};}
   throw Error("Unexpected run SQL "+sql);
  }
 }}}}}};
const req=()=>new Request("https://erp.jupiterbd.net/api/session-location",{headers:{Cookie:"jupiter_session="+token}});
const post=latitude=>new Request("https://erp.jupiterbd.net/api/session-location",{method:"POST",headers:{Cookie:"jupiter_session="+token,Origin:"https://erp.jupiterbd.net","Content-Type":"application/json"},body:JSON.stringify({latitude,longitude:90,accuracy:20,captured_at:Date.now()})});
const geo={assessLoginLocation:lat=>({verdict:lat<0?"outside":"inside",nearest_location_id:1}),geoLoginDecision:(policy,verdict)=>verdict==="outside"?(policy==="block"?"block":"alert"):"allow"};
const route=load("app/routes/api.session-location.tsx",{"../lib/auth.server":auth,"../lib/hrm-login-geofence":geo});
const context={cloudflare:{env}};
restore();
assert.ok(await auth.getStaffSession(env,req()),"Alert session must survive stale GPS");
let response=await route.loader({request:req(),context}),data=await response.json();
assert.equal(data.required,true);assert.equal(data.mode,"alert");
response=await route.action({request:post(-23),context});data=await response.json();
assert.equal(response.status,200);assert.equal(data.decision,"alert");assert.equal(data.mode,"alert");assert.ok(cache.has(key));
assert.ok(events.includes("geofence_alert"),"Advisory location audit must still be recorded");
mode="disabled";verified=now-120000;
assert.ok(await auth.getStaffSession(env,req()));
data=await (await route.loader({request:req(),context})).json();assert.equal(data.required,false);
mode="block";verified=now-120000;
assert.equal(await auth.getStaffSession(env,req()),null,"Explicit block must expire stale GPS");
assert.equal(cache.has(key),false);assert.ok(events.includes("timeout"));
restore();verified=Date.now();
data=await (await route.loader({request:req(),context})).json();assert.equal(data.mode,"block");
response=await route.action({request:post(-23),context});data=await response.json();
assert.equal(response.status,403);assert.equal(data.should_logout,true);assert.equal(cache.has(key),false);
restore();verified=Date.now();
response=await route.action({request:post(23),context});data=await response.json();assert.equal(response.status,200);assert.equal(data.mode,"block");
const guard=readFileSync("app/components/SessionLocationGuard.tsx","utf8");
assert.ok(!guard.includes("/api/logout?reason=geo_timeout"),"Browser must not destroy an active session on GPS delay");
assert.ok(guard.includes("data.should_logout===true"),"Only server-confirmed expiry may redirect");
assert.ok(!guard.includes("lastVerified>=60_000"),"No local GPS deadline in alert mode");
assert.ok(readFileSync("app/routes/api.login.tsx","utf8").includes("Location permission and a valid location fix are required to sign in."));
console.log("PASS: GPS sign-in preserved, advisory alert sessions survive missing GPS, checkpoints audited, explicit block revocation intact");
