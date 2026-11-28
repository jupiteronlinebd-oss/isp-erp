import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import ts from 'typescript';
const root=new URL('../',import.meta.url);
const source=f=>readFileSync(new URL(f,root),'utf8');
const compile=(code,extra={})=>{const exports={};const result=ts.transpileModule(code,{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});assert.equal(result.diagnostics.length,0);vm.runInNewContext(result.outputText,{exports,URL,AbortSignal,fetch:()=>{throw Error('Unexpected real network');},...extra});return exports;};
const {sendSms}=compile(source('app/lib/sms.ts'));
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
INSERT INTO settings VALUES('sms_api_url','https://fixture.example.test/send'),('sms_api_key','synthetic-secret'),('sms_sender_id','FIXTURE');
CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT);
CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id INTEGER,channel TEXT CHECK(channel IN ('sms','email')),status TEXT CHECK(status IN ('queued','sending','sent','failed','not_configured')),attempts INTEGER,next_attempt_at TEXT,last_error TEXT,updated_at TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_number TEXT,amount REAL,due_date TEXT,status TEXT,billing_period TEXT,issue_date TEXT, archived_at TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,mobile_number TEXT,email TEXT,archived_at TEXT);
CREATE TABLE payments(invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
CREATE TABLE invoice_notifications(invoice_id INTEGER,channel TEXT,recipient TEXT,status TEXT,detail TEXT);
INSERT INTO customers VALUES(1,'Fixture','01700000000',NULL,'fixture@example.test',NULL);`);
let failAudit=false,failBatch=false;
const adapter={prepare(sql){const stmt=(args=[])=>({bind:(...p)=>stmt(p),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>{if(failAudit&&sql.includes('INSERT INTO system_logs'))throw Error('audit unavailable');const r=db.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}};}});return stmt();},async batch(stmts){if(failBatch)throw Error('batch unavailable');db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
let assertions=0;const eq=(a,b)=>{assert.equal(a,b);assertions++;};
let sends=0;
const accepted=async(url,options)=>{sends++;eq(url,'https://fixture.example.test/send');eq(options.redirect,'error');eq(options.method,'POST');eq(options.headers.Authorization,'Bearer synthetic-secret');eq(options.signal.aborted,false);return new Response(null,{status:202});};
const send=mock=>sendSms(adapter,'01700000000','fixture message',mock);
eq((await send(accepted)).success,true);eq(sends,1);
failAudit=true;eq((await send(accepted)).success,true);eq(sends,2);failAudit=false;
for(const endpoint of ['http://fixture.example.test/send','https://a:b@fixture.example.test/send','https://fixture.example.test/send#private','invalid']){db.prepare("UPDATE settings SET value=? WHERE key='sms_api_url'").run(endpoint);eq((await send(accepted)).error,'SMS gateway not configured securely');}
eq(sends,2);db.exec("UPDATE settings SET value='https://fixture.example.test/send' WHERE key='sms_api_url'");
for(const status of [302,307,408,500,503]){let n=0;eq((await send(async()=>{n++;return new Response(null,{status});})).error,'SMS delivery uncertain; do not retry');eq(n,1);}
eq((await send(async()=>new Response(null,{status:401}))).error,'HTTP 401');
eq((await send(async()=>{throw Error('synthetic-secret private URL');})).error,'SMS delivery uncertain; do not retry');
assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM system_logs').all()),/synthetic-secret|fixture message|01700000000/);assertions++;
const worker=source('workers/app.ts');const fn=worker.match(/async function dispatchInvoiceNotificationQueue[\s\S]*?\n\}/)?.[0];assert.ok(fn);
let smsCalls=0,emailCalls=0,reply=()=>new Response(JSON.stringify({name:'rate_limit_exceeded'}),{status:429});
const details=compile(source('app/lib/invoice-delivery.ts'));
const {sendMonthlyBillingEmail}=compile(source('app/lib/email.ts'),{require:id=>{assert.equal(id,'./invoice-delivery');return details;},fetch:async(url,options)=>{
 emailCalls++;eq(url,'https://api.resend.com/emails');eq(options.redirect,'error');eq(options.signal.aborted,false);
 return reply(JSON.parse(options.body));
}});
const fixtureEnv={DB:adapter,RESEND_API_KEY:'synthetic-secret',INVOICE_FROM_EMAIL:'billing@example.test'};

const {dispatchInvoiceNotificationQueue:dispatch}=compile(fn+'\nexport {dispatchInvoiceNotificationQueue};',{monthlyInvoicePortalUrl:()=> 'https://fixture.example.test/login',invoiceNoticeDetails:()=>({lines:['fixture']}),sendSms:async()=>{smsCalls++;return {success:false,error:'SMS delivery uncertain; do not retry'};},sendMonthlyBillingEmail});
const add=(id,channel,status,attempts)=>{db.prepare("INSERT INTO invoices VALUES(?,1,?,525,'2026-12-01','unpaid','2026-11','2026-11-01',NULL)").run(id,'fixture-'+id);db.prepare("INSERT INTO invoice_notification_queue VALUES(?,?,?,?,?,NULL,NULL,datetime('now','-31 minutes'))").run(id,id,channel,status,attempts);};
const row=id=>db.prepare('SELECT * FROM invoice_notification_queue WHERE id=?').get(id);
add(1,'sms','queued',0);add(2,'sms','failed',1);add(3,'sms','sending',1);add(4,'email','failed',1);add(5,'email','sending',4);
db.exec("UPDATE invoice_notification_queue SET next_attempt_at='legacy invalid date' WHERE id=4");
await Promise.all([dispatch(fixtureEnv),dispatch(fixtureEnv)]);
eq(smsCalls,1);eq(row(1).status,'failed');eq(row(1).attempts,1);eq(row(1).next_attempt_at,null);eq(row(2).attempts,1);eq(row(3).attempts,1);eq(row(3).status,'failed');eq(row(3).last_error,'SMS delivery uncertain; do not retry');
eq(emailCalls,0);eq(row(4).attempts,1);eq(row(5).attempts,4);eq(row(5).status,'failed');eq(row(5).last_error,'Email delivery uncertain; do not retry');
add(6,'sms','queued',0);failBatch=true;await assert.rejects(dispatch(fixtureEnv));assertions++;eq(smsCalls,2);eq(row(6).status,'sending');failBatch=false;
db.exec("UPDATE invoice_notification_queue SET updated_at=datetime('now','-31 minutes') WHERE id=6");await dispatch(fixtureEnv);eq(smsCalls,2);eq(row(6).status,'failed');eq(row(6).attempts,1);

add(7,'email','queued',0);
await Promise.all([dispatch(fixtureEnv),dispatch(fixtureEnv)]);
eq(emailCalls,1);eq(row(7).attempts,1);eq(row(7).status,'failed');
eq(row(7).last_error,'Email provider rate limit; retry scheduled');
eq(db.prepare("SELECT CAST(ROUND((julianday(next_attempt_at)-julianday(updated_at))*24) AS INTEGER) n FROM invoice_notification_queue WHERE id=7").get().n,1);
await dispatch(fixtureEnv);eq(emailCalls,1);
for(const [count,hours] of [[2,6],[3,24],[4,null]]){
 db.exec("UPDATE invoice_notification_queue SET next_attempt_at=datetime('now','-1 second') WHERE id=7");
 await dispatch(fixtureEnv);eq(emailCalls,count);eq(row(7).attempts,count);
 eq(db.prepare("SELECT CAST(ROUND((julianday(next_attempt_at)-julianday(updated_at))*24) AS INTEGER) n FROM invoice_notification_queue WHERE id=7").get().n,hours);
}
await dispatch(fixtureEnv);eq(emailCalls,4);
reply=()=>new Response(JSON.stringify({id:'accepted-fixture'}),{status:200});
add(8,'email','queued',0);
await dispatch(fixtureEnv);eq(row(8).status,'sent');eq(row(8).next_attempt_at,null);
eq(db.prepare("SELECT detail FROM invoice_notifications WHERE invoice_id=8").get().detail,'Resend accepted: accepted-fixture');
add(9,'email','queued',0);
failBatch=true;await assert.rejects(dispatch(fixtureEnv));assertions++;failBatch=false;
eq(row(9).status,'sending');
db.exec("UPDATE invoice_notification_queue SET updated_at=datetime('now','-31 minutes') WHERE id=9; UPDATE invoices SET status='paid' WHERE id=9");
await dispatch(fixtureEnv);eq(row(9).attempts,1);eq(row(9).last_error,'Email delivery uncertain; do not retry');eq(emailCalls,6);
for(const [id,why] of [[10,"status='cancelled'"],[11,"archived_at='2026-11-26'"]]){
 add(id,'email','queued',0);db.exec("UPDATE invoices SET "+why+" WHERE id="+id);
 await dispatch(fixtureEnv);eq(row(id).attempts,0);eq(row(id).status,'failed');eq(row(id).last_error,'Invoice or customer is not eligible for email');
}
eq(emailCalls,6);
reply=()=>{throw Error('synthetic-secret')};add(12,'email','queued',0);await dispatch(fixtureEnv);eq(row(12).last_error,'Email delivery uncertain; do not retry');eq(row(12).next_attempt_at,null);
reply=()=>new Response(null,{status:503});add(13,'email','queued',0);await dispatch(fixtureEnv);eq(row(13).last_error,'Email delivery uncertain; do not retry');eq(row(13).next_attempt_at,null);
reply=()=>Response.json({name:'daily_quota_exceeded'},{status:429});add(14,'email','queued',0);await dispatch(fixtureEnv);eq(row(14).last_error,'Email provider HTTP 429');eq(row(14).next_attempt_at,null);
reply=()=>Response.json({});add(15,'email','queued',0);await dispatch(fixtureEnv);eq(row(15).last_error,'Email delivery uncertain; do not retry');eq(row(15).next_attempt_at,null);
await dispatch(fixtureEnv);eq(emailCalls,10);
// Legacy attempted SMS must never be replayed; invalidated invoices/customers must not be contacted.
add(16,'sms','queued',1);
add(17,'sms','queued',0);db.exec("UPDATE invoices SET status='cancelled' WHERE id=17");
add(18,'sms','queued',0);db.exec("UPDATE invoices SET archived_at='2026-11-26' WHERE id=18");
add(19,'sms','queued',0);db.exec("UPDATE invoices SET status='draft' WHERE id=19");
add(20,'sms','queued',0);db.exec("INSERT INTO customers VALUES(2,'Archived','01700000001',NULL,NULL,'2026-11-26'); UPDATE invoices SET customer_id=2 WHERE id=20");
add(21,'sms','queued',0);db.exec("UPDATE invoices SET status='paid' WHERE id=21");
await Promise.all([dispatch(fixtureEnv),dispatch(fixtureEnv)]);
eq(smsCalls,3);eq(emailCalls,10);
eq(row(16).attempts,1);eq(row(16).status,'failed');eq(row(16).last_error,'SMS delivery uncertain; do not retry');
for(const id of [17,18,19,20]){eq(row(id).status,'failed');eq(row(id).attempts,0);eq(row(id).last_error,'Invoice or customer is not eligible for SMS');eq(row(id).next_attempt_at,null);}
eq(row(21).attempts,1);eq(row(21).status,'failed'); // injected uncertain result; paid notice remains eligible
await dispatch(fixtureEnv);eq(smsCalls,3);
console.log('PASS: '+assertions+' synthetic SMS/email transport and real SQLite queue assertions; no real network or financial effects.');
