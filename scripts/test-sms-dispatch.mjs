import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import ts from 'typescript';
const root=new URL('../',import.meta.url);
const source=f=>readFileSync(new URL(f,root),'utf8');
const compile=(code,extra={})=>{const exports={};const result=ts.transpileModule(code,{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});assert.equal(result.diagnostics.length,0);vm.runInNewContext(result.outputText,{exports,URL,AbortSignal,fetch:()=>{throw Error('Unexpected real network');},...extra});return exports;};
const {sendSms,isSmsModuleEnabled,renderSmsTemplate}=compile(source('app/lib/sms.ts'));
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
INSERT INTO settings VALUES('sms_api_url','https://fixture.example.test/send'),('sms_api_key','synthetic-secret'),('sms_sender_id','FIXTURE'),('sms_module_enabled','1');
CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT);
CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id INTEGER,channel TEXT CHECK(channel IN ('sms','email')),status TEXT CHECK(status IN ('queued','sending','sent','failed','not_configured')),attempts INTEGER,next_attempt_at TEXT,last_error TEXT,updated_at TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_number TEXT,amount REAL,due_date TEXT,status TEXT,billing_period TEXT,issue_date TEXT, archived_at TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,mobile_number TEXT,email TEXT,archived_at TEXT);
CREATE TABLE payments(invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,payment_status TEXT);
CREATE TABLE invoice_notifications(invoice_id INTEGER,channel TEXT,recipient TEXT,status TEXT,detail TEXT);
INSERT INTO customers VALUES(1,'Fixture','01700000000',NULL,'fixture@example.test',NULL);`);
let failAudit=false,failBatch=false,flipConfig=false,flipClaim=false;
const switchSms=value=>db.prepare("UPDATE settings SET value=? WHERE key='sms_module_enabled'").run(value);
const adapter={prepare(sql){const stmt=(args=[])=>({bind:(...p)=>stmt(p),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>{const results=db.prepare(sql).all(...args);if(flipConfig&&sql.includes('key IN'))switchSms('0');return {results};},run:async()=>{if(failAudit&&sql.includes('INSERT INTO system_logs'))throw Error('audit unavailable');const r=db.prepare(sql).run(...args);if(flipClaim&&sql.includes("SET status='sending',attempts=attempts+1")&&Number(r.changes)===1){flipClaim=false;switchSms('0');}return {meta:{changes:Number(r.changes)}};}});return stmt();},async batch(stmts){if(failBatch)throw Error('batch unavailable');db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
let assertions=0;const eq=(a,b)=>{assert.equal(a,b);assertions++;};
let sends=0;
const accepted=async(url,options)=>{sends++;eq(url,'https://fixture.example.test/send');eq(options.redirect,'error');eq(options.method,'POST');eq(options.headers.Authorization,'Bearer synthetic-secret');eq(options.signal.aborted,false);eq(JSON.parse(options.body).to,'8801700000000');return new Response(null,{status:202});};
const send=mock=>sendSms(adapter,'01700000000','fixture message',mock);
// Canonical master-switch contract; no provider I/O on missing/unknown/OFF or failed reads.
for(const value of ['0','true',' 1','2',null]){switchSms(value);eq((await send(accepted)).skipped,true);}
db.exec("DELETE FROM settings WHERE key='sms_module_enabled'");
eq((await send(accepted)).skipped,true);
db.exec("INSERT INTO settings VALUES('sms_module_enabled','1')");
eq((await sendSms({prepare(){throw Error('synthetic D1 outage');}},'01700000000','fixture message',accepted)).skipped,true);
flipConfig=true;eq((await send(accepted)).skipped,true);flipConfig=false;switchSms('1');
eq(sends,0);eq(db.prepare('SELECT count(*) n FROM system_logs').get().n,0);
eq(renderSmsTemplate('Hello {{name}}',{name:'Sample'}).message,'Hello Sample');
eq(renderSmsTemplate('^'.repeat(81),{}).parts,2);
eq(renderSmsTemplate('অ'.repeat(71),{}).parts,2);
assert.throws(()=>renderSmsTemplate('{{missing}}',{}));assertions++;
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

const {dispatchInvoiceNotificationQueue:dispatch}=compile(fn+'\nexport {dispatchInvoiceNotificationQueue};',{isSmsModuleEnabled,monthlyInvoicePortalUrl:()=> 'https://fixture.example.test/login',invoiceNoticeDetails:()=>({lines:['fixture']}),sendSms:async()=>{smsCalls++;return {success:false,error:'SMS delivery uncertain; do not retry'};},sendMonthlyBillingEmail});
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
// OFF leaves never-sent SMS queued while email continues. A claim/OFF race spends no retry.
switchSms('0');add(22,'sms','queued',0);add(23,'email','queued',0);
const beforeOff=row(22).updated_at;
reply=()=>new Response(JSON.stringify({id:'accepted-fixture'}),{status:200});
await dispatch(fixtureEnv);
eq(row(22).status,'queued');eq(row(22).attempts,0);eq(row(22).updated_at,beforeOff);
eq(row(23).status,'sent');eq(emailCalls,11);eq(smsCalls,3);
switchSms('1');flipClaim=true;await dispatch(fixtureEnv);
eq(row(22).status,'queued');eq(row(22).attempts,0);eq(row(22).updated_at,beforeOff);eq(smsCalls,3);
eq(db.prepare('SELECT count(*) n FROM invoice_notifications WHERE invoice_id=22').get().n,0);
switchSms('1');await Promise.all([dispatch(fixtureEnv),dispatch(fixtureEnv)]);
eq(row(22).status,'failed');eq(row(22).attempts,1);eq(row(22).last_error,'SMS delivery uncertain; do not retry');eq(smsCalls,4);
await dispatch(fixtureEnv);eq(smsCalls,4);
// The actual monthly producer SQL must honor the same installation-scoped switch.
const producer=source('app/lib/monthly-billing.server.ts').match(/INSERT OR IGNORE INTO invoice_notification_queue \(invoice_id, channel\)\s+SELECT i.id, 'sms'[\s\S]*?(?=`\)\.bind)/)?.[0];
assert.ok(producer);assertions++;
const producerDb=new DatabaseSync(':memory:');
producerDb.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,billing_run_id TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,phone TEXT); CREATE TABLE invoice_notification_queue(invoice_id INTEGER,channel TEXT,UNIQUE(invoice_id,channel)); INSERT INTO customers VALUES(1,'01700000000'); INSERT INTO invoices VALUES(1,1,'fixture');");
eq(Number(producerDb.prepare(producer).run('fixture',1).changes),0);
producerDb.exec("INSERT INTO settings VALUES('sms_module_enabled','0')");
eq(Number(producerDb.prepare(producer).run('fixture',1).changes),0);
producerDb.exec("UPDATE settings SET value='1'");
eq(Number(producerDb.prepare(producer).run('fixture',0).changes),0);
eq(Number(producerDb.prepare(producer).run('fixture',1).changes),1);
eq(Number(producerDb.prepare(producer).run('fixture',1).changes),0);
// Manual queue admission uses the same persisted switch at the actual write,
// preserving month selection and avoiding false queued counts on an OFF race.
const manualSource=source('app/routes/api.billing-notifications.tsx');
const manualInsert=manualSource.match(/"(INSERT OR IGNORE INTO invoice_notification_queue[^\n"]+)"/)?.[1];
const manualUpdate=manualSource.match(/"(UPDATE invoice_notification_queue SET status='queued'[^\n"]+)"/)?.[1];
assert.ok(manualInsert&&manualUpdate);
assert.match(manualSource,/queued\s*=\s*writes\.reduce/);
assert.match(manualSource,/q?\.?billing_period|billing_period/);
assert.match(manualSource,/json_each/);
const manualDb=new DatabaseSync(':memory:');
manualDb.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE invoice_notification_queue(invoice_id INTEGER,channel TEXT,status TEXT,attempts INTEGER,next_attempt_at TEXT,last_error TEXT,updated_at TEXT,UNIQUE(invoice_id,channel)); INSERT INTO invoice_notification_queue VALUES(2,'sms','not_configured',1,NULL,'not configured',NULL),(2,'email','not_configured',1,NULL,'not configured',NULL);");
const manualAdd=(id,ch)=>Number(manualDb.prepare(manualInsert).run(id,ch,ch).changes);
const manualRetry=(id,ch)=>Number(manualDb.prepare(manualUpdate).run(id,ch).changes);
const manualRow=(id,ch)=>manualDb.prepare('SELECT status,attempts FROM invoice_notification_queue WHERE invoice_id=? AND channel=?').get(id,ch);
for(const value of [null,'0','true',' 1','2']){
  manualDb.exec('DELETE FROM settings');
  if(value!==null)manualDb.prepare('INSERT INTO settings VALUES(?,?)').run('sms_module_enabled',value);
  eq(manualAdd(1,'sms'),0);eq(manualRetry(2,'sms'),0);eq(manualRow(2,'sms').attempts,1);
}
eq(manualAdd(1,'email'),1);eq(manualRetry(2,'email'),1);eq(manualRow(2,'email').attempts,0);eq(manualAdd(1,'email'),0);
manualDb.exec("UPDATE settings SET value='1'");
eq(manualAdd(1,'sms'),1);eq(manualRetry(2,'sms'),1);eq(manualRow(2,'sms').attempts,0);eq(manualAdd(1,'sms'),0);eq(manualRetry(2,'sms'),0);
manualDb.exec("UPDATE settings SET value='0'");
eq(manualAdd(3,'sms'),0);eq(manualAdd(3,'email'),1);
manualDb.close();
console.log('PASS: '+assertions+' synthetic SMS/email transport and real SQLite queue assertions; no real network or financial effects.');
