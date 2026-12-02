// Exercise the complete Worker gate and real support route exports in isolation.
// Authentication returns synthetic sessions; database calls are recorded fixtures.
// No network, credentials, migrations or live devices are used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

let actor = null;
let routerEnabled = true;
const queries = [], delegated = [];
const unsupported = id => new Proxy({}, { get: (_, key) => () => { throw Error(`Unexpected dependency: ${id}.${String(key)}`); } });
const modules = new Map();
function compile(file, requireModule) {
  const source = fs.readFileSync(file, 'utf8').replaceAll('import.meta.env', '({MODE:"test",VITE_JUPITERBD_RELEASE_SHA:""})');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { fileName: file, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, { exports, require: requireModule, Response, Request, Headers, URL, URLSearchParams,
    crypto, TextEncoder, TextDecoder, Uint8Array, console, setTimeout, clearTimeout, atob, btoa }, { filename: file });
  return exports;
}
// Keep the production hasPermission and same-origin implementations. Session
// persistence is the boundary under test's only authentication fixture.
const auth = { ...compile('app/lib/auth.server.ts', unsupported), getStaffSession: async () => actor };
const realModules = new Set([
  'customer-branch-scope.server.ts', 'customer-router-support.server.ts',
  'support-assistant.server.ts', 'installation-identity.server.ts', 'payment-tenant-policy.server.ts',
]);
function load(file) {
  const absolute = path.resolve(file);
  if (modules.has(absolute)) return modules.get(absolute);
  const exports = compile(absolute, id => {
    if (id.endsWith('/auth.server')) return auth;
    if (id === 'react-router' || id === 'react' || id === 'react/jsx-runtime') return unsupported(id);
    const resolved = path.resolve(path.dirname(absolute), id + '.ts');
    if (realModules.has(path.basename(resolved))) return load(resolved);
    return unsupported(id);
  });
  modules.set(absolute, exports);
  return exports;
}
const support = load('app/routes/support.noc.tsx');
const api = load('app/routes/api.customer-router-support.ts');
const service = load('app/lib/customer-router-support.server.ts');
const { STAFF_CUSTOMER_SCOPE_SQL } = load('app/lib/customer-branch-scope.server.ts');

function statement(sql, values = []) {
  const record = method => { queries.push({ sql, values, method }); };
  return {
    bind(...next) { return statement(sql, next); },
    async first() {
      record('first');
      if (sql.includes('FROM customer_router_support_settings')) return { enabled: Number(routerEnabled) };
      if (sql.includes('FROM support_assistant_settings')) return { portal_enabled: 1, app_enabled: 1 };
      if (sql.includes('FROM enterprise_staff_scopes')) return null;
      throw Error('Unexpected fixture SELECT: ' + sql);
    },
    async all() {
      record('all');
      if (sql.includes('FROM support_assistant_messages m') && sql.includes('max(m.created_at)')) return { results: [{ id: 11, name: 'Synthetic customer', latest: '2026-12-02' }] };
      if (sql.includes('FROM tickets t') || sql.includes('FROM support_assistant_messages m')) return { results: [] };
      throw Error('Unexpected fixture list: ' + sql);
    },
    async run() {
      record('run');
      assert.match(sql, /^UPDATE tickets SET/);
      return { success: true, meta: { changes: 1 } };
    },
  };
}
const env = { DB: { prepare: statement }, PAYMENT_POLICY_MODE: 'owner_standalone' };
const context = { cloudflare: { env } };
const staff = permissions => ({ staffId: 19, name: 'Synthetic operator', role: 'staff', permissions });
const request = (pathname, method = 'GET', body) => new Request('https://erp.example.invalid' + pathname, {
  method, ...(method === 'GET' || method === 'HEAD' ? {} : { headers: { Origin: 'https://erp.example.invalid' }, body: new URLSearchParams(body || {}) }),
});
const args = req => ({ request: req, context, params: {} });
const forbidden = error => error instanceof Response && error.status === 403;

