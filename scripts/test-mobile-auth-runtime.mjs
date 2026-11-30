// Execute the real AuthProvider and API helper with isolated React/native/storage/HTTP doubles.
// No production requests, credentials, location collection, or persistent storage are used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const TOKEN_A = 'a'.repeat(64);
const TOKEN_B = 'b'.repeat(64);
const sessionKey = 'jupiter-mobile-session-v1';
const fixtureOrigin = 'https://erp.example.test';
const bound = (kind, token) => ({ kind, token, origin: fixtureOrigin });
const staffBody = { success: true, user: { name: 'Staff fixture', role: 'staff', staffId: 11 }, permissions: ['customers.view'] };
const clientBody = { success: true, customer: { name: 'Client fixture', customerCode: 'C22' } };
const json = (body, status = 200) => Response.json(body, { status });

function fixture({ os = 'android', saved = null, respond, foregroundPermissionGranted = true, beforePosition, beforeDelete }) {
  const requests = [];
  const secure = new Map(saved ? [[sessionKey, JSON.stringify(saved)]] : []);
  const hooks = [];
  const effects = [];
  const timers = new Map();
  const appStateListeners = new Set();
  let cursor = 0, timerId = 0, dirty = false, value, clearCalls = 0;
  const changed = (previous, next) => !previous || !next || previous.length !== next.length || next.some((item, i) => !Object.is(item, previous[i]));
  const memo = (factory, deps) => {
    const index = cursor++;
    if (!hooks[index] || changed(hooks[index].deps, deps)) hooks[index] = { deps, value: factory() };
    return hooks[index].value;
  };
  const react = {
    createContext: () => ({ Provider: 'AuthProvider' }),
    useState(initial) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { value: initial };
      return [hooks[index].value, next => {
        hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next;
        dirty = true;
      }];
    },
    useMemo: memo,
    useRef(initial) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { value: { current: initial } };
      return hooks[index].value;
    },
    useCallback: (callback, deps) => memo(() => callback, deps),
    useContext: () => value,
    useEffect(effect, deps) {
      const index = cursor++;
      if (!hooks[index] || changed(hooks[index].deps, deps)) {
        effects.push(() => { hooks[index]?.cleanup?.(); hooks[index] = { deps, cleanup: effect() }; });
      }
    },
  };
  const native = { Platform: { OS: os }, AppState: {
    currentState: 'background',
    addEventListener: (_type, listener) => {
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    },
  } };
  const timeout = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; };
  const globals = {
    // Share the host Error constructor with native/HTTP doubles so instanceof
    // checks model one app runtime, not an artificial Node VM realm boundary.
    Response, Request, Headers, FormData, URL, Error, console, process: { env: { EXPO_PUBLIC_ERP_ORIGIN: fixtureOrigin } },
    window: os === 'web' ? { location: new URL(fixtureOrigin) } : undefined,
    setTimeout: timeout, clearTimeout: id => timers.delete(id),
    setInterval: () => ++timerId, clearInterval() {},
    fetch: async (url, init) => {
      const request = { path: new URL(url).pathname, method: init.method || 'GET', authorization: init.headers.get('Authorization'), body: init.body ? JSON.parse(init.body) : null };
      requests.push(request);
      return respond(request, requests.length);
    },
  };
  function load(path, imports) {
    const source = readFileSync(path, 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    const exports = {};
    vm.runInNewContext(js, { ...globals, exports, require: id => {
      if (Object.hasOwn(imports, id)) return imports[id];
      throw new Error(`Unexpected auth runtime dependency: ${id}`);
    } }, { filename: path });
    return exports;
  }
  const api = load('apps/mobile/src/lib/api.ts', {
    'react-native': native,
    'expo-secure-store': {
      getItemAsync: async key => secure.get(key) || null,
      setItemAsync: async (key, data) => { secure.set(key, data); },
      deleteItemAsync: async key => { if (beforeDelete) await beforeDelete(); secure.delete(key); },
    },
  });
  const clear = api.clearMobileSession;
  api.clearMobileSession = async () => { clearCalls++; await clear(); };
  const auth = load('apps/mobile/src/auth/auth-context.tsx', {
    react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    'react-native': native,
    'expo-location': {
      Accuracy: { Balanced: 3 },
      requestForegroundPermissionsAsync: async () => ({ granted: true }),
      getForegroundPermissionsAsync: async () => ({ granted: foregroundPermissionGranted }),
      getCurrentPositionAsync: async () => {
        if (beforePosition) await beforePosition();
        return { coords: { latitude: 23.7, longitude: 90.4, accuracy: 10 }, timestamp: Date.now() };
      },
    },
    '@/lib/api': api,
    './staff-session-policy': load('apps/mobile/src/auth/staff-session-policy.ts', {}),
  });
  const render = () => { cursor = 0; dirty = false; value = auth.AuthProvider({ children: null }).props.value; };
  const flush = async () => {
    for (let turn = 0; turn < 20; turn++) {
      if (dirty) render();
      while (effects.length) effects.shift()();
      for (const [id, timer] of timers) if (timer.delay === 0) { timers.delete(id); timer.callback(); }
      await new Promise(resolve => setImmediate(resolve));
      if (!dirty && effects.length === 0 && timers.size === 0) return;
    }
    throw new Error('Auth fixture did not settle');
  };
  render();
  return {
    flush, requests,
    get value() { if (dirty) render(); return value; },
    get saved() { const raw = secure.get(sessionKey); return raw ? JSON.parse(raw) : null; },
    get clearCalls() { return clearCalls; },
    async login(input) { try { await value.login(input); } finally { await flush(); } },
    async foreground() {
      native.AppState.currentState = 'active';
      for (const listener of [...appStateListeners]) listener('active');
      await flush();
      native.AppState.currentState = 'background';
    },
  };
}

