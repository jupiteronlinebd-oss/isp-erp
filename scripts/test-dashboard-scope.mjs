// Real dashboard loader/helper SQL against isolated SQLite. Authentication is
// stubbed at its boundary; this does not claim live D1 or signed-in UI coverage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {canAccessPopSection} from '../app/lib/pop-authorization.server.mjs';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

let principal=null;
const context=vm.createContext({canAccessPopSection,Response,Request,URL,Headers,Date,Intl,console:{...console,error(){}},crypto});
const modules=new Map();
async function load(file){
  const absolute=path.resolve(file);
  if(modules.has(absolute))return modules.get(absolute);
  const base=path.basename(absolute);
  const mock=base==='pppoe-secret.server.ts'?{encryptPppoeSecret(){throw Error('Unexpected secret write');}}:
    base==='nid-encryption.server.ts'?{encryptNid(){throw Error('Unexpected NID write');}}:null;
  if(mock){const module=new vm.SyntheticModule(Object.keys(mock),function(){for(const [k,v] of Object.entries(mock))this.setExport(k,v);},{context,identifier:absolute});modules.set(absolute,module);return module;}
  const module=new vm.SourceTextModule(stripTypeScriptTypes(fs.readFileSync(absolute,'utf8'),{mode:'strip'}),{context,identifier:absolute});
  modules.set(absolute,module);
  await module.link((specifier,owner)=>load(path.resolve(path.dirname(owner.identifier),specifier+'.ts')));
  return module;
}
for(const [file,names] of [
  ['app/lib/db.ts',['getDashboardStats','getTickets']],
  ['app/lib/customer-presence-summary.ts',['getCustomerPresenceCounts']],
  ['app/lib/customer-branch-scope.server.ts',['STAFF_CUSTOMER_SCOPE_SQL']],
  ['app/lib/daily-billing-preflight.ts',['dhakaCalendarDate','addUtcCalendarDays']]
]){const module=await load(file);if(module.status!=='evaluated')await module.evaluate();for(const name of names)context[name]=module.namespace[name];}
context.getStaffSession=async()=>principal;
context.hasPermission=(actor,key)=>actor?.permissions.some(p=>p==='*'||p===key);
const source=fs.readFileSync('app/routes/_index.tsx','utf8');
const loaderSource=source.slice(source.indexOf('export async function loader'),source.indexOf('\nconst money='));
vm.runInContext(stripTypeScriptTypes(loaderSource,{mode:'strip'}).replace('export async function','async function')+'\nglobalThis.loader=loader;',context);
const rootSource=fs.readFileSync('app/root.tsx','utf8');
const layoutLoader=rootSource.slice(rootSource.indexOf('export async function loader'),rootSource.indexOf('\nexport function Layout'));
vm.runInContext(stripTypeScriptTypes(layoutLoader,{mode:'strip'}).replace('export async function loader','async function layoutLoader')+'\nglobalThis.layoutLoader=layoutLoader;',context);
const apiSource=fs.readFileSync('app/routes/api.dashboard.tsx','utf8');
vm.runInContext(stripTypeScriptTypes(apiSource.slice(apiSource.indexOf('const privateHeaders')),{mode:'strip'}).replace('export async function loader','async function apiLoader')+'\nglobalThis.apiLoader=apiLoader;',context);

const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,created_at TEXT,status TEXT,monthly_bill REAL,expire_date TEXT,protocol_type TEXT,is_vip INTEGER,box_id INTEGER);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,created_at TEXT,due_date TEXT);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,payment_status TEXT,payment_method TEXT,payment_date TEXT,received_by INTEGER,entry_by INTEGER);
  CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number TEXT,customer_id INTEGER,subject TEXT,description TEXT,priority TEXT,status TEXT,assigned_to INTEGER,created_at TEXT,updated_at TEXT);
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER);
  CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT);
  CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,last_checked_at TEXT);
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,type TEXT,status TEXT,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE olt_pon_ports(id INTEGER PRIMARY KEY,device_id INTEGER);
  CREATE TABLE pon_port_customers(customer_id INTEGER);
  CREATE TABLE splitters(pon_port_id INTEGER);
  CREATE TABLE inventory_items(quantity INTEGER,min_quantity INTEGER);
  CREATE TABLE payroll(staff_id INTEGER,net_salary REAL,status TEXT);
  INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(11,1,101,1),(20,2,200,1);
  INSERT INTO packages VALUES(1,10);
  INSERT INTO staff VALUES(100,'North POP','manager',1),(101,'North branch','manager',1),(200,'South','manager',1),(900,'Unassigned','staff',1),(1,'Admin','admin',1);
  INSERT INTO staff_branch_scopes VALUES(100,1,100),(101,1,NULL),(200,2,200);
  INSERT INTO network_devices VALUES(10,'router','online',1,100),(11,'olt','online',1,101),(20,'switch','online',2,200);
  INSERT INTO olt_pon_ports VALUES(10,10),(11,11),(20,20);
  INSERT INTO splitters VALUES(10),(11),(20);
  INSERT INTO inventory_items VALUES(1,5);
  INSERT INTO payroll VALUES(100,1000,'pending'),(200,2000,'pending');
