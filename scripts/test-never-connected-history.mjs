// Actual read-side SQL, shared display helper and React component. All customer
// records are synthetic in-memory SQLite; this test has no network capability.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const now = Date.parse("2026-12-03T06:00:00Z");
const time = seconds => new Date(now + seconds * 1000).toISOString();
class Clock extends Date { static now() { return now; } }
const modules = new Map();
const receiverCalls=[];
const receiverProjection={
  collectorSessionGeneration:async(_env,tenant,router)=>{
    assert.equal(tenant,"test-tenant");
    assert.equal(router,10);
    return {published_generation:"fixture-generation",published_at_ms:now-1000};
  },
  readCollectorCustomerSessions:async(_env,router,generation,ids)=>{
    assert.equal(router,10);
    assert.equal(generation,"fixture-generation");
    receiverCalls.push(...ids);
    return [{customer:910001,username:"receiver-proof",observed_at_ms:now-1000,uptime_seconds:120}];
  },
};
function load(file) {
  file = path.resolve(file);
  if (modules.has(file)) return modules.get(file);
  const exports = {}; modules.set(file, exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true,
  });
  assert.equal(compiled.diagnostics?.length || 0, 0, file + " compiles");
  vm.runInNewContext(compiled.outputText, { exports, Date: Clock, console, require(name) {
    if (name === "./collector-telemetry.server") return receiverProjection;
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return jsx;
    assert.ok(name.startsWith("."), "No external service imports");
    return load(path.resolve(path.dirname(file), name + ".ts"));
  } }, { filename: file });
  return exports;
}
const { loadClientConnectionHistory: readHistory } = load("app/lib/online-client-monitoring.server.ts");
const { connectionDurationDisplay: display, formatConnectionDuration: format } = load("app/lib/connection-duration.ts");
const { ConnectionDuration } = load("app/components/connection-duration.tsx");
const plain = value => JSON.parse(JSON.stringify(value));
const unknown = { state: "unknown", lastConnectedAt: null, lastDisconnectedAt: null };
const never = { state: "never", lastConnectedAt: null, lastDisconnectedAt: null };
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
  CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,last_online_at TEXT,connection_status TEXT,last_checked_at TEXT,last_session_id TEXT,online_since TEXT);
  CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
  CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
  INSERT INTO reseller_wallet_installation VALUES(1,'test-tenant');
  INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(11,1,101,1),(20,2,200,1),(30,3,300,0),(40,4,400,1);
  INSERT INTO network_ingest_routers VALUES(101,10,1),(111,11,1),(201,20,1),(301,30,1);
  INSERT INTO packages VALUES(1,10);
  INSERT INTO enterprise_staff_scopes VALUES(100,1,100),(101,1,NULL),(200,2,200);
`);
sqlite.exec(fs.readFileSync("migrations/0048_client_usage_btrc_accounting.sql", "utf8"));
sqlite.exec(fs.readFileSync("migrations/2026-12-02-mikrotik-agent-operations.sql", "utf8").split("CREATE TABLE IF NOT EXISTS mikrotik_agent_command_metadata")[0]);
const legacySchema = fs.readFileSync("schema.sql", "utf8").match(/CREATE TABLE IF NOT EXISTS bandwidth_sessions\b[^;]+;/)?.[0];
assert.ok(legacySchema); sqlite.exec(legacySchema);
let failedQuery = "", failedResult = "", malformedResult = "", missingMetadata = false, queryLog = [];
function statement(sql, args = []) {
  assert.match(sql.trim(), /^(SELECT|WITH)\b/, "History reader only executes fixed read queries");
  return { bind(...values) { return statement(sql, values); }, async all() {
    assert.ok(args.length <= 100, "D1 binding limit"); queryLog.push({ sql, args });
    if (failedQuery && sql.includes(failedQuery)) throw Error("Synthetic unavailable history");
    if (failedResult && sql.includes(failedResult)) return { success: false, results: [] };
    if (malformedResult && sql.includes(malformedResult)) return { success: true };
    const results = sqlite.prepare(sql).all(...args);
    if (missingMetadata) for (const row of results) delete row.last_online_at;
    return { success: true, results };
  } };
}
const db = { prepare: statement };
const actor = { staffId: 100, allBranches: true };
async function history(id, who = actor) { return plain((await readHistory(db, [id], who, now)).get(id)); }
function customer(id, options = {}) {
  const o = { username: "client-" + id, router: 10, package: null, protocol: "pppoe", archived: null, online: null, ...options };
  sqlite.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?)").run(id, o.username, o.protocol, o.archived, o.package, o.router);
  if (!o.missingState) sqlite.prepare("INSERT INTO customer_connection_state VALUES(?,?,?,NULL,NULL,NULL)").run(id, o.online, "offline");
}
function session(id, options = {}) {
  const o = { router: 101, username: "client-" + id, session: "session-" + id, start: time(-7200), end: time(-3600), status: "closed", ...options };
  sqlite.prepare(`INSERT INTO network_pppoe_sessions(router_id,customer_id,pppoe_username,session_id,started_at,ended_at,last_seen_at,status,source_event_id)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(o.router, id, o.username, o.session, o.start, o.end, o.end || o.start, o.status, "synthetic-" + id);
}

