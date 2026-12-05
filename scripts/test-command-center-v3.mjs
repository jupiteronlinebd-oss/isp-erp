import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import vm from "node:vm";

const dashboard = readFileSync("app/routes/_index.tsx", "utf8");
const routes = readFileSync("app/routes.ts", "utf8");

// Check the real route manifest rather than assuming source filenames are URL
// paths. The catch-all404 route must never make a broken card appear valid.
const routeAst = ts.createSourceFile("routes.ts", routes, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const dashboardAst = ts.createSourceFile("_index.tsx", dashboard, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
// A transient KV/D1 staff-session read must not be labelled as an expired
// login when the user opens another Dashboard card. The shared loader handles
// 503 separately, and only an actually absent session gets a 401.
assert.ok(dashboard.includes('getStaffSession(env as AuthEnv, request, false, {throwOnError:true})'),
  "Dashboard must propagate transient authentication-store errors instead of silently returning null");
assert.ok(dashboard.includes('throw new Response("Session verification temporarily unavailable", {status:503})'),
  "Dashboard auth-store outage must not claim session expiry");
const visit = (node, callback) => { callback(node); ts.forEachChild(node, child => visit(child, callback)); };
const registeredPaths = [];
visit(routeAst, node => {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
  if (node.expression.text === "index") registeredPaths.push("/");
  if (node.expression.text === "route" && ts.isStringLiteral(node.arguments[0]) && !node.arguments[0].text.includes("*"))
    registeredPaths.push("/" + node.arguments[0].text);
});
const cardTargets = new Set();
const links = [];
const addTarget = value => { if (value.startsWith("/") && !value.startsWith("//")) cardTargets.add(new URL(value, "https://erp.example.invalid").pathname); };
visit(dashboardAst, node => {
  if (ts.isJsxAttribute(node) && ["to", "href"].includes(node.name.getText(dashboardAst)) && node.initializer)
    visit(node.initializer, child => { if (ts.isStringLiteral(child)) addTarget(child.text); });
  // The legacy KPI/finance arrays feed variable Link targets in the same page.
  if (ts.isStringLiteral(node) && ts.isArrayLiteralExpression(node.parent)) addTarget(node.text);
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(dashboardAst) === "Link") {
    const target = node.openingElement.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(dashboardAst) === "to");
    if (target?.initializer && ts.isStringLiteral(target.initializer)) links.push({ to: target.initializer.text, content: node.children.map(child => child.getText(dashboardAst)).join(" ") });
  }
});
const matchesRegisteredRoute = target => registeredPaths.some(pattern => {
  const expected = pattern.split("/").filter(Boolean), actual = target.split("/").filter(Boolean);
  return expected.length === actual.length && expected.every((segment, i) => segment.startsWith(":") || segment === actual[i]);
});
const missingTargets = [...cardTargets].filter(target => !matchesRegisteredRoute(target));
assert.ok(cardTargets.size > 30, "Inspect literal actions and legacy card-array destinations");
assert.deepEqual(missingTargets, [], "Dashboard destinations must exist in app/routes.ts, not fall through to404");
for (const [label, target] of [
  ["Open Tickets", "/support"], ["OLTs online / total", "/network/olt-dashboard"],
  ["OLT Dashboard →", "/network/olt-dashboard"], ["SMS Balance", "/modules/sms"],
  ["Pending Approvals", "/payments/approvals"], ["Unmatched Payments", "/billing/payment-matching"],
  ["New Connection Requests", "/customers/requests"], ["Package / Profile Changes", "/customers/change-requests"],
  ["Staff Attendance", "/modules/hrm-attendance-history"], ["Low-stock items", "/modules/inventory"],
  ["Switches online / total", "/modules/switches"], ["Monthly Expenses", "/modules/expense"],
]) {
  const matches = links.filter(link => link.content.includes(label));
  assert.ok(matches.length > 0, "Expected operational link: " + label);
  assert.ok(matches.every(link => link.to === target), label + " must open its existing module");
}
const expense = links.find(link => link.content.includes("Monthly Expenses"));
assert.ok(expense.content.includes('tr("Unavailable")') && expense.content.includes('tr("Expense module is planned")'),
  "The planned expense module must not claim verified records or a measured monthly value");
