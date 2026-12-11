// Exercise the real GET loader against in-memory SQLite. The only router
// implementation in the sandbox is a recording, read-only PPPoE fixture.
const assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
const {DatabaseSync}=require("node:sqlite");
const {initialItems}=require("../app/lib/list-layout.ts");
const route="app/routes/api.client-remote-ip.ts";
const worker=fs.readFileSync("workers/app.ts","utf8");
const start=worker.indexOf("function requiredPermission("),end=worker.indexOf("type InvoiceNoticeRow",start);
assert.ok(start>=0&&end>start);
const requiredPermission=vm.runInNewContext(ts.transpile(worker.slice(start,end),{target:ts.ScriptTarget.ES2022})+"\nrequiredPermission");
assert.equal(requiredPermission("/api/client-remote-ip","GET"),"customers.view");
for(const method of ["HEAD","POST","PUT","PATCH","DELETE"])assert.equal(requiredPermission("/api/client-remote-ip",method),null);
assert.equal(requiredPermission("/api/client-remote-ip/1","GET"),null);
const sample={name:"fixture-user",service:"pppoe","session-id":"live-7",address:"192.0.2.41"};
const uri="https://erp.example.invalid/api/client-remote-ip?";
const query="customer_id=1&list=clients";
const headers={"X-Requested-With":"JupiterERP","Sec-Fetch-Site":"same-origin"};
const actor={staffId:42,role:"admin",permissions:["customers.view","network.nms.view","billing.view","network.mikrotik.view"]};
const sql=new DatabaseSync(":memory:");
sql.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,mikrotik_router_id INTEGER,package_id INTEGER,archived_at TEXT,status TEXT,billing_status TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,last_checked_at TEXT,last_session_id TEXT);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO enterprise_staff_scopes VALUES(42,2,3);
 INSERT INTO erp_mikrotik_routers VALUES(7,1,2,3),(8,1,2,4);
 INSERT INTO packages VALUES(1,7);
 INSERT INTO customers VALUES(1,'fixture-user','pppoe',7,1,NULL,'active','active');
 INSERT INTO customer_connection_state VALUES(1,'online',datetime('now','-5 seconds'),'live-7');
