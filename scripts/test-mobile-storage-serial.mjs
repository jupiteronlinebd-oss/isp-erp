// Run real mobile session helpers with isolated native storage; no production HTTP.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync('apps/mobile/src/lib/api.ts', 'utf8');
const compiled = ts.transpileModule(source, { fileName: 'apps/mobile/src/lib/api.ts', compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const KEY = 'jupiter-mobile-session-v1';
const MFS_KEY = 'mfs-listener-enrollment-v1';
let savedMfs = null;
const A = 'a'.repeat(64), B = 'b'.repeat(64);
let saved = null, deletes = 0, reads = 0, releaseOldDelete;
let oldDeleteStarted;
const pendingOldDelete = new Promise(resolve => { oldDeleteStarted = resolve; });
const blockedOldDelete = new Promise(resolve => { releaseOldDelete = resolve; });
const requests = [], destinations = [], transport = [];
function load(origin, platform = 'android', browserLocation = platform === 'web' ? new URL(origin) : undefined) {
const exports = {};
vm.runInNewContext(compiled, {
  exports, process: { env: { EXPO_PUBLIC_ERP_ORIGIN: origin, EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER: 'true' } }, URL, Headers, FormData, Response, console,
  window: browserLocation ? { location: browserLocation } : undefined,
  fetch: async (url, init) => { requests.push(init.headers.get('Authorization')); destinations.push({url, redirect:init.redirect}); transport.push({credentials:init.credentials, cookie:init.headers.get('Cookie'), authorization:init.headers.get('Authorization')}); return Response.json({ success: true }); },
  require(id) {
    if (id === 'react-native') return { Platform: { OS: platform } };
    if (id === 'expo-secure-store') return {
      getItemAsync: async key => { if(key===MFS_KEY)return savedMfs; assert.equal(key, KEY); reads++; return saved; },
      setItemAsync: async (key, value) => { if(key===MFS_KEY){savedMfs=value;return;} assert.equal(key, KEY); saved = value; },
      deleteItemAsync: async key => {
        if(key===MFS_KEY){savedMfs=null;return;}
        assert.equal(key, KEY);
        if (++deletes === 1) { oldDeleteStarted(); await blockedOldDelete; }
        saved = null;
      },
    };
    throw Error('Unexpected module ' + id);
  },
}, { filename: 'apps/mobile/src/lib/api.ts' });
return exports;
}
const api = load('https://erp.example.test');
await api.saveMobileSession('staff', A);
const staleRevocationClear = api.clearMobileSession();
await pendingOldDelete;
// A new login starts while an older revocation's storage deletion is pending.
const freshLoginClear = api.clearMobileSession();
const freshLoginSave = api.saveMobileSession('staff', B);
const freshRead = api.apiRequest('/api/mobile/session');
await new Promise(resolve => setImmediate(resolve));
releaseOldDelete();
await Promise.all([staleRevocationClear, freshLoginClear, freshLoginSave, freshRead]);
assert.deepEqual(JSON.parse(saved), { kind: 'staff', token: B, origin: 'https://erp.example.test' }, 'Slow stale deletion must not erase newer credentials');
assert.deepEqual(requests, ['Bearer ' + B], 'A request behind mutations must read the new token');
assert.equal(await api.storedActorKind(), 'staff');
console.log('PASS mobile SecureStore operations preserve fresh sessions across slow old-token deletion');

// No invalid destination may read the stored token or make a network request.
const beforeReads = reads, beforeRequests = requests.length;
for (const path of ['https://evil.example.test/api/mobile/session', '//evil.example.test/api/mobile/session', '@evil.example.test/api/mobile/session', '/api/../login', '/api/%2e%2e/login', '/api/%2f%2fevil.example.test', '/api//mobile/session', '/api/\\evil.example.test', '/api/mobile/session#fragment', '/api/mobile/session\n', '/api/mobile/session?x=\u0000']) {
  await assert.rejects(api.apiRequest(path), /Invalid ERP API path/);
}
for (const origin of ['http://erp.example.test', 'https://operator:password@erp.example.test', 'https://erp.example.test/tenant', 'https://erp.example.test?redirect=other', 'https://erp.example.test#fragment', 'https://erp.example.test:65536', 'https://erp.example.test:0', 'https://erp.example.test\\@evil.example.test', 'https://erp.example.test\n']) {
  await assert.rejects(load(origin).apiRequest('/api/mobile/session'), /ERP API requires a configured HTTPS origin/);
}
// An unconfigured native install must never silently send login or recovery
// credentials to another ISP. Missing origin is an enrollment state, not trust.
const beforeUnconfiguredSaved = saved;
for (const origin of [undefined, '', ' ', '/']) {
  const unconfigured = load(origin);
  await assert.rejects(unconfigured.apiRequest('/api/mobile/unified-login', { method: 'POST', body: JSON.stringify({ identifier: 'fixture', password: 'fixture-only' }) }), /ERP API requires a configured HTTPS origin/);
  await assert.rejects(unconfigured.storedActorKind(), /ERP API requires a configured HTTPS origin/);
  await assert.rejects(unconfigured.saveMobileSession('staff', B), /ERP API requires a configured HTTPS origin/);
}
assert.equal(saved, beforeUnconfiguredSaved, 'Unconfigured install may not overwrite stored credentials');
console.log('PASS unconfigured native origin rejects login, session read and save before storage or network');
assert.equal(reads, beforeReads, 'Reject destination before reading SecureStore');
assert.equal(requests.length, beforeRequests, 'Reject destination before network');
await api.apiRequest('/api/customers?q=%2F%2Fexample.test%23name&page=1', { redirect:'follow' });
assert.deepEqual(destinations.at(-1), { url:'https://erp.example.test/api/customers?q=%2F%2Fexample.test%23name&page=1', redirect:'error' });
assert.equal(requests.at(-1), 'Bearer ' + B);
// Changing the build-configured origin must retire the previous bearer.
await load('https://erp.example.test:8443').apiRequest('/api/mobile/session');
assert.equal(requests.at(-1), null, 'A different port is a different origin');
assert.equal(saved, null);
await api.saveMobileSession('staff', B);
const other = load('https://other-erp.example.test');
assert.equal(await other.storedActorKind(), null, 'A different installation cannot restore the previous actor');
assert.equal(saved, null);
await other.apiRequest('/api/mobile/session');
assert.equal(requests.at(-1), null);
saved = JSON.stringify({ kind:'staff', token:A });
await api.apiRequest('/api/mobile/session');
assert.equal(requests.at(-1), null, 'Legacy unbound tokens require fresh login');
assert.equal(saved, null);
const custom = load('https://erp.example.test:8443');
await custom.saveMobileSession('client', B);
await custom.apiRequest('/api/mobile/session');
assert.equal(requests.at(-1), 'Bearer ' + B);
assert.equal(JSON.parse(saved).origin, 'https://erp.example.test:8443');
assert.equal(destinations.at(-1).url, 'https://erp.example.test:8443/api/mobile/session');
const ipv6 = load('https://[2001:db8::1]:8443');
await ipv6.saveMobileSession('staff', A);
await ipv6.apiRequest('/api/mobile/session');
assert.equal(requests.at(-1), 'Bearer ' + A);
const oldSaved = saved;
await assert.rejects(load('http://erp.example.test').saveMobileSession('staff', B), /HTTPS origin/);
assert.equal(saved, oldSaved, 'Invalid origin cannot store a token');
console.log('PASS native sessions bound to configured HTTPS origin, cross-host/port and legacy token rejection');
assert.equal(destinations.at(-1).url, 'https://[2001:db8::1]:8443/api/mobile/session');
console.log('PASS configured HTTPS API boundary, 20 invalid destination cases, pre-token rejection and forced redirect policy; no real network');

// Native API transport must not use ambient cookies or caller-supplied bearers.
await ipv6.clearMobileSession();
const injected = { headers:{Authorization:'Bearer '+A,Cookie:'fixture=old'},credentials:'include' };
await ipv6.apiRequest('/api/mobile/session',injected);
assert.deepEqual(transport.at(-1),{credentials:'omit',cookie:null,authorization:null});
await ipv6.saveMobileSession('client',B);
await ipv6.apiRequest('/api/client/me',injected);
assert.deepEqual(transport.at(-1),{credentials:'omit',cookie:null,authorization:'Bearer '+B});
const beforeWebReads=reads;
await load('https://erp.example.test','web').apiRequest('/api/mobile/session',{credentials:'omit'});
assert.deepEqual(transport.at(-1),{credentials:'include',cookie:null,authorization:null});
assert.equal(reads,beforeWebReads,'Web cookie transport does not read native SecureStore');
console.log('PASS native bearer-only transport, no caller credentials, preserved web cookie mode (mock transport; device enforcement still required)');

// A served PWA belongs to its actual trusted HTTPS origin, not a native build's
// environment. Neither HTTP nor SSR may fall back to that other installation.
const browserReads = reads;
const portableWeb = load('https://different-build.example.test', 'web', new URL('https://self-host.example.test:8443/mobile-app/'));
assert.equal(portableWeb.ERP_ORIGIN, 'https://self-host.example.test:8443');
await portableWeb.apiRequest('/api/mobile/unified-login', {method:'POST',body:JSON.stringify({identifier:'fixture',password:'fixture-only'})});
assert.deepEqual(destinations.at(-1), {url:'https://self-host.example.test:8443/api/mobile/unified-login',redirect:'error'});
assert.deepEqual(transport.at(-1), {credentials:'include',cookie:null,authorization:null});
assert.equal(reads,browserReads);
const beforeRejectedWeb = requests.length;
for (const location of [new URL('http://self-host.example.test/mobile-app/'), null]) {
  const untrustedWeb = load('https://different-build.example.test','web',location);
  assert.equal(untrustedWeb.ERP_ORIGIN,'');
  await assert.rejects(untrustedWeb.apiRequest('/api/mobile/unified-login'), /HTTPS origin/);
}
assert.equal(requests.length,beforeRejectedWeb);
assert.equal(reads,browserReads);
console.log('PASS web/PWA origin binding: native config ignored, custom HTTPS port preserved, HTTP and SSR fail closed');

 // An old enrollment or revoke response must not re-arm or delete credentials
 // in a later native login. No provider or production requests are performed.
const deviceApi=load('https://erp.example.test');
const admin={kind:'staff',staffId:42,role:'admin',name:'fixture',permissions:['*']};
const otherAdmin={...admin,staffId:43};
const uuid='12345678-1234-1234-1234-123456789abc';
await deviceApi.clearMobileSession();
await deviceApi.saveMobileSession('staff',A);
const stale=deviceApi.beginMfsEnrollment(admin);
await deviceApi.clearMobileSession();
await deviceApi.saveMobileSession('staff',B);
await assert.rejects(deviceApi.saveMfsEnrollment(admin,uuid,A,stale),/Enrollment session changed/);
assert.equal(savedMfs,null);
const current=deviceApi.beginMfsEnrollment(otherAdmin);
await deviceApi.saveMfsEnrollment(otherAdmin,uuid,B,current);
assert.equal((await deviceApi.readMfsEnrollment(otherAdmin)).deviceToken,B);
assert.equal(await deviceApi.readMfsEnrollment(admin),null);
assert.equal(JSON.parse(savedMfs).staffId,43,'Old actor must not delete new actor enrollment');
await assert.rejects(deviceApi.clearMfsEnrollment(stale),/Enrollment session changed/);
assert.equal(JSON.parse(savedMfs).deviceToken,B);
await deviceApi.clearMobileSession();
assert.equal(savedMfs,null);
await assert.rejects(deviceApi.saveMfsEnrollment(otherAdmin,uuid,B,current),/Enrollment session changed/);
await deviceApi.saveMobileSession('client',B);
await assert.rejects(deviceApi.saveMfsEnrollment(admin,uuid,A,deviceApi.beginMfsEnrollment(admin)),/Enrollment session changed/);
assert.equal(savedMfs,null);
console.log('PASS MFS enrollment/revoke generation isolation across logout, replacement staff and client login (mock storage)');

// A successful fresh login does not always call clearMobileSession first.
// A same-staff login or staff-to-client replacement must not inherit a device key.
await deviceApi.saveMobileSession('staff',A);
await deviceApi.saveMfsEnrollment(admin,uuid,A,deviceApi.beginMfsEnrollment(admin));
assert.equal((await deviceApi.readMfsEnrollment(admin)).deviceToken,A);
assert.equal(await deviceApi.storedActorKind(),'staff');
assert.equal(JSON.parse(savedMfs).deviceToken,A,'Restoring/reading an existing session must preserve its enrollment');
const preReplacement=deviceApi.beginMfsEnrollment(admin);
await deviceApi.saveMobileSession('staff',B);
assert.equal(savedMfs,null,'Fresh same-staff login must retire prior listener credential');
assert.equal(await deviceApi.readMfsEnrollment(admin),null);
await assert.rejects(deviceApi.saveMfsEnrollment(admin,uuid,A,preReplacement),/Enrollment session changed/);
await deviceApi.saveMfsEnrollment(admin,uuid,B,deviceApi.beginMfsEnrollment(admin));
await deviceApi.saveMobileSession('client',A);
assert.equal(savedMfs,null,'Direct staff-to-client login must retire listener credential');
assert.equal(await deviceApi.storedActorKind(),'client');
console.log('PASS direct native replacement logins retire prior listener credential while session reads preserve it (mock storage)');
