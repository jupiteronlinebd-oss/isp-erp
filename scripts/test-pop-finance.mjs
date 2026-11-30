import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
const schema = fs.readFileSync(new URL('../migrations/2026-11-28-pop-finance.sql',import.meta.url),'utf8');
const sqlFile = (p)=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const transpile=(source)=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let testZone='Asia/Dhaka';
const requires=(id)=>id==='./hrm-attendance-reconcile.server'?{readHrmTimeZone:async()=>testZone}:punch;
const punch={};
vm.runInNewContext(transpile(sqlFile('app/lib/hrm-punch-state.ts')),{exports:punch});
const service={};
vm.runInNewContext(transpile(sqlFile('app/lib/pop-finance.server.ts')),{exports:service,require:requires});
function fixture(){
 const native=new DatabaseSync(':memory:');
 native.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE branches(id INTEGER PRIMARY KEY);
 CREATE TABLE staff(id INTEGER PRIMARY KEY);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,pop_id INTEGER,branch_id INTEGER,is_active INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER,duration_days INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,mikrotik_router_id INTEGER,connection_date TEXT,expire_date TEXT,status TEXT,
 archived_at TEXT,monthly_bill INTEGER,updated_at TEXT);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,package_id INTEGER,status TEXT,archived_at TEXT,created_at TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,payment_status TEXT,amount REAL,advance_amount REAL,entry_by INTEGER,received_by INTEGER);
 CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER UNIQUE,customer_id INTEGER,invoice_id INTEGER,pop_id INTEGER,branch_id INTEGER,
 gateway TEXT,amount REAL,verified_at TEXT,transaction_id TEXT,verification_source TEXT,status TEXT,approved_at TEXT,requested_by INTEGER);
 CREATE TABLE finance_ledger_entries(direction TEXT,amount REAL,entry_type TEXT,reference_type TEXT,reference_id TEXT);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 `);
 native.exec(sqlFile('migrations/0008_pop_module.sql'));
 native.exec(`ALTER TABLE pops ADD COLUMN branch_id INTEGER REFERENCES branches(id);
 INSERT INTO branches VALUES (1),(2);
 INSERT INTO staff VALUES (1);
 INSERT INTO pops(id,branch_id,pop_code,name) VALUES(1,1,'A','Tenant POP A'),(2,1,'B','Tenant POP B'),(3,2,'C','Tenant POP C');
 INSERT INTO erp_mikrotik_routers VALUES(1,1,1,1);
 INSERT INTO packages VALUES(1,1,1,30),(2,1,1,30);
 INSERT INTO customers(id,package_id,status,expire_date,mikrotik_router_id) VALUES(1,1,'active','2026-11-30',1);
 INSERT INTO invoices VALUES(1,1,1,'paid',NULL,'2026-11-02 01:00:00');
 INSERT INTO pop_tariffs(pop_id,name,monthly_charge) VALUES(1,'legacy',10);
 `);
 const before = native.prepare('SELECT id,name,monthly_charge FROM pop_tariffs').all();
 native.exec(schema);
 assert.deepEqual(native.prepare('SELECT id,name,monthly_charge FROM pop_tariffs').all(),before);
 assert.equal(native.prepare('SELECT COUNT(*) n FROM customers').get().n,1);
 const make=(source,args=[])=>{
  const stmt=native.prepare(source);
  return {bind:(...values)=>make(source,values),run:()=>{const r=stmt.run(...args);return {meta:{changes:Number(r.changes)}}},first:()=>stmt.get(...args)||null,
   all:()=>({results:stmt.all(...args)})};
 };
 const db={prepare:make,batch(statements){native.exec('BEGIN');try {const results=statements.map(v=>v.run());native.exec('COMMIT');return results;}catch(e){native.exec('ROLLBACK');throw e;}}};
 native.exec(`INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,package_id,admin_buy_minor,pop_rate_minor,customer_mrp_minor,created_at)
   VALUES(1,'base',60,'2020-01-01',1,4000,6000,10000,'2020-01-01 00:00:00'),(1,'larger',90,'2020-01-01',2,7000,9000,15000,'2020-01-01 00:00:00')`);
 return {native,db};
}
function providerEvidence(native,id,{evidence='provider-server-verify:fixture',provider='bkash',at='2026-11-27 17:59:00',posted=true,amount=50}={}){
 native.prepare('INSERT INTO payments VALUES(?,1,1,?,?,0,NULL,NULL)').run(id,posted?'completed':'pending',amount);
 native.prepare("INSERT INTO payment_settlements VALUES(?,?,1,1,1,1,?,?,?,'fixture-tx',?,'auto_settled',?,NULL)").run(id,id,provider,amount,evidence?at:null,evidence,at);
 if(posted)native.prepare("INSERT INTO finance_ledger_entries VALUES('in',?,'customer_payment','payment',?)").run(amount,String(id));
}
const A=fixture(),B=fixture(), {native,db}=A;
assert.equal(service.popMinor('99.07'),9907);
assert.equal(service.popMinor('0.001'),null);
assert.throws(()=>native.exec('UPDATE pops SET parent_pop_id=3 WHERE id=1'),/same branch/);
native.exec('UPDATE pops SET parent_pop_id=1 WHERE id=2');
assert.throws(()=>native.exec('UPDATE pops SET parent_pop_id=2 WHERE id=1'),/same branch/);
assert.throws(()=>native.exec('UPDATE pops SET branch_id=2 WHERE id=1'),/same branch/);
native.exec("UPDATE pops SET wallet_mode='prepaid' WHERE id=1");
assert.throws(()=>native.exec("INSERT INTO customers(id,package_id,status) VALUES(2,1,'active')"),/insufficient/);
assert.throws(()=>native.exec("UPDATE customers SET expire_date=date('now','+90 days') WHERE id=1"),/insufficient/);
native.exec("UPDATE pops SET wallet_mode='postpaid',credit_limit_minor=12000 WHERE id=1");
native.exec("INSERT INTO customers(id,package_id,status) VALUES(2,1,'active')");
assert.equal(native.prepare("SELECT available_minor FROM pop_wallet_balances WHERE pop_id=1").get().available_minor,6000);
native.exec("UPDATE customers SET expire_date=date('now','+60 days') WHERE id=2");
assert.equal(native.prepare("SELECT available_minor FROM pop_wallet_balances WHERE pop_id=1").get().available_minor,0);
assert.equal(native.prepare("SELECT service_held_minor FROM pop_wallet_balances WHERE pop_id=1").get().service_held_minor,12000);
assert.equal(native.prepare("SELECT COUNT(*) n FROM pop_service_reservations WHERE customer_id=2").get().n,2);
const expiryBefore=native.prepare("SELECT expire_date FROM customers WHERE id=2").get().expire_date;
assert.throws(()=>native.exec("INSERT INTO customers(id,package_id,status) VALUES(3,1,'active')"),/insufficient/);
assert.throws(()=>native.exec("UPDATE customers SET expire_date=date('now','+61 days') WHERE id=2"),/insufficient/);
assert.equal(native.prepare("SELECT expire_date FROM customers WHERE id=2").get().expire_date,expiryBefore);
assert.equal(native.prepare("SELECT COUNT(*) n FROM customers").get().n,2);
assert.equal(native.prepare("SELECT COUNT(*) n FROM pop_funding").get().n,0,'authorization cannot create funding');
assert.equal(B.native.prepare("SELECT COUNT(*) n FROM customers").get().n,1);
B.native.exec("INSERT INTO customers(id,package_id,status) VALUES(3,1,'active'); UPDATE customers SET expire_date=date('now','+60 days') WHERE id=1");
assert.equal(B.native.prepare("SELECT COUNT(*) n FROM pop_service_reservations").get().n,0,'unmanaged existing and new customers untouched');
// Keep the reservation fixture separate from later verified-payment checks.
native.exec("UPDATE pops SET credit_limit_minor=18000 WHERE id=1");
const prorate=service.proratePopTariff({admin_buy_minor:4000,pop_rate_minor:6000,customer_mrp_minor:10000},{admin_buy_minor:7000,pop_rate_minor:9000,customer_mrp_minor:15000},"2028-02-15");
assert.deepEqual(JSON.parse(JSON.stringify(prorate)),{remainingDays:15,periodDays:29,admin:1552,company:1552,customer:2586,commission:1034});
native.exec("UPDATE pop_settlement_rules SET mode='instant',enabled_at='2026-11-27 00:00:00',hold_bps=2500");
providerEvidence(native,1);
assert.equal(await service.recordPostedPopPayment(db,1),true);
assert.equal(await service.recordPostedPopPayment(db,1),false);
assert.equal(await service.recordPostedPopPayment(B.db,1),false);
let a=native.prepare('SELECT * FROM pop_payment_allocations WHERE payment_settlement_id=1').get();
assert.deepEqual([a.gross_minor,a.admin_buy_minor,a.company_minor,a.commission_minor,a.hold_minor,a.status],[5000,2000,3000,2000,500,'settled']);
assert.equal(native.prepare('SELECT available_minor FROM pop_wallet_balances WHERE pop_id=1').get().available_minor,7500);
assert.equal(await service.resolvePopAllocation(db,2,1,1,'release'),false);
assert.equal(await service.resolvePopAllocation(db,1,1,1,'release'),true);
assert.equal(await service.resolvePopAllocation(db,1,1,1,'release'),false);
assert.equal(native.prepare('SELECT available_minor FROM pop_wallet_balances WHERE pop_id=1').get().available_minor,8000);
providerEvidence(native,2,{evidence:'customer-entered'});
providerEvidence(native,3,{posted:false});
providerEvidence(native,4,{at:'2026-11-26 23:59:59'});
for(const id of [2,3,4])assert.equal(await service.recordPostedPopPayment(db,id),false);
native.exec("UPDATE pop_settlement_rules SET mode='manual'");
providerEvidence(native,5,{provider:'sslcommerz',evidence:'provider-server-verify:paybill:fixture'});
assert.equal(await service.recordPostedPopPayment(db,5),true);
assert.equal(native.prepare('SELECT status FROM pop_payment_allocations WHERE payment_settlement_id=5').get().status,'pending');
native.exec("UPDATE payments SET entry_by=1 WHERE id=5");
assert.equal(await service.resolvePopAllocation(db,1,5,1,'approve'),false,'payment maker cannot approve allocation');
native.exec("UPDATE payments SET entry_by=NULL WHERE id=5");
assert.equal(await service.resolvePopAllocation(db,1,5,1,'approve'),true);
assert.equal(await service.resolvePopAllocation(db,1,5,1,'approve'),false);
native.exec("UPDATE pop_settlement_rules SET mode='scheduled'");
providerEvidence(native,6,{provider:'sslcommerz',evidence:'provider-server-verify:bangla-qr:fixture'});
assert.equal(await service.recordPostedPopPayment(db,6),true);
native.exec("UPDATE erp_mikrotik_routers SET pop_id=2 WHERE id=1");
assert.equal(native.prepare('SELECT pop_id FROM pop_payment_allocations WHERE payment_settlement_id=6').get().pop_id,1,'beneficiary snapshotted before reassignment');
native.exec("UPDATE pop_payment_allocations SET created_at='2026-11-27 17:59:00' WHERE payment_settlement_id=6");
assert.equal((await service.runDuePopSettlements(db,Date.parse('2026-11-27T17:59:59Z'))).settled,0);
assert.equal((await service.runDuePopSettlements(db,Date.parse('2026-11-27T18:00:00Z'))).settled,1);
assert.equal((await service.runDuePopSettlements(db,Date.parse('2026-11-27T18:00:01Z'))).settled,0);
assert.equal(service.scheduledPopDue('2026-11-29','2026-11-28','weekly'),false);
assert.equal(service.scheduledPopDue('2026-11-30','2026-11-28','weekly'),true);
assert.equal(service.scheduledPopDue('2026-12-01','2026-11-30','monthly'),true);
native.exec("UPDATE erp_mikrotik_routers SET pop_id=1 WHERE id=1");
const plan=await service.preparePopPackageChange(db,{id:1,package_id:1,mikrotik_router_id:1},2,1,1);
assert.equal(plan.monthlyBill,150);
const batch=db.batch([plan.statement(), db.prepare('UPDATE customers SET package_id=2 WHERE id=1 AND changes()=1')]);
assert.equal(batch[0].meta.changes,1);
assert.equal(batch[1].meta.changes,1);
assert.equal(plan.statement().run().meta.changes,0,'retry cannot double-debit');
assert.equal(native.prepare('SELECT COUNT(*) n FROM pop_tariff_adjustments').get().n,1);
assert.equal(native.prepare('SELECT COUNT(*) n FROM payments').get().n,6,'payments not mutated by POP allocator');
assert.equal(native.prepare('SELECT COUNT(*) n FROM invoices').get().n,1,'invoices not mutated by POP allocator');
console.log('POP hierarchy, wallet/credit, proration, verified instant/manual/daily schedule, reserve, tenant isolation and data preservation PASS');

// Exercise the real candidate-selection SQL, not a mocked result list.
const Q=fixture();
Q.native.exec("UPDATE pop_settlement_rules SET mode='scheduled',cadence='monthly',enabled_at='2026-11-01 00:00:00'");
for(let id=1;id<=300;id++) {
 providerEvidence(Q.native,id,{at:'2026-11-02 00:00:00'});
 assert.equal(await service.recordPostedPopPayment(Q.db,id),true);
}
Q.native.exec("UPDATE pop_settlement_rules SET cadence='daily'");
for(let id=301;id<=353;id++) {
 providerEvidence(Q.native,id,{at:'2026-11-27 17:59:59'});
 assert.equal(await service.recordPostedPopPayment(Q.db,id),true);
}
Q.native.exec(`UPDATE pop_payment_allocations SET created_at='2026-11-27 17:59:59';
 INSERT INTO finance_ledger_entries VALUES('out',50,'customer_payment','payment','301');
 UPDATE payment_settlements SET invoice_id=999 WHERE id=302;`);
const tick=Date.parse('2026-11-27T18:00:00Z');
assert.equal((await service.runDuePopSettlements(Q.db,tick-1000)).settled,0);
assert.equal((await service.runDuePopSettlements(Q.db,tick)).settled,50);
assert.equal(Q.native.prepare("SELECT COUNT(*) n FROM pop_payment_allocations WHERE cadence='monthly' AND status='pending'").get().n,300);
assert.equal(Q.native.prepare("SELECT COUNT(*) n FROM pop_payment_allocations WHERE payment_settlement_id IN (301,302) AND status='pending'").get().n,2);
assert.equal((await service.runDuePopSettlements(Q.db,tick+1000)).settled,1);
assert.equal((await service.runDuePopSettlements(Q.db,tick+2000)).settled,0);
assert.equal((await service.runDuePopSettlements(Q.db,Date.parse('2026-11-30T18:00:00Z'))).settled,50,'monthly eligible at tenant month start');

const R=fixture();
R.native.exec("UPDATE pop_settlement_rules SET mode='instant',enabled_at='2026-11-27 00:00:00',hold_bps=2500");
providerEvidence(R.native,1);
assert.equal(await service.recordPostedPopPayment(R.db,1),true);
R.native.exec("UPDATE pop_settlement_rules SET mode='manual'");
providerEvidence(R.native,2);
assert.equal(await service.recordPostedPopPayment(R.db,2),true);
R.native.exec("UPDATE pop_settlement_rules SET mode='scheduled'");
providerEvidence(R.native,3);
assert.equal(await service.recordPostedPopPayment(R.db,3),true);
R.native.exec("UPDATE pop_payment_allocations SET created_at='2026-11-27 17:59:00' WHERE payment_settlement_id=3; UPDATE pop_settlement_rules SET mode='disabled',enabled_at=NULL");
assert.equal(await service.resolvePopAllocation(R.db,1,1,1,'release'),false);
assert.equal(await service.resolvePopAllocation(R.db,1,2,1,'approve'),false);
assert.equal((await service.runDuePopSettlements(R.db,tick)).settled,0);
R.native.exec("UPDATE pop_settlement_rules SET mode='manual',enabled_at='2026-11-28 00:00:00'");
providerEvidence(R.native,4);
assert.equal(await service.recordPostedPopPayment(R.db,4),false,'pre-enable unallocated payment must not backfill');
assert.equal(await service.resolvePopAllocation(R.db,1,1,1,'release'),true);
assert.equal(await service.resolvePopAllocation(R.db,1,2,1,'approve'),true);
assert.equal((await service.runDuePopSettlements(R.db,Date.parse('2026-11-28T00:05:00Z'))).settled,1);
assert.equal((await service.runDuePopSettlements(R.db,Date.parse('2026-11-28T00:06:00Z'))).ingested,0);
assert.equal(R.native.prepare('SELECT COUNT(*) n FROM payments').get().n,4);
assert.equal(R.native.prepare('SELECT COUNT(*) n FROM invoices').get().n,1);
console.log('POP mixed cadence batch, reversed/mismatched payments, Dhaka midnight, pause and resume without backfill PASS');

// In New York, November 1 starts at 04:00Z and the first Monday starts
// at 05:00Z after the fall DST transition; neither is a fixed-offset guess.
testZone='America/New_York';
const D=fixture();
D.native.exec("UPDATE pop_settlement_rules SET mode='scheduled',cadence='monthly',enabled_at='2026-10-01 00:00:00'");
providerEvidence(D.native,1,{at:'2026-11-01 03:59:59'});
assert.equal(await service.recordPostedPopPayment(D.db,1),true);
D.native.exec("UPDATE pop_settlement_rules SET cadence='weekly'");
providerEvidence(D.native,2,{at:'2026-11-02 04:59:59'});
assert.equal(await service.recordPostedPopPayment(D.db,2),true);
D.native.exec("UPDATE pop_payment_allocations SET created_at='2026-11-01 03:59:59' WHERE payment_settlement_id=1; UPDATE pop_payment_allocations SET created_at='2026-11-02 04:59:59' WHERE payment_settlement_id=2");
assert.equal((await service.runDuePopSettlements(D.db,Date.parse('2026-11-01T03:59:59Z'))).settled,0);
assert.equal((await service.runDuePopSettlements(D.db,Date.parse('2026-11-01T04:00:00Z'))).settled,1);
assert.equal((await service.runDuePopSettlements(D.db,Date.parse('2026-11-02T04:59:59Z'))).settled,0);
assert.equal((await service.runDuePopSettlements(D.db,Date.parse('2026-11-02T05:00:00Z'))).settled,1);
console.log('POP time-zone monthly and weekly boundaries across DST PASS');