for (const failure of [
  () => json({ success: false, error: 'Temporary outage' }, 503),
  () => json({ success: false, error: 'Permission denied' }, 403),
  () => { throw new Error('Network offline'); },
]) {
  const app = fixture({ os: 'web', respond: request => request.path === '/api/mobile/session' ? failure() : json({ error: 'No client session' }, 401) });
  await app.flush();
  assert.deepEqual(app.requests.map(request => request.path), ['/api/mobile/session'], 'A transient staff verification failure must not probe another actor');
  assert.equal(app.value.identity, null);
  assert.equal(app.value.loading, false);
  assert.match(app.value.error, /Unable to verify saved session/);
  assert.equal(app.clearCalls, 0, 'A later client401 must not become a false staff revocation');
}

// A first-time / signed-out web visitor has neither staff nor customer cookie.
// Two expected 401s must leave a clean login form, not show "Session expired".
const webAnonymous = fixture({ os: 'web', respond: request => json({ error: request.path === '/api/mobile/session' ? 'No staff session' : 'No client session' }, 401) });
await webAnonymous.flush();
assert.deepEqual(webAnonymous.requests.map(request => request.path), ['/api/mobile/session', '/api/client/me']);
assert.equal(webAnonymous.value.identity, null);
assert.equal(webAnonymous.value.loading, false);
assert.equal(webAnonymous.value.error, '', 'Expected anonymous web login must not show a false expired-session banner');
assert.equal(webAnonymous.clearCalls, 0, 'Anonymous web discovery must not clear mobile credentials');