// The final framework dispatch is a fixture. Its real CPE access guard remains
// active, so passing the Worker does not bypass tenant or Branch/POP projection.
const worker = compile('workers/app.ts', id => {
  if (id.endsWith('/auth.server')) return auth;
  if (id.endsWith('/installation-guard.server')) return { installationGate: async () => null };
  if (id.endsWith('/hardware-permissions.server')) return { ensureScopeSchema: async () => {} };
  if (id.endsWith('/hardware-permissions')) return load('app/lib/hardware-permissions.ts');
  if (id === 'react-router') return { createRequestHandler: () => async (req, dispatchedContext) => {
    delegated.push({ path: new URL(req.url).pathname, method: req.method });
    assert.equal(new URL(req.url).pathname, '/api/customer-router-support');
    const access = await service.customerRouterSupportAccess(dispatchedContext.cloudflare.env, req);
    assert.equal(access.tenant, 'owner_standalone');
    assert.equal(access.allBranches, false);
    assert.equal(access.scopeSql, STAFF_CUSTOMER_SCOPE_SQL);
    assert.equal(JSON.stringify(access.scopeArgs), '[19]');
    return new Response(req.method === 'HEAD' ? null : 'synthetic route reached', { status: 200 });
  } };
  return unsupported(id);
}).default;
async function gate(permissions, pathname, method, status) {
  actor = permissions === null ? null : staff(permissions);
  queries.length = 0; delegated.length = 0;
  const response = await worker.fetch(request(pathname, method), env, { waitUntil() { throw Error('Unexpected background task'); } });
  assert.equal(response.status, status, `${method} ${pathname} with ${JSON.stringify(permissions)}`);
  assert.equal(delegated.length, status === 200 ? 1 : 0, 'Denied requests never reach the route');
  assert.equal(queries.length, 0, 'Gate and access checks do not read chat/router records');
}
for (const permissions of [['network.manage'], ['network.view']]) {
  for (const method of ['GET', 'HEAD']) await gate(permissions, '/api/customer-router-support', method, 200);
}
await gate(['network.manage'], '/api/customer-router-support', 'POST', 200);
for (const method of ['POST', 'PATCH', 'DELETE']) await gate(['network.view'], '/api/customer-router-support', method, 403);
for (const method of ['GET', 'HEAD', 'POST']) {
  await gate(['tickets.manage'], '/api/customer-router-support', method, 403);
  await gate(null, '/api/customer-router-support', method, 401);
}
await gate(['network.manage'], '/api/ip-management', 'GET', 403);
await gate(['network.manage'], '/api/customer-router-support/extra', 'GET', 403);
console.log('PASS actual Worker: exact GET/HEAD alternative, unchanged writes/neighbors, authentication and route scope.');

for (const permission of ['network.manage', 'network.view']) {
  actor = staff([permission]); routerEnabled = true;
  for (const query of ['?tab=routers&customer=11', '?customer=11']) {
    queries.length = 0;
    const result = await support.loader(args(request('/support/noc' + query)));
    assert.equal(result.tab, 'routers'); assert.equal(result.routerAvailable, true); assert.equal(result.chatAvailable, false);
    assert.equal(JSON.stringify([result.chats, result.tickets, result.messages]), '[[],[],[]]');
    assert.equal(queries.length, 1); assert.match(queries[0].sql, /FROM customer_router_support_settings/);
    assert.deepEqual(queries[0].values, ['owner_standalone']);
  }
  for (const op of ['reply', 'takeover', 'release', 'claim', 'close']) {
    queries.length = 0;
    await assert.rejects(() => support.action(args(request('/support/noc', 'POST', { op, id: '11', message: 'Synthetic fixture' }))), forbidden);
    assert.equal(queries.length, 0, 'Router-only permission cannot read or mutate any chat/ticket record');
  }
}
actor = staff(['tickets.manage']); queries.length = 0;
const chat = await support.loader(args(request('/support/noc?tab=routers&customer=11')));
assert.equal(chat.tab, 'chat'); assert.equal(chat.chatAvailable, true); assert.equal(chat.routerAvailable, false);
assert.equal(chat.chats.length, 1, 'The existing authorized conversation loader remains usable');
assert.ok(queries.every(query => !query.sql.includes('customer_router_support')));
for (const query of queries.filter(query => query.method === 'all')) {
  assert.ok(query.sql.includes(STAFF_CUSTOMER_SCOPE_SQL));
  assert.ok(query.values.includes('owner_standalone')); assert.ok(query.values.includes(actor.staffId));
}
queries.length = 0;
await assert.rejects(() => api.loader(args(request('/api/customer-router-support'))), forbidden);
await assert.rejects(() => api.action(args(new Request('https://erp.example.invalid/api/customer-router-support', {
  method: 'POST', headers: { Origin: 'https://erp.example.invalid', 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'preview' }),
}))), forbidden);
assert.equal(queries.length, 0, 'Direct CPE route rejects chat-only staff before reading router data');
const claim = await support.action(args(request('/support/noc', 'POST', { op: 'claim', id: '11' })));
assert.equal(claim.ok, true);
const write = queries.find(query => query.method === 'run');
assert.ok(write.sql.includes(STAFF_CUSTOMER_SCOPE_SQL)); assert.ok(write.values.includes('owner_standalone')); assert.ok(write.values.includes(actor.staffId));

actor = staff(['network.manage']); routerEnabled = false; queries.length = 0;
await assert.rejects(() => support.loader(args(request('/support/noc?tab=routers'))), error => error instanceof Response && error.status === 404);
assert.ok(queries.every(query => !query.sql.includes('support_assistant')));
actor = staff(['tickets.manage']); queries.length = 0;
const offChat = await support.loader(args(request('/support/noc?tab=routers')));
assert.equal(offChat.chatAvailable, true); assert.equal(offChat.routerAvailable, false);
console.log('PASS real Smart NOC loader/action: router-only chat isolation, chat-only CPE denial, scoped existing ticket actions and OFF gating.');