customer(1);
assert.deepEqual(await history(1), never, "Successfully empty history + explicit null prior online is never connected");
const defaultLogout = time(-11050);
assert.equal(display("offline", defaultLogout, await history(1), now).kind, "never", "Default/first absent timestamp cannot create a Last Seen timer");
assert.equal(display("unknown", defaultLogout, await history(1), now).kind, "never", "Historical absence is separate from stale/unknown liveness");
assert.equal(display("offline", defaultLogout, undefined, now).kind, "unknown", "Omitted/redacted history is not proof of never");
assert.equal(display("offline", defaultLogout, unknown, now).kind, "unknown");

customer(2, { online: time(-7200) });
const former = await history(2);
assert.equal(former.state, "connected", "Durable prior online survives accounting retention");
assert.equal(display("offline", time(-3600), former, now).since, time(-3600));
assert.equal(display("offline", time(-9000), former, now).kind, "unknown", "Logout before observed connection is not a valid disconnect");
assert.equal(display("unknown", time(-3600), former, now).kind, "unknown", "Stale liveness cannot continue an offline timer");
assert.equal(display("online", time(-600), never, now).since, time(-600), "Fresh current online overrides a late empty-history read");
assert.equal(display("online", null, never, now).kind, "unknown", "Missing online duration never becomes Never connected");

customer(3); session(3);
const accounted = await history(3);
assert.equal(accounted.state, "connected");
assert.equal(Date.parse(accounted.lastConnectedAt + "Z"), now - 7200_000);
assert.equal(Date.parse(accounted.lastDisconnectedAt + "Z"), now - 3600_000);
assert.equal(display("offline", time(-10), accounted, now).since, accounted.lastDisconnectedAt, "A recorded disconnect beats first ERP absent observation");
assert.equal(display("offline", null, accounted, now).since, accounted.lastDisconnectedAt, "Late transition field can use real recorded end");

