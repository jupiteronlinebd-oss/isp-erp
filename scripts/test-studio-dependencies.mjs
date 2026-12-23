import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
// Exercise the real mutation and SQL. The catalog and appearance imports are
// not needed by the archive operation. No runtime or external account involved.
const source=readFileSync("app/services/zeroCodeEngine.server.ts","utf8");
const guard=await import("../app/lib/studio-dependencies.server.ts");
const run=stripTypeScriptTypes(source.slice(source.indexOf("export type Kind")),{mode:"transform"}).replace(/export /g,"");
const {mutateStudio}=Function("dependencies","assertEmpty","archiveGuard",run+"\nreturn {mutateStudio}")(guard.dependencies,guard.assertEmpty,guard.archiveGuard);
const sql=new DatabaseSync(":memory:");
sql.exec(readFileSync("migrations/0102_zero_code_master_studio.sql","utf8"));
sql.exec(`INSERT INTO studio_tenant(tenant_id) VALUES('a'),('b');
CREATE TABLE payments(id INTEGER PRIMARY KEY);
CREATE TABLE erp_ui_record_links(id INTEGER PRIMARY KEY,kind,resource_key);
INSERT INTO payments VALUES(42);
INSERT INTO erp_ui_record_links VALUES(17,'menu','linked')`);
let between;
function prepare(q,args=[]){
 const stmt=sql.prepare(q);
 return {bind:(...v)=>prepare(q,v),first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),
 execute:()=>stmt.columns().length?{results:stmt.all(...args)}:{meta:stmt.run(...args)}};
}
const db={prepare,batch:async items=>{
 if(between){const fn=between;between=null;fn();}
 sql.exec("BEGIN");
 try{const result=items.map(i=>i.execute());sql.exec("COMMIT");return result;}
 catch(error){sql.exec("ROLLBACK");throw error;}
}};
const store={tenant:"a",db};
const item=(id,kind="field",scope="customer",spec={type:"number"},tenant="a")=>
 sql.prepare("INSERT INTO studio_item(tenant_id,kind,id,scope,en,bn,spec) VALUES(?,?,?,?,?,?,?)")
 .run(tenant,kind,id,scope,id,id,JSON.stringify(spec));
const insert=(tenant,id,values)=>sql.prepare("INSERT INTO studio_metadata(tenant_id,entity,record_id,metadata,schema_revision,version,actor_id) VALUES(?,'customer',?,?,0,1,3)").run(tenant,id,JSON.stringify(values));
const form=o=>{const f=new FormData();for(const [k,v] of Object.entries(o))f.set(k,String(v));return f;};
const archive=(id,kind="field",revision=0)=>mutateStudio(store,3,form({op:"archive",kind,id,revision}));
const denied=async(fn,n)=>{
 let snapshot;
 await assert.rejects(fn,e=>{snapshot=e.snapshot;return e instanceof guard.DependencyConflict&&e.count===n&&e.message.includes(n+"টি");});
 return snapshot;
};
for(const id of ["old","new","busy","race","erase"])item(id);
item("old","field","customer",{type:"number"},"b");
item("other","field","billing");item("wrong","field","customer",{type:"date"});
item("linked","menu","",{});item("parent","menu","",{});item("child","menu","parent",{});
item("metric","card","",{source:"collections",type:"kpi"});
insert("a",1,{old:0,busy:2,extra:"keep",erase:false});
insert("a",2,{old:12.5});insert("a",3,{old:" "});insert("b",1,{old:900});
await denied(()=>archive("linked","menu"),1);
await denied(()=>archive("parent","menu"),1);
await denied(()=>archive("metric","card"),1);
between=()=>insert("a",4,{race:7});
await denied(()=>archive("race"),1);
let snapshot=await denied(()=>archive("old"),2);
const move=(target,token=snapshot)=>guard.relocate(store,3,form({op:"transfer",kind:"field",id:"old",confirm:"old",revision:0,target,snapshot:token}));
for(const id of ["other","wrong","old","busy","absent"])await assert.rejects(()=>move(id),e=>e.status===409);
between=()=>sql.exec("UPDATE studio_metadata SET version=version+1 WHERE tenant_id='a' AND record_id=1");
await assert.rejects(()=>move("new"),/studio_conflict/);
await assert.rejects(()=>move("new"),e=>e.status===409);
snapshot=await denied(()=>archive("old"),2);
assert.equal(await move("new"),2);
const row=(tenant,id)=>JSON.parse(sql.prepare("SELECT metadata FROM studio_metadata WHERE tenant_id=? AND record_id=?").get(tenant,id).metadata);
assert.deepEqual(row("a",1),{new:0,busy:2,extra:"keep",erase:false});
assert.equal(row("a",2).new,12.5);assert.equal(row("b",1).old,900);
await archive("old","field",1);
const purge={kind:"field",id:"erase",op:"purge",revision:2,confirm:"erase",snapshot:await denied(()=>archive("erase","field",2),1)};
await assert.rejects(()=>guard.relocate(store,3,form(purge)),e=>e.status===409);
assert.equal(await guard.relocate(store,3,form({...purge,erase:"DELETE"})),1);
assert.deepEqual(row("a",1),{new:0,busy:2,extra:"keep"});
await archive("erase","field",3);
assert.equal(sql.prepare("SELECT count(*) AS n FROM studio_change WHERE tenant_id='a' AND actor_id=3").get().n,4);
assert.equal(sql.prepare("SELECT count(*) AS n FROM payments").get().n,1);
console.log("PASS guarded archive, zero and false, submenu, card, collision, scope, race rollback, transfer, explicit clearing and audit");
const reset=(kind,revision,scope="")=>mutateStudio(store,3,form({op:"reset",kind,scope,revision}));
await reset("field",4,"customer");
assert.equal(row("a",1).new,0);
assert.equal(sql.prepare("SELECT enabled FROM studio_item WHERE tenant_id='a' AND id='new'").get().enabled,0);
assert.equal(sql.prepare("SELECT enabled FROM studio_item WHERE tenant_id='b' AND id='old'").get().enabled,1);
assert.equal(sql.prepare("SELECT enabled FROM studio_item WHERE tenant_id='a' AND id='other'").get().enabled,1);
await reset("card",5);
assert.equal(sql.prepare("SELECT count(*) AS n FROM payments").get().n,1);
await denied(()=>archive("metric","card",6),1);
sql.exec(`CREATE TABLE customer_entry_values(id INTEGER PRIMARY KEY,custom_form_data);
 INSERT INTO customer_entry_values VALUES(1,'{"custom_test":0}'),(2,'{"custom_test":""}'),(3,'{}');
 CREATE TABLE erp_ui_field_values(entity,field_key);
 INSERT INTO erp_ui_field_values VALUES('customer','custom_test');`);
const q=guard.customerValues("customer_entry_values",["custom_test"]);
assert.equal(await guard.countValues(db,q),1);
const unchanged={navigation:{items:[]},widgets:[],forms:[],tables:[]};
const next={...unchanged,tables:[{key:"clients",columns:[{source:"custom",key:"custom_test"}]}]};
const checks=guard.removedBindings(next,unchanged);
await assert.rejects(()=>guard.checkPublication(db,checks),asyncConflict);
function asyncConflict(e){return e.status===409;}
assert.equal(guard.removedBindings(next,next).length,0);
await assert.rejects(()=>db.batch([db.prepare("INSERT INTO payments VALUES(99)"),...guard.transactionChecks(db,checks)]));
assert.equal(sql.prepare("SELECT count(*) AS n FROM payments").get().n,1);
console.log("PASS section reset isolation, existing value preservation, legacy column checks and atomic rollback");