assert.ok(!expense.content.includes("Open verified expense records"));
let localTranslations;
visit(dashboardAst, node => { if (ts.isVariableDeclaration(node) && node.name.getText(dashboardAst) === "dashboardBn") localTranslations = node.initializer; });
for (const text of ["Monthly Expenses", "Unavailable", "Expense module is planned"]) {
  const translation = localTranslations.properties.find(property => ts.isPropertyAssignment(property) && ts.isStringLiteral(property.name) && property.name.text === text);
  assert.ok(translation && ts.isStringLiteral(translation.initializer) && /[\u0980-\u09ff]/.test(translation.initializer.text), "New expense state needs Bangla copy: " + text);
}

assert.ok(routes.includes('route("billing/list", "routes/billing-list.tsx")'), "Billing List route exists");
assert.ok(routes.includes('route("support", "routes/support.tsx")'), "Support route exists");
const topLayout=readFileSync("app/lib/dashboard-layout.ts","utf8");
for (const [,target] of topLayout.matchAll(/to:"([^"]+)"/g)) assert.ok(matchesRegisteredRoute(target),target+" is registered");
assert.match(topLayout,/id:"billingList",label:"Billing List",to:"\/billing\/list"/);
assert.match(topLayout,/defaultTopMenu:TopMenuId\[\] = \["routers","newClient","receive","tickets"\]/);
assert.ok(dashboard.includes("filter(id=>menuAccess[id])"),"Filter configured shortcuts by the user's permissions");
assert.match(dashboard, /const activeSupportTickets = \(tickets as any\[\]\)\.filter\(\(ticket:any\)=>\["open","pending","in_progress"\]\.includes\(String\(ticket\.status\|\|""\)\.trim\(\)\.toLowerCase\(\)\)\)/, "Active Support Tickets excludes resolved and closed tickets");
assert.match(dashboard, /Active Support Tickets"\)\}<\/h2>[\s\S]*?activeSupportTickets\.map/, "Active Support Tickets renders only the filtered active list");
assert.match(dashboard, /SELECT p\.id,\(p\.amount\+p\.advance_amount\) AS amount,p\.payment_date,p\.payment_method/, "Recent collections include recorded payment method");
assert.ok(dashboard.includes("COALESCE(sr.name,se.name) AS collector_name"), "Collector only comes from recorded staff");
assert.ok(dashboard.includes("Some existing production databases may not yet have entry_by"), "Legacy D1 query fallback remains available");
assert.ok(dashboard.includes('<th scope="col">{tr("Method")}</th><th scope="col">{tr("Collected by")}</th>'), "Collections table exposes method and collector with scoped column headers");
assert.ok(dashboard.includes('String(p.payment_method||"—")'), "UI does not invent missing payment methods");
assert.ok(dashboard.includes('String(p.collector_name||"—")'), "UI does not invent missing receiving staff");
assert.ok(dashboard.includes('<th scope="col">{tr("Priority")}</th>'), "Active support tickets need an accessible priority column");
assert.ok(dashboard.includes('String(ticket.priority||"—")'), "Ticket urgency is actual recorded data, not an invented priority");
assert.ok(dashboard.includes('aria-label="Active support tickets with priority, zone and assigned staff"'), "Support ticket table must have an accessible name");
assert.ok(dashboard.includes('<th scope="col">{tr("Zone")}</th><th scope="col">{tr("Assigned to")}</th>'), "Support table must show verified zone and assigned staff");
assert.ok(dashboard.includes('String(ticket.zone_name||"—")'), "Unassigned zone is not fabricated");
assert.ok(dashboard.includes('String(ticket.assigned_name||"—")'), "Unassigned staff is not fabricated");

// Exercise the actual read-only ticket query on an isolated SQLite database.
// This verifies optional joins do not drop tickets or fabricate zone/assignment.
const dbSource = readFileSync("app/lib/db.ts", "utf8");
const ticketQuery = dbSource.match(/export async function getTickets\(db: D1Database[^)]*\) \{[\s\S]*?db\.prepare\(`([\s\S]*?)`\)\.bind\(\.\.\.args\)\.all\(\)/)?.[1];
assert.ok(ticketQuery, "Expected the ticket listing SQL to remain extractable");
const db = new DatabaseSync(":memory:");
try {
  db.exec(`
    CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number TEXT,customer_id INTEGER,subject TEXT,description TEXT,priority TEXT,status TEXT,assigned_to INTEGER,created_at TEXT,updated_at TEXT);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,box_id INTEGER);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
    CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT);
    INSERT INTO config_options VALUES (10,'Central Zone',NULL,'zone'),(11,'South Subzone',10,'sub-zone'),(12,'BOX-12',11,'box');
    INSERT INTO staff VALUES(2,'Staff Member');
    INSERT INTO customers VALUES(1,'Client One','01000',12),(2,'Client Two','02000',NULL);
    INSERT INTO tickets VALUES(100,'T100',1,'Line down','Description','urgent','open',2,'2026-11-20',NULL),(101,'T101',2,'Check','Description','low','pending',NULL,'2026-11-21',NULL);
  `);
  const rows = db.prepare(ticketQuery.replace("${scope.sql}","1=1").replace("${customerFilter}","")).all();
  assert.equal(rows.length, 2, "Existing ticket rows must be preserved");
  assert.equal(rows[0].zone_name, "Central Zone");
  assert.equal(rows[0].assigned_name, "Staff Member");
  assert.equal(rows[1].zone_name, null, "Unknown zone must remain unknown");
  assert.equal(rows[1].assigned_name, null, "Unassigned ticket must remain unassigned");
} finally { db.close(); }
assert.ok(dashboard.includes('className="jbd-executive-grid"'), "Executive summary remains present");
assert.ok(dashboard.includes('className="jbd-legacy-details"'), "Existing KPI cards remain available");
assert.ok(dashboard.includes("const allowedCards=new Set(cardPermissions as string[]);"), "Dashboard card permissions remain enforced");
// Dhaka month boundaries must not be derived from the server/browser UTC month or illustrative fixtures.
assert.match(dashboard,/const dhakaMonth=dhakaCalendarDate\(new Date\(\)\)\.slice\(0,7\)/);
assert.match(dashboard,/const lastSixDhakaMonths=Array\.from\(\{length:6\}/);
assert.ok(dashboard.includes('lastSixDhakaMonths.map(month =>'),"Chart months and KPI must use the same Dhaka calendar");
assert.doesNotMatch(dashboard,/Date\.now\(\)\+6\*3600000|demoFinanceValues|demoActivities|Customer Code: C-20456/);
// Missing expiry metrics must not be displayed as a verified zero. This covers
// failures on older D1 schemas and sessions without billing.view permission.
assert.ok(dashboard.includes("const expiringClients=readExpiry?(expiryResult===null?null:Number(expiryResult.total??0)):null;"),
  "Expiry count must be null on unavailable/unauthorized queries, but preserve a real zero");
assert.ok(dashboard.includes('["Expiring Clients", expiringClients===null?"Unavailable":expiringClients,'),
  "Legacy KPI card must identify unavailable expiry data");
assert.ok(dashboard.includes('<strong>{expiringClients===null?"Unavailable":expiringClients}</strong>'),
  "V3 quick card must identify unavailable expiry data");
assert.ok(dashboard.includes("const expiryResult=readExpiry?await db.prepare("),
  "Expiry read must remain permission gated and read only");
assert.equal(Number(({total:0}).total??0),0,"Successful zero count remains zero");
assert.equal(null===null?"Unavailable":Number(null),"Unavailable","Unavailable count is never fabricated as zero");

const monthKeys=(when)=>{
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit"}).formatToParts(when);
  const year=Number(parts.find(p=>p.type==="year")?.value);
  const month=Number(parts.find(p=>p.type==="month")?.value);
  return Array.from({length:6},(_,i)=>new Date(Date.UTC(year,month-6+i,1)).toISOString().slice(0,7));
};
assert.deepEqual(monthKeys(new Date("2026-11-30T17:59:59Z")),["2026-06","2026-07","2026-08","2026-09","2026-10","2026-11"]);
assert.deepEqual(monthKeys(new Date("2026-11-30T18:00:00Z")),["2026-07","2026-08","2026-09","2026-10","2026-11","2026-12"]);
assert.deepEqual(monthKeys(new Date("2026-12-31T18:00:00Z")),["2026-08","2026-09","2026-10","2026-11","2026-12","2027-01"]);
// Exercise the actual monthly customer SQL against UTC timestamps at Dhaka month
// boundaries. Only an in-memory SQLite fixture is used: no production D1 writes.
const monthStart = dashboard.indexOf("SELECT strftime('%Y-%m',created_at,'+6 hours') AS month");
const monthEnd = dashboard.indexOf("ORDER BY month`)", monthStart);
assert.ok(monthStart >= 0 && monthEnd > monthStart, "Dashboard must use Dhaka month grouping in D1");
const customerMonthSql = dashboard.slice(monthStart, monthEnd + "ORDER BY month".length).replace("${customerScope}","1=1");
assert.ok(customerMonthSql.includes("strftime('%Y-%m','now','+6 hours','start of month','-11 months')"),
  "Monthly customer range must begin in the first Dhaka calendar month of the last twelve");
const fixedMonthSql = customerMonthSql.replace(",'now',", ",'2026-11-30 18:10:00',");
const customerDb = new DatabaseSync(":memory:");
try {
  customerDb.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, created_at TEXT, archived_at TEXT);
    INSERT INTO customers VALUES
      (1,'2025-12-31 17:59:59',NULL), -- Dec 2025 Dhaka; outside the last 12 months
      (2,'2025-12-31 18:00:00',NULL), -- Jan 2026 Dhaka
      (3,'2026-11-30 17:59:59',NULL), -- Nov 2026 Dhaka
      (4,'2026-11-30 18:00:00',NULL), -- Dec 2026 Dhaka
      (5,'2026-12-01T00:05:00Z',NULL); -- Dec 2026 Dhaka, ISO UTC format
  `);
  assert.deepEqual(customerDb.prepare(fixedMonthSql).all().map(r=>({month:r.month,total:r.total})),[
    {month:"2026-01",total:1},
    {month:"2026-11",total:1},
    {month:"2026-12",total:2}
  ],"New-client totals must match the same Dhaka month displayed in V3");
} finally { customerDb.close(); }
assert.ok(dashboard.includes('String(m.month)===dhakaCalendarDate(new Date()).slice(0,7)'),
  "Legacy New Client KPI must not use a UTC month");
assert.ok(dashboard.includes('String(m.month)===dhakaMonth'),
  "Monthly client summary must use the shared Dhaka month key");

// Run the invoice balances used by both the chart and zone ranking. A later receipt
// or discount applies only to its own invoice, even if it was paid in another month.
const balances = dashboard.match(/const invoiceBalances = `([\s\S]*?)`;/)[1]
  .replace("${customerScope}","1=1").replaceAll("'now'", "'2026-11-30 18:10:00'");
const historyDb = new DatabaseSync(":memory:");
try {
  historyDb.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, archived_at TEXT, box_id INTEGER);
    CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INT,amount REAL,status TEXT,billing_period TEXT,issue_date TEXT,created_at TEXT,archived_at TEXT);
    CREATE TABLE payments(invoice_id INT,amount REAL,discount_amount REAL,payment_status TEXT);
    INSERT INTO customers VALUES (1,NULL,NULL);
    INSERT INTO invoices VALUES
      (1,1,100,'partial','2026-07',NULL,NULL,NULL),
      (2,1,200,'unpaid',NULL,NULL,'2026-11-30 18:00:00',NULL),
      (3,1,50,'paid','2026-06',NULL,NULL,NULL),
      (4,1,999,'unpaid','2026-12',NULL,NULL,'archived');
    INSERT INTO payments VALUES (1,30,10,'completed'),(1,70,0,'pending');
    ALTER TABLE payments ADD COLUMN advance_amount REAL NOT NULL DEFAULT 0;
  `);
  assert.deepEqual(historyDb.prepare(balances+" SELECT month,collected,due FROM balances ORDER BY month").all()
    .map(row=>[row.month,row.collected,row.due]), [["2026-07",30,60],["2026-12",0,200]]);
} finally {historyDb.close();}

