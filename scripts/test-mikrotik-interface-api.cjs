// Exercise the actual Worker interface handler. No device or production query.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript");
const worker=fs.readFileSync("workers/app.ts","utf8"),start=worker.indexOf("async function handleMikrotikInterfaceStatus("),end=worker.indexOf("async function handleMikrotikRouters(",start);
const source=ts.transpileModule(worker.slice(start,end)+"\nexports.handle=handleMikrotikInterfaceStatus;",{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let allowed=true,owned=true,paused=false,graphs=true,reads=0,calls=[],sample,interfaces;
const moduleUnderTest={exports:{}};
const env={DB:{prepare(sql){
 assert(sql.startsWith("SELECT id,name,branch_id,pop_id FROM erp_mikrotik_routers"));
 return {bind(id){assert.equal(id,7);return {first:async()=>({id:7,name:"Fixture",branch_id:2,pop_id:3})};}};
}}};
vm.runInNewContext(source,{
 exports:moduleUnderTest.exports,Response,URL,Date,Number,String,Array,Error,
 networkIsAdmin:session=>session.role==="admin",hasPermission:()=>allowed,networkBranchPopAllowed:async()=>allowed,
 hardwareAccess:async()=>({}),hardwareAllowed:()=>allowed,tenantForWorkspace:async()=>"tenant-one",
 routerTransportTenant:async(_,id,tenant)=>{assert.equal(id,7);assert.equal(tenant,"tenant-one");if(!owned)throw new Response("outside tenant",{status:403});return tenant;},
 routerCollection:async()=>({monitoring:!paused,graph:graphs}),
 readRouterApi:async(_,id,read)=>{assert.equal(id,7);reads++;return {transport:"api",value:await read(async(path,method)=>{
  assert(!method||method==="GET");calls.push(path);return path.startsWith("/interface?")?interfaces:sample;
 })};},
});
const invoke=async()=>{try{return await moduleUnderTest.exports.handle(new Request("https://erp.example.invalid/api/mikrotik/interface-status?router_id=7"),env,{role:"admin",staffId:11})}catch(e){if(e instanceof Response)return e;throw e;}};
const row={".id":"*A",name:"ether-test",type:"ether",disabled:"false",running:"true",mtu:"1500"};
(async()=>{
 interfaces=[row];sample=[{name:row.name,"rx-bits-per-second":"15000","tx-bits-per-second":"1200","rx-packets-per-second":"9","tx-packets-per-second":"2"}];
 let r=await invoke(),body=await r.json();assert.equal(r.status,200);assert.equal(body.transport,"api");assert.equal(body.interfaces[0].rx_bps,15000);assert.equal(body.interfaces[0].traffic_available,true);
 assert.equal(calls[1],"/interface/monitor-traffic?interface=ether-test&once=true");
 sample=[{name:row.name,"rx-bits-per-second":"0","tx-bits-per-second":"0","rx-packets-per-second":"0","tx-packets-per-second":"0"}];
 body=await (await invoke()).json();assert.equal(body.interfaces[0].traffic_available,true);assert.equal(body.interfaces[0].rx_bps,0,"Actual RouterOS zero is a valid measurement");
 for(const missing of [[],[{name:row.name}], [{...sample[0],name:"other-interface"}], [...sample,...sample],[{...sample[0],"rx-bits-per-second":""}],[{...sample[0],"tx-packets-per-second":"NaN"}]]){
  sample=missing;body=await (await invoke()).json();assert.equal(body.interfaces[0].traffic_available,false);assert.equal(body.interfaces[0].rx_bps,null);assert.equal(body.interfaces[0].tx_bps,null,"Unavailable traffic is never fabricated zero");
 }
 graphs=false;calls=[];body=await (await invoke()).json();assert.equal(calls.length,1);assert.equal(body.interfaces[0].traffic_available,false);
 paused=true;const before=reads;body=await (await invoke()).json();assert.equal(body.paused,true);assert.equal(reads,before);
 paused=false;allowed=false;assert.equal((await invoke()).status,403);assert.equal(reads,before);
 allowed=true;owned=false;assert.equal((await invoke()).status,403);assert.equal(reads,before,"Foreign tenant must fail before any API call");
 console.log("PASS actual interface API handler: canonical reads, permissions/tenant/paused gates, exact live samples, true zero and unavailable/ambiguous null without fabricated traffic.");
})().catch(e=>{console.error(e);process.exitCode=1;});