customer(4);
sqlite.prepare("INSERT INTO bandwidth_sessions(customer_id,session_start,session_end,status) VALUES(?,?,?,'closed')").run(4, time(-7200), time(-3600));
assert.deepEqual(await history(4), unknown, "Legacy customer-only records prevent false absence but do not fabricate router evidence");
for (const [id, options] of [[5, { router: 201 }], [6, { username: "another-subscriber" }], [7, { start: "not-a-date" }],
  [8, { start: time(60), end: time(120) }], [9, { start: "1970-01-01 00:00:00" }], [10, { status: "unknown" }], [11, { session: "" }]]) {
  customer(id); session(id, options);
  assert.deepEqual(await history(id), unknown, "Excluded existing history stays unknown: " + id);
}
customer(12, { username: "Duplicate" }); customer(13, { username: "duplicate" });
session(12, { username: "Duplicate" });
assert.deepEqual(await history(12), unknown, "Case-variant duplicate identities cannot exchange history");
assert.deepEqual(await history(13), unknown, "Ambiguous mapping with no matching rows is not never");
customer(14, { router: 30 }); customer(15, { router: 40 }); customer(16, { router: null });
customer(17); sqlite.exec("INSERT INTO customer_network_devices VALUES(17,20,'active')");
customer(18, { protocol: "static" }); customer(19, { archived: time(-1) });
for (const id of [14, 15, 16, 17, 18, 19]) assert.deepEqual(await history(id), unknown, "Ineligible/unavailable mapping: " + id);
customer(20, { router: 20, username: "client-1" }); session(20, { router: 201, username: "client-1" });
assert.equal((await history(20)).state, "connected", "Same username on a separately mapped router is a different customer");
assert.deepEqual(await history(20, { staffId: 100, allBranches: false }), unknown, "Foreign Branch/POP history never crosses scope");
assert.equal((await history(20, { staffId: 200, allBranches: false })).state, "connected");
customer(21, { router: 11 });
assert.deepEqual(await history(21, { staffId: 100, allBranches: false }), unknown, "Another POP of the same branch is excluded");
assert.deepEqual(await history(21, { staffId: 101, allBranches: false }), never, "Explicit whole-branch scope includes its POPs");
customer(22, { router: null, package: 1 }); assert.deepEqual(await history(22), never, "Package router fallback follows current identity");
customer(23, { missingState: true }); assert.deepEqual(await history(23), never, "Successful empty state and both history reads establish absence");
customer(24, { online: "bad-time" }); customer(25, { online: time(3600) });
for (const id of [24, 25]) assert.deepEqual(await history(id), unknown, "Invalid prior-online evidence must not be erased into never");
customer(26); session(26, { session: "parallel-a", start: time(-7200), end: time(-3600) });
session(26, { session: "parallel-b", start: time(-5400), end: null, status: "active" });
const incomplete = await history(26);
assert.equal(incomplete.state, "connected");
assert.equal(incomplete.lastDisconnectedAt, null, "An older overlapping session end cannot become the newer open session's end");
assert.equal(display("offline", time(-600), incomplete, now).since, time(-600), "Only later verified absence is usable while an end is missing");
assert.equal(display("offline", null, incomplete, now).kind, "unknown", "No disconnect time can be invented for partial history");
sqlite.prepare("UPDATE network_pppoe_sessions SET status='closed',ended_at=? WHERE session_id='parallel-b'").run(time(-1800));
const completed = await history(26);
assert.equal(Date.parse(completed.lastDisconnectedAt + "Z"), now - 1800_000, "A late real end completes the relevant history");
assert.equal(display("offline", time(-600), completed, now).since, completed.lastDisconnectedAt);
customer(27); session(27, { session: "parallel-long", start: time(-7200), end: time(-900) });
session(27, { session: "parallel-short", start: time(-5400), end: time(-1800) });
assert.equal(Date.parse((await history(27)).lastDisconnectedAt + "Z"), now - 900_000, "Fully closed parallel sessions use the final overall disconnect");
customer(28);
sqlite.prepare(`INSERT INTO network_pppoe_sessions(router_id,customer_id,pppoe_username,session_id,started_at,ended_at,last_seen_at,status,source_event_id)
  VALUES(101,NULL,'client-28','unassigned',?,?,?,'closed','synthetic-unassigned')`).run(time(-7200), time(-3600), time(-3600));
assert.deepEqual(await history(28), unknown, "Unassigned matching history blocks never without inventing ownership or exposing timestamps");
sqlite.exec("INSERT INTO network_ingest_routers VALUES(103,10,0); UPDATE network_pppoe_sessions SET router_id=103 WHERE session_id='unassigned'");
assert.deepEqual(await history(28), unknown, "An older ingest mapping on the same ERP router cannot hide unassigned history");
sqlite.exec("UPDATE network_pppoe_sessions SET router_id=201 WHERE session_id='unassigned'");
assert.deepEqual(await history(28), never, "Unassigned history on a different router is not this subscriber's history");
sqlite.exec("INSERT INTO network_ingest_routers VALUES(102,10,1)");
assert.deepEqual(await history(1), unknown, "Multiple active ingest identities do not imply empty history");
assert.deepEqual(await history(3), unknown, "Canonical history requires one current router mapping");
sqlite.exec("DELETE FROM network_ingest_routers WHERE id=102");