`);
const timestamp=new Date().toISOString();
for(const [id,router,pkg,archived] of [[1,10,null,null],[2,20,null,null],[3,null,1,null],[4,11,null,null],[5,null,null,null],[6,10,null,'2026-01-01'],[7,10,null,null]]){
  sqlite.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?,'active',1000,?,'pppoe',0,NULL)").run(id,'Client '+id,'01700000000',pkg,router,archived,timestamp,context.dhakaCalendarDate(new Date()));
  sqlite.prepare("INSERT INTO invoices VALUES(?,?,1000,'unpaid',NULL,?,?)").run(id,id,timestamp,context.addUtcCalendarDays(context.dhakaCalendarDate(new Date()),id));
  sqlite.prepare("INSERT INTO payments VALUES(?,?,?,?, 'completed',?,?,100,100)").run(id,id,id,id*100,['cash','bkash','bank_transfer','other','unknown','cash','cash'][id-1],timestamp);
  sqlite.prepare("INSERT INTO tickets VALUES(?,?,?,'Issue','Fixture','medium','open',100,?,NULL)").run(id,'T'+id,id,timestamp);
  sqlite.prepare("INSERT INTO customer_connection_state VALUES(?,'online',?)").run(id,timestamp);
  sqlite.prepare('INSERT INTO pon_port_customers VALUES(?)').run(id);
}
sqlite.exec("INSERT INTO customer_network_devices VALUES(7,20,'active')");
sqlite.prepare("INSERT INTO payments VALUES(100,1,1,5000,'pending','cash',?,100,100)").run(timestamp);
sqlite.exec(`
  ALTER TABLE invoices ADD COLUMN billing_period TEXT;
  ALTER TABLE invoices ADD COLUMN issue_date TEXT;
  ALTER TABLE payments ADD COLUMN discount_amount REAL DEFAULT 0;
  CREATE TABLE nms_olt_onus(olt_device_id INT,last_seen_at TEXT,rx_power_dbm REAL);
  INSERT INTO nms_olt_onus VALUES(10,datetime('now'),-29),(10,datetime('now','-1 hour'),-30),(11,datetime('now'),-22);
  CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER);
  CREATE TABLE pop_funding(pop_id INTEGER,entry_type TEXT,amount REAL,entry_date TEXT);
  INSERT INTO pops VALUES(100,1),(200,2);
  INSERT INTO pop_funding VALUES(100,'expense',100,date('now','+6 hours')),(200,'expense',200,date('now','+6 hours'));