`);

let scenario;
function prepare(query,params=[]){
 const stmt=sql.prepare(query);
 return {
  bind:(...values)=>prepare(query,values),
  first:async()=>stmt.get(...params)??null,
  all:async()=>({success:true,results:stmt.all(...params)})
 };
}
const mocks={
 "auth.server":{
  getStaffSession:async()=>scenario.actor,
  hasPermission:(staff,right)=>staff.permissions.includes(right)
 },
 "list-layout.server":{readListLayout:async(_,list)=>({items:initialItems(list).map(item=>
   scenario.restrict?.list===list&&scenario.restrict.id===item.id?{...item,...scenario.restrict.change}:item)})},
 "ui-table.server":{tableSettings:async()=>null,mergeTable:async(_,list,layout)=>layout},
 "mikrotik-workspace.server":{
  routerAccess:async(_env,_staff,id,write=false)=>{
   scenario.access.push([id,write]);
   if(scenario.routerDenied)throw new Response("private upstream fixture",{status:403});
   return {tenant:"fixture",router:{id,branch_id:2,pop_id:3},access:{head:true},mayWrite:false};
  },
  workspacePolicy:async()=>({policy:{pull:true,tabs:["clients"],routes:[{enabled:true,key:"direct_rest"}],...scenario.policy}}),
  requireTab:(policy,tab)=>{if(!policy.tabs.includes(tab))throw new Response("private upstream fixture",{status:403});}
 },
 "device-visibility.server":{...require("../app/lib/device-visibility.server.ts"),deviceOverrides:async()=>scenario.disabled||[]},
 "router-maintenance.server":{routerMaintenance:async()=>({paused:scenario.paused?1:0})},
 "mikrotik-collection.server":{routerCollection:async()=>({monitoring:!scenario.collectionOff})},
 "mikrotik-api-observations.server":{readRouterApi:async(_env,id,read,allowed)=>{
  scenario.reads.push([id,Array.from(allowed||[])]);
  if(scenario.fail)throw Error("private upstream fixture "+sample.address);
  const value=await read(async(path,method="GET")=>{
   scenario.calls.push([path,method]);
   if(scenario.during)sql.exec(scenario.during);
   return scenario.rows;
  });
  return {transport:"direct_rest",value};
 }}
};
const exported={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(route,"utf8"),{
 fileName:route,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText,{
 exports:exported,URL,Response,Request,Headers,AbortSignal,AbortController,Date,
 require(specifier){
  const name=specifier.replace(/^\.\.\/lib\//,"");
  if(Object.hasOwn(mocks,name))return mocks[name];
  assert.ok(["customer-branch-scope.server","mikrotik-workspace","ipam-prefix"].includes(name),"Unexpected dependency "+specifier);
  return require("../app/lib/"+name+".ts");
 }
},{filename:route});

let checks=0;
async function check(label,options={},expectedReads=0,expectedIP=null){
 scenario={actor,rows:[sample],reads:[],calls:[],access:[],...options};
 sql.exec("SAVEPOINT fixture");
 try{
  if(options.before)sql.exec(options.before);
  const request=new Request(uri+(options.query??query),{headers:options.headers??headers,method:options.method||'GET'});
  const response=await exported.loader({request,context:{cloudflare:{env:{DB:{prepare}}}}}).catch(error=>{
   if(error instanceof Response)return error;
   throw error;
  });
  const raw=await response.text();
  assert.match(response.headers.get("cache-control")||"",/no-store/i,label);
  assert.doesNotMatch(raw,/private upstream fixture|fixture-user|live-7/i,label);
  assert.equal(scenario.reads.length,expectedReads,label+" router read count");
  for(const call of scenario.access)assert.deepEqual(call,[7,false],label+" scoped read access");
  for(const call of scenario.reads)assert.deepEqual(call,[7,["direct_rest"]],label+" configured route only");
  assert.equal(scenario.calls.length,options.fail?0:expectedReads,label+" device request count");
  for(const [path,method] of scenario.calls){
   assert.equal(method,"GET",label);assert.equal(path,"/ppp/active?.proplist=name,service,session-id,address&name=fixture-user&service=pppoe",label+" read only the targeted session");
  }
  if(expectedIP){
   assert.equal(response.status,200,label+" "+raw);
   assert.deepEqual(JSON.parse(raw),{success:true,customer_id:1,ip:expectedIP},label);
  }else{
   assert.ok(response.status>=400,label+" must not return success");
   assert.deepEqual(JSON.parse(raw),{success:false},label+" releases no router or account data");
  }
  checks++;
 }finally{sql.exec("ROLLBACK TO fixture; RELEASE fixture");}
}

(async()=>{
 await check("matching session",{},1,sample.address);
 await check("ignore caller-supplied router and session",{query:query+"&router_id=8&username=other&session_id=old&ip=192.0.2.99"},1,sample.address);
 const staff={...actor,role:"manager"};
 await check("staff in assigned POP",{actor:staff},1,sample.address);
 await check("different POP",{actor:staff,before:"UPDATE enterprise_staff_scopes SET pop_id=4"});
 await check("staff loses scope mid-read",{actor:staff,during:"DELETE FROM enterprise_staff_scopes"},1);
 await check("Monitoring",{query:"customer_id=1&list=monitoring"},1,sample.address);
 await check("Billing IPv6",{query:"customer_id=1&list=billing",rows:[{...sample,address:"2001:db8::7"}]},1,"2001:db8::7");
 for(const bad of ["customer_id=0&list=clients","customer_id=1.1&list=clients","customer_id=1&list=wrong","list=clients"])
  await check("malformed "+bad,{query:bad});
 await check("missing marker",{headers:{"Sec-Fetch-Site":"same-origin"}});
 await check("reject writes",{method:"POST"});
 await check("different origin",{headers:{...headers,"Sec-Fetch-Site":"cross-site"}});
 await check("signed out",{actor:null});
 await check("denied client read",{actor:{...actor,permissions:[]}});
 await check("denied network read",{actor:{...staff,permissions:["customers.view"]}});
 await check("denied billing read",{query:"customer_id=1&list=billing",actor:{...actor,permissions:["customers.view"]}});
 for(const list of ["clients","billing"])
  await check("Monitoring honors "+list+" permissions",{query:"customer_id=1&list=monitoring",restrict:{list,id:"c18",change:{enabled:false}}});
 for(const [list,ids] of [["clients",["c1","c18","c19"]],["billing",["c1","c17","c18"]]])
  for(const id of ids)for(const change of [{enabled:false},{permission:"hidden"},{resourcePermission:"private"}])
   await check("denied "+list+" "+id,{query:"customer_id=1&list="+list,restrict:{list,id,change}});
 for(const refused of [{routerDenied:true},{paused:true},{collectionOff:true},{disabled:["family.mikrotik"]},{policy:{pull:false}},{disabled:["tab.clients"]},{disabled:["mode.direct_rest"]}])
  await check("router policy "+JSON.stringify(refused),refused);
 for(const before of [
  "UPDATE customers SET archived_at=datetime('now')","UPDATE customers SET billing_status=' Left '",
  "UPDATE customers SET status='LEFT'","UPDATE customers SET protocol_type='static'",
  "UPDATE customer_connection_state SET connection_status='offline'",
  "UPDATE customer_connection_state SET last_session_id=NULL",
  "UPDATE customer_connection_state SET last_checked_at=datetime('now','-10 minutes')",
  "UPDATE customer_connection_state SET last_checked_at=datetime('now','+10 minutes')",
  "UPDATE erp_mikrotik_routers SET is_active=0",
  "INSERT INTO customers VALUES(2,' FIXTURE-USER ','pppoe',NULL,1,NULL,'active','active')",
  "INSERT INTO customer_network_devices VALUES(1,8,'active')"
 ])await check("invalid local evidence "+before,{before});
 for(const rows of [[],{},[sample,sample],[sample,{...sample,"session-id":"other"}],[{...sample,name:"other"}],
  [{...sample,service:"pptp"}],[{...sample,"session-id":"old"}],[{...sample,"session-id":null}],
  ...["0.0.0.0","::","192.0.2.999","192.00.2.41","not-an-address",null].map(address=>[{...sample,address}])])
  await check("unverified router observation "+JSON.stringify(rows),{rows},1);
 for(const during of ["UPDATE customer_connection_state SET last_session_id='new'",
   "UPDATE customers SET username='changed'","UPDATE customers SET mikrotik_router_id=8",
   "UPDATE customers SET billing_status='left'"])
  await check("changed while reading "+during,{during},1);
 await check("raw router errors hidden",{fail:true},1);
 console.log("PASS "+checks+" Remote IP loader checks with scoped SQLite and simulated read-only router responses");
})().finally(()=>sql.close()).catch(error=>{console.error(error);process.exitCode=1});