customer(29, { online: time(-7200) }); session(29, { start: time(-9000), end: time(-3600) });
const observedAndAccounted = await history(29);
assert.equal(observedAndAccounted.lastConnectedAt, time(-7200), "Use the newest real connection proof across observation and accounting");
assert.equal(Date.parse(observedAndAccounted.lastDisconnectedAt + "Z"), now - 3600_000, "Durable prior-online proof must not skip the actual session end");
assert.equal(display("offline", time(-600), observedAndAccounted, now).since, observedAndAccounted.lastDisconnectedAt, "Polling delay cannot shorten a known disconnection duration");
sqlite.prepare("UPDATE customer_connection_state SET last_online_at=? WHERE customer_id=29").run(time(-300));
const newerObservation = await history(29);
assert.equal(newerObservation.lastConnectedAt, time(-300));
assert.equal(newerObservation.lastDisconnectedAt, null, "An old session end cannot precede newer durable online proof");
assert.equal(display("offline", time(-600), newerObservation, now).kind, "unknown", "Neither stale disconnect source may override a later connection");
assert.equal(display("offline", time(-100), newerObservation, now).since, time(-100), "A later verified offline transition remains usable");
sqlite.prepare("UPDATE customer_connection_state SET last_online_at=? WHERE customer_id=29").run(time(-7200));
sqlite.prepare("UPDATE network_pppoe_sessions SET ended_at=? WHERE customer_id=29").run(time(60));
assert.equal((await history(29)).lastDisconnectedAt, null, "Future session ends remain invalid with durable prior-online evidence");
sqlite.prepare("UPDATE network_pppoe_sessions SET ended_at=? WHERE customer_id=29").run(time(-3600));
failedQuery = "JOIN network_pppoe_sessions s";
assert.deepEqual(await history(29), { state: "connected", lastConnectedAt: time(-7200), lastDisconnectedAt: null }, "Canonical history outages preserve durable evidence without inventing a session end");
failedQuery = "FROM bandwidth_sessions s";
assert.equal((await history(29)).lastDisconnectedAt, observedAndAccounted.lastDisconnectedAt, "Optional legacy history outages cannot erase a verified canonical end");
failedQuery = "";

for (const failure of ["SELECT c.id,ccs.last_online_at", "JOIN network_pppoe_sessions s", "FROM bandwidth_sessions s"]) {
  failedQuery = failure; assert.deepEqual(await history(1), unknown, "Failed read is not an empty read: " + failure); failedQuery = "";
  failedResult = failure; assert.deepEqual(await history(1), unknown, "Unsuccessful D1 response is not an empty read"); failedResult = "";
  malformedResult = failure; assert.deepEqual(await history(1), unknown, "Missing result data is not an empty read"); malformedResult = "";
}
missingMetadata = true; assert.deepEqual(await history(1), unknown, "Missing prior-online field is not explicit null evidence"); missingMetadata = false;
sqlite.exec("DROP TABLE bandwidth_sessions");
assert.deepEqual(await history(1), unknown, "Missing legacy history table cannot assert lifetime absence");
assert.equal((await history(2)).state, "connected", "A history outage cannot erase durable prior-online evidence");
assert.equal((await history(3)).state, "connected", "A real matched session remains positive proof during optional legacy outage");
sqlite.exec(legacySchema);
queryLog = [];
const many = Array.from({ length: 201 }, (_, index) => 1000 + index);
for (const id of many) customer(id);
const batched = await readHistory(db, [...many, many[0], -1, 1.5, Number.NaN], { staffId: 100, allBranches: false }, now);
assert.equal(batched.size, many.length); assert.ok([...batched.values()].every(value => value.state === "never"));
assert.equal(queryLog.length, 9, "Three bounded read queries per 90-customer batch, no per-customer queries");
assert.ok(queryLog.every(query => query.args.at(-1) === 100), "Authenticated staff scope is rechecked on every batch query");

