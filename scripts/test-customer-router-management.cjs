const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
function compile(file, deps = {}) {
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    reportDiagnostics: true, fileName: file, compilerOptions: { target: 9, module: 1, jsx: 4 },
  });
  assert.deepEqual(diagnostics, []);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(mod, mod.exports, name => deps[name]);
  return mod.exports;
}
const db = new DatabaseSync(':memory:');
db.exec(`
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
INSERT INTO settings VALUES ('unrelated_setting','unchanged');
CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INT,mikrotik_router_id INT,username TEXT,archived_at TEXT,protocol_type TEXT);
INSERT INTO customers VALUES(10,1,50,'demo-user',NULL,'pppoe');
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INT);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INT,branch_id INT,pop_id INT);
INSERT INTO erp_mikrotik_routers VALUES(50,1,77,78),(51,1,77,78);
CREATE TABLE staff_branch_scopes(staff_id INT,branch_id INT,pop_id INT);
INSERT INTO staff_branch_scopes VALUES(2,77,78),(3,77,79);
CREATE TABLE customer_network_devices(customer_id INT,router_id INT,status TEXT);
CREATE TABLE nms_audit_logs(actor_staff_id INT,action TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
`);
const adapter = { prepare(sql) { return { bind(...params) { return {
  first() { return db.prepare(sql).get(...params); },
  run() { return db.prepare(sql).run(...params); },
}; } }; }, async batch(args) {
  db.exec('BEGIN');
  try { const result = args.map(statement => statement.run()); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
} };
let state = 'live', ip = '192.0.2.8', availability = true, changeDuring = false;
const scopeSql = `EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))`;
const service = compile('app/lib/customer-router-management.server.ts', {
  './customer-branch-scope.server': { STAFF_CUSTOMER_SCOPE_SQL: scopeSql },
  './online-client-monitoring.server': { 
    async loadClientNetworkObservations(_db, ids, _scope, allocated) {
      assert.equal(allocated,false);
      if (changeDuring) db.exec("UPDATE customers SET username='late-change' WHERE id=10");
      return { observations: new Map([[ids[0], { ip_state: state, live_pppoe_ip: ip }]]), availability: { sessions: availability } };
    },
  },
});
const ops = ['customers.view','network.nms.view'];
const actors = {
  admin: { staffId: 1, role: 'admin', permissions: ['*'] },
  staff: { staffId: 2, role: 'staff', permissions: ops },
  outside: { staffId: 3, role: 'staff', permissions: ['*'] },
  billing: { staffId: 2, role: 'staff', permissions: ['customers.view'] },
};
const route = compile('app/routes/api.mobile.customer-router-management.ts', {
  '../lib/auth.server': {
    getStaffSession(_env, request, touch, options) {
      assert.equal(touch, false); assert.equal(options.throwOnError, true);
      return actors[request.headers.get('X-Actor')] || null;
    },
    hasPermission(actor, permission) { return actor.permissions.includes('*') || actor.permissions.includes(permission); },
    isSameOrigin(request) { return request.headers.get('Origin') === new URL(request.url).origin; },
  },
  '../lib/customer-router-management.server': service,
});
const url = 'https://managed-router.example/login';
const env = { DB: adapter, CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST: url };
const base = 'https://erp.example/api/mobile/customer-router-management/10';
const params = { customerId: '10' };
function call(method, actor, data, observedIp = ip, origin = 'https://erp.example') {
  const request = new Request(base, { method, headers: {
    'X-Actor': actor, 'X-Jupiter-Observed-IP': observedIp, Origin: origin, 'Content-Type': 'application/json',
  }, body: data === undefined ? undefined : JSON.stringify(data) });
  return route[method === 'POST' ? 'action' : 'loader']({ request, context: { cloudflare: { env } }, params });
}
const register = value => ({ operation: 'register', observedIp: ip, url: value });

async function checkNative() {
  const refs = []; let at = 0, deps, cleanup;
  const react = {
    useRef(value) { const i = at++; return refs[i] || (refs[i] = { current: value }); },
    useState(value) { return [value, () => {}]; },
    useLayoutEffect(fn, next) { if (!deps || next.some((v,i)=>v!==deps[i])) { cleanup?.(); cleanup=fn(); deps=next; } },
  };
  const node = (name, props) => ({ name, props });
  const taps = [], opened = [], pending = [];
  const native = compile('apps/mobile/src/components/customer-router-management-link.tsx', {
    'react': react, 'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Platform: { OS: 'android' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-web-browser': { openBrowserAsync(...args) { opened.push(args); return Promise.resolve(); } },
    '../lib/api': { apiRequest(...args) { taps.push(args); return new Promise(resolve => pending.push(resolve)); } },
  });
  function render(remoteIp, valid = true) {
    at = 0; return native.CustomerRouterManagementLink({ customerId: 10, remoteIp, ipState: valid ? 'live' : 'stale', authorized: true });
  }
  const nextTick = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(render(ip, false).name, 'Text');
  const initial = render(ip);
  assert.deepEqual(taps, []);
  initial.props.children[0].props.onPress();
  assert.deepEqual(taps, [['/api/mobile/customer-router-management/10',{headers:{'X-Jupiter-Observed-IP': ip}}]]);
  pending.shift()({ok:true,json:async()=>({url})});
  await nextTick();
  assert.deepEqual(opened, [[url]]);
  initial.props.children[0].props.onPress();
  render('192.0.2.99');
  pending.shift()({ok:true,json:async()=>({url})});
  await nextTick();
  assert.deepEqual(opened, [[url]], 'A superseded IP must not open the old destination');
  cleanup();
}

(async () => {
  await checkNative();
  assert.equal((await call('GET', 'anon')).status, 401);
  assert.equal((await call('GET', 'billing')).status, 403);
  assert.equal((await call('GET', 'staff')).status, 404);
  assert.equal((await call('POST', 'staff', register(url))).status, 403);
  assert.equal((await call('POST', 'admin', register(url), ip, 'https://other.example')).status, 403);
  for (const bad of ['http://managed-router.example/login','https://u:p@managed-router.example/login',
    url + '?user=admin',url + '#auth','https://managed-router.example:0443/login',
    'https://managed-router.example/a/../login','https://managed-router.example//login',
    'https://managed-router.example/%6cogin','https://192.0.2.8/','https://erp.example/login',
    'https://managed-router.example/elsewhere','https://other.example/login']) {
    assert.equal((await call('POST', 'admin', register(bad))).status, 400, bad);
  }
  assert.equal(service.allowedTarget(url,'*\n'+url,base),null);
  assert.equal((await call('POST','admin',{ ...register(url), observedIp: '192.0.2.9' })).status,404);
  changeDuring = true;
  assert.equal((await call('POST','admin',register(url))).status,404);
  changeDuring = false;
  db.exec("UPDATE customers SET username='demo-user' WHERE id=10");
  db.exec("CREATE TRIGGER reject_registration BEFORE INSERT ON nms_audit_logs BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  assert.equal((await call('POST','admin',register(url))).status,503);
  assert.equal((await call('GET','staff')).status,404);
  db.exec('DROP TRIGGER reject_registration');
  assert.equal((await call('POST','admin',register(url))).status,200);
  const audit = db.prepare('SELECT * FROM nms_audit_logs').get();
  assert.equal(audit.action,'customer_router_management_registered');
  assert.equal(JSON.stringify(audit).includes(ip),false);
  const good = await call('GET','staff');
  assert.equal(good.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(await good.json(),{url});
  assert.equal((await call('GET','outside')).status,404);
  assert.equal((await call('GET','staff',undefined,'192.0.2.9')).status,404);
  for (const status of ['stale','offline','ambiguous','unavailable','waiting']) {
    state=status; assert.equal((await call('GET','staff')).status,404);
  }
  state='live'; availability=false; assert.equal((await call('GET','staff')).status,404); availability=true;
  db.exec('UPDATE customers SET mikrotik_router_id=51 WHERE id=10');
  assert.equal((await call('GET','staff')).status,404);
  db.exec('UPDATE customers SET mikrotik_router_id=50 WHERE id=10');
  ip='192.0.2.9'; assert.equal((await call('GET','staff')).status,404); ip='192.0.2.8';
  delete env.CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST;
  assert.equal((await call('GET','staff')).status,404);
  assert.equal((await call('POST','admin',{operation:'revoke'})).status,200);
  env.CUSTOMER_ROUTER_MANAGEMENT_HTTPS_ALLOWLIST=url;
  assert.equal((await call('GET','staff')).status,404);
  assert.equal(db.prepare('SELECT count(*) n FROM nms_audit_logs').get().n,2);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='unrelated_setting'").get().value,'unchanged');
  console.log('PASS: exact HTTPS allowlist, admin registration and audit rollback, scoped lookup, fresh matched observation, and fail-closed revocation');
})().catch(e=>{console.error(e);process.exitCode=1});
