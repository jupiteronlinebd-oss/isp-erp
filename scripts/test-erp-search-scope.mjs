import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const envs={URL,URLSearchParams,Response,Request,JSON,Set,Number,Array};
function load(path,require=()=>{}){const source=read(path);const compiled=ts.transpileModule(source,{fileName:path,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});assert.deepEqual(compiled.diagnostics,[],path);const exports={};runInNewContext(compiled.outputText,{...envs,exports,module:{exports},require});return exports;}
const shared=load("app/lib/erp-search.shared.ts"),scope=load("app/lib/customer-branch-scope.server.ts");
const auth={hasPermission:(s,p)=>s.permissions.includes("*")||s.permissions.includes(p),
 getStaffSession:(_env,req)=>req.headers.has("x-test-staff")?staff:null,
 isSameOrigin:req=>req.headers.get("Origin")==="https://fixture.invalid"};
let columnAccess=true,outage=false;
const columns=["Server","M.Status / Last Seen","Device MAC / Serial"];
const service=load("app/lib/erp-search.server.ts",m=>{
 if(m.endsWith("auth.server"))return auth;
 if(m.endsWith("scope.server"))return scope;
 if(m.endsWith("online-client-monitoring.server"))return {parseSessionSearch:q=>q==="10.0.0.9"?{kind:"ip",value:q}:null,
  findVerifiedSessionCustomers:async()=>({available:!outage,ids:[9,10]})};
 if(m.endsWith("list-layout"))return {columnNames:{clients:columns,billing:columns}};
 if(m.endsWith("list-layout.server"))return {readListLayout:async()=>({})};
 if(m.endsWith("ui-table.server"))return {tableSettings:async()=>({}),mergeTable:async()=>({items:[{id:"c0",permission:columnAccess?undefined:"network.secret"}]})};
 return shared;
});
const routes=load("app/routes/api.erp-search.ts",m=>m.endsWith(".shared")?shared:m.endsWith("search.server")?service:auth);
const db=new DatabaseSync(":memory:");
db.exec(`
CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,username,phone,mobile_number,email,archived_at,package_id,mikrotik_router_id);
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,is_active,branch_id,pop_id);
CREATE TABLE erp_mikrotik_router_visibility(router_id,is_hidden);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,billing_period,issue_date,archived_at);
CREATE TABLE payments(id INTEGER PRIMARY KEY,reference,transaction_id,invoice_id,customer_id,payment_date,payment_status);
CREATE TABLE erp_audit_logs(entity_type,entity_id TEXT,module,action);
CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number,customer_id,subject);
CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,department,email,phone,is_active);
CREATE TABLE hrm_staff_profiles(staff_id,employee_code,designation);
CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,vendor,brand,model,device_type,type,status,branch_id,pop_id);
CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name,sku,category);
INSERT INTO erp_mikrotik_routers VALUES(1,'FF router in',1,10,1),(2,'FF router out',1,10,2),(3,'FF router hidden',1,10,1);
INSERT INTO erp_mikrotik_router_visibility VALUES(3,1);
INSERT INTO staff_branch_scopes VALUES(4,10,1),(5,10,1),(6,10,2);
INSERT INTO customers VALUES(9,'FF tenant in','FF-09','ff-in','01800000009',NULL,NULL,NULL,NULL,1),(10,'FF tenant out','FF-10','ff-out',NULL,NULL,NULL,NULL,NULL,2),(11,'FF archived','FF-11','ff-arch',NULL,NULL,NULL,'x',NULL,1),(12,'literal 20%','COMPLETE',NULL,NULL,NULL,NULL,NULL,NULL,1),(13,'literal 209','ALMOST',NULL,NULL,NULL,NULL,NULL,NULL,1);
INSERT INTO invoices VALUES(91,'INV-2026-FF',9,'2026-10','2026-10-01',NULL),(101,'INV-FF OUT',10,'2026-10','2026-10-01',NULL),(102,'INV-FF ARCH',9,'2026-10','2026-10-01','x');
INSERT INTO payments VALUES(92,'FF-cash','TRX-FF',91,9,'2026-10-02','completed'),(103,'FF-other','OTHER-FF',101,10,'2026-10-02','completed'),(104,'FF-deleted','DEL-FF',91,9,'2026-10-02','rejected');
INSERT INTO erp_audit_logs VALUES('payment','104','payments','payment.deleted');
INSERT INTO tickets VALUES(93,'SUP-FF',9,'FF ticket');
INSERT INTO staff VALUES(5,'FF staff in','staff','NOC',NULL,NULL,1),(6,'FF staff out','staff','NOC',NULL,NULL,1),(4,'Search Viewer','staff','NOC',NULL,NULL,1);
INSERT INTO hrm_staff_profiles VALUES(5,'EMP-FF-1','Tech'),(6,'EMP-FF-2','Tech');
INSERT INTO network_devices VALUES(95,'FF OLT in','vendor',NULL,'m','olt',NULL,'online',10,1),(105,'FF OLT out',NULL,'vendor','m','olt',NULL,'online',10,2),(96,'FF switch in','brand',NULL,'m','switch',NULL,'online',10,1);
INSERT INTO inventory_items VALUES(97,'FF cable','FF-97','cable');
`);
let calls=[];
const d1={prepare(sql){calls.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)};}};}};}};
const staff={role:"staff",staffId:4,permissions:["customers.view","billing.view","payments.view","hrm.staff.view","network.mikrotik.view","network.olt.view","network.switch.view"]};
const get=(q,s=staff,category)=>service.searchErp(d1,s,q,category);
const plain=x=>JSON.parse(JSON.stringify(x));
const normal=plain(await get("ff"));
assert.deepEqual(normal.unavailable,[]);
assert.deepEqual(normal.groups.map(g=>[g.key,g.hits.map(hit=>hit.id)]),[
 ["customers",[9]],["invoices",[91]],["payments",[92]],["staff",[5]],["routers",[1]],["olt",[95]],["switches",[96]]
]);
assert.equal(normal.groups[1].hits[0].href,"/billing?customer_id=9&period=2026-10&invoice_id=91");
assert.equal(normal.groups[2].hits[0].href,"/billing/collections?period=daily&period_value=2026-10-02&payment_id=92");
assert.equal(normal.groups[3].hits[0].href,"/modules/hrm-staff?staff_id=5");
assert.equal(normal.groups[5].hits[0].href,"/network/olt-dashboard?filter=all&device_id=95");
assert.equal(normal.groups[6].hits[0].href,"/network/switch/96");
assert.equal(JSON.stringify(normal).includes("01800000009"),false);
assert.deepEqual(plain(await get("20%",staff,"customers")).groups[0].hits.map(x=>x.id),[12]);
assert.equal((await get("' OR 1=1 --",staff,"customers")).groups[0].hits.length,0);
assert.equal((await get("%%",staff,"customers")).groups[0].hits.length,0);
calls=[];
assert.deepEqual(plain(await get("ff",{...staff,permissions:["billing.view"]})).groups.map(g=>g.key),["invoices"]);
assert.equal(calls.length,1);
calls=[];assert.equal((await get("f")).groups.length,0);assert.equal(calls.length,0);
const networking={...staff,permissions:[...staff.permissions,"network.nms.view"]};
assert.equal((await get("10.0.0.9",staff,"connections")).groups.length,0);
assert.deepEqual(plain(await get("10.0.0.9",networking,"connections")).groups[0].hits.map(x=>x.id),[9]);
columnAccess=false;assert.equal((await get("10.0.0.9",networking,"connections")).groups.length,0);columnAccess=true;
outage=true;assert.deepEqual(plain(await get("10.0.0.9",networking,"connections")).unavailable,["connections"]);outage=false;
const admin=plain(await get("ff",{...staff,role:"admin",permissions:["*"]}));
assert.deepEqual(admin.groups.find(g=>g.key==="tickets").hits.map(r=>r.id),[93]);
assert.deepEqual(admin.groups.find(g=>g.key==="inventory").hits.map(r=>r.id),[97]);
assert.equal(admin.groups.find(g=>g.key==="customers").hits.length,2);
const banglaName="মোহাম্মদ আব্দুল্লাহ";
const asciiLong="a".repeat(49);
const literal=String.raw`literal_\ code`;
const insertSearchCustomer=db.prepare("INSERT INTO customers (id,name,mikrotik_router_id) VALUES (?,?,?)");
for(const [id,label,router] of [[110,"নাম: "+banglaName,1],[111,banglaName,2],[112,"ID "+asciiLong.toUpperCase(),1],[113,literal,1],[114,"literalXY code",1]])insertSearchCustomer.run(id,label,router);
assert.ok(Buffer.byteLength(banglaName)>50,"Bangla fixture exceeds the Cloudflare LIKE pattern limit");
for(const [term,id] of [[banglaName,110],[asciiLong,112],["_"+String.fromCharCode(92),113],["20%",12]]){
 calls=[];const result=plain(await get(term,staff,"customers"));
 assert.deepEqual(result.unavailable,[]);
 assert.deepEqual(result.groups[0].hits.map(x=>x.id),[id]);
 assert.ok(calls[0].includes("instr(")&&!(/\bLIKE\b/i.test(calls[0])),"Global text matching must not depend on a length-limited pattern");
}
const send=async(headers={},body={q:"ff"})=>routes.action({
 context:{cloudflare:{env:{DB:d1}}},request:new Request("https://fixture.invalid/api/erp-search",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://fixture.invalid",...headers},body:JSON.stringify(body)})});
assert.equal((await send({Origin:"https://cross.invalid","x-test-staff":"fixture"})).status,403);
assert.equal((await send()).status,401);
assert.equal((await send({"x-test-staff":"fixture"},{q:"ff",category:"credentials"})).status,400);
const res=await send({"x-test-staff":"fixture"});
assert.equal(res.status,200);
assert.match(res.headers.get("Cache-Control"),/no-store/);
assert.equal((await routes.loader()).status,405);
console.log("Worker resource action/SQLite: matching across nine module schemas, old month links, POP and permission isolation, literal symbols and long Bangla/ASCII queries, no sensitive result fields, auth and no browser caching.");
