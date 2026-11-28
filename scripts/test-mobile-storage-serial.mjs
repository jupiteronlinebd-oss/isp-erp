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
const A = 'a'.repeat(64), B = 'b'.repeat(64);
let saved = null, deletes = 0, reads = 0, releaseOldDelete;
let oldDeleteStarted;
const pendingOldDelete = new Promise(resolve => { oldDeleteStarted = resolve; });
const blockedOldDelete = new Promise(resolve => { releaseOldDelete = resolve; });
const requests = [], destinations = [], transport = [];
function load(origin, platform = 'android', webOrigin, body={success:true}) {
const exports = {};
vm.runInNewContext(compiled, {
  exports, process: { env: { EXPO_PUBLIC_ERP_ORIGIN: origin } }, window:webOrigin ? {location:{origin:webOrigin}} : undefined, URL, Headers, FormData, Response, console,
  fetch: async (url, init) => { const headers=new Headers(init.headers); requests.push(headers.get('Authorization')); destinations.push({url, redirect:init.redirect}); transport.push({credentials:init.credentials, cookie:headers.get('Cookie'), authorization:headers.get('Authorization')}); return Response.json(body); },
  require(id) {
    if (id === 'react-native') return { Platform: { OS: platform } };
    if (id === 'expo-secure-store') return {
      getItemAsync: async key => { assert.equal(key, KEY); reads++; return saved; },
      setItemAsync: async (key, value) => { assert.equal(key, KEY); saved = value; },
      deleteItemAsync: async key => {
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

const priorBrandReads=reads, priorBrandRequests=requests.length;
await assert.rejects(load(undefined).apiRequest('/api/mobile/session'), /configured HTTPS origin/);
assert.equal(reads,priorBrandReads);assert.equal(requests.length,priorBrandRequests);
await load('https://wrong.example.test','web','https://tenant-b.example.test').apiRequest('/api/mobile/session');
assert.equal(destinations.at(-1).url,'https://tenant-b.example.test/api/mobile/session','Hosted web follows actual tenant origin');
const sampleBrand={success:true,companyName:'Fixture ISP',tagline:{en:'Fixture',bn:'নমুনা'},logoPath:'/ui-assets/a12345678-1234-1234-1234-123456789012',logoHidden:false,privateToken:'must-not-return'};
const projection=await load('https://tenant-b.example.test','android',undefined,sampleBrand).readMobileBrand();
assert.equal(projection.companyName,'Fixture ISP');
assert.equal(projection.logoPath,sampleBrand.logoPath);
assert.equal(Object.hasOwn(projection,'privateToken'),false);
assert.deepEqual(transport.at(-1),{credentials:'omit',cookie:null,authorization:null});
assert.equal(reads,priorBrandReads,'Public branding must not read native bearer storage');
assert.equal(await load('https://tenant-b.example.test','android',undefined,{...sampleBrand,logoPath:'https://evil.example.test/logo.png'}).readMobileBrand(),null);
console.log('PASS configured tenant origin, no native fallback, same-origin hosted web, public brand projection and no credential forwarding');
