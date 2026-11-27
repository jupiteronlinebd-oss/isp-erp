// Static contract guard for the authenticated mobile client dashboard.
// Never needs a live D1 database, secrets, or production customer data.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";

const source = readFileSync("app/routes/api.mobile.client.tsx", "utf8");
for (const [name, pattern] of [
  ["client authentication", /getClientSession\(env, request\)/],
  ["customer-scoped base query", /WHERE c\.id=\? LIMIT 1/],
  ["customer-scoped optional queries", /WHERE customer_id=\?/g],
  ["independent optional data failures", /Promise\.allSettled\(/],
  ["fulfilled result handling", /result\.status === "fulfilled"/],
  ["no-store responses", /Cache-Control": "no-store"/],
  ["invoice fallback", /invoices: optionalRows\(invoices/],
  ["ticket fallback", /tickets: optionalRows\(tickets/],
  ["usage fallback", /usage: optionalRows\(usage/],
  ["session fallback", /sessions: optionalRows\(sessions/],
]) {
  const matches = source.match(pattern);
  assert(matches, `Missing mobile client contract: ${name}`);
  if (name === "customer-scoped optional queries") assert(matches.length >= 4, "All optional queries must be customer-scoped");
}
console.log("Mobile client optional-data contract checks passed");

const route = source;
const modules = route.replace(/^import .*;\n/gm, '').replace(/export async function /g, 'async function ');
const getClientSession = async (_env, request) => request.headers.get('X-Test-Session') ? { customerId: 42, name: 'Example', clientCode: 'X-42' } : null;
const quietErrors = [];
const loader = new Function('getClientSession', 'console', stripTypeScriptTypes(modules) + '\nreturn loader;')(getClientSession, { error: (...args) => quietErrors.push(args) });

const tables = { invoices: 'invoices', tickets: 'tickets', bandwidth_usage: 'usage', network_pppoe_sessions: 'sessions' };
const sections = Object.values(tables);
async function getDashboard(results = {}, { session = true, customerFound = true } = {}) {
  const seen = [];
  const req = new Request('https://example.test/api/mobile/client', { headers: session ? { 'X-Test-Session': 'yes' } : {} });
  const DB = { prepare(sql) {
    const table = sql.match(/FROM (\w+)/)[1];
    const section = tables[table];
    const result = results[section];
    seen.push(table);
    if (result === 'prepare error') throw new Error('private prepare message');
    assert.match(sql, /WHERE (?:c\.id|customer_id)=\?/);
    return { bind(id) {
      assert.equal(id, 42);
      if (result === 'bind error') throw new Error('private bind message');
      return { first: async () => customerFound ? { pppoe_username: 'test' } : null, all: async () => {
        if (result === 'reject') throw new Error('private query message');
        return result === 'unsuccessful' ? { success: false, results: [{ id: 'must-not-return' }] } : { success: true, results: result ?? [] };
      } };
    } };
  } };
  const response = await loader({ request: req, context: { cloudflare: { env: { DB } } } });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  return { status: response.status, body: await response.json(), seen };
}

const healthy = await getDashboard();
assert.equal(healthy.status, 200);
assert.equal(healthy.body.customer.customerCode, 'X-42');
for (const section of sections) {
  assert.deepEqual(healthy.body[section], []);
  assert.equal(healthy.body.sectionAvailability[section], true);
  for (const cause of ['prepare error', 'bind error', 'reject', 'unsuccessful']) {
    const mixed = await getDashboard(Object.fromEntries(sections.map(key => [key, key === section ? cause : [{ id: key }]])));
    assert.equal(mixed.status, 200);
    assert.equal(mixed.body.customer.customerCode, 'X-42');
    assert.deepEqual(mixed.body[section], []);
    assert.equal(mixed.body.sectionAvailability[section], false);
    assert.doesNotMatch(JSON.stringify(mixed.body), /private|must-not-return|D1 query unsuccessful/);
    for (const other of sections.filter(key => key !== section)) {
      assert.deepEqual(mixed.body[other], [{ id: other }]);
      assert.equal(mixed.body.sectionAvailability[other], true);
    }
  }
}
assert.equal(quietErrors.length, sections.length * 4);
const absentSession = await getDashboard({}, { session: false });
assert.equal(absentSession.status, 401);
assert.deepEqual(absentSession.seen, []);
const missingCustomer = await getDashboard({}, { customerFound: false });
assert.equal(missingCustomer.status, 404);
assert.deepEqual(missingCustomer.seen, ['customers']);


// Fixed UTC reference avoids a wall-clock race in the three-minute boundary case.
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE customers(id, name, client_code, pppoe_username, status, billing_status, monthly_bill, expire_date, package_id);
CREATE TABLE packages(id, name, speed_mbps, duration_days);
CREATE TABLE customer_connection_state(customer_id, last_checked_at, connection_status, status_source, offline_since);
INSERT INTO customers VALUES(42,'Example','42','fixture','active','paid',100,'2030-01-01',null);`);
const query = route.match(/\x60\n(\s*SELECT c\.id[\s\S]*?LIMIT 1)\n\s*\x60/)[1].replaceAll("'now'", "'2026-11-27 01:00:00'");
const cases = [
  ['2026-11-27 00:59:50','online','online'],
  ['2026-11-27 00:59:50','offline','offline'],
  ['2026-11-27 00:57:00','online','online'],
  ['2026-11-27T00:56:59Z','online','unknown'],
  ['2026-11-27T00:59:50Z','offline','offline'],
  ['2026-11-27 01:00:01','online','unknown'],
  ['not a timestamp','offline','unknown'],
  ['2026-11-27 00:59:50','invalid','unknown'],
  [null,'online','unknown'],
];
for (const [timestamp, status, expected] of cases) {
  db.exec('DELETE FROM customer_connection_state');
  db.prepare("INSERT INTO customer_connection_state VALUES (42,?,?,'fixture',null)").run(timestamp,status);
  assert.equal(db.prepare(query).get(42).connection_status,expected, String(timestamp)+' '+status);
}
db.exec('DELETE FROM customer_connection_state');
assert.equal(db.prepare(query).get(42).connection_status,'unknown');
db.close();
console.log('Mobile customer reads: 16 isolated optional failures, session scope, and 10 SQLite freshness cases passed');

// Exercise the actual native compatibility helper, not a duplicate implementation.
const native = readFileSync("apps/mobile/src/app/client.tsx", "utf8");
const helperSource = native.match(/function sectionAvailable\(data: Dashboard, section: DashboardSection\): boolean \{[\s\S]*?\n\}/)[0];
const sectionAvailable = new Function(stripTypeScriptTypes(helperSource) + '\nreturn sectionAvailable;')();
for (const section of sections) {
  assert.equal(sectionAvailable({[section]:[],sectionAvailability:{[section]:true}},section),true);
  assert.equal(sectionAvailable({[section]:[],sectionAvailability:{[section]:false}},section),false);
  assert.equal(sectionAvailable({[section]:[]},section),false);
  assert.equal(sectionAvailable({[section]:[{id:1}]},section),true);
  assert.equal(sectionAvailable({[section]:[{id:1}],sectionAvailability:{[section]:false}},section),false);
  assert.equal(sectionAvailable({[section]:[],sectionAvailability:{[section]:"true"}},section),false);
  assert.ok(native.includes("!sectionAvailable(data,'"+section+"')?<SectionUnavailable/>"),section+' UI must handle unavailable data');
}
console.log('Mobile optional section availability compatibility and presentation checks passed');

// Use the actual native status helper to test UTC interpretation and local cache expiry.
const freshnessSource = native.match(/function freshConnection\(customer:[\s\S]*?\n\}/)[0];
const freshConnection = new Function(stripTypeScriptTypes(freshnessSource) + '\nreturn freshConnection;')();
const now = Date.parse('2026-11-27T01:00:00Z');
for (const [status, timestamp, expected] of [
  ['online','2026-11-27 00:59:50','online'],
  ['offline','2026-11-27T00:59:50Z','offline'],
  ['online','2026-11-27T06:59:50+06:00','online'],
  ['online','2026-11-27 00:57:00','online'],
  ['online','2026-11-27T00:56:59.999Z',undefined],
  ['offline','2026-11-27 00:56:59',undefined],
  ['online','2026-11-27T01:00:00Z','online'],
  ['online','2026-11-27T01:00:00.001Z',undefined],
  ['online','invalid',undefined],
  ['offline',null,undefined],
  ['unknown','2026-11-27 00:59:50',undefined],
  ['invalid','2026-11-27 00:59:50',undefined],
  ['online','2026-11-27',undefined],
]) {
  assert.equal(freshConnection({liveStatus:status,statusCheckedAt:timestamp},now),expected,String(timestamp)+' '+status);
}
assert.equal(freshConnection(undefined,now),undefined);
const cached = {liveStatus:'online',statusCheckedAt:'2026-11-27T00:59:50Z'};
assert.equal(freshConnection(cached,now+170_000),'online');
assert.equal(freshConnection(cached,now+170_001),undefined);
assert.match(native,/const connectionStatus = freshConnection\(data\?\.customer, now\)/);
assert.match(native,/AppState\.addEventListener\('change'/);
assert.match(native,/if \(state === 'active'\) setNow\(Date\.now\(\)\)/);
assert.match(native,/connectionStatus \? setInterval\(\(\) => setNow\(Date\.now\(\)\), 1000\)/);
assert.match(native,/subscription\.remove\(\)/);
assert.match(native,/clearInterval\(timer\)/);
assert.match(native,/<StatusBadge value=\{connectionStatus\}/);
assert.match(native,/connectionStatus === 'online' \? styles\.onlineDot/);
assert.match(native,/connectionStatus==='offline'\?/);
assert.match(native,/!connectionStatus\?<Text style=\{styles\.muted\}/);
console.log('Mobile cached customer connection: 16 freshness cases and presentation guards passed');
