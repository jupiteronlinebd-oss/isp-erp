// Actual archive route SQL against isolated SQLite. Auth is a boundary stub;
// no production records, D1 bindings, R2 objects or credentials are used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

let principal=null;
const context=vm.createContext({Response,Request,URL,Headers,Date,Error,console});
const modules=new Map();
const auth={getStaffSession:async()=>principal,hasPermission:(actor,key)=>!!actor&&(actor.permissions.includes('*')||actor.permissions.includes(key)),isSameOrigin:request=>request.headers.get('Origin')===new URL(request.url).origin};
async function load(file){
 const absolute=path.resolve(file);if(modules.has(absolute))return modules.get(absolute);
 if(path.basename(absolute)==='auth.server.ts'){const m=new vm.SyntheticModule(Object.keys(auth),function(){for(const [k,v] of Object.entries(auth))this.setExport(k,v);},{context,identifier:absolute});modules.set(absolute,m);return m;}
 const m=new vm.SourceTextModule(stripTypeScriptTypes(fs.readFileSync(absolute,'utf8'),{mode:'strip'}),{context,identifier:absolute});modules.set(absolute,m);
 await m.link((specifier,owner)=>load(path.resolve(path.dirname(owner.identifier),specifier+'.ts')));return m;
}
const requestsModule=await load('app/routes/api.record-deletion-requests.tsx');await requestsModule.evaluate();const requests=requestsModule.namespace;
const approvalsModule=await load('app/routes/api.record-deletion-approvals.tsx');await approvalsModule.evaluate();const approvals=approvalsModule.namespace;
const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,archived_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,payment_status TEXT);
 CREATE TABLE record_deletion_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,entity_type TEXT NOT NULL CHECK(entity_type IN ('customer','invoice')),entity_id INTEGER NOT NULL,reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_by INTEGER NOT NULL,reviewed_by INTEGER,reviewed_at TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,CHECK(reviewed_by IS NULL OR reviewed_by<>requested_by));
 CREATE UNIQUE INDEX pending_archive ON record_deletion_requests(entity_type,entity_id) WHERE status='pending';
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER NOT NULL,action TEXT NOT NULL,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 INSERT INTO staff VALUES(1,'Admin'),(100,'North POP'),(101,'North branch'),(200,'South'),(301,'Requester');
 INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(11,1,101,1),(20,2,200,1);
 INSERT INTO staff_branch_scopes VALUES(100,1,100),(101,1,NULL),(200,2,200),(301,1,100);
 INSERT INTO customers VALUES(1,NULL,10,NULL),(2,NULL,20,NULL),(3,NULL,11,NULL),(4,NULL,NULL,NULL),(5,NULL,10,'2026-01-01'),(6,NULL,10,NULL),(7,NULL,10,NULL),(8,NULL,10,NULL),(9,NULL,10,NULL),(10,NULL,10,NULL),(11,NULL,10,NULL),(12,NULL,10,NULL);
 INSERT INTO invoices SELECT id,id,NULL FROM customers;
 INSERT INTO customer_network_devices VALUES(6,20,'active');
 INSERT INTO record_deletion_requests(id,entity_type,entity_id,reason,requested_by) VALUES(201,'customer',1,'Fixture',301),(202,'invoice',2,'Fixture',301),(203,'invoice',3,'Fixture',301),(204,'customer',4,'Fixture',301),(205,'customer',5,'Fixture',301),(206,'customer',6,'Fixture',301);
