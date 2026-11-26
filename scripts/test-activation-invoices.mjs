#!/usr/bin/env node
// Exact ERP billing sources, an isolated in-memory database, and synthetic clients.
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const tmp=mkdtempSync(join(tmpdir(),'erp-activation-test-'));
process.on('exit',()=>rmSync(tmp,{recursive:true,force:true}));
for(const name of ['activation-invoice-plan','activation-invoice-writer.server','activation-billing-review.server','monthly-billing.server','invoice-generation-calendar','billing-status']){
 const src=readFileSync(new URL('../app/lib/'+name+'.ts',import.meta.url),'utf8');
 writeFileSync(join(tmp,name+'.ts'),src.replace(/from "(\.\/[^"]+)"/g,'from "$1.ts"'));
}
const {firstBill,followingBill,billQuoteKey}=await import(pathToFileURL(join(tmp,'activation-invoice-plan.ts')));
const {activationInvoiceStatements,firstInvoiceWithActivation,latestActivationCoverage,resumeActivationStatements}=await import(pathToFileURL(join(tmp,'activation-invoice-writer.server.ts')));
const {checkActivationBill,activationReviewSettings}=await import(pathToFileURL(join(tmp,'activation-billing-review.server.ts')));
const {runScheduledMonthlyBilling}=await import(pathToFileURL(join(tmp,'monthly-billing.server.ts')));
const sq=new DatabaseSync(':memory:');
sq.exec(`
CREATE TABLE customers(id INTEGER PRIMARY KEY, package_id INTEGER, monthly_bill REAL, status TEXT, billing_status TEXT, archived_at TEXT,billing_day INTEGER,billing_start_month TEXT,phone TEXT,email TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, invoice_number TEXT UNIQUE,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,issue_date TEXT,due_date TEXT,notes TEXT,billing_period TEXT,billing_run_id TEXT,UNIQUE(customer_id,billing_period));
CREATE TABLE monthly_billing_settings(id INTEGER,enabled INTEGER,billing_day INTEGER,billing_hour INTEGER,billing_minute INTEGER,due_day INTEGER,notify_sms INTEGER,notify_email INTEGER,generation_mode TEXT,fixed_billing_day INTEGER,invoice_due_day INTEGER);
INSERT INTO monthly_billing_settings VALUES (1,1,1,0,5,10,0,0,'monthly_fixed_date',1,10);
CREATE TABLE invoice_notification_queue(invoice_id INTEGER,channel TEXT,UNIQUE(invoice_id,channel));
CREATE TABLE invoice_generation_runs(run_id TEXT,billing_period TEXT,due_date TEXT,initiated_by INTEGER,initiated_by_name TEXT,initiated_by_email TEXT,source TEXT,invoice_count INTEGER,total_amount REAL,sms_requested INTEGER,email_requested INTEGER);
`);
const db={
 prepare(sql) {
   const prep=(args)=>({bind(...a){return prep(a);},async first(){return sq.prepare(sql).get(...args)??null;},
     async all(){return {results:sq.prepare(sql).all(...args)};},
     async run(){return {meta:sq.prepare(sql).run(...args)};}});
   return prep([]);
 },
 async batch(statements) {
   sq.exec('BEGIN'); try{const results=[];for(const s of statements)results.push(await s.run());sq.exec('COMMIT');return results;}catch(e){sq.exec('ROLLBACK');throw e;}
 }
};
sq.exec(readFileSync(new URL('../migrations/0165_activation_invoice_coverage.sql',import.meta.url),'utf8'));
for(let i=1;i<=6;i++)sq.prepare("INSERT INTO customers(id,package_id,monthly_bill,status,billing_status) VALUES(?,7,1000,'active',?)").run(i,i===4?'free':i===6?'personal':'active');
const rows=i=>sq.prepare("SELECT * FROM invoices WHERE customer_id=? ORDER BY id").all(i);
sq.exec("INSERT INTO invoices(invoice_number,customer_id,amount,issue_date,status,billing_period) VALUES('legacy-paid',5,321,'2026-11-01','paid','2026-11')");
const activate=(i,choice,end)=>db.batch(activationInvoiceStatements(db,{id:i,package_id:7,monthly_bill:1000},firstBill('2026-11-20',1,100000,choice,end),10,{sms:false,email:false},null));
const tests=[];
async function check(name,fn){await fn();tests.push(name);}
await check('Partial, Full, custom inclusive and round once',()=>{
 assert.equal(firstBill('2026-11-20',1,100000,'partial').poisha,36667);
 assert.deepEqual(firstBill('2026-11-20',1,100000,'full'),{start:'2026-11-20',end:'2026-12-19',days:30,recurringDay:20,firstChoice:'full',poisha:100000});
 assert.equal(firstBill('2026-11-20',1,100000,'custom','2026-12-10').poisha,68925);
 assert.equal(firstBill('2026-11-20',1,100000,'custom','2027-01-10').poisha,168925);
 assert.equal(firstBill('2028-02-29',1,100000,'partial').poisha,3448);
 assert.equal(firstBill('2026-01-31',31,100000,'full').end,'2026-02-27');
 assert.equal(followingBill('2026-02-27',31,100000).end,'2026-03-30');
 assert.throws(()=>firstBill('2026-11-20',1,100000,'custom','2026-11-19'));
});
await check('Atomic initial issuance and duplicate, Free, Personal and legacy exclusion',async()=>{
 await activate(1,'partial');await activate(2,'full');await activate(3,'custom','2026-12-10');
 await activate(1,'partial');await activate(4,'partial');await activate(5,'partial');await activate(6,'partial');
 assert.deepEqual([1,2,3,4,5,6].map(i=>rows(i).length),[1,1,1,0,1,0]);
 assert.equal(rows(5)[0].status,'paid');
});
const tick=(date)=>runScheduledMonthlyBilling(db,new Date(date+'T18:05:00Z'));
await check('Actual fixed-date scheduler: Dec 1 only Partial, Dec 11 custom, Dec 20 Full',async()=>{
 await tick('2026-11-30');await tick('2026-11-30');
 assert.deepEqual([1,2,3].map(i=>rows(i).map(r=>r.issue_date)),[['2026-11-20','2026-12-01'],['2026-11-20'],['2026-11-20']]);
 await tick('2026-12-10');await tick('2026-12-10');await tick('2026-12-19');await tick('2026-12-19');
 assert.deepEqual([1,2,3].map(i=>rows(i).map(r=>r.issue_date)),[['2026-11-20','2026-12-01'],['2026-11-20','2026-12-20'],['2026-11-20','2026-12-11']]);
 assert.equal(rows(3)[1].amount,677.42);
});
await check('Coverage write failure rolls back prepared invoice',async()=>{
 sq.exec("INSERT INTO customers(id,package_id,monthly_bill,status,billing_status) VALUES(7,7,1000,'active','active'); CREATE TRIGGER fail_fixture BEFORE INSERT ON activation_invoice_coverage WHEN NEW.customer_id=7 BEGIN SELECT RAISE(ABORT,'fixture'); END;");
 await assert.rejects(()=>activate(7,'partial'));assert.equal(rows(7).length,0);
});
await check('Existing-client activation and first invoice commit together or rollback together',async()=>{
  sq.exec("INSERT INTO customers(id,package_id,monthly_bill,status,billing_status) VALUES(8,7,1000,'inactive','active'),(9,7,1000,'inactive','active');");
  const plan=firstBill('2026-11-20',1,100000,'custom','2026-12-10');
  const activateExisting=(id,packageId,where)=>firstInvoiceWithActivation(db,
    db.prepare("UPDATE customers SET status='active' WHERE id=? AND status='inactive' AND ?=1").bind(id,where),
    {id,package_id:packageId,monthly_bill:1000},plan,10,{sms:false,email:false});
  await assert.rejects(()=>activateExisting(8,8,1));
  assert.equal(sq.prepare('SELECT status FROM customers WHERE id=8').get().status,'inactive');
  assert.equal(rows(8).length,0);
  await activateExisting(8,7,1);
  assert.equal(sq.prepare('SELECT status FROM customers WHERE id=8').get().status,'active');
  assert.equal(rows(8)[0].amount,689.25);
  await assert.rejects(()=>activateExisting(9,7,0));
  assert.equal(rows(9).length,0);
});
await check('Same-batch new client selects exact request after unrelated extensions; no cross-client attachment',async()=>{
  const requestId='fixture-request-11';
  const plan=firstBill('2026-11-20',1,100000,'partial');
  const insert=db.prepare("INSERT INTO customers(id,package_id,monthly_bill,status,billing_status) VALUES(11,7,1000,'active','active')");
  const marker=db.prepare("INSERT INTO activation_invoice_request(request_id,customer_id) SELECT ?,last_insert_rowid() WHERE changes()=1").bind(requestId);
  const ext=db.prepare("INSERT INTO customers(id,package_id,monthly_bill,status,billing_status) VALUES(12,7,1000,'active','active')");
  const make=key=>activationInvoiceStatements(db,{id:null,package_id:7,monthly_bill:1000},plan,10,{sms:false,email:false},null,true,key);
  await assert.rejects(()=>db.batch([insert,marker,ext,...make('wrong-request')]));
  assert.equal(sq.prepare('SELECT count(*) AS n FROM customers WHERE id IN(11,12)').get().n,0);
  await db.batch([insert,marker,ext,...make(requestId)]);
  assert.equal(rows(11)[0].amount,366.67);assert.equal(rows(12).length,0);
});
await check('Posted review cannot change price or retain a previous-day quote',async()=>{
  assert.equal(await activationReviewSettings({DB:db}),null);
  const settings=await activationReviewSettings({DB:db,ACTIVATION_BILLING_REVIEW:'1'},new Date('2026-11-19T18:00:00Z'));
  assert.equal(settings.today,'2026-11-20');
  const form=new FormData();form.set('first_bill_choice','custom');form.set('first_bill_end','2026-12-10');
  const plan=firstBill(settings.today,1,100000,'custom','2026-12-10');
  form.set('first_bill_review',billQuoteKey(plan,10));form.set('poisha','1');
  assert.equal(checkActivationBill(form,settings,1000,null).poisha,68925);
  assert.throws(()=>checkActivationBill(form,settings,1200,null),/preview changed/);
  assert.throws(()=>checkActivationBill(form,{...settings,today:'2026-11-21'},1000,null),/preview changed/);
  form.delete('first_bill_choice');assert.throws(()=>checkActivationBill(form,settings,1000,null),/Choose/);
});
await check('Deactivation then reactivation never silently invoices the skipped days',async()=>{
  sq.exec("UPDATE customers SET billing_status='inactive' WHERE id=3; UPDATE customers SET billing_status='active' WHERE id=3;");
  await tick('2026-12-31');
  assert.equal(rows(3).length,2);
  assert.equal(sq.prepare('SELECT count(*) AS n FROM activation_invoice_review_stop WHERE customer_id=3').get().n,1);
});
await check('Resumption after uncovered gap starts today; covered resumption creates no duplicate; stale anchor rolls back',async()=>{
  const latest=await latestActivationCoverage(db,3);
  sq.exec("UPDATE customers SET status='inactive' WHERE id=3");
  const active=db.prepare("UPDATE customers SET status='active' WHERE id=3 AND status='inactive'");
  await assert.rejects(()=>db.batch([active,...resumeActivationStatements(db,3,9999)]));
  assert.equal(sq.prepare("SELECT status FROM customers WHERE id=3").get().status,'inactive');
  const newPlan=firstBill('2027-02-07',1,100000,'partial');
  await db.batch([active,...resumeActivationStatements(db,3,latest.invoice_id),
    ...activationInvoiceStatements(db,{id:3,package_id:7,monthly_bill:1000},newPlan,10,{sms:false,email:false},latest.invoice_id,true)]);
  const expected=rows(3).map(x=>x.issue_date);
  assert.deepEqual(expected,['2026-11-20','2026-12-11','2027-02-07']);
  sq.exec("UPDATE customers SET status='inactive' WHERE id=3");
  const covered=await latestActivationCoverage(db,3);
  assert.ok(covered.end_date>='2027-02-08');
  await db.batch([active,...resumeActivationStatements(db,3,covered.invoice_id)]);
  assert.deepEqual(rows(3).map(x=>x.issue_date),expected);
});
await check('Partial + Full uses one atomic invoice, disjoint periods and the subsequent normal renewal',async()=>{
 const env={DB:db,ACTIVATION_BILLING_REVIEW:'1'};
 const now=new Date('2026-11-26T02:00:00Z');
 assert.equal((await activationReviewSettings(env,now)).allowCombined,false);
 sq.exec("ALTER TABLE invoices ADD COLUMN archived_at TEXT");
 sq.exec(readFileSync(new URL('../migrations/2026-11-26_activation_invoice_combined.sql',import.meta.url),'utf8'));
 assert.equal((await activationReviewSettings(env,now)).allowCombined,true);
 const plan=firstBill('2026-11-26',31,60000,'partial_full');
 assert.deepEqual(plan.breakdown,{partial:{start:'2026-11-26',end:'2026-11-29',days:4,poisha:8000},
   full:{start:'2026-11-30',end:'2026-12-30',days:31,poisha:60000}});
 assert.equal(plan.poisha,68000);
 assert.equal(followingBill(plan.end,plan.recurringDay,60000).start,'2026-12-31');
 assert.throws(()=>firstBill('2026-11-30',31,60000,'partial_full'),/no partial period/);
 sq.exec("INSERT INTO customers(id,package_id,monthly_bill,status,billing_status) VALUES (9001,7,600,'inactive','active')");
 const make=()=>firstInvoiceWithActivation(db,db.prepare("UPDATE customers SET status='active' WHERE id=9001 AND status='inactive'"),
   {id:9001,package_id:7,monthly_bill:600},plan,10,{sms:false,email:false});
 await make();
 await assert.rejects(make);
 assert.equal(rows(9001).length,1);
 assert.equal(rows(9001)[0].amount,680);
 const stored=sq.prepare("SELECT partial_end,partial_poisha,full_poisha FROM activation_invoice_combined WHERE invoice_id=?").get(rows(9001)[0].id);
 assert.deepEqual({...stored},{partial_end:'2026-11-29',partial_poisha:8000,full_poisha:60000});
});
console.log(tests.map(t=>'PASS '+t).join('\n'));
