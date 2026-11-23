const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ts = require(process.env.TYPESCRIPT_PATH || 'typescript');
const root = path.join(__dirname, '..');
function compile(file, imports = {}) {
  const input = fs.readFileSync(path.join(root, file), 'utf8');
  const { outputText, diagnostics } = ts.transpileModule(input, { reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: file });
  assert.deepEqual(diagnostics, []);
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, name => {
    if (!(name in imports)) throw new Error('Unexpected import: ' + name);
    return imports[name];
  });
  return module.exports;
}
const nativeContract = 'apps/mobile/src/lib/app-display-copy.ts';
const workerContract = 'app/lib/mobile-display-copy-contract.ts';
assert.equal(fs.readFileSync(path.join(root, nativeContract), 'utf8'), fs.readFileSync(path.join(root, workerContract), 'utf8'),
  'Worker and native copy contracts must stay byte-identical without cross-importing Expo');
const copy = compile(workerContract);
const actors = {
  admin: { staffId: 1, role: 'admin', permissions: ['*'] },
  second: { staffId: 2, role: 'super_admin', permissions: ['*'] },
  limited: { staffId: 3, role: 'admin', permissions: ['ui.customize'] },
  staff: { staffId: 4, role: 'staff', permissions: ['*'] },
};
let outage = false;
const route = compile('app/routes/api.mobile.display-copy.ts', {
  '../lib/auth.server': {
    getStaffSession(_env, request, touch, options) {
      assert.equal(touch, false); assert.equal(options.throwOnError, true);
      if (outage) throw new Error('synthetic database outage');
      return actors[request.headers.get('x-test-actor')] || null;
    },
    hasPermission(actor, key) { return actor.permissions.includes('*') || actor.permissions.includes(key); },
    isSameOrigin(request) { return request.headers.get('origin') === new URL(request.url).origin; },
  },
  '../lib/mobile-display-copy-contract': copy,
});
const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); INSERT INTO settings VALUES('payments_live_enabled','unchanged'),('role_policy','unchanged'),('other_brand','unchanged')");
let beforeRun;
const adapter = { prepare(sql) { return { bind(...params) { return {
  first() { return db.prepare(sql).get(...params); },
  run() { if (beforeRun) { const hook = beforeRun; beforeRun = undefined; hook(); }
    return { meta: db.prepare(sql).run(...params) }; },
}; } }; } };
const context = { cloudflare: { env: { DB: adapter } } };
function call(method, actor, data, { admin, origin } = {}) {
  const url = 'https://erp.example/api/mobile/display-copy' + (admin ? '?view=admin' : '');
  const request = new Request(url, { method,
    headers: { 'x-test-actor': actor || '', 'content-type': 'application/json', origin: origin || 'https://erp.example' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return route[method === 'GET' ? 'loader' : 'action']({ request, context });
}
const request = (operation, baseRevision = '', draftRevision = '', copy) =>
  ({ operation, baseRevision, draftRevision, ...(copy === undefined ? {} : { copy }) });
const payload = async (response, status = 200) => {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  return response.json();
};
(async () => {
  assert.deepEqual(await payload(await call('GET')), { published: copy.EMPTY_PUBLISHED });
  assert.equal((await call('GET', '', undefined, { admin: true })).status, 401);
  assert.equal((await call('GET', 'staff', undefined, { admin: true })).status, 403);
  outage = true;
  assert.equal((await call('GET', 'admin', undefined, { admin: true })).status, 503);
  assert.deepEqual(await payload(await call('GET')), { published: copy.EMPTY_PUBLISHED });
  outage = false;
  assert.equal((await call('POST', '', request('draft', '', '', {}))).status, 401);
  assert.equal((await call('POST', 'staff', request('draft', '', '', {}))).status, 403);
  assert.equal((await call('POST', 'admin', request('draft', '', '', {}), { origin: 'https://untrusted.example' })).status, 403);
  for (const invalid of [
    { logo: { en: 'replacement' } }, { role: { en: 'admin' } }, { payment: { en: 'routing' } },
    { homeTitle: { bn: '<b>ফাঁদ</b>' } }, { homeTitle: { fr: 'Bonjour' } }, { homeTitle: { en: 'x'.repeat(37) } },
    { homeTitle: { en: 'hi\u202E' } }, JSON.parse('{"__proto__":{"en":"not allowed"}}'),
  ]) assert.equal((await call('POST', 'admin', request('draft', '', '', invalid))).status, 400);
  assert.equal((await call('POST', 'admin', request('draft', '', '', { homeTitle: { en: 'a'.repeat(17000) } }))).status, 400);
  const saved = await payload(await call('POST', 'admin', request('draft', '', '', { homeTitle: { bn: ' স্বাগতম ' }, clientsTitle: { en: 'Fiber clients' } })));
  assert.deepEqual(saved.draft.copy, { homeTitle: { bn: 'স্বাগতম' }, clientsTitle: { en: 'Fiber clients' } });
  assert.equal((await payload(await call('GET', 'second', undefined, { admin: true }))).draft, null);
  assert.deepEqual((await payload(await call('GET'))).published.copy, {});
  assert.equal(copy.displayLabel(saved.draft.copy, 'homeTitle', 'en'), 'Good morning');
  assert.equal(copy.displayLabel(saved.draft.copy, 'clientsTitle', 'bn'), 'গ্রাহক তালিকা');
  const second = await payload(await call('POST', 'second', request('draft', '', '', { homeTitle: { en: 'Other edit' } })));
  const lim = await payload(await call('POST', 'limited', request('draft', '', '', { homeTitle: { en: 'Limited edit' } })));
  assert.equal((await call('POST', 'limited', request('publish', '', lim.draft.revision))).status, 403);
  assert.equal((await call('POST', 'admin', request('publish', '', saved.draft.revision, { loginTitle: { en: 'Not in draft' } }))).status, 400);
  const synt = crypto.randomUUID();
  beforeRun = () => db.prepare('UPDATE settings SET value=? WHERE key=?').run(
    JSON.stringify({ ...second.draft, revision: synt }), 'mobile.display_copy.v1.draft.2');
  assert.equal((await call('POST', 'second', request('publish', '', second.draft.revision))).status, 409);
  assert.deepEqual((await payload(await call('GET'))).published.copy, {});
  const result = await payload(await call('POST', 'admin', request('publish', '', saved.draft.revision)));
  assert.deepEqual((await payload(await call('GET'))).published, result.published);
  assert.equal(copy.displayLabel(result.published.copy, 'homeTitle', 'bn'), 'স্বাগতম');
  assert.equal((await call('POST', 'second', request('publish', result.published.revision, synt))).status, 409);
  assert.equal((await call('POST', 'second', request('publish', '', synt))).status, 409);
  const reset = await payload(await call('POST', 'admin', request('draft', result.published.revision, saved.draft.revision, {
    homeTitle: { bn: '    ' },
  })));
  const fallback = await payload(await call('POST', 'admin', request('publish', result.published.revision, reset.draft.revision)));
  assert.equal(copy.displayLabel(fallback.published.copy, 'homeTitle', 'bn'), 'শুভ সকাল');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM settings WHERE value='unchanged'").get().n, 3);
  for (const filename of ['apps/mobile/src/components/app-display-copy-provider.tsx', 'apps/mobile/src/app/app-text-settings.tsx']) {
    const input = fs.readFileSync(path.join(root, filename), 'utf8');
    const { diagnostics } = ts.transpileModule(input, { reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: filename });
    assert.deepEqual(diagnostics, []);
  }
  console.log('PASS: server route, real SQLite CAS, permission barriers, bounded allowlist, draft isolation, publication, localization fallback, fixed non-copy settings, mobile syntax');
})().catch(error => { console.error(error); process.exitCode = 1; });
