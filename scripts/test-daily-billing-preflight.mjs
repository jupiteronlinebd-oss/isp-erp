// Safe JupiterBD 00:05 Dhaka Cron regression; only isolated SQLite fixtures.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";

const root=new URL("../",import.meta.url);
const read=(p)=>readFileSync(new URL(p,root),"utf8");
const config=JSON.parse(read("wrangler.jsonc"));
assert.equal(config.compatibility_date,"2026-10-23","Existing runtime date must remain untouched");
assert.ok(config.compatibility_flags.includes("nodejs_compat"));
assert.deepEqual(config.triggers.crons,["0 2 * * *","*/5 * * * *","5 18 * * *","* * * * *"],"Retain all existing billing/collector jobs and the dedicated minute router wakeup");
const worker=read("workers/app.ts");
assert.ok(worker.includes('if (event.cron === "5 18 * * *")'));
assert.ok(worker.includes('if (event.cron === "0 2 * * *")'));
assert.ok(worker.includes('if (event.cron === "*/5 * * * *")'));
const start=worker.indexOf('if (event.cron === "5 18 * * *")');
const next=worker.indexOf('if (event.cron === "0 2 * * *")',start);
const dailyBranch=worker.slice(start,next);
assert.match(dailyBranch,/readDailyBillingPreflight/);
assert.doesNotMatch(dailyBranch,/runMonthEndCustomerInactivity/,
  "The daily billing preflight branch must remain read-only");
assert.doesNotMatch(dailyBranch,/\b(DELETE|UPDATE|INSERT|enqueueMikrotikAgentCommand|sendSms|runAutoSuspend|dispatchInvoiceNotificationQueue)\b/);
const service=read("app/lib/daily-billing-preflight.ts");
assert.ok(service.includes('timeZone: "Asia/Dhaka"'));
assert.ok(service.includes('action_mode:"preview_only"'));
assert.ok(service.includes('rows_deleted:0'));
assert.ok(service.includes('pppoe_disconnected:0'));
assert.ok(service.includes('sms_sent:0'));
const marker="export const DAILY_BILLING_PREFLIGHT_SQL = `";
const sqlStart=service.indexOf(marker);
assert.ok(sqlStart>=0);
const sqlEnd=service.indexOf("`;",sqlStart+marker.length);
assert.ok(sqlEnd>sqlStart);
const sql=service.slice(sqlStart+marker.length,sqlEnd);
assert.match(sql,/coalesce\(c\.is_vip,0\)=0/);
assert.match(sql,/c\.archived_at IS NULL/);
assert.match(sql,/lower\(trim\(coalesce\(c\.protocol_type,''\)\)\)='pppoe'/);
assert.doesNotMatch(sql,/\b(DELETE|UPDATE|INSERT|DROP|TRUNCATE|ALTER)\b/i);
const lifecycle=read("app/lib/customer-month-end-inactivity.server.mjs");
assert.ok(lifecycle.includes('timeZone: "Asia/Dhaka"'));
assert.ok(lifecycle.includes('local.day !== "01" || (local.hour === "00" && Number(local.minute) < 5)'));
assert.ok(lifecycle.includes('datetime(s.last_checked_at)>=datetime(?)'));
const fiveMinuteBranch=worker.slice(worker.indexOf('if (event.cron === "*/5 * * * *")'));
assert.ok(fiveMinuteBranch.indexOf("runMonthEndCustomerInactivity")<fiveMinuteBranch.indexOf("runScheduledMonthlyBilling"),
  "Verified month-end transition must run before the scheduled invoice generator");

