import assert from "node:assert/strict";
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const source=fs.readFileSync(new URL("../workers/lib/pop-bandwidth-pool.ts",import.meta.url),"utf8");
const ipamSource=fs.readFileSync(new URL("../app/lib/ipam.ts",import.meta.url),"utf8");
function compile(source,require=()=>{throw new Error("Unexpected dependency");}){
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.deepEqual(compiled.diagnostics,[]);
 const exports={};
 runInNewContext(compiled.outputText,{exports,module:{exports},require,Response,Request,URL,URLSearchParams,TextDecoder,crypto,Array,Number,JSON});
 return exports;
}
const ipam=compile(ipamSource),schema=fs.readFileSync(new URL("../migrations/2026-11-27_pop_bandwidth_pool.sql",import.meta.url),"utf8");
const modes=new Map(),restTraces=[];
const {handlePopBandwidthPool}=compile(source,requirePath=>{
 if(requirePath.endsWith("/ipam"))return ipam;
 if(requirePath.endsWith("/auth.server"))return {
  hasPermission:(actor,permission)=>actor.permissions.includes(permission)||actor.permissions.includes("*"),
  isSameOrigin:request=>request.headers.get("Origin")===new URL(request.url).origin,
 };
 if(requirePath.endsWith("/mikrotik-cascade.server"))return {
  routerFor:(db,id)=>db.prepare("SELECT * FROM erp_mikrotik_routers WHERE id=? AND is_active=1").bind(id).first(),
  modesFor:async(_db,id)=>modes.get(id)||[],
  withRest:async(_env,router,mode,work)=>work((path,method="GET",body)=>{
   restTraces.push({id:router.id,mode:mode.mode_key,path,method});
   assert.equal(mode.endpoint_url,"https://router.example.invalid/rest");
   const url=new URL(path,"https://router.example.invalid");
   if(method==="GET")return restDevice.command([url.pathname+"/print"]);
   const fields=Object.entries(body).map(([k,v])=>"="+k+"="+v);
   if(method==="PUT")return restDevice.command(["/queue/simple/add",...fields]);
   assert.equal(method,"PATCH");return restDevice.command(["/queue/simple/set","=.id="+decodeURIComponent(url.pathname.split("/").at(-1)),...fields]);
  }),
 };
 throw Error(requirePath);
});
function installation(){
 const sql=new DatabaseSync(":memory:");
 sql.exec(`CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,name,status);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,connection_mode,is_active,pop_id,branch_id,updated_at);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);`);
 sql.exec(schema);sql.exec(schema);
 sql.exec("INSERT INTO pops VALUES(10,7,'Fixture POP','active'),(20,7,'Fixture peer','active'),(30,8,'Fixture other','active')");
 sql.exec("INSERT INTO staff_branch_scopes VALUES(4,7,10),(8,7,20),(9,8,NULL)");
 sql.exec("INSERT INTO erp_mikrotik_routers VALUES(11,'Scoped native','api_ssl',1,10,7,'2026-11-27'),(12,'Scoped REST','api_ssl',1,10,7,'2026-11-27'),(13,'Scoped agent','router_agent',1,10,7,'2026-11-27'),(21,'Other native','api_ssl',1,20,7,'2026-11-27'),(31,'Wrong branch','api_ssl',1,10,8,'2026-11-27'),(32,'Inactive','api_ssl',0,10,7,'2026-11-27')");
 const statement=(query,bindings=[])=>({
  bind(...input){return statement(query,input);},
  async first(){return sql.prepare(query).get(...bindings)||null;},
  async all(){return {results:sql.prepare(query).all(...bindings)};},
  async run(){const value=sql.prepare(query).run(...bindings);return {meta:{changes:Number(value.changes)}};}
 });
 return {sql,DB:{prepare:statement,async batch(items){
  sql.exec("BEGIN");
  try{const result=[];for(const item of items)result.push(await item.run());sql.exec("COMMIT");return result;}
  catch(e){sql.exec("ROLLBACK");throw e;}
 }}};
}
function routerFixture(){
 const table=[],writes=[],reads=[];
 const types=[
   {name:"pcq-upload-default",kind:"pcq","pcq-rate":"0","pcq-classifier":"src-address","pcq-src-address-mask":"32","pcq-burst-rate":"0"},
   {name:"pcq-download-default",kind:"pcq","pcq-rate":"0","pcq-classifier":"dst-address","pcq-dst-address-mask":"32","pcq-burst-rate":"0"},
 ];
 const filters=[];
 const device={table,writes,reads,types,filters,lostWrite:false,badReadback:false,async command(words){
  const [opcode,...params]=words;
  if(opcode.endsWith("/print")){
   reads.push(opcode);
   if(opcode==="/queue/simple/print")return table.map(row=>({...row,...(device.badReadback?{"max-limit":"9999/9999"}:{})}));
   if(opcode==="/queue/type/print")return types;
   if(opcode==="/ip/firewall/filter/print")return filters;
  }
  assert.ok(opcode==="/queue/simple/add"||opcode==="/queue/simple/set","No arbitrary RouterOS operation");
  const fields=Object.fromEntries(params.map(field=>{const split=field.indexOf("=",1);return [field.slice(1,split),field.slice(split+1)];}));
  writes.push({opcode,fields});
  if(opcode.endsWith("/add"))table.push({...fields,".id":"*"+(table.length+1).toString(16),dynamic:"false",invalid:"false"});
  else {const existing=table.find(row=>row[".id"]===fields[".id"]);assert.ok(existing);Object.assign(existing,fields);}
  if(device.lostWrite){device.lostWrite=false;throw new Error("Synthetic write response lost");}
  return [];
 }};
 return device;
}
const local=installation(),other=installation(),nativeDevice=routerFixture(),restDevice=routerFixture(),nativeIds=[];
const permission=["network.mikrotik.manage","network.mikrotik.view","branches.manage"];
const scoped={staffId:4,role:"staff",permissions:permission},readOnly={staffId:4,role:"staff",permissions:["network.mikrotik.view"]};
const native=(rid,fn)=>{nativeIds.push(rid);assert.equal(rid,11);return fn(nativeDevice.command);};
const url="https://erp.example.invalid/api/network/pop-bandwidth-pool";
async function call(input=null,opts={}){
 const request=input?new Request(url,{method:"POST",headers:{"Content-Type":"application/json",Origin:opts.origin??new URL(url).origin},body:JSON.stringify(input)}):new Request(url+"?pop_id="+(opts.pop??10));
 const r=await handlePopBandwidthPool(request,{DB:(opts.install??local).DB},opts.actor??scoped,native);
 return {status:r.status,...await r.json()};
}
const settings={router_id:11,enabled:true,upload_bps:20_000_000,download_bps:40_000_000,targets:["198.51.100.0/25","192.0.2.0/24"]};
const edit=(rev,patch={})=>({action:"save",pop_id:10,expected_revision:rev,...settings,...patch});
const dispatch=(rev,action="sync")=>({action,pop_id:10,expected_revision:rev});
assert.equal((await call(null,{pop:20})).status,404);
assert.equal((await call(edit(0),{actor:readOnly})).status,403);
assert.equal((await call(edit(0),{origin:"https://origin.example.invalid"})).code,"CROSS_ORIGIN");
assert.equal((await call(edit(0,{router_id:21}))).code,"ROUTER_NOT_IN_POP");
assert.equal((await call(edit(0,{tenant_id:"different"}))).code,"INVALID_POOL_REQUEST");
assert.equal((await call(edit(0,{router_url:"https://router.example.invalid"}))).code,"INVALID_POOL_REQUEST");
assert.equal((await call(edit(0,{router_id:31}))).code,"ROUTER_NOT_IN_POP");
assert.equal((await call(edit(0,{router_id:32}))).code,"ROUTER_NOT_IN_POP");
assert.equal((await call(edit(0,{targets:["0.0.0.0/0"]}))).code,"INVALID_POOL_SETTINGS");
assert.equal((await call(edit(0,{targets:["198.51.100.1/25"]}))).code,"INVALID_POOL_SETTINGS");
assert.equal((await call(edit(0,{targets:["192.0.2.0/24","192.0.2.8/32"]}))).code,"INVALID_POOL_SETTINGS");
const eligible=await call(null,{actor:readOnly});
assert.deepEqual(eligible.routers.map(x=>x.id),[11,12,13]);
assert.equal(eligible.can_manage,false);
assert.equal(nativeIds.length,0);
const first=await call(edit(0));
assert.equal(first.status,200);assert.equal(first.pool.apply_state,"pending");assert.equal(first.pool.revision,1);
assert.deepEqual(first.pool.targets,["192.0.2.0/24","198.51.100.0/25"]);
assert.equal((await call(edit(1))).unchanged,true);
assert.equal((await call(edit(0))).code,"STALE_POOL_REVISION");
assert.equal((await call(null,{install:other})).pool,null,"Same POP ID in another authorized D1 installation does not read this installation's state");
assert.equal(nativeIds.length,0);
nativeDevice.filters.push({action:"fasttrack-connection",disabled:"false"});
assert.equal((await call(dispatch(1))).code,"FASTTRACK_MAY_BYPASS_POOL");
nativeDevice.filters.length=0;
nativeDevice.table.push({".id":"*EE",name:"unmanaged",target:"192.0.2.3/32",disabled:"false"});
assert.equal((await call(dispatch(1))).code,"OVERLAPPING_QUEUE");
nativeDevice.table.length=0;
assert.equal(nativeDevice.writes.length,0);
nativeDevice.types[0]["pcq-src-address-mask"]="24";
assert.equal((await call(dispatch(1))).code,"PCQ_TYPE_UNVERIFIED");nativeDevice.types[0]["pcq-src-address-mask"]="32";
const verified=await call(dispatch(1));
assert.equal(verified.status,200);assert.equal(verified.changed,true);assert.equal(verified.pool.applied_enabled,true);
assert.equal(verified.pool.applied_revision,1);assert.equal(nativeDevice.writes.length,1);
assert.equal(nativeDevice.table[0]["max-limit"],"20000000/40000000");
assert.equal(nativeDevice.table[0].queue,"pcq-upload-default/pcq-download-default");
assert.equal((await call(dispatch(1))).changed,false);assert.equal(nativeDevice.writes.length,1);
assert.equal((await call(edit(1,{router_id:12}))).code,"DISABLE_AND_VERIFY_OLD_ROUTER_FIRST");
assert.equal((await call(edit(1,{upload_bps:25_000_000}))).pool.revision,2);
nativeDevice.lostWrite=true;
assert.equal((await call(dispatch(2))).pool.apply_state,"unconfirmed");
assert.equal((await call(dispatch(2))).code,"RECONCILE_REQUIRED");
assert.equal((await call(edit(2,{enabled:false}))).code,"RECONCILE_REQUIRED");
const preReconcile=nativeDevice.writes.length;
assert.equal((await call(dispatch(2,"reconcile"))).pool.apply_state,"verified");
assert.equal(nativeDevice.writes.length,preReconcile,"Reconcile never writes");
assert.equal((await call(edit(2,{enabled:false}))).pool.revision,3);
assert.equal((await call(dispatch(3))).pool.applied_enabled,false);
assert.deepEqual(nativeDevice.writes.at(-1).fields,{".id":"*1",disabled:"yes"});
assert.equal((await call(edit(3,{router_id:12}))).pool.revision,4);
modes.set(12,[{enabled:1,priority:1,mode_key:"tunnel_rest",endpoint_url:"https://router.example.invalid/rest"}]);
assert.equal((await call(dispatch(4))).pool.applied_enabled,true);
assert.deepEqual(restTraces.filter(x=>x.method!=="GET").map(x=>[x.id,x.mode,x.path,x.method]),[[12,"tunnel_rest","/queue/simple","PUT"]]);
assert.equal((await call(edit(4,{router_id:12,enabled:false}))).pool.revision,5);
assert.equal((await call(dispatch(5))).pool.applied_enabled,false);
assert.equal((await call(edit(5,{router_id:13}))).pool.revision,6);
assert.equal((await call(dispatch(6))).code,"POOL_UNSUPPORTED_BY_AGENT");
assert.deepEqual([...new Set(nativeIds)],[11],"No fallback to unauthorized/unsupported direct route");
assert.ok(local.sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action LIKE 'pop.bandwidth_pool.%'").get().n>10);
console.log("POP bandwidth pool: D1/staff/router isolation, bounded/valid targets, safe FastTrack/overlap/type failure, native and saved REST transports, idempotency, explicit disable, unknown write read-only reconciliation, and audits passed (synthetic only).");