`);
let beforeBatch=null;let writeCount=0;
function statement(sql,args=[]){return{sql,args,bind(...values){return statement(sql,values);},async first(){return sqlite.prepare(sql).get(...args)??null;},async all(){return{results:sqlite.prepare(sql).all(...args)};},async run(){const result=sqlite.prepare(sql).run(...args);writeCount+=Number(result.changes);return{success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};}
const db={prepare:statement,async batch(statements){if(beforeBatch){const hook=beforeBatch;beforeBatch=null;hook();}sqlite.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
const actor=(staffId=100,permissions=['records.delete.request','records.delete.approve'],role='manager')=>({staffId,permissions,role});
const args=(body,method='POST',origin='https://erp.example.invalid')=>({context:{cloudflare:{env:{DB:db}}},request:new Request('https://erp.example.invalid/api/records',{method,headers:{Origin:origin,'Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(body)})})});
const create=(entity_type,entity_id)=>requests.action(args({entity_type,entity_id,reason:'Fixture reason'}));
const review=(request_id,decision='approve')=>approvals.action(args({request_id,decision}));
const requestRow=id=>sqlite.prepare('SELECT * FROM record_deletion_requests WHERE id=?').get(id);
const audits=()=>sqlite.prepare('SELECT COUNT(*) n FROM erp_audit_logs').get().n;
const archived=(table,id)=>sqlite.prepare('SELECT archived_at FROM '+table+' WHERE id=?').get(id).archived_at;
for(const api of [requests,approvals]){
 principal=null;assert.equal((await api.loader(args(undefined,'GET'))).status,401);assert.equal((await api.action(args({}))).status,401);
 principal=actor(100,[]);assert.equal((await api.loader(args(undefined,'GET'))).status,403);assert.equal((await api.action(args({}))).status,403);
 principal=actor();assert.equal((await api.action(args({},'POST','https://foreign.example.invalid'))).status,403);assert.equal((await api.action(args({},'PUT'))).status,405);
}
assert.equal(writeCount,0,'Rejected credentials/origin/method must not write');
for(const [staff,expected] of [[100,[201]],[101,[201,203]],[200,[202]],[900,[]]]){
 principal=actor(staff);
 for(const api of [requests,approvals]){const response=await api.loader(args(undefined,'GET'));assert.equal(response.headers.get('Cache-Control'),'no-store');assert.deepEqual((await response.json()).data.map(r=>r.id).sort((a,b)=>a-b),expected,'Archive list Branch/POP scope');}
}
principal=actor(1,['*'],'admin');assert.equal((await (await requests.loader(args(undefined,'GET'))).json()).data.length,6,'Admin retains existing archive history');
principal=actor();
for(const [type,id] of [['customer',2],['invoice',2],['customer',4],['customer',6]])assert.equal((await create(type,id)).status,404,'No cross-branch or ambiguous target');
assert.equal((await review(202)).status,404,'Cannot review cross-branch request');
principal=actor(301);assert.equal((await review(201)).status,403,'No self approval');principal=actor();

const created=await create('customer',7);assert.equal(created.status,201);
const customerRequest=sqlite.prepare("SELECT id FROM record_deletion_requests WHERE entity_type='customer' AND entity_id=7").get().id;
assert.equal(JSON.parse(sqlite.prepare('SELECT after_json FROM erp_audit_logs ORDER BY id DESC LIMIT 1').get().after_json).request_id,customerRequest,'Audit identifies inserted request');
const once=audits();assert.equal((await create('customer',7)).status,409);assert.equal(audits(),once,'Duplicate request has no duplicate audit');

// A failed audit must roll back the newly inserted archive request.
sqlite.exec("CREATE TEMP TRIGGER fail_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'Fixture audit failure'); END");
assert.equal((await create('customer',8)).status,500);
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM record_deletion_requests WHERE entity_type='customer' AND entity_id=8").get().n,0);
sqlite.exec('DROP TRIGGER fail_audit');

// Target or Branch/POP changes after the preliminary read are rechecked at write.
beforeBatch=()=>sqlite.prepare("UPDATE customers SET archived_at='concurrent archive' WHERE id=9").run();
assert.equal((await create('customer',9)).status,409);assert.equal(audits(),once);
beforeBatch=()=>sqlite.prepare('UPDATE customers SET mikrotik_router_id=20 WHERE id=10').run();
assert.equal((await create('customer',10)).status,409);assert.equal(audits(),once);

// Reproduce a stale approval after another reviewer rejected it. A losing claim
// must not archive the target or append a successful review audit.
beforeBatch=()=>sqlite.prepare("UPDATE record_deletion_requests SET status='rejected',reviewed_by=101 WHERE id=201").run();
assert.equal((await review(201)).status,409);assert.equal(archived('customers',1),null);assert.equal(audits(),once);assert.equal(requestRow(201).status,'rejected');
sqlite.exec("UPDATE record_deletion_requests SET status='pending',reviewed_by=NULL WHERE id=201");

// Audit failure rolls back both the conditional claim and the target archive.
sqlite.exec("CREATE TEMP TRIGGER fail_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'Fixture audit failure'); END");
assert.equal((await review(201)).status,500);assert.equal(archived('customers',1),null);assert.equal(requestRow(201).status,'pending');assert.equal(audits(),once);
sqlite.exec('DROP TRIGGER fail_audit');

assert.equal((await create('invoice',11)).status,201);
const invoiceRequest=sqlite.prepare("SELECT id FROM record_deletion_requests WHERE entity_type='invoice' AND entity_id=11").get().id;
principal=actor(101);
sqlite.exec("INSERT INTO payments VALUES(1,11,'pending')");
assert.equal((await review(invoiceRequest)).status,409,'Pending funds block invoice archive');
sqlite.exec("UPDATE payments SET payment_status='completed' WHERE id=1");
beforeBatch=()=>sqlite.exec("UPDATE payments SET payment_status='PENDING' WHERE id=1");
const auditBeforeFunds=audits();assert.equal((await review(invoiceRequest)).status,409,'Funds added after preflight still block archive');assert.equal(requestRow(invoiceRequest).status,'pending');assert.equal(archived('invoices',11),null);assert.equal(audits(),auditBeforeFunds);
sqlite.exec("UPDATE payments SET payment_status='completed' WHERE id=1");
assert.equal((await review(invoiceRequest)).status,200);assert.ok(archived('invoices',11));assert.equal(requestRow(invoiceRequest).status,'approved');assert.equal(audits(),auditBeforeFunds+1);
assert.equal((await review(invoiceRequest)).status,409);assert.equal(audits(),auditBeforeFunds+1,'Repeat approval cannot duplicate audit');

const customerCount=sqlite.prepare('SELECT COUNT(*) n FROM customers').get().n;
assert.equal((await review(customerRequest,'reject')).status,200);assert.equal(archived('customers',7),null);assert.equal(requestRow(customerRequest).status,'rejected');
principal=actor();assert.equal((await review(201)).status,200);assert.ok(archived('customers',1));assert.equal(requestRow(201).status,'approved');
assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM customers').get().n,customerCount,'Customer records remain retained');
assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM invoices').get().n,12,'Invoice records remain retained');
assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM payments').get().n,1,'Payment history remains retained');
sqlite.close();
console.log('PASS archive routes: Branch/POP and origin checks; atomic request/audit; conditional review races, pending funds, audit rollback, retained records');