// Existing installations with an unbound SecureStore token must re-login;
// guessing its previous host could leak the bearer after a white-label update.
for (const stale of [
  {kind:'staff',token:TOKEN_A},
  {kind:'client',token:TOKEN_A,origin:'https://other-erp.example.test'},
]) {
  const app = fixture({saved:stale,respond:()=>{throw Error('Unbound session made an HTTP request')}});
  await app.flush();
  assert.equal(app.saved,null);
  assert.equal(app.value.identity,null);
  assert.equal(app.value.loading,false);
  assert.equal(app.requests.length,0);
}
// A malformed 200 identity response is a verification failure, not a login
// or a token revocation. In particular a string "*" must never act as RBAC.
for (const [kind, invalidBodies] of [
  ['staff', [
    {success:true,user:staffBody.user,permissions:'*'},
    {success:true,user:staffBody.user},
    {...staffBody,permissions:[null]},
    {...staffBody,permissions:['']},
    {...staffBody,user:{...staffBody.user,staffId:'11'}},
    {...staffBody,user:{...staffBody.user,staffId:0}},
    {...staffBody,user:{...staffBody.user,role:null}},
    {...staffBody,user:{...staffBody.user,name:42}},
  ]],
  ['client', [
    {success:true,customer:{}},
    {...clientBody,customer:{...clientBody.customer,customerCode:22}},
    {...clientBody,customer:{...clientBody.customer,customerCode:' '}},
    {...clientBody,customer:{...clientBody.customer,name:null}},
  ]],
]) {
  for (const invalidBody of invalidBodies) {
    const app = fixture({saved:bound(kind,TOKEN_A),respond:()=>json(invalidBody)});
    await app.flush();
    assert.equal(app.value.identity,null,'Malformed identity cannot grant navigation');
    assert.deepEqual(app.saved,bound(kind,TOKEN_A),'Malformed 200 is not token revocation');
    assert.equal(app.value.loading,false);
    assert.equal(app.requests.length,1,'No business/heartbeat calls before valid identity');
  }
}
const emptyPermissionStaff = fixture({saved:bound('staff',TOKEN_A),respond:()=>json({...staffBody,permissions:[]})});
await emptyPermissionStaff.flush();
assert.equal(emptyPermissionStaff.value.identity?.kind,'staff','Verified staff can have zero business permissions');
assert.equal(emptyPermissionStaff.value.identity.permissions.length,0);

const webClient = fixture({ os: 'web', respond: request => request.path === '/api/mobile/session' ? json({ error: 'No staff session' }, 401) : json(clientBody) });
await webClient.flush();
assert.deepEqual(webClient.requests.map(request => request.path), ['/api/mobile/session', '/api/client/me']);
assert.equal(webClient.value.identity.kind, 'client', 'A definitive absent staff session may discover the customer cookie');
const webBlocked = fixture({ os: 'web', respond: () => json({ error: 'Session revoked', should_logout: true }, 403) });
await webBlocked.flush();
assert.equal(webBlocked.requests.length, 1, 'An explicit staff revocation must not silently switch to a customer');
assert.equal(webBlocked.value.identity, null);
assert.match(webBlocked.value.error, /Session revoked/);

// Session renewal remains actor-scoped after the merged portal login work:
// clients cannot accidentally use the staff heartbeat or GPS endpoint.
for (const [kind, identityPath, heartbeatPath, identityBody] of [
  ['staff', '/api/mobile/session', '/api/session-heartbeat', staffBody],
  ['client', '/api/client/me', '/api/client/session-heartbeat', clientBody],
]) {
  const app = fixture({ saved: bound(kind, TOKEN_A), respond: request => {
    if (request.path === identityPath) return json(identityBody);
    if (request.path === heartbeatPath) return json({ success: true });
    if (request.path === '/api/session-location' && kind === 'staff') return json({ success: true, required: false });
    throw new Error('Cross-actor or unsupported mobile request: ' + request.path);
  } });
  await app.flush();
  assert.equal(app.value.identity?.kind, kind, 'Restore must verify the same actor before any renewal');
  await app.foreground();
  assert.deepEqual(app.requests.filter(request => request.path.includes('session-heartbeat')).map(request => request.path),
    [heartbeatPath], 'Foreground session renewal must use only the authenticated actor endpoint');
  assert.equal(app.value.identity?.kind, kind, 'Renewal must not change the authenticated actor');
  assert.deepEqual(app.saved, bound(kind, TOKEN_A), 'Successful renewal must preserve the encrypted actor token');
}

for (const kind of ['staff', 'client']) {
  const app = fixture({ saved: bound(kind, TOKEN_A), respond: () => json({ success: false, error: 'Temporary outage' }, 503) });
  await app.flush();
  assert.deepEqual(app.saved, bound(kind, TOKEN_A));
  assert.equal(app.value.identity, null);
  assert.equal(app.value.loading, false);
  assert.deepEqual(app.requests.map(request => request.path), [kind === 'staff' ? '/api/mobile/session' : '/api/client/me']);
}
// A retained encrypted session must recover on foreground after a transient
// server failure, without using the login endpoint or granting offline access.
let restoreAttempts = 0;
const recovered = fixture({ saved: bound('staff', TOKEN_A), respond: () => {
  restoreAttempts++;
  return restoreAttempts === 1
    ? json({ success: false, error: 'Temporary service interruption' }, 503)
    : json(staffBody);
} });
await recovered.flush();
assert.equal(recovered.value.identity, null, 'Transient restore failure must remain signed out');
assert.deepEqual(recovered.saved, bound('staff', TOKEN_A));
await recovered.foreground();
assert.equal(recovered.value.identity.kind, 'staff', 'Foreground should reverify a retained native session');
assert.equal(recovered.value.identity.staffId, 11);
assert.equal(recovered.value.error, '', 'Successful foreground recovery clears the outage warning');
assert.deepEqual(recovered.requests.slice(0, 2).map(request => request.path), ['/api/mobile/session', '/api/mobile/session']);
assert.ok(recovered.requests.slice(2).every(request => ['/api/session-location', '/api/session-heartbeat'].includes(request.path)),
  'Recovered staff may verify GPS and renew its own session, never submit credentials again');
