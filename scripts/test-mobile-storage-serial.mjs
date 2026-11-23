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
let saved = null, deletes = 0, releaseOldDelete;
let oldDeleteStarted;
const pendingOldDelete = new Promise(resolve => { oldDeleteStarted = resolve; });
const blockedOldDelete = new Promise(resolve => { releaseOldDelete = resolve; });
const requests = [];
const exports = {};
vm.runInNewContext(compiled, {
  exports, process: { env: {} }, URL, Headers, FormData, Response, console,
  fetch: async (_url, init) => { requests.push(init.headers.get('Authorization')); return Response.json({ success: true }); },
  require(id) {
    if (id === 'react-native') return { Platform: { OS: 'android' } };
    if (id === 'expo-secure-store') return {
      getItemAsync: async key => { assert.equal(key, KEY); return saved; },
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
const api = exports;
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
assert.deepEqual(JSON.parse(saved), { kind: 'staff', token: B }, 'Slow stale deletion must not erase newer credentials');
assert.deepEqual(requests, ['Bearer ' + B], 'A request behind mutations must read the new token');
assert.equal(await api.storedActorKind(), 'staff');
console.log('PASS mobile SecureStore operations preserve fresh sessions across slow old-token deletion');
