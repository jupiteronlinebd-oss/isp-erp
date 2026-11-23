// Render the actual shared ErrorBoundary. Route context is isolated and no
// loader, session, database or network operation is called by this UI test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let routeError;
let apiCalls = 0;
const unexpected = () => { apiCalls++; throw new Error('Error presentation must not invoke a server API'); };
const output = ts.transpileModule(fs.readFileSync(path.resolve('app/root.tsx'), 'utf8'), {
  fileName: 'root.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const exported = {};
vm.runInNewContext(output, {
  exports: exported,
  require(specifier) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === 'react-router') return {
      useRouteError: () => routeError,
      isRouteErrorResponse: value => value != null && typeof value.status === 'number' && typeof value.statusText === 'string' && typeof value.internal === 'boolean' && 'data' in value,
    };
    if (['./lib/language-preference','./lib/use-ui-language','./lib/ui-settings.server','./lib/ui-catalog','./components/PublishedUi','./lib/ui-navigation','./components/ErpAppearance','./lib/erp-appearance','./components/StaffAccountMenu','./components/PageHelp','./components/CustomerSearch','./components/PageGlobalSearch','./lib/hrm-staff-document-access.server','./lib/software-subscription'].includes(specifier)) return new Proxy({}, {get:()=>unexpected});
    if (specifier === './lib/db') return { getDashboardStats: unexpected };
    if (specifier === './lib/auth.server') return { getStaffSession: unexpected, hasPermission: unexpected };
    if (specifier === './lib/customer-branch-scope.server') return { STAFF_CUSTOMER_SCOPE_SQL: 'fixture-scope' };
    if (specifier === './locales') return { translateText: text => text };
    if (specifier === './lib/ui-language-context') return { UiLanguageContext: React.createContext('bn') };
    if (specifier === './components/SessionLocationGuard' || specifier === './components/StaffErpPageAudit') return { default: unexpected };
    if (specifier.endsWith('.css')) return {};
    throw new Error('Unexpected import: ' + specifier);
  },
  console,
  URL,
  Date,
  Error,
  Response,
  fetch: unexpected,
}, { filename: 'root.error-boundary.cjs' });

const secret = 'private_database_table_or_internal_trace';
const responseError = status => ({ status, statusText: secret, internal: false, data: secret });
for (const [error, title, detail, signIn] of [
  [responseError(401), 'Sign in required', 'Please sign in to continue.', true],
  [responseError(403), 'Access denied (403)', 'Contact your administrator if you need access.', false],
  [responseError(404), 'Page not found (404)', 'The requested page was not found.', false],
  [responseError(500), 'Unexpected Server Error', 'Please try again or contact support.', false],
  [new Error(secret), 'Unexpected Server Error', 'Please try again or contact support.', false],
  [{ status: 401, message: secret }, 'Unexpected Server Error', 'Please try again or contact support.', false],
]) {
  routeError = error;
  const html = renderToStaticMarkup(React.createElement(exported.ErrorBoundary));
  assert.ok(html.includes(`<h1>${title}</h1>`), `Wrong title for ${error.status ?? 'Error'}: ${html}`);
  assert.ok(html.includes(detail));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('href="/"'), 'Every error keeps a safe dashboard destination');
  assert.equal(html.includes('href="/login"'), signIn, 'Only an actual401 offers sign in');
  assert.ok(!html.includes(secret), 'Internal error/status text must not appear in the page');
  assert.equal(apiCalls, 0);
}
console.log('PASS actual shared ErrorBoundary:401 sign-in,403 access denied,404 not found,500/unknown safe fallback; no internal detail, automatic redirects or server calls.');