assert.deepEqual(recovered.saved, bound('staff', TOKEN_A));
assert.equal(recovered.clearCalls, 0);

// An advisory/alert-only policy must not logout a staff member when Android
// temporarily removes foreground GPS permission. Explicit block mode remains
// strict; neither path grants an unverified identity or fakes a location fix.
for (const [mode, timeoutEnforced, expectLogout] of [
  ['alert', false, false],
  ['block', true, true],
]) {
  const app = fixture({
    saved: bound('staff', TOKEN_A),
    foregroundPermissionGranted: false,
    respond: request => {
      if (request.path === '/api/mobile/session') return json(staffBody);
      if (request.path === '/api/session-location') return json({ success: true, required: true, mode, timeout_enforced: timeoutEnforced });
      if (request.path === '/api/logout') return json({ success: true });
      throw new Error('Unexpected permission-check request: ' + request.path);
    },
  });
  await app.flush();
  assert.equal(app.value.identity?.kind, 'staff');
  await app.foreground();
  const logoutCalls = app.requests.filter(request => request.path === '/api/logout');
  assert.equal(logoutCalls.length, expectLogout ? 1 : 0,
    'Only explicitly enforced block policy may cause local logout on missing GPS permission');
  assert.equal(app.value.identity?.kind ?? null, expectLogout ? null : 'staff');
  assert.deepEqual(app.saved, expectLogout ? null : bound('staff', TOKEN_A));
}

// A late GPS/heartbeat 401 or block revocation from token A must not
// clear token B after the same staff member signs in again. A new login
// must restart foreground checks even when staffId and role did not change.
for (const [staleStatus, staleBody] of [
  [401, { error: 'Old session expired' }],
  [403, { error: 'Old session blocked', should_logout: true }],
]) {
  let releaseOldStatus;
  const oldStatus = new Promise(resolve => { releaseOldStatus = resolve; });
  const app = fixture({
    saved: bound('staff', TOKEN_A),
    respond: request => {
      if (request.path === '/api/mobile/session') return json(staffBody);
      if (request.path === '/api/mobile/unified-login') return json({ success: true, kind: 'staff', mobileToken: TOKEN_B });
      if (request.path === '/api/session-location') {
        return request.authorization === `Bearer ${TOKEN_A}`
          ? oldStatus : json({ success: true, required: false });
      }
      throw new Error('Unexpected stale-checkpoint request: ' + request.path);
    },
  });
  await app.flush();
  await app.foreground();
  assert.equal(app.requests.filter(request => request.path === '/api/session-location' && request.authorization === `Bearer ${TOKEN_A}`).length, 1,
    'Old staff session should have one pending GPS status request');
  await app.login({ identifier: 'staff-fixture', password: 'fixture' });
  assert.deepEqual(app.saved, bound('staff', TOKEN_B));
  await app.foreground();
  assert.ok(app.requests.some(request => request.path === '/api/session-location' && request.authorization === `Bearer ${TOKEN_B}`),
    'A same-staff re-login must restart foreground GPS checks with its new token');
  releaseOldStatus(json(staleBody, staleStatus));
  await new Promise(resolve => setImmediate(resolve));
  await app.flush();
  assert.deepEqual(app.saved, bound('staff', TOKEN_B), 'Stale GPS revocation must not erase a newer token');
  assert.equal(app.value.identity?.kind, 'staff');
  assert.equal(app.value.error, '', 'Stale GPS response must not show a false logout error');
  assert.equal(app.clearCalls, 1, 'Only explicit re-login may clear the previous token');
}

