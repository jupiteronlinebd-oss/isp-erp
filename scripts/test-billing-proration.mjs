import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,exports={};
 runInNewContext(code,{exports,Date,Intl,crypto,require:k=>imports[k]});return exports;
}
const policy=load("app/lib/billing-proration.server.ts");
const eligibility=load("app/lib/billing-eligibility.ts");
const calendar=load("app/lib/invoice-generation-calendar.ts");
const plan=load("app/lib/activation-invoice-plan.ts",{"./invoice-generation-calendar":calendar});
const writer=load("app/lib/activation-invoice-writer.server.ts",{"./activation-invoice-plan":plan,"./invoice-generation-calendar":calendar,"./billing-eligibility":eligibility});
const billing=load("app/lib/monthly-billing.server.ts",{"./billing-proration.server":policy,"./billing-eligibility":eligibility,"./activation-invoice-writer.server":writer});
const sql=new DatabaseSync(":memory:");
sql.exec("CREATE TABLE settings(key PRIMARY KEY,value); INSERT INTO settings VALUES('billing.prorate_activation_cycle','1'); CREATE TABLE customers(id INTEGER PRIMARY KEY,status,archived_at,billing_status TEXT DEFAULT 'active',client_type TEXT,monthly_bill REAL,billing_day,connection_date,package_id,billing_start_month,email,phone); CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number,customer_id,package_id,amount,status,issue_date,due_date,notes,billing_period,billing_run_id,UNIQUE(customer_id,billing_period)); CREATE TABLE invoice_notification_queue(invoice_id,channel); CREATE TABLE invoice_generation_runs(run_id,billing_period,due_date,initiated_by,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested); CREATE TABLE monthly_billing_settings(id,enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email,generation_mode,fixed_billing_day,invoice_due_day); INSERT INTO monthly_billing_settings VALUES(1,1,1,0,0,10,0,0,'monthly_fixed_date',31,10);");
for(const [id,start] of [[1,"2024-02-14"],[2,"2020-01-01"],[3,"2024-04-01"],[4,null]])sql.prepare("INSERT INTO customers(id,status,monthly_bill,billing_day,connection_date) VALUES(?,'active',290,31,?)").run(id,start);
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async run(){return {meta:stmt.run(...args)}}}},async batch(items){sql.exec("BEGIN");try{const rows=[];for(const s of items)rows.push(await s.run());sql.exec("COMMIT");return rows}catch(e){sql.exec("ROLLBACK");throw e}}};
// January 31 through February 28 inclusive has 29 service days in a leap year.
await billing.runScheduledMonthlyBilling(db,new Date("2024-02-19T18:00:00Z"));
assert.deepEqual({...sql.prepare("SELECT customer_id,amount,issue_date,due_date,billing_period FROM invoices").get()},{customer_id:1,amount:150,issue_date:"2024-02-14",due_date:"2024-03-10",billing_period:"2024-01"});
await billing.runScheduledMonthlyBilling(db,new Date("2024-02-19T18:00:00Z"));assert.equal(sql.prepare("SELECT count(*) n FROM invoices").get().n,1);
await billing.runScheduledMonthlyBilling(db,new Date("2024-02-28T18:00:00Z"));assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE billing_period='2024-02'").get().n,3);
assert.equal(sql.prepare("SELECT count(*) n FROM invoices WHERE customer_id=3").get().n,0);
sql.exec("UPDATE monthly_billing_settings SET generation_mode='client_billing_date'; UPDATE customers SET billing_day=15 WHERE id=3; UPDATE customers SET connection_date='2024-04-01' WHERE id=3");
await billing.runScheduledMonthlyBilling(db,new Date("2024-04-02T18:00:00Z"));assert.equal(sql.prepare("SELECT amount FROM invoices WHERE customer_id=3 AND billing_period='2024-03'").get().amount,130.97);
sql.exec("UPDATE settings SET value='0';UPDATE monthly_billing_settings SET generation_mode='monthly_fixed_date';");
assert.equal(await billing.runScheduledMonthlyBilling(db,new Date("2024-04-03T18:00:00Z")),null);
console.log("PASS activation proration, leap and short months, customer-specific dates, late activation catch-up, disabled policy and idempotent invoicing.");