`);
let failedQuery='';let queries=0;
const executedSql=[];
function statement(sql,args=[]){return{bind(...values){return statement(sql,values);},async first(){queries++;executedSql.push(sql);if(failedQuery&&sql.includes(failedQuery))throw Error('Fixture D1 read failure');return sqlite.prepare(sql).get(...args)??null;},async all(){queries++;executedSql.push(sql);if(failedQuery&&sql.includes(failedQuery))throw Error('Fixture D1 read failure');return{results:sqlite.prepare(sql).all(...args)};}};}
const env={DB:{prepare:statement}};
const call=()=>context.loader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/')});
const layoutCall=()=>context.layoutLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/portal')});
const apiCall=()=>context.apiLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/api/dashboard')});
const actor=(id,permissions=['dashboard.view','customers.view','billing.view','support.view','network.view','pop.view','inventory.view','hrm.view'],role='manager')=>({staffId:id,name:'Fixture',email:'fixture@example.invalid',permissions,role});
const plain=value=>JSON.parse(JSON.stringify(value));
for(const [id,customers,total,cash,digital,other,devices,payroll] of [[100,[1,3],400,100,300,0,1,1000],[101,[1,3,4],800,100,300,400,2,1000],[200,[2],200,0,200,0,1,2000],[900,[],0,0,0,0,0,0]]){
  principal=actor(id);const data=await call();
  assert.equal(data.billingHistory.reduce((v,row)=>v+row.collected,0),total,'Invoice collections must respect assigned branches');
  assert.equal(data.billingHistory.reduce((v,row)=>v+row.due,0),customers.length*1000-total,'Invoice balances exclude pending receipts');
  assert.equal(data.zoneSummary.reduce((v,row)=>v+row.collected,0),total,'Zone collection scope');
  assert.equal(data.stats.customers,customers.length,'Customer total scope');
  assert.equal(data.stats.activeCustomers,customers.length,'Active total scope');
  assert.equal(data.stats.invoices,customers.length,'Invoice count scope');
  assert.equal(data.stats.openTickets,customers.length,'Ticket count scope');
  assert.equal(data.stats.devices,devices,'Network scope');
  assert.deepEqual(Array.from(data.tickets,t=>t.customer_id).sort((a,b)=>a-b),customers,'Ticket rows scope');
  assert.deepEqual(Array.from(data.unpaid,c=>c.id).sort((a,b)=>a-b),customers,'Debtor rows scope');
  assert.equal(data.presence.total,customers.length,'Presence scope');
  assert.equal(data.presence.online,customers.length,'Verified presence scope');
  assert.equal(data.monthly.reduce((n,r)=>n+r.total,0),customers.length,'New customer scope');
  assert.equal(data.operations[4].total,payroll,'Payroll scope');
  assert.equal(data.operations[8].total,customers.length*1000,'Subscription billing scope');
  assert.equal(data.operations[9].total,total,'Month collected scope');
  assert.deepEqual(plain(data.todayCollection),{total,cash,digital,other},'Completed cash/digital/other collection scope');
  assert.ok(data.recentCollections.every(p=>customers.some(id=>p.customer_name==='Client '+id)),'Recent collection leak');
  assert.equal(data.operations[3],null,'Unowned legacy inventory must be unavailable');
  const layout=await layoutCall();
  assert.deepEqual(plain(layout.stats),{openTickets:customers.length,unpaidInvoices:customers.length},'Shared layout only exposes scoped authorized badge totals');
  assert.equal(layout.nextBillDate,customers.length?context.addUtcCalendarDays(context.dhakaCalendarDate(new Date()),customers[0]):null,'Next billing date must use the same customer scope');
}
principal=actor(1,['*'],'admin');const admin=await call();
assert.deepEqual(plain(admin.optical),{sampled:2,weak:1});
assert.equal(admin.popExpenses.total,300);
assert.equal(admin.stats.customers,6,'Admin retains full unarchived customer visibility');
assert.equal(admin.operations[3].total,1,'Admin retains existing inventory summary');
// A dashboard-only reader must not execute debt-list or unpaid-client queries.
// Hiding their loader result is not sufficient authorization for these reads.
principal=actor(100,['dashboard.view']);const scopedSqlStart=executedSql.length;const limited=await call();
assert.equal(executedSql.length-scopedSqlStart,0, 'Dashboard-only sessions must not read any module data before hiding cards');
const hiddenBillingReads=executedSql.slice(scopedSqlStart).filter(sql=>
  sql.includes('SELECT c.id,c.name,c.phone,COALESCE(SUM(i.amount),0) AS bill') ||
  sql.includes('SELECT COUNT(DISTINCT i.customer_id) AS total FROM invoices i JOIN customers c'));
assert.deepEqual(hiddenBillingReads,[],'Dashboard-only sessions must not execute unpaid customer list/count reads');
assert.equal(limited.todayCollection,null);assert.equal(limited.billingHistory,null);assert.equal(limited.zoneSummary,null);
assert.deepEqual(plain(limited.tickets),[]);assert.deepEqual(plain(limited.unpaid),[]);assert.equal(limited.stats.customers,0);
const limitedLayout=await layoutCall();assert.deepEqual(plain(limitedLayout.stats),{openTickets:null,unpaidInvoices:null});assert.equal(limitedLayout.nextBillDate,null);
// The actual API and shared-layout callers must also suppress unauthorized reads.
const apiReadStart=queries;const limitedApi=await apiCall();
assert.equal(limitedApi.status,200);assert.equal(limitedApi.headers.get('Cache-Control'),'no-store');
assert.ok(Object.values((await limitedApi.json()).data).every(value=>value===0));
assert.equal(queries,apiReadStart,'Dashboard-only API must not read module totals');
const domainTables={
  billing:/\b(?:FROM|JOIN) (?:invoices|payments)\b/i,
  support:/\b(?:FROM|JOIN) tickets\b/i,
  payroll:/\b(?:FROM|JOIN) payroll\b|FROM staff s\b/i,
  network:/\b(?:FROM|JOIN) network_devices\b/i,
  pop:/\b(?:FROM|JOIN) (?:olt_pon_ports|pon_port_customers|splitters)\b/i,
  inventory:/\b(?:FROM|JOIN) inventory_items\b/i,
  presence:/\b(?:FROM|JOIN) customer_connection_state\b/i
};
for(const [permission,allowed] of [
  ['customers.view',['presence']],['billing.view',['billing']],['payments.view',['billing']],
  ['support.view',['support']],['tickets.view',['support']],['hrm.view',['payroll']],
  ['network.view',['network']],['network.devices.view',['network']],['pop.view',['pop','network']],
  ['inventory.view',[]],['customers.update',[]],['billing.update',[]]
]){
  principal=actor(100,['dashboard.view',permission]);const start=executedSql.length;const result=await call();
  const statements=executedSql.slice(start);
  for(const [domain,pattern] of Object.entries(domainTables)){
    if(!allowed.includes(domain))assert.equal(statements.filter(sql=>pattern.test(sql)).length,0,permission+' must not read '+domain);
  }
  if(permission==='customers.view')assert.equal(result.stats.customers,2,'Allowed customer aggregate retains scope');
  if(permission==='billing.view')assert.equal(result.finance.billed,2000,'Allowed finance aggregate retains scope');
  if(permission==='support.view')assert.equal(result.tickets.length,2,'Allowed support rows retain scope');
  if(permission.endsWith('.update'))assert.equal(statements.length,0,'Write-only permission does not grant read access');
}
for(const [permission,allowed] of [['support.view',['support']],['billing.view',['billing']]]){
  principal=actor(100,[permission]);const start=executedSql.length;await layoutCall();
  for(const [domain,pattern] of Object.entries(domainTables))if(!allowed.includes(domain))
    assert.equal(executedSql.slice(start).filter(sql=>pattern.test(sql)).length,0,'Shared layout '+permission+' must not read '+domain);
}
principal=actor(100,['*']);const wildcard=await call();
assert.equal(wildcard.stats.customers,2,'Wildcard module permissions do not bypass Branch/POP scope');
principal=actor(100,['support.view']);assert.deepEqual(plain((await layoutCall()).stats),{openTickets:2,unpaidInvoices:null},'Support-only staff cannot see billing badges');
principal=actor(100,['billing.view']);assert.deepEqual(plain((await layoutCall()).stats),{openTickets:null,unpaidInvoices:2},'Billing-only staff cannot see support badges');
const before=queries;principal=null;await assert.rejects(call(),e=>e.status===401);assert.equal(queries,before,'Unauthenticated loader cannot query D1');
assert.equal((await apiCall()).status,401);assert.equal(queries,before,'Unauthenticated API cannot query D1');
assert.equal((await layoutCall()).stats,null);assert.equal(queries,before,'Public layout with no staff principal cannot query D1');
principal=actor(100,[]);await assert.rejects(call(),e=>e.status===403);assert.equal(queries,before,'Forbidden loader cannot query D1');
assert.equal((await apiCall()).status,403);assert.equal(queries,before,'Forbidden API cannot query D1');
principal=actor(100);failedQuery='AS cash';assert.equal((await call()).todayCollection,null,'D1 failure is unavailable, never a fabricated zero');
failedQuery='SELECT COUNT(*) AS total FROM customers c';assert.equal((await call()).stats.customers,null,'Failed aggregate is unavailable');
failedQuery='';
const noSession=await context.getDashboardStats(env.DB,null);
assert.equal(noSession.customers,0);assert.equal(noSession.devices,0);assert.equal(noSession.staff,0);
// Dhaka midnight: verify the actual production collection SQL with mixed case,
// whitespace, unknown methods, pending records and an adjacent-day boundary.
const dailySql=source.match(/const todayCollection=readBilling\?await db\.prepare\(`([\s\S]*?)`\)/)[1].replace('${customerScope}',context.STAFF_CUSTOMER_SCOPE_SQL);
sqlite.exec("UPDATE payments SET payment_date='2026-11-21 17:59:59'; UPDATE payments SET payment_date='2026-11-21 18:00:00',payment_method=' CaSh ' WHERE id=1; UPDATE payments SET payment_date='2026-11-21 18:00:00',payment_method='BANK_TRANSFER' WHERE id=3");
assert.deepEqual({...sqlite.prepare(dailySql).get('2026-11-22',100)},{total:400,cash:100,digital:300,other:0},'Dhaka midnight follows recorded timestamps');
sqlite.close();
console.log('PASS dashboard loader: Branch/POP/customer/network/staff isolation, Cash/Digital/Other, Dhaka boundary, null/error and negative RBAC');