let revokedAttempts = 0;
const revokedOnRetry = fixture({ saved: bound('staff', TOKEN_A), respond: () => {
  revokedAttempts++;
  return revokedAttempts === 1
    ? json({ success: false, error: 'Temporary outage' }, 503)
    : json({ error: 'Session revoked', should_logout: true }, 403);
} });
await revokedOnRetry.flush();
await revokedOnRetry.foreground();
assert.equal(revokedOnRetry.value.identity, null);
assert.equal(revokedOnRetry.saved, null, 'Server-confirmed revocation on retry still removes the token');
assert.match(revokedOnRetry.value.error, /Session revoked/);
await revokedOnRetry.foreground();
assert.equal(revokedAttempts, 2, 'Revoked tokens must never be retried after foreground');

for (const [status, body] of [[401, null], [403, { error: 'Session revoked', should_logout: true }]]) {
  const app = fixture({ saved: bound('staff', TOKEN_A), respond: () => json(body, status) });
  await app.flush();
  assert.equal(app.saved, null);
  assert.equal(app.value.identity, null);
}

// Successful login must still require a fresh identity response. If that
// response temporarily fails, reopening the app should retry the *same*
// encrypted actor, not force another password login or grant offline access.
for (const kind of ['staff', 'client']) {
  for (const status of [403, 503]) {
    let identityChecks = 0;
    const identityPath = kind === 'staff' ? '/api/mobile/session' : '/api/client/me';
    const app = fixture({ respond: request => {
      if (request.path === '/api/mobile/unified-login') {
        return json({ success: true, kind, mobileToken: TOKEN_A });
      }
      if (request.path === identityPath) {
        identityChecks++;
        return identityChecks === 1
          ? json({ success: false, error: 'Temporary verification failure' }, status)
          : json(kind === 'staff' ? staffBody : clientBody);
      }
      if (request.path === '/api/session-location') return json({ success: true, required: false });
      throw new Error('Unexpected native auth request: ' + request.path);
    } });
    await app.flush();
    await assert.rejects(app.login({ identifier: 'fixture', password: 'fixture' }), /Temporary verification failure/);
    assert.equal(app.value.identity, null, 'A failed post-login check must never grant access');
    assert.deepEqual(app.saved, bound(kind, TOKEN_A));
    await app.foreground();
    assert.equal(app.value.identity.kind, kind, 'Foreground retry must restore the same verified actor');
    assert.equal(app.value.error, '');
    assert.equal(identityChecks, 2, 'Exactly one identity retry should occur on foreground');
    assert.equal(app.requests.filter(request => request.path === '/api/mobile/unified-login').length, 1,
      'Foreground recovery must not repeat credential submission');
    assert.deepEqual(app.saved, bound(kind, TOKEN_A));
  }
}

let loginCount = 0;
const subsequent = fixture({ respond: request => {
  if (request.path === '/api/mobile/unified-login') {
    loginCount++;
    assert.equal(request.authorization, null, 'An explicit new login must never reuse the previous retained bearer');
    assert.equal(request.body.latitude, 23.7, 'Login still requires GPS');
    return json({ success: true, kind: loginCount === 1 ? 'staff' : 'client', mobileToken: loginCount === 1 ? TOKEN_A : TOKEN_B });
  }
  if (request.path === '/api/mobile/session') return json({ success: false, error: 'Temporary outage' }, 503);
  assert.equal(request.path, '/api/client/me');
  assert.equal(request.authorization, `Bearer ${TOKEN_B}`, 'The new identity must be verified only with its own token');
  return json(clientBody);
} });
await subsequent.flush();
await assert.rejects(subsequent.login({ identifier: 'staff-fixture', password: 'fixture' }), /Temporary outage/);
assert.deepEqual(subsequent.saved, bound('staff', TOKEN_A), 'A transient post-login check retains the encrypted token for a same-actor restore');
assert.equal(subsequent.value.identity, null, 'An unverified successful login grants no access');
await subsequent.login({ identifier: 'client-fixture', password: 'fixture' });
assert.equal(subsequent.value.identity.kind, 'client');
assert.deepEqual(subsequent.saved, bound('client', TOKEN_B));
assert.deepEqual(subsequent.requests.map(request => request.path), ['/api/mobile/unified-login', '/api/mobile/session', '/api/mobile/unified-login', '/api/client/me']);

