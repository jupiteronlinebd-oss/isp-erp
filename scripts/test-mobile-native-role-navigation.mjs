// Native route, permission and read-adapter contracts; no credentials or production writes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import './test-mobile-auth-runtime.mjs';
import './test-mobile-storage-serial.mjs';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const read = path => readFileSync(path, 'utf8');
function loadTs(path, imports = {}, globals = {}) {
  const js = ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(js, { exports, require: id => {
    if (Object.hasOwn(imports, id)) return imports[id];
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, Response, Request, Headers, URL, URLSearchParams, console, setTimeout, clearTimeout, AbortController, ...globals });
  return exports;
}
const source = read('apps/mobile/src/app/index.tsx');
assert.match(source, /login\(\{identifier:\s*identifier\.trim\(\),password\}\)/);
assert.doesNotMatch(source, /setKind\(|setActorKind\(/);
assert.match(source, /canOpenStaffModule\(identity,item\)/);
assert.match(source, /router\.push\('\/attendance'\)/);
const openModule = source.split('const openModule=')[1].split('const openPasswordRecovery')[0];
assert.match(openModule, /pathname:'\/operations'/);
assert.doesNotMatch(openModule, /Linking|ERP_ORIGIN|window|openURL/);
assert.match(source, /'BTRC Reports':'বিটিআরসি রিপোর্ট'/);
assert.match(source, /'Open module →':'মডিউল খুলুন →'/);
assert.match(source, /onPress=\{openPasswordRecovery\}/);
assert.match(source, /recoveryOpen && <PasswordRecovery/);
assert.match(source, /onAlternativeRecovery=\{openAlternativeRecovery\}/);
const recovery = loadTs('apps/mobile/src/lib/staff-recovery.ts');
const recoveryCalls = [];
const mockRecovery = async (url, init) => { recoveryCalls.push({url,init}); return Response.json({ success: false, private: 'must-not-display' }, {status:503}); };
const recoveryOrigin = 'https://erp.example';
for (const email of ['', 'bad', 'no@domain', 'a'.repeat(250)+'@b.test']) {
  assert.equal(await recovery.requestStaffRecovery(email,{origin:recoveryOrigin,isWeb:false,send:mockRecovery}),'invalid');
}
assert.equal(recoveryCalls.length,0);
for(const isWeb of [false,true]){
  assert.equal(await recovery.requestStaffRecovery(' user@example.com ',{origin:recoveryOrigin,isWeb,send:mockRecovery}),'instructions');
  const {url,init}=recoveryCalls.at(-1);
  assert.equal(url,recoveryOrigin+'/api/password-reset/request');
  assert.equal(init.method,'POST');
  assert.equal(init.credentials,'omit');
  assert.equal(init.redirect,'error');
  assert.equal(init.headers.has('Authorization'),false);
  assert.equal(init.headers.has('Cookie'),false);
  assert.equal(init.headers.get('Origin'),isWeb?null:recoveryOrigin);
  assert.deepEqual(JSON.parse(init.body),{channel:'email',identity:'user@example.com'});
}
assert.equal(await recovery.requestStaffRecovery('user@example.com',{origin:recoveryOrigin,isWeb:false,send:async()=>{throw new Error('network');}}),'instructions');
assert.equal(recoveryCalls.length,2);

 // Simulated clocks and hung fetch: no real delay or network activity.
{
  let timeout, cleared = 0, delay, sent = 0, requestSignal;
  const bounded = loadTs('apps/mobile/src/lib/staff-recovery.ts', {}, {
    setTimeout: (cb, ms) => { timeout = cb; delay = ms; return 123; },
    clearTimeout: id => { assert.equal(id, 123); cleared++; },
  });
  const hung = (_url, init) => { sent++; requestSignal = init.signal; return new Promise(() => {}); };
  const first = bounded.requestStaffRecovery('user@example.com', {origin:recoveryOrigin,isWeb:false,send:hung});
  assert.equal(delay, 15000);
  assert.equal(sent, 1);
  timeout();
  assert.equal(await first, 'instructions');
  assert.equal(requestSignal.aborted, true);
  assert.equal(cleared, 1);
  const outside = new AbortController();
  const second = bounded.requestStaffRecovery('user@example.com', {origin:recoveryOrigin,isWeb:false,signal:outside.signal,send:hung});
  outside.abort();
  assert.equal(await second, 'instructions');
  assert.equal(requestSignal.aborted, true);
  assert.equal(cleared, 2);
  assert.equal(await bounded.requestStaffRecovery('user@example.com', {origin:recoveryOrigin,isWeb:false,signal:outside.signal,send:hung}), 'instructions');
  assert.equal(sent, 2);
  assert.equal(await bounded.requestStaffRecovery('user@example.com', {origin:recoveryOrigin,isWeb:true,send:async()=>Response.json({success:true})}), 'instructions');
  assert.equal(cleared, 3);
}
const modules = loadTs('apps/mobile/src/lib/staff-modules.ts');
const sessionPolicy = loadTs('apps/mobile/src/auth/staff-session-policy.ts');
for (const [status, body, expected] of [
  [401, null, true],
  [401, { error: 'Session expired' }, true],
  [403, { should_logout: true }, true],
  [403, { should_logout: false }, false],
  [403, { should_logout: 'true' }, false],
  [403, { error: 'Permission denied' }, false],
  [403, null, false],
  [400, { should_logout: true }, false],
  [500, { should_logout: true }, false],
  [503, { retryable: true }, false],
  [429, { error: 'Rate limited' }, false],
  [403, [], false],
  [200, { should_logout: true }, false],
]) assert.equal(sessionPolicy.shouldEndStaffSession(status, body), expected, 'Unexpected staff session revocation decision for HTTP ' + status);
assert.match(read('apps/mobile/src/auth/auth-context.tsx'), /if \(!shouldEndStaffSession\(response\.status, body\)\) return false;/);
assert.match(read('apps/mobile/src/auth/auth-context.tsx'), /typeof body\?\.error === 'string'/, 'A JSON null body must not prevent 401 session revocation');

const nativeAuth = read('apps/mobile/src/auth/auth-context.tsx');
assert.match(nativeAuth, /class SessionVerificationError extends Error/,
  'Restored identity failures must retain an explicit server revocation decision');
assert.match(nativeAuth, /shouldEndStaffSession\(response\.status, body\)/,
  'Identity restore must use the same strict 401/explicit 403 revocation policy');
assert.match(nativeAuth, /if \(error instanceof SessionVerificationError && error\.revoked\) \{\s*await clearMobileSession\(\);/,
  'Temporary server/network failures must not erase the secure stored token');
assert.match(nativeAuth, /body\?\.success !== true/,
  'A failed or missing identity payload must never grant native access');
assert.match(nativeAuth, /setIdentity\(null\);[\s\S]*?finally \{[\s\S]*?setLoading\(false\);/,
  'Unverified restored sessions must remain signed out until server acceptance');


// Post-login revalidation must never expose an unverified staff/customer identity.
// An explicitly revoked session clears secure storage; a transient outage must
// leave the identity null and must not silently redirect into another role.
const loginFlow = nativeAuth.split('const login = useCallback(')[1]?.split('const logout = useCallback(')[0];
assert.ok(loginFlow, 'Native login flow must remain present');
assert.match(loginFlow, /await saveMobileSession\(kind, body\.mobileToken\);/);
assert.match(loginFlow, /const revision = \+\+sessionRevision\.current;[\s\S]*?const response = await apiRequest\('\/api\/mobile\/unified-login'/,
  'A new sign-in must invalidate previous asynchronous auth transitions before sending credentials');
assert.match(loginFlow, /const verifiedIdentity = await loadIdentity\(kind\);\s*if \(revision !== sessionRevision\.current\) return;\s*setIdentity\(verifiedIdentity\);/,
  'Only successfully revalidated identities may enter an authenticated native route');
assert.match(loginFlow, /catch \(error\) \{\s*if \(revision !== sessionRevision\.current\) return;[\s\S]*?if \(error instanceof SessionVerificationError && error\.revoked\) \{\s*await clearMobileSession\(\);\s*if \(revision !== sessionRevision\.current\) return;\s*\}[\s\S]*?setIdentity\(null\);\s*throw error;/,
  'Failed post-login verification must keep identity null and clear stored credentials on revocation');
const restoreFlow = nativeAuth.split('const restore = useCallback(')[1]?.split('useEffect(() => { const timer')[0];
assert.ok(restoreFlow, 'Native session restoration flow must remain present');
assert.match(restoreFlow, /if \(kind\) \{\s*const verified = await loadIdentity\(kind\);[\s\S]*?setIdentity\(verified\);/,
  'A known saved staff actor must never be silently switched to a customer actor');
assert.match(restoreFlow, /setIdentity\(null\);[\s\S]*?finally \{[\s\S]*?setLoading\(false\);/,
  'Unverified restored sessions must remain inaccessible');
assert.match(restoreFlow, /if \(error instanceof SessionVerificationError && error\.revoked\) \{\s*setRetryOnForeground\(false\);\s*setIdentity\(null\);\s*setError\(error\.message\);\s*try \{\s*await clearMobileSession\(\);\s*\} catch \{[\s\S]*?revision === sessionRevision\.current[\s\S]*?Secure storage could not be cleared\.[\s\S]*?\}\s*if \(revision !== sessionRevision\.current\) return;/,
  'A confirmed revocation retires identity before attempting secure-storage deletion, reports deletion failure and fences stale restore');
assert.match(restoreFlow, /revision !== sessionRevision\.current/,
  'A previous restore must not clobber a new login or its saved token');
assert.match(nativeAuth, /if \(Platform\.OS === 'web' \|\| !retryOnForeground \|\| identity\) return;/,
  'Only unverified saved native sessions may retry on foreground');

const staff = (permissions, role = 'staff') => ({ kind: 'staff', role, permissions, staffId: 10, name: 'Fixture' });
const customer = { kind: 'client', role: 'client', permissions: ['*'], name: 'Fixture' };
const admin = staff(['*'], 'admin');
const find = modules.findStaffModule;
assert.equal(find('https://example.invalid'), undefined);
assert.equal(modules.canOpenStaffModule(customer, find('customers')), false);
assert.equal(modules.canOpenStaffModule(staff([]), find('customers')), false);
assert.equal(modules.canOpenStaffModule(staff(['customers.view']), find('customers')), true);
assert.equal(modules.canOpenStaffModule(staff(['customers.view']), find('support')), true);
assert.equal(modules.canOpenStaffModule(staff(['network.view']), find('network')), false);
assert.equal(modules.canOpenStaffModule(staff(['network.nms.view']), find('network')), true);
assert.equal(modules.canOpenStaffModule(staff(['hrm.view']), find('hrm')), false);
assert.equal(modules.canOpenStaffModule(staff(['hrm.attendance.self']), find('hrm')), true);
assert.equal(modules.canOpenStaffModule(staff(['audit.view']), find('reports')), false);
assert.equal(modules.canOpenStaffModule(staff(['billing.view']), find('reports')), true);
assert.equal(modules.canOpenStaffModule(staff(['*']), find('paymentSettings')), false, 'Organization-wide settings stay administrator-only');
for (const module of modules.STAFF_MODULES) assert.equal(modules.canOpenStaffModule(admin, module), true);
const query = { page: 2, query: ' A&B ', tab: 'payments', month: '', from: '', to: '' };
assert.match(modules.staffDataPath('customers', query), /^\/api\/customers\?/);
assert.equal(new URL(modules.staffDataPath('customers', query), 'https://example.invalid').searchParams.get('q'), 'A&B');
assert.match(modules.staffDataPath('billing', query), /^\/api\/payments\?/);
assert.equal(modules.staffDataPath('network', query), '/api/nms');
assert.equal(modules.staffDataPath('olt', query), '/api/nms');
assert.equal(new URL(modules.staffDataPath('reports', { ...query, tab: 'invalid' }), 'https://example.invalid').searchParams.get('report'), 'customers');
assert.equal(new URL(modules.staffDataPath('accounting', { ...query, tab: 'invalid' }), 'https://example.invalid').searchParams.get('view'), 'sessions');
for (const key of ['branches', 'btrc', 'paymentSettings']) assert.match(modules.staffDataPath(key, query), /^\/api\/mobile\/staff\?/);

let actor = null;
let called = [];
const bridge = loadTs('app/routes/api.mobile.staff.tsx', {
  '../lib/auth.server': { getStaffSession: async () => actor, hasPermission: (s, p) => s.permissions.includes('*') || s.permissions.includes(p) },
  './branches': { loader: async () => { called.push('branches'); return { branches: [{ id: 1, name: 'Branch', staff_secret: 'never-export' }], pops: [], staff: [{ email: 'private' }], scopes: [] }; } },
  './btrc-dis-report': { loader: async ({ request }) => { called.push('btrc'); assert.equal(new URL(request.url).searchParams.has('format'), false); return { month: '2026-10', months: [], rows: Array.from({ length: 28 }, (_, i) => ({ Sl: i + 1 })), headers: ['Sl'], sessionCount: 42, generatedAt: '2026-11-01' }; } },
  './settings-payments': { loader: async () => { called.push('payments'); return Response.json({ modes: [{ gateway: 'cash', settlement_mode: 'manual', api_key: 'never-export' }], merchants: [{ id: 1, provider: 'fixture', api_secret: 'never-export', encrypted_credentials: 'never-export' }], scopes: [], branches: [], pops: [], secret: 'never-export' }); } },
});
const invoke = query => bridge.loader({ request: new Request('https://erp.example/api/mobile/staff?' + query), context: { cloudflare: { env: {} } }, params: {} });
assert.equal((await invoke('module=branches')).status, 401);
actor = staff(['*']);
assert.equal((await invoke('module=branches')).status, 403);
assert.deepEqual(called, []);
actor = admin;
let response = await invoke('module=branches');
let body = await response.json();
assert.equal(body.branches[0].name, 'Branch');
assert.equal(body.staff, undefined);
assert.equal(body.branches[0].staff_secret, undefined);
response = await invoke('module=paymentSettings');
assert.doesNotMatch(await response.text(), /never-export|api_secret|encrypted_credentials|api_key/);
response = await invoke('module=btrc&page=2&month=2026-10&format=csv');
body = await response.json();
assert.equal(body.rows.length, 3);
assert.equal(body.rows[0].Sl, 26);
assert.equal(body.total, 28);
assert.equal(body.pages, 2);
assert.equal((await invoke('module=btrc&page=-1')).status, 400);
assert.equal((await invoke('module=invalid')).status, 400);
assert.equal(response.headers.get('Cache-Control'), 'no-store');
assert.match(read('app/routes.ts'), /route\("api\/mobile\/staff", "routes\/api.mobile.staff.tsx"\)/);
assert.doesNotMatch(read('apps/mobile/src/app/operations.tsx'), /WebView|Linking|openURL/);
assert.match(source, /if\(identity\?\.kind==='client'\)router\.replace\('\/client'\)/);
assert.match(read('apps/mobile/src/app/client.tsx'), /logout\(\)\.finally\(\(\)=>router\.replace\('\/'\)\)/);
const operations = loadTs('apps/mobile/src/app/operations.tsx', {
  'react/jsx-runtime': {}, 'expo-router': {}, react: {},
  'react-native': { StyleSheet: { create: value => value } },
  'react-native-safe-area-context': {}, '@/auth/auth-context': {},
  '@/lib/api': { apiRequest: () => { throw new Error('Unexpected live request'); } },
  '@/lib/staff-modules': modules,
  '@/components/mobile-shell': {}, '@/components/app-icon': {}, '@/lib/mobile-language': {},
  '@/components/mobile-menu-provider': {}, '@/lib/mobile-menu':loadTs('apps/mobile/src/lib/mobile-menu.ts',{'./staff-modules':modules}),
});
// Core staff lists must distinguish a real empty result from a corrupt response.
for (const endpoint of ['/api/customers?q=fixture', '/api/invoices', '/api/tickets', '/api/payments?page=2']) {
  const key = endpoint.startsWith('/api/payments') ? 'payments' : 'data';
  const valid = rows => ({ success: true, [key]: rows });
  assert.equal(operations.validateStaffListPayload(endpoint, valid([])), true);
  assert.equal(operations.validateStaffListPayload(endpoint, valid([{ id: 1 }, { id: 2, status: 'unknown' }])), true);
  assert.equal(operations.validateStaffListPayload(endpoint, { success: true }), false);
  for (const malformed of [null, {}, [null], ['row'], [{}], [{ id: 0 }], [{ id: '1' }], [{ id: 1.5 }], [{ id: 1 }, null]]) {
    assert.equal(operations.validateStaffListPayload(endpoint, valid(malformed)), false);
  }
  assert.equal(operations.validateStaffListPayload(endpoint, { success: false, [key]: [] }), false);
  assert.equal(operations.validateStaffListPayload(endpoint, { [key]: [] }), key === 'payments');
}
assert.equal(operations.validateStaffListPayload('/api/payments', { success: null, payments: [] }), false);
assert.equal(operations.validateStaffListPayload('/api/mobile/staff?module=btrc', { months: [] }), true);
const operationValidationSource = read('apps/mobile/src/app/operations.tsx');
assert.match(operationValidationSource, /if \(!validateStaffListPayload\(path, result\)\) throw new Error/);
assert.match(operationValidationSource, /if \(!validateStaffListPayload\('\/api\/customers', data\)\) throw new Error/);
// Exercise the real transpiled route wrapper with a simulated React hook slot.
// No component effects, network requests or private records are executed.
{
  let actor = { ...admin, staffId: 7 };
  let loading = false;
  let params = { module: 'billing' };
  let slot;
  const element = (type, props, key) => ({ type, props, key });
  const route = loadTs('apps/mobile/src/app/operations.tsx', {
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'expo-router': { useLocalSearchParams: () => params, router: {} },
    react: { useState: initial => { if (slot === undefined) slot = initial; return [slot, next => { slot = next; }]; } },
    'react-native': { StyleSheet: { create: value => value }, ActivityIndicator: 'spinner', Text: 'text', Pressable: 'button' },
    'react-native-safe-area-context': { SafeAreaView: 'safe' },
    '@/auth/auth-context': { useAuth: () => ({ identity: actor, loading }) },
    '@/lib/api': { apiRequest: () => { throw new Error('Unexpected live request'); } },
    '@/lib/staff-modules': modules,
    '@/components/mobile-shell': {}, '@/components/app-icon': {}, '@/lib/mobile-language': { useMobileLanguage: () => ({ language: 'en' }) },
    '@/components/mobile-menu-provider': {}, '@/lib/mobile-menu': loadTs('apps/mobile/src/lib/mobile-menu.ts', { './staff-modules': modules }),
  }).default;
  const first = route();
  assert.equal(typeof first.type, 'function');
  assert.equal(first.props.identity, actor);
  assert.equal(route().key, first.key, 'Same verified identity preserves the mounted list');
  actor = { ...actor }; // Fresh same-ID identity, including another installation.
  assert.equal(route(), null, 'Identity transition renders no private list');
  const second = route();
  assert.notEqual(second.key, first.key);
  assert.equal(second.props.identity, actor);
  assert.equal(route().key, second.key);
  actor = { ...staff(['payments.view']), staffId: 7 };
  assert.equal(route(), null);
  const limited = route();
  assert.equal(typeof limited.type, 'function');
  assert.notEqual(limited.key, second.key, 'Permission change retires the old selected tab/editor');
  params = { module: 'billing', tab: 'payments' };
  assert.notEqual(route().key, limited.key, 'Explicit route tab changes still remount');
  actor = null;
  assert.equal(route(), null);
  assert.equal(route().type, 'safe');
  actor = { ...admin, staffId: 7 };
  assert.equal(route(), null);
  const signedIn = route();
  assert.notEqual(signedIn.key, first.key, 'Returning same-ID login never restores the old list');
  assert.notEqual(signedIn.key, second.key);
  loading = true;
  assert.equal(route().type, 'safe');
  loading = false;
  actor = { ...staff([]), staffId: 7 };
  assert.equal(route(), null);
  assert.equal(route().type, 'safe', 'Unpermitted actor cannot mount a private list');
}
const createInput = { kind: 'create', customerId: 7, subject: ' Test issue ', description: ' Test details ', priority: 'high' };
const writes = [];
const submitSupport = operations.createSupportSubmitter(async (path, init) => {
  writes.push({ path, method: init.method, body: JSON.parse(init.body) });
  return Response.json({ success: true, message: 'saved' });
});
await assert.rejects(submitSupport(staff(['*']), createInput), error => error.status === 403);
await assert.rejects(submitSupport(customer, createInput), error => error.status === 403);
assert.equal(writes.length, 0, 'Non-admin attempts must not send a request');
await assert.rejects(submitSupport(admin, { ...createInput, customerId: 0 }), error => error.status === 400);
await assert.rejects(submitSupport(admin, { ...createInput, subject: ' ' }), error => error.status === 400);
await assert.rejects(submitSupport(admin, { ...createInput, priority: 'unknown' }), error => error.status === 400);
assert.equal(writes.length, 0);
await submitSupport(admin, createInput);
assert.deepEqual(writes[0], { path: '/api/tickets-new', method: 'POST', body: { customer_id: 7, subject: 'Test issue', description: 'Test details', priority: 'high' } });
await submitSupport(admin, { kind: 'status', ticketId: 12, status: 'resolved', assigned_to: 999 });
assert.deepEqual(writes[1], { path: '/api/tickets-update', method: 'POST', body: { ticket_id: 12, status: 'resolved' } });
await assert.rejects(submitSupport(admin, { kind: 'status', ticketId: 12, status: 'deleted' }), error => error.status === 400);
let complete;
let concurrentWrites = 0;
const locked = operations.createSupportSubmitter(() => { concurrentWrites++; return new Promise(resolve => { complete = resolve; }); });
const saving = locked(admin, createInput);
await assert.rejects(locked(admin, createInput), error => error.status === 409);
assert.equal(concurrentWrites, 1, 'Double tap must make one request');
complete(Response.json({ success: true }));
await saving;
const expired = operations.createSupportSubmitter(async () => Response.json({ success: false, message: 'Session expired' }, { status: 401 }));
await assert.rejects(expired(admin, createInput), error => error.status === 401 && error.uncertain === false);
const offline = operations.createSupportSubmitter(async () => { throw new Error('Connection lost'); });
await assert.rejects(offline(admin, createInput), error => error.uncertain === true);
const malformed = operations.createSupportSubmitter(async () => new Response('invalid response', { status: 200 }));
await assert.rejects(malformed(admin, createInput), error => error.uncertain === true);
const operationsSource = read('apps/mobile/src/app/operations.tsx');
assert.match(operationsSource, /const canManageSupport = module.key === 'support' && isStaffAdministrator\(identity\)/);
assert.match(operationsSource, /if \(saveInFlight.current \|\| busy \|\| uncertain \|\| expired \|\| !review\) return/);
assert.match(operationsSource, /canManageSupport \? ticket =>/);
// The native customer dashboard must not publish stale refresh responses or duplicate tickets.
const clientSource = read('apps/mobile/src/app/client.tsx');
assert.match(clientSource, /const requestSequence=useRef\(0\)/);
assert.match(clientSource, /const requestId=\+\+requestSequence\.current/);
// Successful refresh now updates both data and observation time in one guarded block.
assert.match(clientSource, /if\(requestId===requestSequence\.current\)\{setData\(body as Dashboard\);setNow\(Date\.now\(\)\);\}/);
for (const setter of ['setError', 'setLoading']) {
  assert.match(clientSource, new RegExp('if\\(requestId===requestSequence\\.current\\)' + setter + '\\('));
}
assert.match(clientSource, /clearTimeout\(timer\);requestSequence\.current\+\+/);
assert.match(clientSource, /const submittingTicket=useRef\(false\)/);
assert.match(clientSource, /if\(submittingTicket\.current\)return/);
assert.match(clientSource, /submittingTicket\.current=true;setSending\(true\)/);
assert.match(clientSource, /finally\{submittingTicket\.current=false;setSending\(false\);\}/);
console.log('Native customer refresh ordering, unmount cancellation and ticket double-tap lock passed');

// Render the route wrapper with controlled identities. The inner component
// must not mount (and thus cannot read customer data) for unauthorized actors.
// React's keyed reconciliation remounts all inner state when the verified
// identity changes, even when two tenant-local customer codes are identical.
let routeIdentity = null, routeState, routeRerender = false;
const customerElement = (type, props, key) => ({ type, props, key });
const customerRoute = loadTs('apps/mobile/src/app/client.tsx', {
  'react': {useState(initial){if(routeState===undefined)routeState=initial;return [routeState,next=>{routeState=next;routeRerender=true;}];}},
  'react/jsx-runtime': { jsx: customerElement, jsxs: customerElement },
  'react-native': { SafeAreaView: 'SafeAreaView', View: 'View', Text: 'Text', Pressable: 'Pressable', StyleSheet: { create: styles => styles } },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  'expo-router': { router: { replace() {} } },
  '@/auth/auth-context': { useAuth: () => ({ identity: routeIdentity, logout: async () => {} }) },
  '@/lib/api': { apiRequest: () => { throw new Error('Route wrapper must not request customer data'); } },
  '@/components/brand': {},
  '@/components/app-icon': {},
  '@/lib/mobile-language': { useMobileLanguage: () => ({ language: 'en' }) },
}).default;
const renderCustomer=()=>{
  routeRerender=false;
  const element=customerRoute();
  if(!routeRerender)return element;
  assert.equal(element,null,'Transition must not render private content');
  routeRerender=false;
  const current=customerRoute();
  assert.equal(routeRerender,false,'Identity update stabilizes after one rerender');
  return current;
};
for (const unauthorized of [null, staff(['*']), { kind: 'client', name: 'Missing code' }]) {
  routeIdentity = unauthorized;
  assert.equal(renderCustomer().type, 'SafeAreaView', 'Unverified customer must not mount dashboard');
}
routeIdentity = { kind: 'client', name: 'Customer A', customerCode: 'A' };
const firstActor=routeIdentity;
const firstCustomer = renderCustomer();
assert.equal(typeof firstCustomer.type, 'function');
assert.equal(firstCustomer.props.identity, routeIdentity);
assert.equal(renderCustomer().key,firstCustomer.key,'Same login preserves dashboard state');
routeIdentity = { kind: 'client', name: 'Customer B', customerCode: 'B' };
const nextCustomer = renderCustomer();
assert.equal(nextCustomer.type, firstCustomer.type);
assert.notEqual(nextCustomer.key, firstCustomer.key, 'Account switch must remount private dashboard state');
routeIdentity = { kind: 'client', name: 'Same code, new login', customerCode: 'B' };
const sameCode=renderCustomer();
assert.notEqual(sameCode.key,nextCustomer.key,'A new verified actor with the same code must remount');
assert.equal(sameCode.props.identity,routeIdentity);
routeIdentity=null;
assert.equal(renderCustomer().type,'SafeAreaView','Logout must unmount private dashboard state');
routeIdentity=firstActor;
assert.notEqual(renderCustomer().key,firstCustomer.key,'Reusing an old identity object after logout must not restore its dashboard');
assert.match(clientSource, /if\(!active\.current\)return;const requestId/);
assert.match(clientSource, /active\.current=false;clearTimeout\(timer\);requestSequence\.current\+\+/);
assert.match(clientSource, /await asJson\(r\);if\(!active\.current\|\|requestId!==requestSequence\.current\)return;if\(!r\.ok/);
assert.match(clientSource, /if\(\(r\.status===401\|\|r\.status===403\)&&requestId===requestSequence\.current\)setData\(null\)/);
console.log('Customer account route isolation and authorization-loss guards passed');

// Execute the real refresh callback with controlled promises. No live requests.
// It must ignore old success/authorization errors and a response after cleanup.
{
  const start=clientSource.indexOf('const load=useCallback(');
  const end=clientSource.indexOf('\n  useEffect(',start);
  assert.ok(start>=0 && end>start);
  const code=ts.transpileModule(clientSource.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const active={current:true},requestSequence={current:0},pending=[],events=[];
  const load=vm.runInNewContext(code+'\nload;',{
    active,requestSequence,useCallback:fn=>fn,
    setData:v=>events.push(['data',v]),setNow:v=>events.push(['now',v]),
    setLoading:v=>events.push(['loading',v]),setError:v=>events.push(['error',v]),
    apiRequest:path=>{assert.equal(path,'/api/mobile/client');return new Promise(resolve=>pending.push(resolve));},
    asJson:async response=>response.body,
  });
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const success=label=>({ok:true,status:200,body:{success:true,label}});
  load();load();
  pending[1](success('new'));await flush();
  assert.equal(events.filter(e=>e[0]==='data').at(-1)[1].label,'new');
  assert.equal(events.filter(e=>e[0]==='now').length,1);
  const beforeOld=events.length;
  pending[0]({ok:false,status:401,body:{success:false,error:'old session'}});await flush();
  assert.equal(events.length,beforeOld,'A stale authorization error must not clear new data');
  load();load();
  pending[3](success('newer'));await flush();
  const beforeSuccess=events.length;
  pending[2](success('stale'));await flush();
  assert.equal(events.length,beforeSuccess,'A stale successful refresh must not overwrite data or observation time');
  load();active.current=false;requestSequence.current++;
  const beforeUnmount=events.length;
  pending[4](success('unmounted'));await flush();
  assert.equal(events.length,beforeUnmount,'Unmounted refresh must not publish state');
  load();assert.equal(pending.length,5,'Unmounted callback must not send a request');
  active.current=true;load();
  pending[5]({ok:false,status:403,body:{success:false,error:'revoked'}});await flush();
  assert.equal(events.filter(e=>e[0]==='data').at(-1)[1],null,'Current authorization loss must clear private data');
  assert.equal(events.filter(e=>e[0]==='error').at(-1)[1],'revoked');
  assert.equal(events.filter(e=>e[0]==='loading').at(-1)[1],false);
  console.log('PASS actual native customer callback: latest response only, stale 401 and success ignored, unmount, current 403 data clearance');
}


console.log('Native Support create/status validation, review gate, role policy, double-tap lock and expired/uncertain handling passed');
console.log('Native modules, role navigation, read adapter authorization and credential allowlists passed');

// The home dashboard reads only permitted APIs and distinguishes unavailable data
// from real zeroes. Fixtures exercise the API shapes without live ERP requests.
const dashboardApi = loadTs('apps/mobile/src/lib/staff-dashboard.ts', { './staff-modules': modules });
const plainDashboard = value => JSON.parse(JSON.stringify(value));
const dashboardPaths = identity => plainDashboard(dashboardApi.dashboardReads(identity)).map(read => read.path);
for (const identity of [null, customer, staff([]), staff(['support.view', 'network.view'])]) {
  assert.deepEqual(dashboardPaths(identity), [], 'Unrelated permissions and customer sessions must not read staff dashboards');
  let reads = 0;
  const snapshot = await dashboardApi.loadStaffDashboard(identity, async () => { reads++; throw new Error('Unexpected request'); });
  assert.equal(reads, 0);
  for (const key of ['counts', 'collections', 'invoices', 'tickets']) assert.equal(snapshot[key], null);
  assert.equal(snapshot.errors.length, 0);
}
for (const [permission, path] of [
  ['dashboard.view', '/api/dashboard'],
  ['payments.view', '/api/payments?page=1'],
  ['billing.view', '/api/invoices'],
  ['customers.view', '/api/tickets'],
]) assert.deepEqual(dashboardPaths(staff([permission])), [path], `${permission} must not imply access to another module`);
const allDashboardPaths = ['/api/dashboard', '/api/payments?page=1', '/api/invoices', '/api/tickets'];
assert.deepEqual(dashboardPaths(admin), allDashboardPaths);
assert.deepEqual(dashboardPaths(staff(['*'], 'super_admin')), allDashboardPaths);

for (const value of [null, undefined, '', '   ', false, true, [], [7], {}, 'unknown', -1, '-2', NaN, Infinity]) {
  assert.equal(dashboardApi.dashboardNumber(value), null, 'Absent, malformed or negative readings must not become measured zeroes');
}
assert.equal(dashboardApi.dashboardNumber(0), 0);
assert.equal(dashboardApi.dashboardNumber('0'), 0);
assert.equal(dashboardApi.dashboardNumber('1250.50'), 1250.5);

const dashboardFixtures = {
  '/api/dashboard': { success: true, data: { customers: 72, activeCustomers: 41, invoices: 5000, unpaidInvoices: null } },
  // This existing endpoint intentionally has no `success` field; summary is
  // today's completed collection, while payments is merely the returned page.
  '/api/payments?page=1': { payments: [{ amount: 99 }], summary: { transactions: 2, collected: 1250.5 }, total: 45 },
  '/api/invoices': { success: true, data: [
    { id: 1, status: 'paid' }, { id: 2, status: 'PAID' }, { id: 3, status: 'unpaid' },
    { id: 4, status: 'partial' }, { id: 5, status: 'overdue' }, { id: 6, status: 'cancelled' },
    { id: 7, status: 'new-status' }, { id: 8 },
  ] },
  '/api/tickets': { success: true, data: [{ id: 2, status: 'in_progress' }, { id: 3, status: 'closed' }] },
};
const dashboardCalls = [];
const beforeDashboardLoad = Date.now();
const loadedDashboard = await dashboardApi.loadStaffDashboard(admin, async path => {
  dashboardCalls.push(path);
  assert.ok(Object.hasOwn(dashboardFixtures, path), `Unexpected dashboard path: ${path}`);
  return Response.json(dashboardFixtures[path]);
});
assert.deepEqual(dashboardCalls.sort(), [...allDashboardPaths].sort());
assert.equal(loadedDashboard.counts.activeCustomers, 41, 'Use the real API activeCustomers key');
assert.equal(dashboardApi.dashboardNumber(loadedDashboard.counts.unpaidInvoices), null);
assert.equal(loadedDashboard.collections.collected, 1250.5, 'Collection amount comes from summary, never a sum of the first page');
assert.equal(loadedDashboard.collections.transactions, 2);
assert.equal(loadedDashboard.tickets.length, 2);
assert.equal(loadedDashboard.errors.length, 0);
assert.ok(loadedDashboard.refreshedAt >= beforeDashboardLoad && loadedDashboard.refreshedAt <= Date.now());
const invoiceSubset = dashboardApi.invoiceStatusCounts(loadedDashboard.invoices);
assert.deepEqual(plainDashboard(invoiceSubset), { paid: 2, unpaid: 1, partial: 1, overdue: 1, cancelled: 1, unknown: 2 });
assert.equal(Object.values(invoiceSubset).reduce((total, count) => total + count, 0), loadedDashboard.invoices.length, 'Invoice chart describes only loaded records, not the global invoice count');
assert.notEqual(loadedDashboard.invoices.length, loadedDashboard.counts.invoices);
assert.equal(dashboardApi.invoiceStatusCounts(null), null);
assert.equal(Object.values(dashboardApi.invoiceStatusCounts([])).reduce((total, count) => total + count, 0), 0);

const failedDashboard = await dashboardApi.loadStaffDashboard(admin, async path => {
  if (path === '/api/dashboard') throw new Error('Network unavailable');
  if (path === '/api/payments?page=1') return Response.json({ summary: { collected: 0 } }, { status: 503 });
  if (path === '/api/invoices') return Response.json({ success: false, data: [] });
  return new Response('not JSON', { status: 200 });
});
for (const key of ['counts', 'collections', 'invoices', 'tickets']) assert.equal(failedDashboard[key], null, 'Failed reads must remain unavailable');
assert.deepEqual(Array.from(failedDashboard.errors).sort(), ['collections', 'counts', 'invoices', 'tickets']);
for (const body of [null, [], 'wrong body', { success: true, data: {} }]) {
  const malformedDashboard = await dashboardApi.loadStaffDashboard(staff(['billing.view']), async () => Response.json(body));
  assert.equal(malformedDashboard.invoices, null);
  assert.deepEqual(Array.from(malformedDashboard.errors), ['invoices']);
}
// Reject corrupted list payloads rather than silently filtering to false zeroes.
for (const [permission, key] of [['billing.view', 'invoices'], ['customers.view', 'tickets']]) {
  for (const data of [[null], [false], [[]], [{}], [{id: 0}], [{id: -1}], [{id: 1.5}], [{id: '1'}], [{id: 1, status: 'paid'}, null]]) {
    const bad = await dashboardApi.loadStaffDashboard(staff([permission]), async () => Response.json({success:true,data}));
    assert.equal(bad[key], null, `${key} malformed or mixed list must be unavailable`);
    assert.deepEqual(Array.from(bad.errors), [key]);
  }
  for (const data of [[], [{id: 1, status: 'unknown'}]]) {
    const good = await dashboardApi.loadStaffDashboard(staff([permission]), async () => Response.json({success:true,data}));
    assert.deepEqual(plainDashboard(good[key]), data);
    assert.deepEqual(Array.from(good.errors), []);
  }
}
// An HTTP 200 alone is not an application-level success receipt.
for (const [permission, key, payload] of [
  ['dashboard.view', 'counts', {data:{customers:0}}],
  ['payments.view', 'collections', {summary:{collected:0}}],
  ['billing.view', 'invoices', {data:[]}],
  ['customers.view', 'tickets', {data:[]}],
]) {
  for (const flag of [undefined, null, false, 0, 1, 'true', {}, [], true]) {
    const body = {...payload};
    if (flag !== undefined) body.success = flag;
    const snapshot = await dashboardApi.loadStaffDashboard(staff([permission]), async () => Response.json(body));
    const valid = flag === true || (flag === undefined && key === 'collections');
    assert.equal(snapshot[key] !== null, valid, `${key} must honor its endpoint success contract`);
    assert.deepEqual(Array.from(snapshot.errors), valid ? [] : [key]);
  }
}
const partialDashboard = await dashboardApi.loadStaffDashboard(staff(['dashboard.view', 'billing.view']), async path =>
  path === '/api/dashboard'
    ? Response.json({ success: false }, { status: 403 })
    : Response.json({ success: true, data: [] }));
assert.equal(partialDashboard.counts, null);
assert.deepEqual(plainDashboard(partialDashboard.invoices), [], 'One failed module must not discard an independently successful empty result');
assert.deepEqual(Array.from(partialDashboard.errors), ['counts']);
console.log('Staff dashboard permission boundaries, unavailable readings, API shapes, invoice subsets and isolated failures passed');
