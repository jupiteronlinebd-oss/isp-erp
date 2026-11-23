import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';

const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,custom_form_data TEXT); CREATE TABLE erp_ui_capabilities(resource_key TEXT,resource_kind TEXT,verb TEXT)');
const customId='custom_00000000-0000-4000-8000-000000000001';
db.prepare('INSERT INTO customers VALUES(1,?)').run(JSON.stringify({[customId]:'sample',other:'private'}));
function statement(sql,args=[]){return {
  bind:(...values)=>statement(sql,values),first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),
  run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}}),
};}
const ctx=vm.createContext({URL,atob,hasPermission:(s,k)=>s.permissions.includes('*')||s.permissions.includes(k),readEntryLayout:async()=>({fields:[{id:customId,kind:'text',label:'Floor',hidden:false}]})});
for(const file of ['customer-entry-storage.ts','list-layout.ts','list-layout.server.ts','ui-table.server.ts']){
  const source=fs.readFileSync('app/lib/'+file,'utf8').replace(/^import [^\n]+;\r?\n/gm,'');
  vm.runInContext(stripTypeScriptTypes(source,{mode:'strip'}).replace(/\bexport /g,''),ctx);
}
const bind={prepare:statement},admin={permissions:['*']},reader={permissions:['customers.view']};
const layout=await ctx.readListLayout(bind,'clients');
layout.items.find(i=>i.label==='Mobile Number').permission='customers.private';
layout.items.push(ctx.listItem(customId,'Floor','column'));
layout.items.push(ctx.listItem('link_00000000-0000-4000-8000-000000000002','Open customer','row','/customers/{id}'));
const profileIcon="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6Y+4AAAAASUVORK5CYII=";
const profile=layout.items.find(i=>i.id==="profile");
Object.assign(profile,{image:profileIcon,display:"icon",symbol:"P"});
layout.items.find(i=>i.id==="usage").enabled=false;
assert.equal(ctx.validActionImage(profileIcon),true);
for(const image of ["https://external.test/pic.png","data:image/svg+xml;base64,QQ==","data:image/png;base64,QQ=="]){
  assert.equal(ctx.validActionImage(image),false);
}
assert.equal((await ctx.saveList(bind,'clients',layout)).status,200);
assert.equal((await ctx.saveList(bind,'clients',layout)).status,409);
const rows=[{id:1,phone:'fixture'}],view=await ctx.listForStaff(bind,reader,'clients',rows);
assert.equal(rows[0].phone,undefined);assert.equal(rows[0].listFields[customId],'sample');assert.equal(rows[0].listFields.other,undefined);
assert.ok(!view.items.some(i=>i.label==='Mobile Number'||i.id==='receive'));assert.equal(view.canManage,false);
assert.equal(view.items.find(i=>i.id==="profile")?.image,profileIcon);
assert.equal(view.items.some(i=>i.id==="usage"),false);
assert.ok((await ctx.listForStaff(bind,admin,'clients',[{id:1}])).items.some(i=>i.id==='receive'));
assert.equal((await ctx.readListLayout(bind,'billing')).revision,0);
const bad={...layout,revision:1,items:layout.items.map(i=>i.id.startsWith('link_')?{...i,href:'//different.example/'}:i)};
assert.equal((await ctx.saveList(bind,'clients',bad)).status,400);
// The real saved-list/publication/projection pipeline must repair legacy
// presentation while preserving field permissions and the actual revision.
for(const list of ['clients','billing']){
  const serverId=list==='clients'?'c18':'c17',statusId=list==='clients'?'c19':'c18';
  const legacy={version:2,revision:7,items:ctx.initialItems(list).map(item=>
    item.id===serverId?{...item,label:'Saved router label',text:'#123456',background:'#fedcba',enabled:false,showByDefault:false}:
    item.id===statusId?{...item,enabled:false,showByDefault:false,permission:'network.private'}:
    item.id==='profile'?{...item,place:'row-button',display:'both',symbol:'◆'}:item)};
  db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify(legacy));
  db.prepare('INSERT INTO erp_ui_capabilities VALUES(?,?,?)').run(list+'.'+serverId,'column','view');
  const table={columns:legacy.items.filter(item=>item.place==='column').map(item=>({key:item.id,label:{en:item.label,bn:''},visible:![serverId,statusId].includes(item.id)}))};
  const loaded=await ctx.readListLayout(bind,list);
  const merged=await ctx.mergeTable(bind,list,loaded,table);
  assert.equal(merged.revision,7);assert.equal(merged.rosterVersion,4);assert.equal(merged.rosterOrder,'reference');
  for(const id of [serverId,statusId]){assert.equal(merged.items.find(item=>item.id===id).enabled,true);assert.equal(merged.items.find(item=>item.id===id).showByDefault,true);}
  assert.equal(merged.items.find(item=>item.id==='profile').place,'row');
  const preserved=merged.items.find(item=>item.id===serverId);
  assert.equal(preserved.label,'Saved router label');assert.equal(preserved.text,'#123456');assert.equal(preserved.background,'#fedcba');
  const allowed=await ctx.listForStaff(bind,admin,list,[{id:1}],merged);
  assert.deepEqual(Array.from(allowed.items.filter(item=>item.place==='row'&&item.id!=='receive'),item=>item.id),['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit'],'legacy menus restore every reference action, not just initial defaults');
  assert.ok(allowed.items.some(item=>item.id===serverId));assert.ok(allowed.items.some(item=>item.id===statusId));
  const protectedRows=[{id:1,server_name:'PRIVATE-ROUTER',live_traffic:{live_pppoe_ip:'192.0.2.44',ip_state:'live',download_bps:100},connection_status:'online'}];
  const denied=await ctx.listForStaff(bind,reader,list,protectedRows,merged);
  assert.deepEqual(Array.from(denied.items.filter(item=>item.place==='row'),item=>item.id),['profile','message'],'canonical actions are filtered after normalization');
  assert.ok(!denied.items.some(item=>[serverId,statusId].includes(item.id)));
  assert.equal(protectedRows[0].server_name,undefined);assert.equal(protectedRows[0].live_traffic,undefined);assert.equal(protectedRows[0].connection_status,undefined);
  assert.equal(denied.revision,7);assert.equal(denied.rosterOrder,'reference');
  const sourceOnly={...merged,items:merged.items.map(item=>item.id===statusId?{...item,permission:''}:item)};
  const sourceRows=[{id:1,live_traffic:{live_pppoe_ip:'192.0.2.44',ip_state:'live',download_bps:100}}];
  await ctx.listForStaff(bind,reader,list,sourceRows,sourceOnly);
  assert.equal(sourceRows[0].live_traffic.live_pppoe_ip,undefined);assert.equal(sourceRows[0].live_traffic.ip_state,undefined);
  assert.equal(sourceRows[0].live_traffic.download_bps,100,'unrelated authorized telemetry remains intact');
  const edited={...loaded,items:loaded.items.map(item=>item.id===serverId?{...item,enabled:false,showByDefault:false}:item)};
  assert.equal((await ctx.saveList(bind,list,edited)).status,200);
  const explicit=await ctx.readListLayout(bind,list);
  assert.equal(explicit.revision,8);assert.equal(explicit.rosterOrder,'custom');assert.equal(explicit.items.find(item=>item.id===serverId).enabled,false);
  const republished=await ctx.mergeTable(bind,list,explicit,table);
  assert.deepEqual(Array.from(republished.items.filter(item=>item.place==='column'),item=>item.id),Array.from(explicit.items.filter(item=>item.place==='column'),item=>item.id),'older publication cannot undo a V4 saved order');
  assert.equal(republished.items.find(item=>item.id===serverId).enabled,false);assert.equal(republished.items.find(item=>item.id===serverId).showByDefault,false);
  assert.equal(republished.items.find(item=>item.id===serverId).resourcePermission,'ui.resource.column.'+list+'.'+serverId+'.view','new presentation never bypasses published field grants');
}
console.log('PASS list settings isolation, view permissions, custom values, allowed links and conflict handling');
