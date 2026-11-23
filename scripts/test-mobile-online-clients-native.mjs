import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const fs = path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const wrapper=fs('app/routes/api.mobile.online-clients.tsx').replace(/^import .*;\n/gm,'').replace('export async function loader','async function loader');
const compile = (session,allowed,read,throwUpstream) => new Function('getStaffSession','hasPermission','loadMonitoring',stripTypeScriptTypes(wrapper)+'\nreturn loader')(
 async()=>session,()=>allowed,async()=>{
  if(throwUpstream) throw throwUpstream;
  return {clients:[{id:3,name:'Synthetic client',live_status:'online',last_checked_at:'2026-11-23 01:00:00',network:{remoteIp:'192.0.2.12',secret:'never project'}}],options:{servers:['demo']},stats:{online:1},matching:1,currentPage:1,totalPages:1};
 });
const args={context:{cloudflare:{env:{DB:{prepare(sql){
  assert.match(sql,/i.customer_id IN \(\?\)/);
  assert.match(sql,/lower\(payment_status\)='completed'/);
  return {bind(...ids){assert.deepEqual(ids,[3]);return{all:async()=>({success:true,results:[{customer_id:3,status:'partial'}]})}}};
}}}}},request:new Request('https://example.test/api/mobile/online-clients')};
assert.equal((await compile(null,false)(args)).status,401);
for(const status of [302,400,403]) assert.equal((await compile({},false,null,new Response(null,{status}))(args)).status,status===302?401:status);
assert.equal((await compile({},false,null,Error('private db detail'))(args)).status,503);
for(const allowed of [false,true]){
 const body=await (await compile({},allowed)(args)).json();
 assert.equal(body.data[0].list_payment_status,allowed?'partial':null);
 assert.equal(body.data[0].network,undefined);
 assert.equal(body.data[0].remoteIp,undefined);
 assert.deepEqual(body.options.servers,['demo']);
}
const ops=fs('apps/mobile/src/app/operations.tsx');
const statusFn=ops.slice(ops.indexOf('function monitoringStatus('),ops.indexOf('function DataCard('));
const status=new Function('Date',stripTypeScriptTypes(statusFn)+'\nreturn monitoringStatus')({parse:Date.parse,now:()=>Date.parse('2026-11-23T01:03:00Z')});
assert.equal(status('online','2026-11-23 01:01:00'),'online');
assert.equal(status('offline','2026-11-23T01:00:00Z'),'offline');
for(const [k,t] of [['online','2026-11-23 00:55:00'],['offline','2026-11-23 01:03:01'],['offline','invalid'],['unknown','2026-11-23 01:01:00']]) assert.equal(status(k,t),'Status unavailable');
assert.match(ops,/server','Server','servers/);
assert.match(ops,/protocol','Protocol','protocols/);
assert.match(ops,/key==='zone'\?\{sub_zone:'',box:''\}/);
assert.match(fs('workers/app.ts'),/request.method==="GET" && \(path==="\/api\/mobile\/online-clients"/);
assert.match(fs('apps/mobile/src/lib/staff-modules.ts'),/onlineClients.*customers.view.*customers.list/);
console.log('Native monitoring: scope delegated, permissions, route errors, safe projection, fresh/stale/offline data, selectors passed.');
