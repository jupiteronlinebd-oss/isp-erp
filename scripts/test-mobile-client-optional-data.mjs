// Static contract guard for the authenticated mobile client dashboard.
// Never needs a live D1 database, secrets, or production customer data.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";

const source = readFileSync("app/routes/api.mobile.client.tsx", "utf8");
for (const [name, pattern] of [
  ["client authentication", /getClientSession\(env, request, \{ throwOnError: true \}\)/],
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


// Identity verification must distinguish temporary storage failures from expiry.
{
  const staff = {staffId: 11, name: 'Staff fixture', email: 'fixture@example.test', role: 'staff', permissions: ['customers.view']};
  const client = {customerId: 42, name: 'Client fixture', clientCode: 'C42'};
  const env = {};
  const context = {cloudflare: {env}};
  const request = new Request('https://example.test/api/mobile/session');
  for (const [file, name, session, payload] of [
    ['api.mobile.session.tsx', 'getStaffSession', staff, {success: true, user: {staffId:11, name:staff.name, email:staff.email, role:staff.role}, permissions:staff.permissions}],
    ['api.client.me.tsx', 'getClientSession', client, {success:true, customer:{name:client.name, customerCode:client.clientCode}}],
  ]) {
    const source = readFileSync('app/routes/'+file, 'utf8').replace(/^import .*;\n/gm, '').replace('export async function', 'async function');
    for (const scenario of ['valid', 'missing', 'outage']) {
      let called = 0;
      const lookup = async (...args) => {
        called++;
        assert.equal(args[0], env);
        assert.equal(args[1], request);
        assert.deepEqual(args.at(-1), {throwOnError:true});
        if (name === 'getStaffSession') assert.equal(args[2], false);
        if (scenario === 'outage') throw Error('private storage failure');
        return scenario === 'valid' ? session : null;
      };
      const loader = new Function(name, stripTypeScriptTypes(source) + '\nreturn loader;')(lookup);
      const response = await loader({request, context});
      assert.equal(called, 1);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      const body = await response.json();
      assert.equal(response.status, scenario === 'valid' ? 200 : scenario === 'missing' ? 401 : 503);
      if (scenario === 'valid') assert.deepEqual(body, payload);
      else { assert.equal(body.success, false); assert.equal(body.retryable, scenario === 'outage' ? true : undefined); assert.doesNotMatch(JSON.stringify(body), /private storage/); }
    }
  }
  const worker = readFileSync('workers/app.ts','utf8');
  const start = worker.indexOf('    if (isClientOnlyPath) {');
  const end = worker.indexOf('    } else if (!publicPaths.has(page)', start);
  assert(start >= 0 && end > start, 'Client authorization gate missing');
  const block = worker.slice(start,end+5);
  const runGate = new Function('getClientSession','securityHeaders','signInRedirect','isSameOrigin',stripTypeScriptTypes('async function gate(env, request, path, page, isClientOnlyPath) {\n'+block+'\nreturn null;\n}')+'\nreturn gate;');
  for (const [scenario,path,method,sameOrigin,status] of [
    ['outage','/api/client/me','GET',true,503], ['outage','/client','GET',true,503],
    ['missing','/api/client/me','GET',true,401], ['missing','/client','GET',true,302],
    ['valid','/api/client/me','GET',true,null], ['valid','/api/mobile/client','POST',false,403],
    ['valid','/api/mobile/client','POST',true,null],
  ]) {
    const req = new Request('https://example.test'+path, {method});
    let calls = 0;
    const gate = runGate(async (e,r,opts)=>{calls++;assert.equal(e,env);assert.equal(r,req);assert.deepEqual(opts,{throwOnError:true});if(scenario==='outage')throw Error('private storage failure');return scenario==='valid'?client:null;}, r=>r, ()=>new Response(null,{status:302}), ()=>sameOrigin);
    const response = await gate(env,req,path,path,true);
    assert.equal(calls,1);
    assert.equal(response?.status ?? null,status);
    if(status===503){assert.equal(response.headers.get('Cache-Control'),'no-store');const raw=await response.text();assert.doesNotMatch(raw,/private storage/);if(path.startsWith('/api/'))assert.equal(JSON.parse(raw).retryable,true);}
  }
  console.log('Mobile identity outage regression: 13 cases passed');
}


// Revalidation after the worker gate must distinguish an outage from expiry.
{
  for (const [method, scenario, expected] of [
    ['GET', 'outage', 503], ['GET', 'missing', 401],
    ['POST', 'outage', 503], ['POST', 'missing', 401],
    ['POST', 'valid', 201], ['POST', 'cross-origin', 403],
  ]) {
    const request = new Request('https://example.test/api/mobile/client', {
      method, ...(method === 'POST' ? {body: JSON.stringify({subject:'Fixture', description:'Test', customer_id:999})} : {}),
    });
    let lookups = 0, writes = 0;
    const DB = {prepare() { throw Error('Unexpected database read'); }};
    const lookup = async (env, req, opts) => {
      lookups++;
      assert.equal(env.DB, DB);
      assert.equal(req, request);
      assert.deepEqual(opts, {throwOnError:true});
      if (scenario === 'outage') throw Error('private storage failure');
      return scenario === 'valid' ? {customerId:42, name:'Fixture', clientCode:'C42'} : null;
    };
    const create = async (db, input) => {
      writes++;
      assert.equal(db, DB);
      assert.deepEqual(input,{customer_id:42, subject:'Fixture', description:'Test', priority:'medium'});
      return {meta:{last_row_id:123}};
    };
    const handlers = new Function('getClientSession','isSameOrigin','createTicket',stripTypeScriptTypes(modules)+'\nreturn {loader,action};')(lookup,()=>scenario!=='cross-origin',create);
    const response = await handlers[method==='GET'?'loader':'action']({request,context:{cloudflare:{env:{DB}}}});
    const body = await response.json();
    assert.equal(response.status,expected);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.equal(lookups,scenario==='cross-origin'?0:1);
    assert.equal(writes,expected===201?1:0);
    assert.equal(body.success,expected===201);
    if(expected===503){assert.equal(body.retryable,true);assert.doesNotMatch(JSON.stringify(body),/private storage/);}
    if(expected===201) assert.equal(body.ticketId,123);
  }
  console.log('Mobile client route authorization: 6 outage, missing-session, CSRF and customer-scope cases passed');
}

// Private profile-photo support from the newer live ERP must survive mobile
// session-outage fixes without revealing a customer-selected ID or object key.
{
 const source=readFileSync('app/routes/api.client.me.tsx','utf8').replace(/^import .*;\n/gm,'').replace('export async function','async function');
 for(const [scenario,status] of [['valid',200],['missing',401],['outage',503],['no-key',404],['missing-object',404],['unsafe-mime',404]]){
  let reads=0,objects=0;
  const request=new Request('https://example.test/api/client/me?view=profile-photo&customerId=999');
  const session={customerId:42,name:'Synthetic',clientCode:'C42'};
  const env={DB:{prepare(sql){reads++;assert.equal(sql,'SELECT customer_photo_key FROM customers WHERE id=?');return {bind(id){assert.equal(id,42);return {first:async()=>({customer_photo_key:scenario==='no-key'?null:'synthetic/42'})}}}}},CUSTOMER_DOCUMENTS:{async get(key){objects++;assert.equal(key,'synthetic/42');return scenario==='missing-object'?null:{body:'fixture',httpMetadata:{contentType:scenario==='unsafe-mime'?'text/html':'image/png'}}}}};
  const loader=new Function('getClientSession',stripTypeScriptTypes(source)+'\nreturn loader;')(async(e,r,options)=>{assert.equal(e,env);assert.equal(r,request);assert.deepEqual(options,{throwOnError:true});if(scenario==='outage')throw Error('private fixture error');return scenario==='missing'?null:session;});
  const response=await loader({request,context:{cloudflare:{env}}});
  assert.equal(response.status,status);
  assert.equal(reads,!['missing','outage'].includes(scenario)?1:0);
  assert.equal(objects,!['missing','outage','no-key'].includes(scenario)?1:0);
  assert.equal(response.headers.get('Cache-Control'),'private, no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  assert.equal(response.headers.get('Cross-Origin-Resource-Policy'),'same-origin');
  if(status===200){assert.equal(response.headers.get('Content-Type'),'image/png');assert.equal(await response.text(),'fixture');}else assert.equal(await response.text(),'');
 }
 console.log('PASS private customer profile-photo session/ownership and MIME guards: 6 cases');
}
