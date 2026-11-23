import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {DatabaseSync} from 'node:sqlite';

const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,custom_form_data TEXT)');
const customId='custom_00000000-0000-4000-8000-000000000001';
db.prepare('INSERT INTO customers VALUES(1,?)').run(JSON.stringify({[customId]:'sample',other:'private'}));
function statement(sql,args=[]){return {
  bind:(...values)=>statement(sql,values),first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),
  run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}}),
};}
const ctx=vm.createContext({URL,atob,hasPermission:(s,k)=>s.permissions.includes('*')||s.permissions.includes(k),readEntryLayout:async()=>({fields:[{id:customId,kind:'text',label:'Floor',hidden:false}]})});
for(const file of ['customer-entry-storage.ts','list-layout.ts','list-layout.server.ts']){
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
console.log('PASS list settings isolation, view permissions, custom values, allowed links and conflict handling');