const rejectedLogin = fixture({ saved: bound('staff', TOKEN_A), respond: request => request.path === '/api/mobile/unified-login' ? json({ error: 'Invalid credentials' }, 401) : json({ error: 'Temporary outage' }, 503) });
await rejectedLogin.flush();
await assert.rejects(rejectedLogin.login({ identifier: 'another-account', password: 'fixture' }), /Invalid credentials/);
assert.equal(rejectedLogin.value.identity, null);
assert.equal(rejectedLogin.saved, null, 'An explicit new login retires the previous pending identity even if new credentials are rejected');
assert.equal(rejectedLogin.requests.at(-1).authorization, null);

for (const [status, body] of [[401, null], [403, { error: 'Session revoked', should_logout: true }]]) {
  const app = fixture({ respond: request => request.path === '/api/mobile/unified-login' ? json({ success: true, kind: 'staff', mobileToken: TOKEN_A }) : json(body, status) });
  await app.flush();
  await assert.rejects(app.login({ identifier: 'staff-fixture', password: 'fixture' }));
  assert.equal(app.value.identity, null);
  assert.equal(app.saved, null, 'Post-login server-confirmed revocation must clear the saved token');
}
const verifiedStaff = fixture({ respond: request => request.path === '/api/mobile/unified-login' ? json({ success: true, kind: 'staff', mobileToken: TOKEN_A }) : json(staffBody) });
await verifiedStaff.flush();
await verifiedStaff.login({ identifier: 'staff-fixture', password: 'fixture' });
assert.equal(verifiedStaff.value.identity.kind, 'staff');
assert.equal(verifiedStaff.value.identity.staffId, 11);
// An explicit logout POST for token A may finish after a new login for B.
// Its bearer must remain A, and its late response must not erase B's storage,
// authenticated actor or permission-scoped navigation.
let finishOldLogout;
const oldLogoutResponse = new Promise(resolve => { finishOldLogout = resolve; });
const delayedLogout = fixture({
  saved: bound('staff', TOKEN_A),
  respond: request => {
    if (request.path === '/api/mobile/session') return json(staffBody);
    if (request.path === '/api/logout') return oldLogoutResponse;
    if (request.path === '/api/mobile/unified-login') return json({ success: true, kind: 'client', mobileToken: TOKEN_B });
    if (request.path === '/api/client/me') return json(clientBody);
    throw Error('Unexpected concurrent logout request: ' + request.path);
  },
});
await delayedLogout.flush();
assert.equal(delayedLogout.value.identity?.kind, 'staff');
const pendingOldLogout = delayedLogout.value.logout();
await new Promise(resolve => setImmediate(resolve));
const oldLogoutCall = delayedLogout.requests.find(request => request.path === '/api/logout');
assert.equal(oldLogoutCall?.authorization, `Bearer ${TOKEN_A}`, 'Old logout may revoke only its own original token');
assert.equal(delayedLogout.saved, null, 'Explicit logout clears local token without waiting for network');
await delayedLogout.login({ identifier: 'client-fixture', password: 'fixture' });
assert.deepEqual(delayedLogout.saved, bound('client', TOKEN_B));
assert.equal(delayedLogout.value.identity?.kind, 'client');
finishOldLogout(json({ success: true }));
await pendingOldLogout;
await delayedLogout.flush();
assert.deepEqual(delayedLogout.saved, bound('client', TOKEN_B), 'Late old logout cannot erase fresh login');
assert.equal(delayedLogout.value.identity?.kind, 'client', 'Late old logout cannot clear fresh actor');
assert.equal(delayedLogout.value.error, '', 'Late old logout cannot show a stale error');