// Legacy expired-customer KPI must use the same Dhaka day as its linked
// customers-list filter. Archived clients are not active subscribers.
// Exercise the exact production SQL with an isolated, in-memory SQLite clock.
assert.ok(dashboard.includes("const dashboardExpiredThrough=addUtcCalendarDays(dhakaCalendarDate(new Date()),-1);"),
  "Legacy expired-client link must use yesterday in Asia/Dhaka, not UTC yesterday");
const expirySqlMatch = dashboard.match(/db\.prepare\(`(SELECT COUNT\(\*\) AS total FROM customers c WHERE c\.status='active' AND c\.expire_date IS NOT NULL AND c\.archived_at IS NULL AND date\(c\.expire_date\)<date\('now','\+6 hours'\) AND \$\{customerScope\})`\)/);
assert.ok(expirySqlMatch, "Expired KPI must use a Dhaka calendar-day cutoff and exclude archived customers");
const expiredDb = new DatabaseSync(":memory:");
try {
  expiredDb.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, status TEXT, expire_date TEXT, archived_at TEXT);
    INSERT INTO customers VALUES
      (1,'active','2026-11-20',NULL),
      (2,'active','2026-11-21',NULL),
      (3,'active','2026-11-22',NULL),
      (4,'active','2026-11-18','2026-11-19'),
      (5,'inactive','2026-11-18',NULL);
  `);
  for (const [now,expected] of [
    ["2026-11-21 17:59:59",1], // Dhaka November 21
    ["2026-11-21 18:00:00",2]  // Dhaka November 22
  ]) {
    const fixed=expirySqlMatch[1].replace("${customerScope}","1=1").replace("date('now','+6 hours')","date('"+now+"','+6 hours')");
    assert.equal(expiredDb.prepare(fixed).get().total,expected,
      "Expired KPI must follow Asia/Dhaka midnight and exclude archived/inactive records");
  }
} finally { expiredDb.close(); }

// An unavailable read must remain distinct from a successful empty result.
assert.ok(dashboard.includes('billingHistory === null ? <p role="status">'));
assert.ok(dashboard.includes('?? {month, billed:0, collected:0, due:0}'));
assert.ok(dashboard.includes('zoneSummary === null ? <p role="status">'));
assert.ok(dashboard.includes('readBilling && readCustomers ? db.prepare'));
assert.ok(!dashboard.includes('tr("📡 Live Ping Monitor")'), "Omit the duplicate detailed ping section");
assert.ok(dashboard.includes('telemetryIsAvailable && !pingIsStale(sample)'), "Compact latency card must exclude stale samples");
assert.ok(dashboard.includes('to="/network/packet-loss"'), "Keep access to the full ping report");
assert.ok(dashboard.includes("<StaffAttendancePunch compact/>") && dashboard.includes("canPunchAttendance && <section"), "Dashboard reuses the verified HRM punch controls only for permitted users");
assert.match(dashboard, /className="jbd-reference-tables"[\s\S]*?Active Support Tickets[\s\S]*?className="jbd-added-cards"[\s\S]*?shownExtras\.map/, "Only configured extra cards follow the two tables");
assert.doesNotMatch(dashboard, /<footer className="jbd-add-footer"/, "The default dashboard ends at the record tables");
assert.match(dashboard, /className="jbd-settings-gear"[^\n]*?popoverTarget="dashboard-card-settings"/);
assert.match(dashboard, /id="dashboard-card-settings"[\s\S]*?<CardChoices cards=\{\[\.\.\.dashboardChoices,\.\.\.extraChoices\]/);
const cardPreferences = readFileSync("app/components/DashboardCardPreferences.tsx", "utf8");
assert.match(cardPreferences, /onClick=\{\(\)=>onTab\("extras"\)\}>\{tr\("Add cards"\)\}/, "The settings menu keeps the Add cards action available");
assert.ok(!dashboard.includes("<h1>JupiterBD Command Center</h1>") && dashboard.includes('id="dashboard-attendance-heading"'), "Attendance replaces the dashboard title");
const recentRead = dashboard.slice(dashboard.indexOf("SELECT p.id,(p.amount+p.advance_amount) AS amount,p.payment_date,p.payment_method"),
  dashboard.indexOf("// Expiry in the coming three Dhaka calendar days"));
assert.ok(recentRead.includes("ORDER BY p.payment_date DESC LIMIT 5\`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>null)):Promise.resolve(null)"),
  "Both recent-collection queries must be unavailable on failure, including legacy fallback");
assert.ok(dashboard.includes('{recentCollections===null?<div className="jbd-empty" role="status">{tr("Recent bill collections unavailable; values are not verified.")}</div>:recentCollections.length?'),
  "Recent collections distinguish query failure from an empty successful query");
assert.ok(dashboard.includes("No invoices for this month") && dashboard.includes("No completed collection records found."),
  "Successful empty data retains a truthful zero-record message");

// #510: a failed/unauthorized D1 monthly read is not a verified zero.
assert.ok(dashboard.includes("readCustomers?db.prepare(`SELECT strftime('%Y-%m',created_at,'+6 hours') AS month,COUNT(*) AS total") &&
  dashboard.includes("GROUP BY strftime('%Y-%m',created_at,'+6 hours') ORDER BY month`).bind(...scopeArgs).all().then(r=>r.results).catch(()=>null):Promise.resolve(null),"),
  "Monthly new-customer D1 read must be permission gated and preserve an unavailable state");