const db=new DatabaseSync(":memory:");
db.exec("CREATE TABLE customers(id INTEGER PRIMARY KEY,status TEXT,protocol_type TEXT,archived_at TEXT,expire_date TEXT,is_vip INTEGER)");
const seed=db.prepare("INSERT INTO customers(id,status,protocol_type,archived_at,expire_date,is_vip) VALUES (?,?,?,?,?,?)");
const rows=[
 [1,"active","pppoe",null,"2026-11-15",0],
 [2,"active","pppoe",null,"2026-11-16",0],
 [3,"active","pppoe",null,"2026-11-19",0],
 [4,"active","pppoe",null,"2026-11-10",1],
 [5,"active","pppoe","2026-11-14","2026-11-10",0],
 [6,"inactive","pppoe",null,"2026-11-10",0],
 [7,"active","ipoe",null,"2026-11-10",0],
 [8,"active","pppoe",null,"2027-01-01",0],
];
for(const row of rows)seed.run(...row);
const stats=db.prepare(sql).get("2026-11-16","2026-11-16","2026-11-19");
assert.deepEqual(
  [stats.active_pppoe,stats.expired_candidates,stats.expiring_today,
   stats.three_day_warning_candidates,stats.exempt_vip],
  [5,1,1,1,1],
  "Expired / three-day warnings must exclude VIP, archived and inactive clients"
);
const saved=db.prepare("SELECT COUNT(*) AS n FROM customers").get().n;
assert.equal(saved,8,"Preview must not mutate any subscriber");
db.close();
const api=read("app/routes/api.cron.daily-billing.tsx");
assert.match(api,/getStaffSession/);
assert.match(api,/hasPermission\(session,"billing\.view"\)/);
assert.match(api,/status:405/);
assert.doesNotMatch(api,/queue|sendSms\(|DELETE FROM/i);
const page=read("app/routes/billing-daily-operations.tsx");
assert.ok(page.includes("Daily Billing & Expiry Preview"));
assert.ok(page.includes("No customer is disabled"));
// Every KPI is an actionable Link, not a decorative card. Each category has
// a server-side filter, paginated results, search and customer detail link.
for(const category of ["active","expired","today","three-day","vip"]){
  assert.ok(page.includes(category+":")||page.includes('key:"'+category+'"')||page.includes('"'+category+'":'),"Missing drill-down category "+category);
}
assert.match(page, /<Link key=\{card\.key\} to=\{"\?category="\+card\.key\}/);
assert.ok(page.includes("View clients"));
assert.ok(page.includes('to={"/customers/"+c.id}'));
assert.ok(page.includes("const limit=50"));
assert.ok(page.includes("LIMIT ? OFFSET ?"));
assert.ok(page.includes("Search selected clients"));
assert.ok(page.includes('coalesce(c.is_vip,0)=0'));
assert.ok(page.includes('coalesce(c.is_vip,0)=1'));
assert.ok(page.includes("preview.expiry_warning_date"));
assert.ok(page.includes("preview.date_dhaka"));
assert.ok(page.includes('hasPermission(session,"customers.view")'));
assert.ok(page.includes('staff_branch_scopes sc ON sc.staff_id=?') && page.includes('sc.branch_id=r.branch_id'),
  "Customer detail drill-down must honor Branch/POP scope");
assert.match(page, /!data\.canViewClients\?/);
assert.match(page, /Customer view permission is required/);
assert.doesNotMatch(page, /\b(DELETE FROM|UPDATE customers|INSERT INTO|DROP TABLE)\b/i);
const routes=read("app/routes.ts");
assert.ok(routes.includes('route("api/cron/daily-billing"'));
assert.ok(routes.includes('route("billing/daily-operations"'));
const timezoneParts=new Intl.DateTimeFormat("en-US",{
  timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit",
  hour:"2-digit",minute:"2-digit",hourCycle:"h23",
}).formatToParts(new Date("2026-11-15T18:05:00Z"));
const tzPart=(type)=>timezoneParts.find(p=>p.type===type)?.value;
assert.equal([tzPart("year"),tzPart("month"),tzPart("day"),tzPart("hour"),tzPart("minute")].join("-"),
  "2026-11-16-00-05","UTC 18:05 must be next calendar day 00:05 Dhaka");
console.log("PASS: preserve all cron triggers; Dhaka 00:05; read-only expiry stats/VIP; protected API; no deletes, SMS or disconnects");

{

 // Run the actual read-only notice helper against isolated customer/invoice fixtures.
 const ts=(await import("typescript")).default;
 const load=(source,imports={})=>{
  const m={exports:{}};
  new Function("exports","module","require",ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(m.exports,m,k=>{if(!Object.hasOwn(imports,k))throw Error(k);return imports[k]});
  return m.exports;
 };
 const {readPppoeBillDueNotice}=load(service,{"./customer-grace":load(read("app/lib/customer-grace.ts"))});
 const noticeDb=new DatabaseSync(":memory:");
 noticeDb.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,status TEXT,billing_status TEXT,protocol_type TEXT,archived_at TEXT,expire_date TEXT,is_vip INTEGER);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,archived_at TEXT,status TEXT,due_date TEXT,amount REAL);
 CREATE TABLE payments(invoice_id INTEGER,payment_status TEXT,amount REAL,discount_amount REAL DEFAULT 0);
 INSERT INTO settings VALUES('auto_off_enabled','true'),('auto_off_grace_days','7');
 `);
 const insert=noticeDb.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?)");
 const invoice=noticeDb.prepare("INSERT INTO invoices VALUES(?,?,NULL,'unpaid','2026-11-01',100)");
 for(let id=1;id<=8;id++){insert.run(id,id===5?"inactive":"active","active",id===6?"ipoe":"pppoe",id===4?"2026-11-01":null,id===3?"2026-11-24":"2026-11-01",id===2?1:0);invoice.run(id,id);}
 noticeDb.exec("INSERT INTO settings VALUES('billing.customer_grace_until.7','2026-11-29'); INSERT INTO payments VALUES(8,'completed',100,0)");
 const handle={prepare:sql=>({all:()=>({results:noticeDb.prepare(sql).all()}),bind:(...args)=>({first:()=>noticeDb.prepare(sql).get(...args)||null})})};
 const when=new Date("2026-11-28T18:05:00Z");
 assert.equal(await readPppoeBillDueNotice(handle,1,when),true);
 for(let id=2;id<=8;id++)assert.equal(await readPppoeBillDueNotice(handle,id,when),false,"ineligible customer "+id);
 assert.equal(await readPppoeBillDueNotice(handle,999,when),false);
 noticeDb.exec("UPDATE settings SET value='false' WHERE key='auto_off_enabled'");
 assert.equal(await readPppoeBillDueNotice(handle,1,when),false);
 noticeDb.close();
 console.log("PASS authenticated PPPoE bill-due decision: existing grace/VIP/status/debt safeguards; no router mutation");

}
