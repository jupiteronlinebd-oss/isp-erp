// Native route, permission and read-adapter contracts; no credentials or production writes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const read = path => readFileSync(path, 'utf8');
function loadTs(path, imports = {}, globals = {}) {
  const js = ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(js, { exports, require: id => {
    if (Object.hasOwn(imports, id)) return imports[id];
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, Response, Request, URL, URLSearchParams, console, setTimeout, clearTimeout, ...globals });
  return exports;
}
// Exact native bridge: mock permissions and native storage only, never request
// actual permission or submit receipt evidence. Late completion cannot reopen
// capture after a stop or after its enrollment view is invalidated.
const deferMfs=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function mfsFenceFixture(){
  let active=false,starts=0,permission=deferMfs(),dialog=deferMfs(),nativeStarted=deferMfs(),completion=null,failStop=false;
  const native={
    available:async()=>true,enabled:async()=>active,
    start:async()=>{starts++;nativeStarted.resolve();if(completion)await completion.promise;active=true;return true;},
    stop:async()=>{if(failStop)return false;active=false;return true;},
  };
  const x=loadTs('apps/mobile/src/lib/mfs-native.ts',{
    'expo-modules-core':{requireOptionalNativeModule:()=>native},
    'react-native':{Platform:{OS:'android'},PermissionsAndroid:{PERMISSIONS:{RECEIVE_SMS:'sms'},RESULTS:{GRANTED:'yes'},request:()=>{dialog.resolve();return permission.promise;}}},
  },{process:{env:{EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER:'true'}}});
  return {x,permission,dialog,nativeStarted,get active(){return active;},get starts(){return starts;},delay(){completion=deferMfs();return completion;},fail(){failStop=true;},recover(){failStop=false;}};
}
{
  let f=mfsFenceFixture(),x=f.x;
  let p=x.startMfsNative({sms:true},x.mfsNativeGeneration(),()=>true);
  await f.dialog.promise;await x.stopMfsNative();f.permission.resolve('yes');
  assert.equal(await p,false);assert.equal(f.starts,0);assert.equal(f.active,false);
  f=mfsFenceFixture();x=f.x;let current=true;
  p=x.startMfsNative({sms:true},x.mfsNativeGeneration(),()=>current);
  await f.dialog.promise;current=false;f.permission.resolve('yes');
  assert.equal(await p,false);assert.equal(f.starts,0);
  f=mfsFenceFixture();x=f.x;const finish=f.delay();
  p=x.startMfsNative({sms:false},x.mfsNativeGeneration(),()=>true);
  await f.nativeStarted.promise;const stop=x.stopMfsNative();finish.resolve();
  assert.equal(await p,false);await stop;assert.equal(f.active,false);assert.equal(f.starts,1);
  f=mfsFenceFixture();x=f.x;const before=x.mfsNativeGeneration();await x.stopMfsNative();
  assert.equal(await x.startMfsNative({sms:false},before,()=>true),false);assert.equal(f.starts,0);
  assert.equal(await x.startMfsNative({sms:false},x.mfsNativeGeneration(),()=>true),true);assert.equal(f.active,true);
  f.fail();await assert.rejects(x.stopMfsNative(),/could not be stopped/);
  f.recover();await x.stopMfsNative();assert.equal(f.active,false);
  const enrollment=read('apps/mobile/src/app/operations.tsx').split('const startCapture=async()=>{')[1].split('const stopCapture=async()=>{')[0];
  assert.ok(enrollment.indexOf('mfsNativeGeneration()')<enrollment.indexOf('await readMfsEnrollment'));
  assert.ok(enrollment.includes('},epoch,isCurrent)'));
}
console.log('Native MFS permission/start/stop generation fence scenarios passed');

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
const modules = loadTs('apps/mobile/src/lib/staff-modules.ts');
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
  // Support/navigation tests must not invoke Android capture or permission APIs.
  '@/lib/mfs-native': Object.fromEntries(['mfsNativeAvailable', 'mfsNativeEnabled', 'mfsNativeGeneration', 'openMfsNotificationAccess', 'startMfsNative', 'stopMfsNative'].map(name => [name, () => { throw new Error(`Unexpected native MFS call: ${name}`); }])),
});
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
for (const setter of ['setData', 'setError', 'setLoading']) {
  assert.match(clientSource, new RegExp('if\\(requestId===requestSequence\\.current\\)' + setter + '\\('));
}
assert.match(clientSource, /clearTimeout\(timer\);requestSequence\.current\+\+/);
assert.match(clientSource, /const submittingTicket=useRef\(false\)/);
assert.match(clientSource, /if\(submittingTicket\.current\)return/);
assert.match(clientSource, /submittingTicket\.current=true;setSending\(true\)/);
assert.match(clientSource, /finally\{submittingTicket\.current=false;setSending\(false\);\}/);
console.log('Native customer refresh ordering, unmount cancellation and ticket double-tap lock passed');
console.log('Native Support create/status validation, review gate, role policy, double-tap lock and expired/uncertain handling passed');
console.log('Native modules, role navigation, read adapter authorization and credential allowlists passed');