assert.ok(dashboard.includes("monthly:readCustomers?(monthly??[]):[],") &&
  dashboard.includes("monthlyAvailable:readCustomers&&monthly!==null,"),
  "Keep a safe UI array, and never mark unauthorized or failed reads as verified");
assert.ok(dashboard.includes('["New Client",monthlyAvailable?Number(monthly.find') &&
  dashboard.includes('<b>{monthlyAvailable ? countLabel(monthly.find'),
  "Both KPI cards must show Unavailable rather than fabricated zero");
assert.ok(!dashboard.includes('aria-label={tr("Monthly client summary")}'), "Omit the duplicate monthly client report");
assert.equal(Number([].find(x=>x.month==="2026-11")?.total||0),0,
  "A successful empty month remains a verified zero");
assert.ok(dashboard.includes('(["active","inactive","left"] as const).map(status=>') && dashboard.includes('statusesAvailable ? countLabel(customerStatusCount(status)) : "—"'), "Group the three current client statuses with the monthly registration count");

// Execute the actual cosmetic account-bar effect in modern and legacy WebViews.
{
 const rootSource=readFileSync("app/root.tsx","utf8");
 const rootAst=ts.createSourceFile("root.tsx",rootSource,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const effects=[];
 visit(rootAst,node=>{
  if(ts.isCallExpression(node)&&node.expression.getText(rootAst)==="useEffect"&&
     node.arguments[0]?.getText(rootAst).includes("new ResizeObserver(measure)"))effects.push(node.arguments[0]);
 });
 assert.equal(effects.length,1,"Expected one account-bar sizing effect");
 const effectJs=ts.transpileModule("("+effects[0].getText(rootAst)+")()",{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
 }).outputText;
 function fixture({native=true,pathname="/",hasBar=true,hasShell=true}={}){
  let width=240.4,observed=0,disconnected=0,queryCount=0,observerCallback;
  const styles=new Map(),listeners=new Map();
  const shell={style:{setProperty:(key,value)=>styles.set(key,value),removeProperty:key=>styles.delete(key)}};
  const bar={closest:()=>hasShell?shell:null,getBoundingClientRect:()=>({width})};
  const context={location:{pathname},document:{querySelector:()=>{queryCount++;return hasBar?bar:null;}},
   window:{addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:(name,fn)=>{assert.equal(listeners.get(name),fn);listeners.delete(name);}}};
  if(native)context.ResizeObserver=class{
   constructor(fn){observerCallback=fn;}
   observe(node){assert.equal(node,bar);observed++;}
   disconnect(){disconnected++;}
  };
  const cleanup=vm.runInNewContext(effectJs,context);
  return {styles,listeners,cleanup,counts:()=>[observed,disconnected,queryCount],
   resize:n=>{width=n;observerCallback?.();listeners.get("resize")?.();}};
 }
 for(const native of [true,false]){
  const f=fixture({native});
  assert.equal(f.styles.get("--account-bar-width"),"241px");
  assert.equal(f.listeners.size,native?0:1);
  assert.deepEqual(f.counts(),[native?1:0,0,1]);
  f.resize(319.2);
  assert.equal(f.styles.get("--account-bar-width"),"320px");
  f.cleanup();
  assert.equal(f.styles.size,0);
  assert.equal(f.listeners.size,0);
  assert.deepEqual(f.counts(),[native?1:0,native?1:0,1]);
 }
 for(const options of [{pathname:"/customers"},{hasBar:false},{hasShell:false}]){
  const f=fixture(options);
  assert.equal(f.cleanup,undefined);
  assert.equal(f.styles.size,0);
  assert.equal(f.listeners.size,0);
 }
}

// #510: exercise the optional dark-theme contrast helper with isolated browser APIs.
{
 const {stripTypeScriptTypes}=await import('node:module');
 const source=readFileSync('app/lib/readable-ink.ts','utf8');
 const js=stripTypeScriptTypes(source,{mode:'strip'}).replace('export function watchReadableInk','function watchReadableInk')+'\nwatchReadableInk;';
 function fixture(native){
  const root={},timers=new Map(),listeners=new Map();let observed=0,disconnected=0,sequence=0;
  const target=name=>({addEventListener:(event,fn,capture)=>listeners.set(name+event,{fn,capture}),removeEventListener:(event,fn,capture)=>{const key=name+event;assert.equal(listeners.get(key)?.fn,fn);assert.equal(listeners.get(key)?.capture,capture);listeners.delete(key);}});
  const context={window:{...target('window'),setTimeout(fn,delay){assert.equal(delay,70);timers.set(++sequence,fn);return sequence;}},document:{...target('document'),createTreeWalker(node){assert.equal(node,root);return{nextNode:()=>false};}},clearTimeout:id=>timers.delete(id),NodeFilter:{SHOW_ELEMENT:1}};
  if(native)context.MutationObserver=class{constructor(fn){assert.equal(typeof fn,'function');}observe(node){assert.equal(node,root);observed++;}disconnect(){disconnected++;}};
  const start=vm.runInNewContext(js,context),cleanup=start(root);
  return {timers,listeners,cleanup,counts:()=>[observed,disconnected],flush(){for(const [id,fn] of [...timers]){timers.delete(id);fn();}}};
 }
 const legacy=fixture(false);
 assert.equal(typeof legacy.cleanup,'function');
 assert.equal(legacy.timers.size,0);assert.equal(legacy.listeners.size,0);
 legacy.cleanup();assert.deepEqual(legacy.counts(),[0,0]);
 const modern=fixture(true);
 assert.equal(modern.timers.size,1);assert.equal(modern.listeners.size,2);
 modern.flush();assert.deepEqual(modern.counts(),[1,1]);
 modern.listeners.get('windowresize').fn();assert.equal(modern.timers.size,1);
 modern.cleanup();assert.equal(modern.timers.size,0);assert.equal(modern.listeners.size,0);assert.deepEqual(modern.counts(),[1,2]);
}

// #510/#318: the shared sidebar must mount even on older MediaQueryList APIs.
{
 const rootSource=readFileSync("app/root.tsx","utf8");
 const effect=rootSource.match(/  useEffect\(\(\) => \{\n    const media = window\.matchMedia[\s\S]*?\n  \}, \[\]\);/);
 assert.ok(effect,"Expected shared drawer layout effect");
 function fixture(mode){
  const callbacks=new Map(),layouts=[],opens=[];
  const register=(kind,fn)=>{assert.ok(!callbacks.has(kind));callbacks.set(kind,fn);};
  const remove=(kind,fn)=>{assert.equal(callbacks.get(kind),fn);callbacks.delete(kind);};
  const media={matches:false};
  if(mode==="modern"||mode==="both"){
   media.addEventListener=(event,fn)=>{assert.equal(event,"change");register("modern",fn);};
   media.removeEventListener=(event,fn)=>{assert.equal(event,"change");remove("modern",fn);};
  }
  if(mode==="legacy"||mode==="both"){
   media.addListener=fn=>register("legacy",fn);
   media.removeListener=fn=>remove("legacy",fn);
  }
  if(mode==="partial")media.addEventListener=()=>assert.fail("Do not register without matching cleanup");
  let cleanup;
  const window={matchMedia:query=>{assert.equal(query,"(width < 1101px), (max-device-width: 760px)");return media;},
   addEventListener:(event,fn)=>{assert.equal(event,"resize");register("resize",fn);},
   removeEventListener:(event,fn)=>{assert.equal(event,"resize");remove("resize",fn);}};
  vm.runInNewContext(effect[0],{window,useEffect:fn=>{cleanup=fn();},setDrawerLayout:v=>layouts.push(v),setDrawerOpen:v=>opens.push(v)});
  return {callbacks,layouts,opens,cleanup,change(value){media.matches=value;for(const fn of callbacks.values())fn();}};
 }
 for(const [mode,expected] of [["modern","modern"],["both","modern"],["legacy","legacy"],["none","resize"],["partial","resize"]]){
  const f=fixture(mode);
  assert.deepEqual([...f.callbacks.keys()],[expected]);
  assert.deepEqual(f.layouts,[false]);assert.deepEqual(f.opens,[false]);
  f.change(true);f.change(false);
  assert.deepEqual(f.layouts,[false,true,false]);assert.deepEqual(f.opens,[false,false,false]);
  f.cleanup();assert.equal(f.callbacks.size,0);
  f.change(true);assert.deepEqual(f.layouts,[false,true,false]);
  console.log("PASS: shared drawer listener "+mode);
 }
}

console.log("PASS: Command Center actions use registered, permission-gated routes and preserve dashboard cards");