// Current PPPoE uptime is measured by the router, not first seen by this ERP.
function activeCustomer(id, options = {}) {
  customer(id, { online: time(-10), ...options });
  sqlite.prepare("UPDATE customer_connection_state SET connection_status='online',last_checked_at=?,last_session_id=?,online_since=? WHERE customer_id=?")
    .run(time(-5), "session-" + id,time(-15), id);
}
function observation(id, options = {}) {
  const o = { tenant:"test-tenant",router:10,username:"client-"+id,session:"session-"+id,incarnation:"incarnation-"+id,uptime:225310,seen:now-5000,active:1,...options };
  sqlite.prepare("INSERT OR REPLACE INTO mikrotik_agent_session_observations VALUES(?,?,?,?,?,?,?,?,?)")
    .run(o.tenant,o.router,id,o.username,o.session,o.incarnation,o.uptime,o.seen,o.active);
}
activeCustomer(30); observation(30);
const uptime = await history(30);
assert.equal(uptime.currentSessionStartedAt,time(-225315),"Active MikroTik uptime predates the first ERP online observation");
assert.equal(format(uptime.currentSessionStartedAt,now,"clock"),"02.14.35.15","Elapsed observation delay is included without a reload");
assert.equal(uptime.state,"connected");
observation(30,{uptime:0});
assert.equal((await history(30)).currentSessionStartedAt,time(-5),"A measured zero uptime is a valid new current session");
observation(30,{uptime:3,incarnation:"reconnected"});
assert.equal((await history(30)).currentSessionStartedAt,time(-8),"A new incarnation resets uptime even if the router reuses an ID");
for (const options of [{active:0},{session:"old-session"},{username:"wrong-user"},{incarnation:""},{seen:now+1000},{seen:now-301000},{uptime:315576001}]) {
  observation(30,options);
  assert.equal((await history(30)).currentSessionStartedAt,undefined,"Unverified active uptime stays unavailable: "+JSON.stringify(options));
}
observation(30,{tenant:"foreign-tenant"});
sqlite.prepare("DELETE FROM mikrotik_agent_session_observations WHERE customer_id=30 AND tenant_id='test-tenant'").run();
assert.equal((await history(30)).currentSessionStartedAt,undefined,"Foreign tenant observations cannot supply uptime");
observation(30);
sqlite.exec("INSERT INTO mikrotik_managed_routers VALUES(10,'foreign-tenant')");
assert.equal((await history(30)).currentSessionStartedAt,undefined,"Foreign managed router ownership cannot supply active uptime");
sqlite.exec("DELETE FROM mikrotik_managed_routers");
sqlite.prepare("UPDATE customer_connection_state SET last_checked_at=? WHERE customer_id=30").run(time(-301));
assert.equal((await history(30)).currentSessionStartedAt,undefined,"Stale current presence cannot start a live session clock");
sqlite.prepare("UPDATE customer_connection_state SET last_checked_at=?,last_session_id='new-session' WHERE customer_id=30").run(time(-5));
assert.equal((await history(30)).currentSessionStartedAt,undefined,"A new observed session cannot inherit previous-session uptime");
sqlite.exec("UPDATE customer_connection_state SET last_session_id='session-30' WHERE customer_id=30");
sqlite.prepare("UPDATE customer_connection_state SET online_since=? WHERE customer_id=30").run(time(-1));
assert.equal((await history(30)).currentSessionStartedAt,undefined,"An observation predating a known reconnect cannot carry uptime across a reused session ID");
sqlite.prepare("UPDATE customer_connection_state SET online_since=? WHERE customer_id=30").run(time(-15));
assert.equal((await history(30,{staffId:200,allBranches:false})).currentSessionStartedAt,undefined,"Cross-branch active uptime is redacted");