// An unavailable secure store must not leave the old dashboard displayed
// with its heartbeat/GPS generation invalidated. The retained storage is
// explicitly uncertain if both deletion and server revocation fail.
for (const kind of ['staff', 'client']) {
  const identityPath = kind === 'staff' ? '/api/mobile/session' : '/api/client/me';
  const logoutPath = kind === 'staff' ? '/api/logout' : '/api/client/logout';
  const app = fixture({
    saved: bound(kind, TOKEN_A),
    beforeDelete: async () => { throw new Error('Secure storage unavailable'); },
    respond: request => {
      if (request.path === identityPath) return json(kind === 'staff' ? staffBody : clientBody);
      if (request.path === logoutPath) {
        assert.equal(request.authorization, `Bearer ${TOKEN_A}`);
        throw new Error('Network offline');
      }
      throw new Error('Unexpected request after failed secure-store logout: ' + request.path);
    },
  });
  await app.flush();
  assert.equal(app.value.identity?.kind, kind);
  await app.value.logout();
  await app.flush();
  assert.equal(app.value.identity, null, 'Storage failure must not leave the signed-out actor visible');
  assert.equal(app.value.loading, false);
  assert.match(app.value.error, /Secure storage could not be cleared/);
  assert.deepEqual(app.saved, bound(kind, TOKEN_A), 'Failed deletion must not be reported as erased storage');
  await app.foreground();
  assert.equal(app.value.identity, null);
  assert.deepEqual(app.requests.map(request => request.path), [identityPath, logoutPath]);
}

// A superseded login result must never overwrite a newer verified actor,
// regardless of whether the old endpoint eventually succeeds or rejects.
// This reproduces simultaneous auth transitions without production requests.
for (const oldStatus of [200, 401]) {
  let finishOldLogin;
  const oldLoginResponse = new Promise(resolve => { finishOldLogin = resolve; });
  let loginCalls = 0;
  const app = fixture({
    respond: request => {
      if (request.path === '/api/mobile/unified-login') {
        loginCalls++;
        assert.equal(request.authorization, null, 'New credential submissions never inherit a bearer');
        return loginCalls === 1
          ? oldLoginResponse
          : json({ success: true, kind: 'client', mobileToken: TOKEN_B });
      }
      if (request.path === '/api/client/me') {
        assert.equal(request.authorization, `Bearer ${TOKEN_B}`,
          'Only the current client token may be used for identity verification');
        return json(clientBody);
      }
      throw new Error('Obsolete login must not verify a stale actor: ' + request.path);
    },
  });
  await app.flush();
  const oldAttempt = app.value.login({ identifier: 'slow-staff', password: 'fixture' });
  await app.flush();
  assert.equal(loginCalls, 1, 'The first sign-in must reach the server before the next begins');

  await app.value.login({ identifier: 'new-client', password: 'fixture' });
  await app.flush();
  assert.equal(app.value.identity?.kind, 'client');
  assert.deepEqual(app.saved, bound('client', TOKEN_B));

  finishOldLogin(oldStatus === 200
    ? json({ success: true, kind: 'staff', mobileToken: TOKEN_A })
    : json({ error: 'Old credentials rejected' }, 401));
  await oldAttempt;
  await app.flush();
  assert.deepEqual(app.saved, bound('client', TOKEN_B),
    'Stale sign-in response must not replace the verified token');
  assert.equal(app.value.identity?.kind, 'client', 'Stale sign-in must not switch the actor');
  assert.equal(app.value.error, '', 'Stale sign-in failure must not show a false error banner');
  assert.deepEqual(app.requests.map(request => request.path),
    ['/api/mobile/unified-login', '/api/mobile/unified-login', '/api/client/me']);
}


 // A GPS permission dialog can background and foreground the Android app
 // while an explicit new login is waiting for a fix. An older retained
 // session must not supersede the user's explicit account selection.
{
  let releasePosition;
  const pendingPosition = new Promise(resolve => { releasePosition = resolve; });
  let oldIdentityChecks = 0;
  const app = fixture({
    saved: bound('staff', TOKEN_A),
    beforePosition: () => pendingPosition,
    respond: request => {
      if (request.path === '/api/mobile/session') {
        oldIdentityChecks++;
        return oldIdentityChecks === 1 ? json({ error: 'Temporary outage' }, 503) : json(staffBody);
      }
      if (request.path === '/api/mobile/unified-login') {
        assert.equal(request.authorization, null);
        return json({ success: true, kind: 'client', mobileToken: TOKEN_B });
      }
      if (request.path === '/api/client/me') {
        assert.equal(request.authorization, `Bearer ${TOKEN_B}`);
        return json(clientBody);
      }
      throw Error('Unexpected request during account transition: ' + request.path);
    },
  });
  await app.flush();
  assert.equal(app.value.identity, null);
  const explicitLogin = app.value.login({ identifier: 'new-client', password: 'fixture' });
  await app.flush();
  await app.foreground();
  assert.equal(oldIdentityChecks, 1, 'Passive foreground restore must not supersede a GPS-delayed explicit login');
  assert.equal(app.value.identity, null, 'The retained old actor cannot become visible during a new login');
  releasePosition();
  await explicitLogin;
  await app.flush();
  assert.equal(app.value.identity?.kind, 'client');
  assert.deepEqual(app.saved, bound('client', TOKEN_B));
  assert.equal(app.value.loading, false);
}

