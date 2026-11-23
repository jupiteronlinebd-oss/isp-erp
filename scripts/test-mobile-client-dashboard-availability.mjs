import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const route = readFileSync(new URL('../app/routes/api.mobile.client.tsx', import.meta.url), 'utf8');
const screen = readFileSync(new URL('../apps/mobile/src/app/client.tsx', import.meta.url), 'utf8');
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
    assert.equal(mixed.body.sectionAvailability[section], false);
    assert.deepEqual(mixed.body[section], []);
    assert.doesNotMatch(JSON.stringify(mixed.body), /private|must-not-return|D1 query unsuccessful/);
    for (const other of sections.filter(key => key !== section)) {
      assert.equal(mixed.body.sectionAvailability[other], true);
      assert.deepEqual(mixed.body[other], [{ id: other }]);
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

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE customers(id, name, client_code, pppoe_username, status, billing_status, monthly_bill, expire_date, package_id);
CREATE TABLE packages(id, name, speed_mbps, duration_days);
CREATE TABLE customer_connection_state(customer_id, last_checked_at, connection_status, status_source, offline_since);
INSERT INTO customers VALUES(42,'Example','42','fixture','active','paid',100,'2030-01-01',null);`);
const query = route.match(/\x60\n(\s*SELECT c\.id[\s\S]*?LIMIT 1)\n\s*\x60/)[1];
for (const [offset, status, expected] of [['-10 seconds','online','online'],['-10 seconds','offline','offline'],['-3 minutes','online','online'],['-10 minutes','offline','unknown'],['+1 minute','online','unknown'],['-10 seconds','invalid','unknown']]) {
  db.exec('DELETE FROM customer_connection_state');
  db.prepare("INSERT INTO customer_connection_state VALUES (42,datetime('now',?),?,'fixture',null)").run(offset,status);
  assert.equal(db.prepare(query).get(42).connection_status,expected);
}
db.exec('DELETE FROM customer_connection_state');
assert.equal(db.prepare(query).get(42).connection_status,'unknown');
const helpers = screen.slice(screen.indexOf('const sectionUncertain'),screen.indexOf('const asJson'));
const { freshConnection, sectionUncertain } = new Function(stripTypeScriptTypes(helpers)+'\nreturn {freshConnection,sectionUncertain};')();
const now = Date.parse('2026-11-23T12:00:00Z');
const status = (liveStatus,statusCheckedAt) => freshConnection({liveStatus,statusCheckedAt},now);
assert.equal(status('online','2026-11-23 11:57:00'),'online');
assert.equal(status('offline','2026-11-23T11:59:00+00:00'),'offline');
assert.equal(status('offline','2026-11-23T11:56:59Z'),undefined);
assert.equal(status('offline','2026-11-23T12:00:01Z'),undefined);
assert.equal(status('offline','not a timestamp'),undefined);
assert.equal(status('offline',null),undefined);
assert.equal(status('unknown','2026-11-23T11:59:00Z'),undefined);
assert.equal(sectionUncertain([],undefined),true);
assert.equal(sectionUncertain([],false),true);
assert.equal(sectionUncertain([],true),false);
assert.equal(sectionUncertain([{}],undefined),false);
assert.match(screen,/SignedInCustomer key=\{identity.customerCode/);
assert.match(screen,/sectionUncertain\(data.tickets,data.sectionAvailability\?\.tickets\)\?<UnavailableRecords/);

const post = screen.slice(screen.indexOf('  const createTicket='),screen.indexOf('  const signOut='));
const makePost = new Function('active','submittingTicket','subject','description','t','setSending','setNotice','apiRequest','asJson','setSubject','setDescription','load',post+'\nreturn createTicket;');
const events=[];
const active = {current:true}, submitting = {current:false};
const synth = makePost(active,submitting,'synthetic subject','synthetic description',x=>x,
  val=>events.push(['sending',val]),val=>events.push(['notice',val]),
  (...args)=>new Promise(resolve=>{queued.push({args,resolve});}),
  async response=>response.body,val=>events.push(['subject',val]),val=>events.push(['description',val]),()=>events.push(['reloaded']));
const queued=[];
const inFlight=synth();
await synth(); // no duplicate side effect
assert.equal(queued.length,1);
assert.deepEqual(queued[0].args,['/api/mobile/client',{method:'POST',body:'{"subject":"synthetic subject","description":"synthetic description"}'}]);
queued[0].resolve({status:500,body:{error:'Unexpected Server Error: private debug'}});
await inFlight;
assert.match(events.at(-1)[1],/Could not confirm/);
assert.doesNotMatch(JSON.stringify(events),/private debug|Unexpected Server Error/);
assert.equal(events.some(([kind])=>kind==='subject'||kind==='reloaded'),false);
const good=synth();
queued[1].resolve({status:201,body:{success:true,ticketId:431}});
await good;
assert.deepEqual(events.slice(-5),[['subject',''],['description',''],['notice','Support ticket #431 created.'],['reloaded'],['sending',false]]);
const afterLogout=synth();
active.current=false;
const length=events.length;
queued[2].resolve({status:201,body:{success:true,ticketId:432}});
await afterLogout;
assert.equal(events.length,length);

console.log('Mobile customer data: isolated D1 failures, legacy fallback, SQLite freshness and real submission-handler races passed');

const get = screen.slice(screen.indexOf('  const load=useCallback('),screen.indexOf('  useEffect(()=>{',screen.indexOf('  const load=useCallback(')));
const requestSequence={current:0};
const pending=[];
const result=[];
active.current=true;
const load = new Function('useCallback','active','requestSequence','setLoading','setError','apiRequest','asJson','setData','setNow',stripTypeScriptTypes(get)+'\nreturn load;')(
  f=>f,active,requestSequence,()=>{},val=>result.push(['error',val]),()=>new Promise(resolve=>pending.push(resolve)),
  async response=>response.body,val=>result.push(['data',val]),()=>{});
const old=load();
const newer=load();
pending[1]({ok:true,body:{success:true,tickets:[{id:2}]}});
await newer;
pending[0]({ok:true,body:{success:true,tickets:[{id:1}]}});
await old;
assert.deepEqual(result.filter(([kind])=>kind==='data'),[['data',{success:true,tickets:[{id:2}]}]]);
const previous=load();
const updates=result.length;
active.current=false;
pending[2]({ok:true,body:{success:true,tickets:[{id:3}]}});
await previous;
assert.equal(result.length,updates);