activeCustomer(31);
session(31,{status:"active",end:null,start:time(-7200)});
sqlite.prepare("UPDATE network_pppoe_sessions SET last_seen_at=?,duration_seconds=7190 WHERE customer_id=31").run(time(-10));
assert.equal((await history(31)).currentSessionStartedAt,time(-7200),"Measured accounting uptime can supply the real current start without active-list storage");
sqlite.exec("INSERT INTO mikrotik_managed_routers VALUES(10,'foreign-tenant')");
assert.equal((await history(31)).currentSessionStartedAt,undefined,"Accounting fallback cannot bypass foreign managed-router ownership");
sqlite.exec("DELETE FROM mikrotik_managed_routers");
sqlite.prepare("UPDATE customer_connection_state SET online_since=? WHERE customer_id=31").run(time(-5));
assert.equal((await history(31)).currentSessionStartedAt,undefined,"Pre-reconnect accounting observation cannot reuse an earlier incarnation's uptime");
sqlite.prepare("UPDATE customer_connection_state SET online_since=? WHERE customer_id=31").run(time(-15));
sqlite.exec("UPDATE network_pppoe_sessions SET duration_seconds=0 WHERE customer_id=31");
assert.equal((await history(31)).currentSessionStartedAt,undefined,"Default accounting start with no measured uptime cannot create a timer");
sqlite.exec("UPDATE network_pppoe_sessions SET duration_seconds=7000 WHERE customer_id=31");
assert.equal((await history(31)).currentSessionStartedAt,undefined,"An inconsistent/reused-ID accounting start is rejected");
sqlite.exec("UPDATE network_pppoe_sessions SET duration_seconds=7190 WHERE customer_id=31");
observation(31,{uptime:60,seen:now-5000});
assert.equal((await history(31)).currentSessionStartedAt,time(-65),"Newer active-list uptime wins over older accounting evidence");
failedQuery="JOIN mikrotik_agent_session_observations";
assert.equal((await history(31)).currentSessionStartedAt,time(-7200),"Unavailable optional active-list storage retains valid measured accounting uptime");
failedQuery="";
sqlite.exec("DELETE FROM mikrotik_agent_session_observations WHERE customer_id=31");
session(31,{session:"overlapping",status:"active",end:null,start:time(-3)});
assert.equal((await history(31)).currentSessionStartedAt,undefined,"Ambiguous overlapping accounting sessions do not supply a current start");
activeCustomer(32); observation(32);
failedQuery="JOIN network_pppoe_sessions s";
assert.equal((await history(32)).currentSessionStartedAt,time(-225315),"Router active uptime remains available when optional accounting history cannot be read");
failedQuery="";
queryLog=[];
sqlite.prepare("UPDATE customer_connection_state SET connection_status='online',last_checked_at=?,last_session_id='sample-session' WHERE customer_id>=1000").run(time(-5));
await readHistory(db,many,{staffId:100,allBranches:false},now);
assert.equal(queryLog.length,15,"At most five bounded queries per 90-customer online batch, never one query per row");
assert.ok(queryLog.every(query=>query.args.at(-1)===100),"Current-session source queries also recheck staff scope");

for (const [seconds, expected] of [[19815, "0d.05.30.15"], [96320, "1d.02.45.20"], [172800, "2d.00.00.00"]])
  assert.equal(format(time(-seconds), now), expected, "Actual shared duration formatter remains stable");
const markup = props => renderToStaticMarkup(React.createElement(ConnectionDuration, props));
const cases = [
  { title: "New customer", status: "offline", since: defaultLogout, history: never, expected: "Never connected" },
  { title: "Previously disconnected", status: "offline", since: time(-3600), history: former, expected: "0d.01.00.00" },
  { title: "Currently online", status: "online", since: time(-600), history: never, expected: "0d.00.10.00" },
  { title: "History unavailable", status: "unknown", since: defaultLogout, history: unknown, expected: "" },
  { title: "Stale check, empty history", status: "unknown", since: defaultLogout, history: never, expected: "Never connected" },
];
for (const item of cases) {
  const html = markup(item);
  if (item.expected) assert.ok(html.includes(item.expected), item.title); else assert.equal(html, "", item.title);
}
assert.match(markup({ status: "offline", history: never, neverLabel: "কখনো সংযুক্ত হয়নি" }), /কখনো সংযুক্ত হয়নি/);
assert.equal(markup({ status: "offline", since: defaultLogout }), "", "No implicit assertion from a missing evidence prop");