// A cancelled GPS fix during explicit account selection must not revive an
// older retained native identity, whether its last verification succeeded or
// failed temporarily. No credentials may be sent without the new GPS fix.
for (const kind of ['staff', 'client']) {
  for (const previouslyVerified of [false, true]) {
    const identityPath = kind === 'staff' ? '/api/mobile/session' : '/api/client/me';
    let checks = 0;
    const app = fixture({
      saved: bound(kind, TOKEN_A),
      beforePosition: async () => { throw new Error('GPS cancelled'); },
      respond: request => {
        if (request.path === identityPath) {
          checks++;
          return !previouslyVerified && checks === 1
            ? json({ success: false, error: 'Temporary outage' }, 503)
            : json(kind === 'staff' ? staffBody : clientBody);
        }
        throw new Error('Unexpected request after cancelled GPS: ' + request.path);
      },
    });
    await app.flush();
    assert.equal(app.value.identity?.kind ?? null, previouslyVerified ? kind : null);
    await assert.rejects(app.login({ identifier: 'different-account', password: 'fixture' }), /GPS cancelled/);
    assert.equal(app.saved, null, 'Explicit account selection retires the older local bearer even if GPS fails');
    assert.equal(app.value.identity, null, 'Cancelled GPS cannot leave the older actor visible');
    await app.foreground();
    assert.equal(app.value.identity, null, 'Foreground cannot resurrect the retired account');
    assert.equal(checks, 1, 'No old identity retry after explicit account selection');
    assert.equal(app.requests.length, 1, 'Cancelled GPS never sends new credentials or old heartbeat');
    assert.equal(app.value.loading, false);
    assert.match(app.value.error, /GPS cancelled/);
  }
}


 // Confirmed revocation must fail closed even when SecureStore deletion fails.
 // Do not claim the old disk token was removed or retry it on foreground.
for (const kind of ['staff', 'client']) {
  const identityPath = kind === 'staff' ? '/api/mobile/session' : '/api/client/me';
  const revokePath = kind === 'staff' ? '/api/session-location' : '/api/client/session-heartbeat';
  for (const initiallyVerified of [false, true]) {
    const app = fixture({
      saved: bound(kind, TOKEN_A),
      beforeDelete: async () => { throw new Error('Secure storage unavailable'); },
      respond: request => {
        if (request.path === identityPath && initiallyVerified) return json(kind === 'staff' ? staffBody : clientBody);
        if (request.path === identityPath || request.path === revokePath) return json({ error: 'Session revoked' }, 401);
        if (request.path === '/api/session-heartbeat') return json({ success: true });
        throw new Error('Unexpected request after revocation: ' + request.path);
      },
    });
    await app.flush();
    assert.equal(app.value.identity?.kind ?? null, initiallyVerified ? kind : null);
    await app.foreground();
    assert.equal(app.value.identity, null, 'Confirmed revocation must retire the actor even when deletion fails');
    assert.equal(app.value.loading, false);
    assert.match(app.value.error, /Session revoked.*Secure storage could not be cleared/);
    assert.deepEqual(app.saved, bound(kind, TOKEN_A), 'Storage deletion failure must not be reported as success');
    assert.equal(app.clearCalls, 1);
    const count = app.requests.length;
    await app.foreground();
    assert.equal(app.requests.length, count, 'No foreground retries or heartbeat after confirmed revocation');
  }
}

console.log('Mobile auth runtime: web discovery, transient restore, foreground revalidation, confirmed revocation, new-login isolation, overlapping login ordering and verified identities passed');