// Optional reproducible, self-contained component preview. Fixture layout only;
// actual duration and frozen observed-dot markup/styles are read unchanged.
if (process.argv.includes("--preview")) {
  const controls = fs.readFileSync("app/components/customer-connection-control.tsx", "utf8");
  const ast = ts.createSourceFile("control.tsx", controls, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const badge = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "connectionStatusBadge");
  assert.ok(badge);
  const exports = {};
  const badgeJs = ts.transpileModule(badge.getText(ast), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(badgeJs, { exports, require(name) { assert.equal(name, "react/jsx-runtime"); return jsx; } });
  const rows = cases.map(item => `<tr><td>${item.title}</td><td>${renderToStaticMarkup(exports.connectionStatusBadge(item.status, value => value))}</td><td>${markup(item) || "—"}</td></tr>`).join("");
  const css = ["app/styles/jupiter-brand.css", "app/components/customer-connection-control.css"].map(file => fs.readFileSync(file, "utf8")).join("\n");
  const panel = theme => `<section class="j-shell" data-theme="${theme}"><h2>${theme === "dark" ? "Dark" : "Normal"} mode</h2><table><thead><tr><th>Sample</th><th>Live status</th><th>Last Seen / duration</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Never connected — local component preview</title><style>${css}\nbody{margin:0;padding:24px;font:14px system-ui;background:#edf2f7;color:#24334a}.preview{max-width:1120px;margin:auto}h1{font-size:23px}p{line-height:1.6}.preview>.panels{display:grid;gap:20px}.preview .j-shell{display:block;min-height:0;padding:18px;border:1px solid var(--jos-line);border-radius:12px;background:var(--jos-paper);color:var(--jos-ink)}h2{margin:0 0 15px;font-size:17px}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{text-align:left;border-bottom:1px solid var(--jos-line);padding:13px 8px;overflow-wrap:anywhere}th{font-size:12px;color:var(--jos-muted)}td{font-size:13px}tr:last-child td{border-bottom:0}@media(min-width:1000px){.preview>.panels{grid-template-columns:1fr 1fr}}@media(max-width:520px){body{padding:10px}.preview .j-shell{padding:10px}th,td{padding:12px 5px;font-size:12px}}</style></head><body><main class="preview"><h1>Last Seen: verified history</h1><p>Actual shared component with synthetic data. Empty verified history shows “Never connected”; unavailable history stays blank. Current Online / Offline observations remain separate.</p><div class="panels">${panel("normal")}${panel("dark")}</div></main></body></html>`;
  fs.mkdirSync("artifacts", { recursive: true });
  fs.writeFileSync("artifacts/never-connected-preview.html", html);
  console.log("Preview: artifacts/never-connected-preview.html");
}
sqlite.exec(`INSERT INTO customers VALUES
   (910001,'receiver-proof','pppoe',NULL,1,10),
   (910002,'other-pop','pppoe',NULL,1,20)`);
queryLog=[];
const receiverModeHistory=await readHistory(db,[910001,910002],{staffId:100,allBranches:false},now,
  {COLLECTOR_SESSION_PAGE_STORAGE:"receiver"});
assert.deepEqual(receiverCalls,[910001]);
assert.equal(receiverModeHistory.get(910001).currentSessionStartedAt,time(-121));
assert.deepEqual(plain(receiverModeHistory.get(910002)),unknown);
assert.ok(queryLog.every(({sql})=>!sql.includes("customer_connection_state")&&!sql.includes("network_pppoe_sessions")));
sqlite.close();
console.log("PASS never-connected history: real SQLite scope/identity/availability, 201-row batching, retained positive evidence, conservative legacy rows, stale/partial observations and real component SSR.");
