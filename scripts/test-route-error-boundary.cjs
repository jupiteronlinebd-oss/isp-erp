// Render the actual shared ErrorBoundary. Route context is isolated and no
// loader, session, database or network operation is called by this UI test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
// Load real dependency exports; do not bypass permission or data-scope checks.
function loadPureFixtureModule(file) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{exports,Response,URL,TextEncoder,crypto:require('node:crypto').webcrypto,
    require(name){throw Error('Unexpected pure fixture dependency: '+name);}});
  return exports;
}
const upstreamVendorDirectoryFixture = loadPureFixtureModule('app/lib/upstream-vendor-directory.server.ts');
const customerScopeFixture = loadPureFixtureModule('app/lib/customer-branch-scope.server.ts');
const vatFixtureColumns = ['price_mode','vat_mode','vat_percent','base_amount_paisa','vat_amount_paisa','total_amount_paisa'];

let routeError;
let apiCalls = 0;
const unexpected = () => { apiCalls++; throw new Error('Error presentation must not invoke a server API'); };
const output = ts.transpileModule(fs.readFileSync(path.resolve('app/root.tsx'), 'utf8'), {
  fileName: 'root.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const exported = {};
// Use the real optional POP label helper in each isolated root context.
const popLabelsModule = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/pop-display-labels.server.ts','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:popLabelsModule});
// Exercise the real update hook during shell SSR without a browser or network.
// Effects stay deferred until hydration; error presentation must never call it.
const customerUpdates = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/customer-updates.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: customerUpdates,
  require(name) {
    if (name === 'react') return React;
    if (name === 'react-router') return {
      useNavigation: () => ({ state: 'idle' }),
      useRevalidator: () => ({ state: 'idle', revalidate: unexpected }),
    };
    throw new Error('Unexpected update-hook dependency: ' + name);
  },
});
vm.runInNewContext(output, {
  exports: exported,
  require(specifier) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === 'react-router') return {
      useRouteError: () => routeError,
      isRouteErrorResponse: value => value != null && typeof value.status === 'number' && typeof value.statusText === 'string' && typeof value.internal === 'boolean' && 'data' in value,
    };
    if (['./lib/language-preference','./lib/use-ui-language','./lib/ui-settings.server','./lib/ui-contract','./lib/ui-catalog','./components/PublishedUi','./lib/ui-navigation','./components/ErpAppearance','./lib/erp-appearance','./components/StaffAccountMenu','./components/PageHelp','./components/CustomerSearch','./components/NetworkManagementNav','./lib/hrm-staff-document-access.server','./lib/software-subscription'].includes(specifier)) return new Proxy({}, {get:()=>unexpected});
    if (specifier === './lib/pop-display-labels.server') return popLabelsModule;
    if (specifier === './lib/db') return { getDashboardStats: unexpected };
    if (specifier === './lib/customer-updates') return customerUpdates;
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
  [responseError(503), 'Service temporarily unavailable (503)', 'temporary outage does not mean your session expired', false],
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
  assert.equal(html.includes('href="/login"'), signIn, 'Only an actual 401 offers sign in');
  assert.equal(html.includes('Retry this page</button>'), error.status === 503,
    'Only a retryable 503 offers manual recovery; no implicit sign out or reload');
  assert.ok(!html.includes(secret), 'Internal error/status text must not appear in the page');
  assert.equal(apiCalls, 0);
}
console.log('PASS actual shared ErrorBoundary:401 sign-in,403 access denied,404 not found,503 manual retry,500/unknown safe fallback; no internal detail, automatic redirects or server calls.');

// Render the real shell and CustomerSearch. The outlet represents a page-owned
// GET form; global navigation must neither add a second launcher nor remove it.
const link = ({to, children, end, ...props}) => React.createElement('a', {...props, href:to}, children);
const searchModule = {}, erpSearchShared = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/erp-search.shared.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText,{exports:erpSearchShared});
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/CustomerSearch.tsx','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText, {exports:searchModule,require:name=>name==='react-router'?{Link:link}:name.endsWith('erp-search.shared')?erpSearchShared:require(name)});
const networkNavModule = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/NetworkManagementNav.tsx','utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText,{exports:networkNavModule,URLSearchParams,require:name=>name==='react-router'?{Link:link}:name.endsWith('.css')?{}:require(name)});
// Test the actual shared network workspace visibility, not a copied menu.
const sectionLinks=(role,permissions)=>networkNavModule.visibleNetworkSections(role,permissions).flatMap(section=>section.links.map(link=>link.to));
assert.equal(sectionLinks(null,[]).length,0);
assert.equal(sectionLinks('staff',['billing.view']).length,0);
assert.ok(sectionLinks('staff',['customers.view']).includes('/network/online-clients'));
assert.ok(sectionLinks('staff',['customers.view']).includes('/network/online-clients?view=network'));
assert.ok(!sectionLinks('staff',['billing.view']).includes('/network/online-clients?view=network'));
const renderNetworkView=search=>renderToStaticMarkup(React.createElement(networkNavModule.NetworkManagementNav,{role:'staff',permissions:['customers.view'],pathname:'/network/online-clients',hash:'',search,lang:'en',t:value=>value}));
const compactNav=renderNetworkView('?view=network&q=sample');
assert.match(compactNav,/href="\/network\/online-clients\?view=network"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/network\/online-clients\?view=network"/);
assert.equal((compactNav.match(/aria-current="page"/g)||[]).length,1);
const standardNav=renderNetworkView('?q=sample');
assert.match(standardNav,/href="\/network\/online-clients"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/network\/online-clients"/);
assert.equal((standardNav.match(/aria-current="page"/g)||[]).length,1);

assert.ok(!sectionLinks('staff',['customers.view']).includes('/modules/mikrotik'));
assert.ok(!sectionLinks('staff',['customers.view']).includes('/network/nms'));
assert.ok(sectionLinks('staff',['network.olt.view']).includes('/network/olt-router-discovery#router-topology'));
assert.ok(sectionLinks('admin',['*']).includes('/modules/mikrotik'));
assert.ok(networkNavModule.isNetworkManagementPath('/network/switch/42'));
assert.ok(!networkNavModule.isNetworkManagementPath('/billing/list'));
let shellPath = '/billing/list', shellData;
const localSearch = React.createElement('form', {method:'get',action:'/billing/list','aria-label':'Local billing search'},
  React.createElement('input',{name:'q',defaultValue:'local query'}),React.createElement('button',{type:'submit'},'Search billing'));
const shell = {};
vm.runInNewContext(output, {exports:shell,console,URL,URLSearchParams,Date,Response,Request,fetch:unexpected,
  require(name) {
    if(name==='react'||name==='react/jsx-runtime')return require(name);
    if(name==='react-router')return {useLoaderData:()=>shellData,useLocation:()=>({pathname:shellPath,hash:'',search:''}),Link:link,NavLink:link,Outlet:()=>localSearch};
    if(name==='./lib/pop-display-labels.server')return popLabelsModule;
    if(name==='./components/CustomerSearch')return searchModule;
    if(name==='./components/NetworkManagementNav')return networkNavModule;
    if(name==='./lib/customer-updates')return customerUpdates;
    if(name==='./lib/use-ui-language')return {useUiLanguage:()=>({language:'en',t:value=>value,select:()=>{}})};
    if(name==='./lib/ui-navigation')return {navGroups:[]};
    if(name==='./lib/ui-catalog')return {defaultUi:()=>JSON.parse(fs.readFileSync('docs/white-label/jupiter-defaults.json','utf8'))};
    if(name==='./components/PublishedUi')return {PublishedRules:()=>null,PageWidgets:()=>null,themeVariables:()=>({})};
    if(name==='./lib/ui-language-context')return {UiLanguageContext:React.createContext('en')};
    if(name==='./components/PageHelp')return {PageHelp:()=>null};
    if(name==='./components/StaffAccountMenu')return {StaffAccountMenu:()=>null};
    if(name==='./components/ErpAppearance')return {ErpAppearance:()=>null};
    if(name==='./components/SessionLocationGuard'||name==='./components/StaffErpPageAudit')return {default:()=>null};
    if(name.endsWith('.css')||name.startsWith('./lib/')||name==='./components/PublishedUi'||name==='./locales')return {};
    throw Error('Unexpected shell dependency: '+name);
  },
});
for(const [role,permissions,allowed] of [['admin',[],true],['super_admin',[],true],['staff',['customers.view'],true],['staff',['*'],true],['staff',['billing.view'],true],['staff',['customers.list'],false],[null,[],false]]) {
  shellData={ui:null,brand:null,appearance:null,stats:null,subscription:null,sessionRole:role,sessionPermissions:permissions,assignedRoleNames:[],staffPhotoId:null,staffName:'Fixture'};
  for(const pathname of ['/billing/list','/billing/collections','/customers','/customers/','/network/online-clients','/customers/42','/support','/','/login']) {
    shellPath=pathname;
    const html=renderToStaticMarkup(React.createElement(shell.default));
    const customerForms=Array.from(html.matchAll(/<form\b[^>]*action="\/customers"[^>]*>[\s\S]*?<\/form>/g),match=>match[0]);
    const localDirectory=['/billing/list','/billing/collections','/customers','/customers/','/network/online-clients'].includes(pathname);
    assert.equal(customerForms.length,allowed&&!localDirectory&&pathname!=='/login'&&(pathname!=='/'||!(role==='admin'||role==='super_admin'||permissions.includes('*')||permissions.includes('customers.view')))?1:0,'Header search respects access; directories keep only their page-owned search');
    for(const form of customerForms) {
      assert.match(form,/method="get"/);
      assert.equal((form.match(/name="q"/g)||[]).length,1);
      assert.equal((form.match(/<button[^>]*type="submit"/g)||[]).length,1,'Header retains native GET search/Enter fallback');
    }
    assert.ok(html.includes(renderToStaticMarkup(localSearch)),'The page-owned local search stays intact');
    assert.doesNotMatch(html,/page-global-launch|page-global-dialog/);
    assert.equal((html.match(/<dialog[^>]*class="j-global-search"/g)||[]).length,allowed&&pathname!=='/login'?1:0,'The ERP result panel is present only for permitted signed-in sessions');
  }
}
assert.equal(apiCalls,0);
console.log('PASS actual App/CustomerSearch: permitted header GET search on other pages; no duplicate directory/dashboard/public search; local page search preserved.');

// A published menu with untouched colours still receives the V4 defaults.
// Explicitly edited palettes and pages outside the list retain their theme.
const defaultConfig=JSON.parse(fs.readFileSync('docs/white-label/jupiter-defaults.json','utf8'));
shellData={ui:{...defaultConfig,revision:1,customNav:false},brand:null,appearance:null,stats:null,subscription:null,sessionRole:'admin',sessionPermissions:['*'],assignedRoleNames:[],staffPhotoId:null,staffName:'Fixture'};
shellPath='/customers';
assert.match(renderToStaticMarkup(React.createElement(shell.default)),/data-list-reference="true"/,'Publishing menu/layout settings must not restore the legacy palette');
const shippedPrimary=defaultConfig.theme.presets[0].light.primary;
const customPrimary=shippedPrimary.toLowerCase()==='#9844cc'?'#A12345':'#9844CC';
shellData.ui.theme.presets[0].light.primary=customPrimary;
assert.doesNotMatch(renderToStaticMarkup(React.createElement(shell.default)),/data-list-reference="true"/,'An explicit custom palette retains priority');
shellData.ui.theme.presets[0].light.primary=shippedPrimary.toLowerCase()===shippedPrimary?shippedPrimary.toUpperCase():shippedPrimary.toLowerCase();
assert.match(renderToStaticMarkup(React.createElement(shell.default)),/data-list-reference="true"/,'Colour case alone does not indicate customization');
shellPath='/support';
assert.doesNotMatch(renderToStaticMarkup(React.createElement(shell.default)),/data-list-reference="true"/,'The list palette does not affect other pages');
console.log('PASS actual shell palette selection: published default receives V4 theme; custom palette and non-list pages remain unchanged.');

// Execute the actual private target-discovery function against a small DOM
// boundary fixture. No selector or target-selection logic is copied from it.
const help = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/components/PageHelp.tsx','utf8')+'\nexport const testHelpTargets=helpTargets;\n', {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText, {exports:help,getComputedStyle:()=>({visibility:'visible'}),require:name=>name==='react'||name==='react/jsx-runtime'?require(name):{}});
const modalSelector='dialog[open]:not(.page-help-dialog),[role=dialog]:not(.page-help-dialog)';
function helpNode(tag,attributes={},text='') {
  return {tagName:tag.toUpperCase(),textContent:text,hidden:false,queries:{},ancestors:{},
    getAttribute(name){return attributes[name]??null;},hasAttribute(name){return Object.hasOwn(attributes,name);},
    matches(selector){return selector===tag||selector==='.'+attributes.class;},
    closest(selector){return this.ancestors[selector]??null;},
    querySelectorAll(selector){return this.queries[selector]||[];},querySelector(selector){return this.querySelectorAll(selector)[0]||null;},
    getClientRects(){return this.hidden?[]:[{}];},cloneNode(){return {textContent:text,querySelectorAll:()=>[]};},
  };
}
const helpRoot=helpNode('main',{class:'j-content'}), heading=helpNode('h1',{},'Billing');
const field=helpNode('input',{'aria-label':'Customer search'});
const forms=[{}, {method:'get'}, {method:'GET'}, {method:'post'}, {method:'GET','data-help-section':''}, {method:'post'}].map(attributes=>{
  const form=helpNode('form',attributes);form.queries['input:not([type=hidden]),select,textarea']=[field];return form;
});
forms[5].hidden=true;
const dialog=helpNode('dialog',{'aria-label':'Receive bill'}),dialogForm=helpNode('form',{method:'post'});
dialog.queries.form=[dialogForm];dialogForm.ancestors[modalSelector]=dialog;dialogForm.queries['input:not([type=hidden]),select,textarea']=[field];
const section=helpNode('section',{'data-help-section':'','aria-label':'Advanced options'});
helpRoot.queries['h1,h2,h3,[role=heading]']=[heading];helpRoot.queries[modalSelector]=[dialog];
helpRoot.queries['form,[data-help-section]']=[...forms,dialogForm,section];
const targets=Array.from(help.testHelpTargets(helpRoot));
assert.deepEqual(targets.map(target=>target.type),['page','dialog','form','form','section']);
assert.equal(targets[0].scope,helpRoot,'Page help retains the full page, including GET filter fields');
assert.equal(targets[2].scope,forms[3],'POST entry forms retain their guide');
assert.equal(targets[3].scope,forms[4],'Explicit help sections remain available on GET forms');
assert.ok(!targets.some(target=>forms.slice(0,3).includes(target.scope)),'Utility GET forms do not receive another toolbar child');
console.log('PASS actual PageHelp discovery: page/dialog/POST/explicit-section guides retained; default/GET utility forms and hidden forms do not gain toolbar buttons.');


// Exercise the actual root loader as well: a missing/malformed optional UI
// publication or capability-table outage must not turn every Dashboard menu
// navigation into an Unexpected Server Error. Staff authorization is still
// checked independently; no production DB, KV, or external network is used.
void (async () => {
  let fault = 'publication';
  const staff = { staffId: 9, name: 'Scoped staff fixture', email: 'staff@example.invalid', role: 'staff', permissions: [] };
  const fixtureUi = { revision: 4, config: {
    branding: { companyName: 'Fixture', tagline: { en: 'Fixture', bn: 'Fixture' } },
    theme: { mode: 'light', activePreset: 'default', presets: [{ key: 'default', light: {}, dark: {} }], typography: {fontFamily: 'Inter'} },
    navigation: { items: [] }, actions: [], widgets: [], tables: []
  } };
  const scopedUi = { revision: 4, navigation: { items: [] }, actions: [] };
  let sessionChecks = 0, projectionChecks = 0, authFault = 'none', labelFault = false, labelReads = 0;
  const rootExports = {};
  vm.runInNewContext(output, {
    exports: rootExports,
    require(name) {
      if (name === 'react' || name === 'react/jsx-runtime') return require(name);
      if (name === 'react-router') return {};
      if (name === './lib/language-preference') return { requestLanguage: () => 'bn' };
      if (name === './lib/ui-settings.server') return {
        async published() {
          if (fault === 'publication') throw new Error('D1 publication read failed');
          if (fault === 'malformed') return { revision: 4, config: { branding: null, theme: null } };
          if (fault === 'missing-tagline') return { revision: 4, config: { ...fixtureUi.config, branding: { companyName: 'Incomplete' } } };
          if (fault === 'empty-presets') return { revision: 4, config: { ...fixtureUi.config, theme: { ...fixtureUi.config.theme, presets: [] } } };
          if (fault === 'missing-typography') return { revision: 4, config: { ...fixtureUi.config, theme: { ...fixtureUi.config.theme, typography: null } } };
          return fixtureUi;
        },
        async staffProjection() {
          projectionChecks++;
          if (fault === 'projection') throw new Error('Optional capabilities query failed');
          return scopedUi;
        },
      };
      if (name === './lib/ui-contract') return {
        validateUi(config) {
          // Mirror the contract's theme invariant at this isolated loader boundary.
          // A top-level array check alone misses an empty preset list, which
          // would throw in themeVariables() during shared menu rendering.
          if (!config?.branding?.companyName || !config.branding.tagline?.en || !config.branding.tagline?.bn
            || !Array.isArray(config.theme?.presets)
            || !config.theme.presets.some(p => p?.key === config.theme.activePreset)
            || !config.theme.typography?.fontFamily
            || !Array.isArray(config.navigation?.items) || !Array.isArray(config.actions)
            || !Array.isArray(config.widgets) || !Array.isArray(config.tables)) {
            throw new Error('Invalid published UI contract');
          }
        },
      };
      if (name === './lib/auth.server') return {
        getStaffSession: async (_env, _request, _touch, options) => {
          sessionChecks++;
          assert.equal(options?.throwOnError, true, 'Auth lookup must distinguish store failure from missing session');
          if (authFault === 'store') throw new Error('Transient staff session store outage');
          return authFault === 'expired' ? null : staff;
        },
        hasPermission: () => false,
      };
      if (name === './lib/hrm-staff-document-access.server') return { permittedStaffDocumentAction: () => false };
      if (name === './lib/customer-updates') return customerUpdates;
      if (name === './lib/erp-appearance') return { appearanceKey: 'erp.appearance', validAppearance: () => false };
      if (name === './lib/pop-display-labels.server') return popLabelsModule;
      if (name.endsWith('.css')) return {};
      if ([
        './lib/use-ui-language', './lib/ui-catalog', './components/PublishedUi',
        './lib/ui-navigation', './components/NetworkManagementNav', './components/ErpAppearance', './components/StaffAccountMenu',
        './components/PageHelp', './components/CustomerSearch',
        './lib/software-subscription', './locales', './lib/ui-language-context',
        './components/SessionLocationGuard', './components/StaffErpPageAudit',
      ].includes(name)) return {};
      if (name === './lib/db') return { getDashboardStats: unexpected };
      throw new Error('Unexpected root loader import: ' + name);
    },
    console, URL, Date, Response, Request, Error, fetch: unexpected,
  }, { filename: 'root.optional-ui-fallback.cjs' });
  const env = {
    CACHE: {},
    DB: { prepare(sql) {
      assert.ok(sql.includes('FROM settings'), 'Only optional presentation reads are needed for the scoped fixture');
      if (sql.includes("key IN ('pop_label','master_pop_label','sub_pop_label')")) return { async all() {
        labelReads++;
        if (labelFault) throw new Error('Optional POP label read failed');
        return { results:[{key:'pop_label',value:'  Fixture POP  '},{key:'master_pop_label',value:'<invalid>'}] };
      }};
      return { bind: () => ({ first: async () => null }) };
    } },
  };
  const context = { cloudflare: { env } };
  const load = path => rootExports.loader({ context, request: new Request('https://erp.jupiterbd.net' + path) });

  const publicPage = await load('/login');
  assert.equal(publicPage.ui, null);
  assert.equal(publicPage.brand, null);
  assert.equal(publicPage.sessionRole, null);
  assert.equal(sessionChecks, 0, 'Public route must not require authenticated staff');
  const failedPublication = await load('/dashboard');
  assert.equal(failedPublication.ui, null);
  assert.equal(failedPublication.brand, null);
  assert.equal(failedPublication.sessionRole, 'staff', 'UI outage never changes a valid staff identity');
  assert.deepEqual(Array.from(failedPublication.sessionPermissions), [], 'Do not add permissions as a fallback');
  assert.equal(projectionChecks, 0, 'No projection should run for an absent publication');

  // Previous root fallback caught thrown reads, but not a *returned* corrupt
  // cached JSON snapshot (brand.tagline/theme access could still throw).
  for (const bad of ['malformed', 'missing-tagline', 'empty-presets', 'missing-typography']) {
    fault = bad;
    const publicFallback = await load('/login');
    assert.equal(publicFallback.brand, null, 'Public login must survive invalid cached branding');
    const staffFallback = await load('/dashboard');
    assert.equal(staffFallback.brand, null);
    assert.equal(staffFallback.ui, null, 'Never publish partial, unscoped UI settings');
    assert.equal(staffFallback.sessionRole, 'staff', 'Invalid UI config must not revoke staff session');
    assert.deepEqual(Array.from(staffFallback.sessionPermissions), [], 'No privilege escalation during fallback');
    assert.equal(projectionChecks, 0, 'Invalid UI snapshot must not run projection');
  }

  fault = 'projection';
  const failedProjection = await load('/dashboard');
  assert.equal(failedProjection.ui, null, 'Failed permission-scoped customization must not be exposed');
  assert.equal(failedProjection.sessionRole, 'staff');
  assert.ok(failedProjection.brand, 'Branding can remain available when only projection fails');
  fault = 'none';
  const healthy = await load('/dashboard');
  assert.equal(healthy.ui, scopedUi, 'Healthy scoped customization must remain unchanged');
  assert.equal(healthy.sessionRole, 'staff');
  assert.equal(projectionChecks, 2);
  assert.equal(sessionChecks, 7);
  // A staff D1/KV outage must not silently downgrade an authenticated ERP
  // navigation to anonymous or a 401 sign-in message. Invalid sessions remain
  // anonymous, and public login never depends on the staff session store.
  authFault = 'store';
  await assert.rejects(load('/dashboard'), error =>
    error instanceof Response && error.status === 503 && error.status !== 401,
    'Transient authenticated session read failure is retryable, not logout');
  const callsBeforePublic = sessionChecks;
  const loginDuringOutage = await load('/login');
  assert.equal(loginDuringOutage.sessionRole, null);
  assert.equal(sessionChecks, callsBeforePublic, 'Public login cannot depend on staff DB availability');
  authFault = 'expired';
  const revoked = await load('/dashboard');
  assert.equal(revoked.sessionRole, null, 'Actual absent/revoked session remains anonymous');
  assert.deepEqual(Array.from(revoked.sessionPermissions), [], 'A missing session never grants permissions');
  assert.equal(sessionChecks, 9);
  assert.equal(labelReads, 7, 'Public and missing/revoked sessions never read POP labels');
  assert.equal(healthy.popLabels.pop, 'Fixture POP');
  assert.equal(healthy.popLabels.master, null, 'Invalid presentation text must not be returned');
  assert.equal(healthy.popLabels.sub, null);
  authFault = 'none';
  labelFault = true;
  const labelUnavailable = await load('/dashboard');
  assert.equal(labelUnavailable.sessionRole, 'staff');
  assert.equal(labelUnavailable.ui, scopedUi);
  assert.equal(JSON.stringify(labelUnavailable.popLabels), JSON.stringify(popLabelsModule.noPopLabels));
  assert.deepEqual(Array.from(labelUnavailable.sessionPermissions), []);
  assert.equal(labelReads, 8);
  assert.equal(apiCalls, 0, 'Optional UI tests must never access a real service');
  console.log('PASS actual root loader: public/staff navigation survives optional publication or scoped UI projection failures without broadening permissions.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// BTRC menu and CSV resource must fail closed on session-store errors without
// misreporting them as expiry. Run the actual read-only route implementations.
(async () => {
  for (const [filename, name] of [
    ['app/routes/btrc-client-detail.tsx', 'loader'],
    ['app/lib/btrc-client-detail-csv.server.ts', 'downloadBtrcClientCsv'],
  ]) {
    const isPage = name === 'loader';
    let fault = 'store', reportReads = 0;
    const fixture = { permissions: ['btrc.dis.view', 'btrc.dis.export'] };
    const exported = {};
    const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(js, {
      exports: exported, URL, Response, Request,
      require(specifier) {
        if (specifier.endsWith('/auth.server')) return {
          async getStaffSession(_env, _request, touch, options) {
            assert.equal(touch, false);
            assert.equal(options?.throwOnError, true);
            if (fault === 'store') throw new Error('Private session store failure');
            if (fault === 'expired') return null;
            return fixture;
          },
          hasPermission: (session, permission) => session.permissions.includes(permission),
        };
        if (specifier.endsWith('/btrc-client-report-data')) return {
          readFilters: () => { reportReads++; return {}; },
          validDate: () => true, validMonth: () => true,
          headers: ['fixture'], csvCell: value => value,
          whereFor: () => ({sql: '', values: []}), selectSql: 'SELECT fixture', baseSql: ' FROM fixture',
        };
        if (specifier === 'react-router' || specifier.endsWith('/use-ui-language')) return {};
        if (specifier === 'react/jsx-runtime') return require(specifier);
        throw new Error('Unexpected BTRC route import: ' + specifier);
      },
    });
    const env = {DB: {prepare() {
      assert.equal(fault, 'healthy', 'Never query report data before authorization');
      return {bind: () => ({all: async () => ({results: []})})};
    }}};
    const request = new Request('https://erp.jupiterbd.net/reports/btrc-client-detail' + (isPage ? '?format=csv' : '.csv'));
    const load = () => exported[name]({request, context: {cloudflare: {env}}});
    await assert.rejects(load(), asyncError => asyncError instanceof Response &&
      asyncError.status === 503 && asyncError.headers.get('Cache-Control') === 'no-store');
    fault = 'expired';
    await assert.rejects(load(), error => error instanceof Response && error.status === 401);
    fault = 'healthy';
    fixture.permissions = [];
    await assert.rejects(load(), error => error instanceof Response && error.status === 403);
    assert.equal(reportReads, 0, 'No report reads for unavailable, expired or denied session');
    fixture.permissions = ['btrc.dis.view'];
    await assert.rejects(load(), error => error instanceof Response && error.status === 403);
    fixture.permissions.push('btrc.dis.export');
    const result = await load();
    assert.equal(result.status, isPage ? 302 : 200);
    if (isPage) assert.match(result.headers.get('Location'), /btrc-client-detail\.csv/);
    else assert.match(result.headers.get('Content-Type'), /text\/csv/);
  }
  console.log('PASS BTRC detail and CSV: retryable auth-store outage, real expiry and permission denial remain distinct.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// Monthly DIS and upstream report loaders use strict session lookup, without
// changing the existing manual snapshot or upstream import action paths.
(async () => {
  for (const [filename, permission, route] of [
    ['app/routes/btrc-dis-report.tsx', 'btrc.dis', 'btrc-dis'],
    ['app/routes/btrc-upstream-report.tsx', 'btrc.upstream', 'btrc-upstream'],
  ]) {
    let fault = 'store', reads = 0, snapshotJson = '{"rows":[]}';
    const fixture = {permissions: [],staffId:42};
    const exported = {};
    const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
    }).outputText;
    vm.runInNewContext(js, {
      exports: exported, URL, Response, Request, TextEncoder, crypto:require('node:crypto').webcrypto,
      require(specifier) {
        if (specifier === '../lib/upstream-vendor-directory.server') return upstreamVendorDirectoryFixture;
        if (specifier.endsWith('/auth.server')) return {
          async getStaffSession(_env, _request, touch, options) {
            assert.equal(touch, false);
            assert.equal(options?.throwOnError, true);
            if (fault === 'store') throw new Error('Private session store failure');
            if (fault === 'expired') return null;
            return fixture;
          },
          getAdminSession() { assert.equal(route,'btrc-upstream');return fixture; },
          isSameOrigin: request => request.headers.get('Origin') === new URL(request.url).origin,
          hasPermission: (session, p) => session.permissions.includes(p),
        };
        if (specifier.endsWith('/btrc-dis-monthly')) return {
          generateMonthlyBtrcDisReport() { throw new Error('Read loader must not generate a snapshot'); },
        };
        if (specifier === 'react' || specifier === 'react-router' || specifier.endsWith('/use-ui-language')) return {};
        if (specifier.endsWith('/billing-vat')) {
          const vat = {};
          vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/billing-vat.ts','utf8'), {
            compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
          }).outputText,{exports:vat});
          return vat;
        }
        if (specifier.endsWith('/btrc-client-report-data')) {
          const helpers={};
          vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/btrc-client-report-data.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:helpers});
          return helpers;
        }
        if (specifier === 'react/jsx-runtime') return require(specifier);
        throw new Error('Unexpected monthly report import: ' + specifier);
      },
    });
    const result = {success:true,results: []};
    const statement = {bind: () => statement, all: async () => result,
      first: async () => ({report_json: snapshotJson, total: 0, bandwidth: 0, buying: 0})};
    const env = {DB: {prepare(sql) {
      assert.equal(fault, 'healthy');
      assert.ok(fixture.permissions.includes(permission + '.view'));
      assert.match(sql, /^(SELECT |PRAGMA table_info\(btrc_upstream_records\))/);
      reads++;
      if (route !== 'btrc-upstream') return statement;
      const rows = result.results.map((row,index)=>({id:index+1,report_month:'2026-10',...row}));
      const query = args => ({bind:(...values)=>query(values),async all(){
        let results;
        if (sql.startsWith('PRAGMA')) results=vatFixtureColumns.map(name=>({name}));
        else if (sql.includes('MAX(id) AS max_id')) results=[{total:rows.length,max_id:rows.at(-1)?.id??null}];
        else if (sql.includes('SUM(bandwidth_allocation)')) results=[{total:rows.length,bandwidth:rows.reduce((n,row)=>n+Number(row.bandwidth_allocation||0),0),buying:rows.reduce((n,row)=>n+Number(row.buying_price||0),0)}];
        else if (sql.includes('GROUP BY report_month')) results=[];
        else if (sql.includes('AND id>? AND id<=?')) results=rows.filter(row=>row.id>args[1]&&row.id<=args[2]).slice(0,250);
        else if (sql.includes('FROM btrc_upstream_records WHERE report_month=? ORDER BY')) results=rows;
        else throw Error('Unexpected upstream report fixture query: '+sql);
        return {success:true,results};
      }});
      return query([]);
    }}};
    const load = (csv = false, vat = '') => exported.loader({
      request: new Request('https://erp.jupiterbd.net/reports/' + route + '?month=2026-10' + (csv ? '&format=csv' : '') + (vat ? '&vat_option=' + vat : '')),
      context: {cloudflare: {env}},
    });
    for (const csv of [false, true]) {
      fault = 'store';
      await assert.rejects(load(csv), e => e instanceof Response && e.status === 503 && e.headers.get('Cache-Control') === 'no-store');
      fault = 'expired';
      await assert.rejects(load(csv), e => e instanceof Response && e.status === 401);
      fault = 'healthy';
      fixture.permissions = [];
      await assert.rejects(load(csv), e => e instanceof Response && e.status === 403);
    }
    assert.equal(reads, 0, 'No report queries without a valid view permission');
    fixture.permissions = [permission + '.view'];
    const page = await load();
    assert.equal(page.canExport, false);
    await assert.rejects(load(true), e => e instanceof Response && e.status === 403);
    fixture.permissions.push(permission + '.export');
    const csv = await load(true);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('Content-Type'), /text\/csv/);
    if(route==='btrc-dis'){
      snapshotJson=JSON.stringify({rows:[{client_username:'fixture',activation_date:'2026-10-01',selling_price_bdt_excluding_vat:300}]});
      await assert.rejects(load(false,'with_vat'),e=>e instanceof Response&&e.status===403);
      fixture.permissions.push('billing.vat.view');
      assert.equal((await load(false,'with_vat')).vatMissing,1);
      await assert.rejects(load(true,'with_vat'),e=>e instanceof Response&&e.status===409);
      const baseCsv=await (await load(true)).text();
      assert.match(baseCsv,/Selling Price BDT \(Excluding VAT\)/);
      assert.match(baseCsv,/"01-10-2026","300"/);
      snapshotJson=JSON.stringify({rows:[{client_username:'fixture',activation_date:'2026-10-01',selling_price_bdt_excluding_vat:300,selling_price_bdt_including_vat:315,price_snapshot_source:'verified_invoice_vat'}]});
      assert.equal((await load(false,'with_vat')).vatMissing,0);
      const grossCsv=await (await load(true,'with_vat')).text();
      assert.match(grossCsv,/Selling Price BDT \(Including VAT\)/);
      assert.match(grossCsv,/"01-10-2026","315"/);
      assert.equal(grossCsv.split('\r\n')[0].split(',').length,11);
    }else{
      result.results=[{operator_type:'IIG',operator_name:'=1+1',buying_price:102560}];
      const safeCsv=await (await load(true)).text();
      assert.ok(safeCsv.includes('"\'=1+1"'));
      assert.equal(safeCsv.split('\r\n')[0].split(',').length,9);
      await assert.rejects(load(true,'with_vat'),e=>e instanceof Response&&e.status===403);
      await assert.rejects(load(true,'bogus'),e=>e instanceof Response&&e.status===400);
      fixture.permissions.push('billing.vat.view');
      assert.equal((await load(false,'with_vat')).vatMissing,1);
      assert.equal((await load(false,'without_vat')).summary.buying,null);
      await assert.rejects(load(true,'with_vat'),e=>e instanceof Response&&e.status===409);
      const verified={operator_type:'IIG',operator_name:'fixture',bandwidth_allocation:641,unit_price:160,buying_price:102560,price_mode:'auto',vat_mode:'excluded',vat_percent:5,base_amount_paisa:10256000,vat_amount_paisa:512800,total_amount_paisa:10768800};
      result.results=[verified];
      const grossPage=await load(false,'with_vat');
      assert.equal(grossPage.rows[0].unit_price,168);
      assert.equal(grossPage.rows[0].buying_price,107688);
      assert.equal(grossPage.summary.buying,107688);
      assert.ok(!('vat_percent' in grossPage.rows[0]));
      const gross=await (await load(true,'with_vat')).text();
      assert.equal(gross.split('\r\n')[0].split(',').length,9);
      assert.match(gross,/"168"/);
      assert.match(gross,/"107688"/);
      const base=await load(false,'without_vat');
      assert.equal(base.rows[0].unit_price,160);
      assert.equal(base.summary.buying,102560);
      result.results=[{...verified,total_amount_paisa:1}];
      await assert.rejects(load(true,'without_vat'),e=>e instanceof Response&&e.status===409);
      let writes=[];
      const actionEnv={DB:{prepare(sql){
        if(sql==='PRAGMA table_info(btrc_upstream_records)')return {all:async()=>({success:true,results:vatFixtureColumns.map(name=>({name}))})};
        assert.match(sql,/^INSERT INTO btrc_upstream_records /);
        return {bind(...args){return {run:async()=>{writes.push({sql,args});return {success:true,meta:{changes:1}};}};}};
      }}};
      const fields={intent:'add',operator_type:'IIG',operator_name:'fixture',bandwidth_allocation:'641',unit_price:'160',bw_distribution_point:'NOC',activation_date:'2026-10-01',from_date:'2026-10-01',to_date:'2026-10-31',report_month:'2026-10',price_mode:'auto',vat_mode:'excluded',vat_percent:'5'};
      const add=(override={},origin='https://erp.jupiterbd.net')=>exported.action({request:new Request('https://erp.jupiterbd.net/reports/btrc-upstream',{method:'POST',headers:{Origin:origin},body:new URLSearchParams({...fields,...override})}),context:{cloudflare:{env:actionEnv}}});
      fixture.permissions=['btrc.upstream.manage'];
      await assert.rejects(add({},'https://other.example'),e=>e instanceof Response&&e.status===403);
      await assert.rejects(add(),e=>e instanceof Response&&e.status===403);
      assert.equal(writes.length,0);
      fixture.permissions.push('billing.vat.view');
      assert.equal((await add({activation_date:'2026-02-30'})).ok,false);
      assert.equal((await add({vat_percent:''})).ok,false);
      assert.equal((await add({bandwidth_allocation:''})).ok,false);
      assert.equal(writes.length,0);
      assert.equal((await add()).ok,true);
      assert.equal(writes.length,1);
      assert.equal(writes[0].args[10],42);
      assert.equal(writes[0].args[16],10768800);
    }
  }
  console.log('PASS monthly DIS and upstream report loaders: temporary session outage, expiry and permission checks remain distinct.');
})().catch(error => { console.error(error); process.exitCode = 1; });


// Security & Login Activity is a read-only API: no data is queried when the
// session store is unavailable, expired, or the existing permission is denied.
void (async () => {
  let fault = 'store', reads = 0;
  const session = {role:'staff',permissions:[]};
  const exported = {};
  const js = ts.transpileModule(fs.readFileSync('app/routes/api.security-activity.tsx','utf8'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(js,{
    exports:exported, Response,
    require(name) {
      if (!name.endsWith('/auth.server')) throw new Error('Unexpected import: '+name);
      return {
        async getStaffSession(_env,_request,touch,options) {
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(fault==='store') throw new Error('Private auth dependency failure');
          if(fault==='expired') return null;
          return session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
    },
  });
  const env={DB:{prepare(sql){
    assert.match(sql,/^SELECT /);
    reads++;
    return {all:async()=>({results:[]})};
  }}};
  const load=()=>exported.loader({request:new Request('https://erp.jupiterbd.net/api/security-activity'),context:{cloudflare:{env}}});
  for(const [state,status] of [['store',503],['expired',401],['healthy',403]]) {
    fault=state;
    const response=await load();
    assert.equal(response.status,status);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    const body=await response.json();
    assert.equal(body.success,false);
    assert.equal(body.retryable===true,status===503);
    assert.ok(!JSON.stringify(body).includes('Private auth dependency failure'));
  }
  assert.equal(reads,0);
  for(const [role,permissions] of [['staff',['security.activity.view']],['admin',[]],['super_admin',[]]]) {
    session.role=role;session.permissions=permissions;
    const response=await load();
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.deepEqual(await response.json(),{success:true,events:[]});
  }
  assert.equal(reads,3);
  console.log('PASS Security Activity API: temporary auth outage is retryable; expired, forbidden and authorized reads remain distinct.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Geofence reporting and policy saves must fail closed on a dependency outage.
// Unlike a genuinely expired session, an outage must not be described as 401.
void (async () => {
  let fault='store', calls=0, reads=0, writes=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const exported={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/api.security-geofence.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(js,{
    exports:exported,Response,URL,
    require(name){
      if(!name.endsWith('/auth.server'))throw Error('Unexpected import: '+name);
      return {
        async getStaffSession(_env,_request,touch,options){
          calls++;
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(fault==='store')throw Error('Private session-store failure');
          return fault==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
        isSameOrigin:r=>r.headers.get('Origin')==='https://erp.jupiterbd.net',
      };
    },
  });
  const env={DB:{prepare(sql){
    if(sql.startsWith('SELECT '))reads++;else writes++;
    return {bind(){return this;},all:async()=>({results:[]}),run:async()=>({success:true})};
  }}};
  const args=(method='GET',origin='https://erp.jupiterbd.net',body={staff_id:8,mode:'alert'},suffix='')=>({
    request:new Request('https://erp.jupiterbd.net/api/security-geofence'+suffix,{
      method,headers:{Origin:origin,'Content-Type':'application/json'},
      ...(method==='POST'?{body:JSON.stringify(body)}:{}),
    }),context:{cloudflare:{env}},
  });
  const deny=await exported.action(args('POST','https://other.example'));
  assert.equal(deny.status,403);assert.equal(calls,0);
  for(const [state,status] of [['store',503],['expired',401],['healthy',403]]){
    fault=state;
    for(const [handler,method] of [[exported.loader,'GET'],[exported.action,'POST']]){
      const response=await handler(args(method));
      assert.equal(response.status,status);
      assert.equal(response.headers.get('Cache-Control'),'private, no-store');
      const data=await response.json();
      assert.equal(data.success,false);
      assert.equal(data.retryable===true,status===503);
      assert.ok(!JSON.stringify(data).includes('Private session-store failure'));
    }
  }
  assert.equal(reads,0);assert.equal(writes,0);
  session.permissions=['security.geofence.view','security.geofence.manage'];
  assert.equal((await exported.loader(args('GET',undefined,undefined,'?from=invalid'))).status,400);
  assert.equal((await exported.action(args('POST',undefined,{staff_id:8,mode:'invalid'}))).status,400);
  assert.equal(reads,0);assert.equal(writes,0);
  const ok=await exported.loader(args());
  assert.equal(ok.status,200);assert.equal((await ok.json()).success,true);
  assert.equal(reads,3);assert.equal(writes,1); // existing report-view audit only
  console.log('PASS geofence route: strict auth outage, origin, expiry, permission and validation; healthy report still audited.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// The shared UI customizer guard must not confuse a session-store outage with
// expiry, and must never grant permission or write configuration on failure.
void (async () => {
  let state='store', calls=0, dbCalls=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const guard={};
  const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(compile('app/lib/ui-settings.server.ts'),{
    exports:guard,Response,
    require(name){
      if(name==='./auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          calls++;
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
        isSameOrigin:r=>r.headers.get('Origin')==='https://erp.jupiterbd.net',
      };
      if(['./ui-navigation','./ui-catalog','./bill-receive-design','./ui-contract'].includes(name))return {};
      throw Error('Unexpected import: '+name);
    },
  });
  const api={};
  vm.runInNewContext(compile('app/routes/api.ui-settings.ts'),{
    exports:api,Response,
    require(name){assert.equal(name,'../lib/ui-settings.server');return guard;},
  });
  const env={DB:{prepare(){dbCalls++;throw Error('Unexpected configuration read/write');}}};
  const args=(method='GET',origin='https://erp.jupiterbd.net')=>({
    request:new Request('https://erp.jupiterbd.net/api/ui-settings',{
      method,headers:{Origin:origin,'Content-Type':'application/json'},
      ...(method==='POST'?{body:'{}'}:{}),
    }),context:{cloudflare:{env}},
  });
  for(const [fault,status] of [['store',503],['expired',401],['healthy',403]]){
    state=fault;
    await assert.rejects(api.loader(args()),asyncError=>asyncError instanceof Response&&asyncError.status===status);
    const response=await api.action(args('POST'));
    assert.equal(response.status,status);
    if(status===503){
      assert.equal(response.headers.get('Cache-Control'),'private, no-store');
      assert.match(await response.text(),/temporarily unavailable; retry shortly/);
    }
  }
  assert.equal(dbCalls,0);
  session.permissions=['ui.customize','ui.settings.export'];
  assert.equal(await guard.requireUi(env,args().request,'ui.settings.export'),session);
  assert.equal(await guard.requireUi(env,args('POST').request,'ui.customize'),session);
  assert.equal((await api.action(args('POST','https://other.example'))).status,403);
  assert.equal(dbCalls,0);
  assert.equal(calls,9);
  console.log('PASS UI customizer session guard: retryable outage, expiry, RBAC and same-origin protection; no configuration access on denial.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// The Backup & Recovery menu must not redirect a valid user on a transient
// session-store outage. No backup or settings data is read before authorization.
void (async () => {
  let state='store', reads=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const route={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/backup-settings.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='react'||name==='react/jsx-runtime')return require(name);
      if(name==='react-router'||name==='../lib/use-ui-language')return {};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:{prepare(sql){
    assert.match(sql,/^SELECT /);
    reads++;
    return {first:async()=>({daily_enabled:0}),all:async()=>({results:[]})};
  }}};
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/backup-settings'),context:{cloudflare:{env}}});
  let unavailable;
  try { await load(); } catch(error) { unavailable=error; }
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.match(await unavailable.text(),/temporarily unavailable; retry shortly/);
  state='expired';
  const redirect=await load();
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('Location'),'https://erp.jupiterbd.net/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  assert.equal(reads,0);
  for(const [role,permissions,canManage] of [
    ['staff',['backup.view'],false],
    ['staff',['backup.view','backup.manage'],true],
    ['admin',[],true],
    ['super_admin',[],true],
  ]){
    session.role=role;session.permissions=permissions;
    const result=await load();
    assert.equal(result.canManage,canManage);
    assert.equal(result.settings.daily_enabled,0);
    assert.equal(result.history.length,0);
  }
  assert.equal(reads,8);
  console.log('PASS Backup & Recovery loader: retryable auth outage, genuine login redirect, permission denial and existing read/manage access.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Storage Governance uses the same read-only auth semantics as Backup & Recovery.
void (async () => {
  let state='store', reads=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const route={}, report={status:'unknown'};
  const js=ts.transpileModule(fs.readFileSync('app/routes/storage-governance.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  const db={};
  vm.runInNewContext(js,{
    exports:route,Response,
    require(name){
      if(name==='react'||name==='react/jsx-runtime')return require(name);
      if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
      if(name==='../lib/use-ui-language')return {};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      if(name==='../lib/storage-governance.server')return {async readStorageGovernance(value){
        assert.equal(value,db);reads++;return report;
      }};
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:db,CACHE:{},BACKUPS:{}};
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/storage-governance'),context:{cloudflare:{env}}});
  let unavailable;
  try {await load();} catch(error){unavailable=error;}
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
  state='expired';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  assert.equal(reads,0);
  for(const [role,permissions] of [['staff',['backup.view']],['admin',[]],['super_admin',[]]]){
    session.role=role;session.permissions=permissions;
    const result=await load();
    assert.equal(result.report,report);
    assert.equal(result.bindings.d1,true);
    assert.equal(result.bindings.kv,true);
    assert.equal(result.bindings.r2_documents,false);
    assert.equal(result.bindings.r2_backups,true);
  }
  assert.equal(reads,3);
  console.log('PASS Storage Governance loader: retryable auth outage, genuine expiry, RBAC and read-only report.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// OLT Dashboard reads only after strict session verification. A storage outage
// must not masquerade as expiry or bypass existing Branch/POP permission checks.
void (async () => {
  let state='store', reads=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const route={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/network-olt-dashboard.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='react/jsx-runtime')return require(name);
      if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
      if(name==='../components/UiText')return {};
      if(name==='../lib/verified-customer-onu.server')return {VERIFIED_CUSTOMER_ONU_SQL:'1=0'};
      if(name==='../lib/olt-live-pon.server')return {readLivePon:async(_db,_scope,deviceId)=>{assert.equal(deviceId,null);return {deviceId,pons:[],selectedPon:null,rows:[],hasMore:false,query:'',available:true};}};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:{prepare(sql){
    assert.match(sql,/^SELECT /);
    assert.match(sql,/staff_branch_scopes/);
    assert.match(sql,/s\.pop_id IS NULL OR s\.pop_id=d\.pop_id/);
    reads++;
    return {bind(admin,id){
      assert.equal(admin,session.role==='staff'?0:1);
      assert.equal(id,7);
      return {all:async()=>({results:[]})};
    }};
  }}};
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/network/olt-dashboard'),context:{cloudflare:{env}}});
  let unavailable;
  try {await load();} catch(error){unavailable=error;}
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
  state='expired';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  assert.equal(reads,0);
  for(const [role,permissions,manage,customer] of [
    ['staff',['network.olt.view'],false,false],
    ['staff',['network.olt.view','network.olt.manage','customers.view'],true,true],
    ['admin',[],true,true],
    ['super_admin',[],true,true],
  ]){
    session.role=role;session.permissions=permissions;
    const result=await load();
    assert.equal(result.olts.length,0);
    assert.equal(result.canManage,manage);
    assert.equal(result.canCustomerDetails,customer);
  }
  assert.equal(reads,4);
  console.log('PASS OLT Dashboard: temporary session outage, actual expiry, permission denial and scoped authorized reads.');
})().catch(error=>{console.error(error);process.exitCode=1;});


// Traffic Graphs menu: an auth-store outage must not masquerade as expiry.
// Keep the existing category permission order and do not refresh idle TTL.
void (async () => {
  let state='store';
  const session={staffId:7,role:'staff',permissions:[]};
  const route={};
  const js=ts.transpileModule(fs.readFileSync('app/routes/network-traffic-graphs.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='react'||name==='react/jsx-runtime')return require(name);
      if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
      if(name==='../lib/use-ui-language'||name==='../lib/traffic-graph')return {};
      if(name==='../lib/auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          assert.equal(touch,false);
          assert.equal(options?.throwOnError,true);
          if(state==='store')throw Error('Private session-store failure');
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes('*')||s.permissions.includes(p),
      };
      throw Error('Unexpected import: '+name);
    },
  });
  const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/network/traffic-graphs'),context:{cloudflare:{env:{}}}});
  let unavailable;
  try {await load();} catch(error){unavailable=error;}
  assert.ok(unavailable instanceof Response);
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
  state='expired';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  for(const [permissions,expected] of [
    [['network.switch.view'],'switch'],
    [['network.olt.view','network.switch.view'],'olt'],
    [['network.mikrotik.view','network.olt.view'],'mikrotik'],
    [['*'],'mikrotik'],
  ]){
    session.permissions=permissions;
    assert.equal((await load()).defaultType,expected);
  }
  console.log('PASS Traffic Graphs loader: retryable session outage, actual expiry, RBAC and category order.');
})().catch(error=>{console.error(error);process.exitCode=1;});

// OLT discovery and SNMP monitoring preserve sessions during auth-store failures.
// Exercise real loaders; ensure failed authorization cannot reach inventory queries.
void (async () => {
  for (const [path,allowed] of [
    ['network-olt-router-discovery','network.switch.view'],
    ['network-olt-snmp-monitoring','network.olt.view'],
  ]) {
    let state='store', reads=0;
    const session={staffId:7,role:'staff',permissions:[]};
    const route={};
    const js=ts.transpileModule(fs.readFileSync('app/routes/'+path+'.tsx','utf8'),{
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
    }).outputText;
    vm.runInNewContext(js,{
      exports:route,Response,URL,
      require(name){
        if(name==='react'||name==='react/jsx-runtime')return require(name);
        if(name==='react-router')return {redirect:location=>new Response(null,{status:302,headers:{Location:location}})};
        if(['../components/UiText','../components/RouterTopologyPanel','../lib/network-vendor','../lib/use-ui-language','../lib/ecom-olt-policy'].includes(name))return {};
        if(name==='../lib/auth.server')return {
          async getStaffSession(_env,_request,touch,options){
            assert.equal(touch,false);
            assert.equal(options?.throwOnError,true);
            if(state==='store')throw Error('Private session-store failure');
            return state==='expired'?null:session;
          },
          hasPermission:(s,p)=>s.permissions.includes(p),
        };
        throw Error('Unexpected import: '+name);
      },
    });
    const stop=new Error('Authorized discovery inventory query reached');
    const env={DB:{prepare(sql){
      reads++;
      assert.match(sql,/staff_branch_scopes/);
      assert.match(sql,/pop_id IS NULL OR (s|sc)\.pop_id=d\.pop_id/);
      if(path==='network-olt-router-discovery')throw stop;
      return {bind(admin,id){
        assert.equal(admin,0);assert.equal(id,7);
        return {all:async()=>({results:[]})};
      }};
    }}};
    const load=()=>route.loader({request:new Request('https://erp.jupiterbd.net/'+path),context:{cloudflare:{env}}});
    let unavailable;
    try {await load();} catch(error){unavailable=error;}
    assert.ok(unavailable instanceof Response);
    assert.equal(unavailable.status,503);
    assert.equal(unavailable.headers.get('Cache-Control'),'private, no-store');
    assert.equal(await unavailable.text(),'Session verification temporarily unavailable; retry shortly');
    state='expired';
    await assert.rejects(load(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
    state='healthy';
    await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
    assert.equal(reads,0);
    session.permissions=[allowed];
    if(path==='network-olt-router-discovery')await assert.rejects(load(),error=>error===stop);
    else assert.equal((await load()).olts.length,0);
    assert.equal(reads,1);
  }
  console.log('PASS OLT discovery and SNMP monitoring: retryable session outage, real expiry, RBAC and scoped inventory entry.');
})().catch(error=>{console.error(error);process.exitCode=1;});

// Cloud IP Log report and exports share logContext. A storage outage must not
// masquerade as expiry, and a read-only report must not refresh the idle TTL.
void (async () => {
  const route={},calls=[];
  let state='store',parsed=0;
  const session={staffId:7,role:'staff',permissions:[]};
  const js=ts.transpileModule(fs.readFileSync('app/lib/cloud-ip-log.server.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  vm.runInNewContext(js,{
    exports:route,Response,URL,
    require(name){
      if(name==='./auth.server')return {
        async getStaffSession(_env,_request,touch,options){
          calls.push([touch,options?.throwOnError]);
          if(state==='store'){
            if(options?.throwOnError)throw Error('Private session-store failure');
            return null;
          }
          return state==='expired'?null:session;
        },
        hasPermission:(s,p)=>s.permissions.includes(p),
      };
      if(name==='./cloud-ip-log-query')return {parseLogFilters(params){parsed++;return {source:params.get('source'),customer_id:params.get('customer_id')};}};
      if(name==='./customer-branch-scope.server')return customerScopeFixture;
      throw Error('Unexpected import: '+name);
    },
  });
  const env={DB:{prepare(){throw Error('Unexpected report query');}}};
  const load=(exporting=false,extra='')=>route.logContext({request:new Request('https://erp.jupiterbd.net/cloud-ip-log-report?source=flows'+extra),context:{cloudflare:{env}}},exporting);
  for(const exporting of [false,true]){
    state='store';
    await assert.rejects(()=>load(exporting),asyncError=>asyncError instanceof Response&&asyncError.status===503&&asyncError.headers.get('Cache-Control')==='private, no-store');
    state='expired';
    await assert.rejects(()=>load(exporting),error=>error instanceof Response&&error.status===401);
  }
  state='healthy';
  await assert.rejects(load(),error=>error instanceof Response&&error.status===403);
  session.permissions=['btrc.accounting.view'];
  await assert.rejects(()=>load(true),error=>error instanceof Response&&error.status===403);
  assert.equal(parsed,0);
  const view=await load();
  assert.equal(view.admin,false);assert.equal(view.canExport,false);assert.equal(view.filters.source,'flows');
  session.permissions.push('btrc.accounting.export');
  assert.equal((await load(true)).canExport,true);
  assert.equal(parsed,2);
  await assert.rejects(load(false,'&customer_id=19'),error=>error instanceof Response&&error.status===403);
  session.permissions.push('customers.view');
  let scopedQueries=0;
  env.DB.prepare=sql=>{
    scopedQueries++;
    assert.ok(sql.includes(customerScopeFixture.STAFF_CUSTOMER_SCOPE_SQL));
    return {bind(...args){assert.deepEqual(args,[19,7]);return {first:async()=>null};}};
  };
  await assert.rejects(load(false,'&customer_id=19'),error=>error instanceof Response&&error.status===403);
  assert.equal(scopedQueries,1);
  for(const call of calls)assert.deepEqual(call,[false,true]);
  console.log('PASS Cloud IP Log context: retryable outage, genuine expiry, view/export permissions and no idle TTL refresh.');
})().catch(error=>{console.error(error);process.exitCode=1;});

// Configured VAT arithmetic and additive migration preserve all legacy values.
(() => {
  const vat={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/billing-vat.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText,{exports:vat});
  const compute=vat.computePackageVat;
  for(const [enabled,mode,base,amount,gross] of [[false,'excluded',300,0,300],[true,'included',285.71,14.29,300],[true,'excluded',300,15,315]]){
    const r=compute(300,enabled,mode,5);
    assert.equal(r.baseAmount,base);assert.equal(r.vatAmount,amount);assert.equal(r.totalPayable,gross);
  }
  assert.equal(compute('0.10',true,'excluded',5).vatAmount,0.01);
  assert.throws(()=>compute(-1,true,'included',5));
  assert.throws(()=>compute(300,true,'excluded',101));
  const observed={amount:315,base_amount:300,vat_amount:15,vat_percent:5,vat_calc_type:'excluded',vat_snapshot_at:'2026-11-27T00:00:00Z'};
  assert.equal(vat.verifiedInvoiceVat(observed).totalPayable,315);
  assert.equal(vat.verifiedInvoiceVat({...observed,base_amount:null}),null);
  assert.equal(vat.verifiedInvoiceVat({...observed,vat_amount:14.99}),null);
  assert.equal(vat.verifiedInvoiceVat({amount:300}),null);
  const incl={mode:'included',rate:5},excl={mode:'excluded',rate:5},off={mode:'disabled',rate:5};
  assert.equal(JSON.stringify(vat.calculateVat(300,incl)),JSON.stringify({public_package_price:300,base_amount:285.71,vat_amount:14.29,total_amount:300}));
  assert.equal(JSON.stringify(vat.calculateVat(300,excl)),JSON.stringify({public_package_price:300,base_amount:300,vat_amount:15,total_amount:315}));
  assert.equal(vat.calculateVat(300,off).total_amount,300);
  assert.equal(vat.calculatePurchase('auto',641,160,undefined,excl).total_amount,107688);
  assert.equal(vat.calculatePurchase('manual',641,160,100000,excl).total_amount,105000);
  assert.equal(vat.calculatePurchase('auto','0.05','0.10',undefined,off).total_amount,0.01);
  assert.equal(vat.calculatePurchase('auto','0.29','0.5',undefined,off).total_amount,0.15);
  assert.throws(()=>vat.calculateVat(300,{mode:'included',rate:100.01}));
  assert.equal(vat.calculatePurchase('auto',0,160,undefined,off).total_amount,0);
  assert.equal(JSON.stringify(vat.resolveVat('auto',incl)),JSON.stringify(incl));
  assert.equal(JSON.stringify(vat.resolveVat('manual',incl,{mode:'excluded',rate:'5.00'})),JSON.stringify(excl));
  assert.throws(()=>vat.resolveVat('manual',incl));
  assert.throws(()=>vat.resolveVat('bad',incl));
  assert.throws(()=>vat.calculateVat(300,{mode:'invalid',rate:5}));
  assert.throws(()=>vat.calculateVat(-1,excl));
  assert.throws(()=>vat.calculateVat(300,{mode:'included',rate:NaN}));
  assert.throws(()=>vat.calculateVat(300,{mode:'disabled',rate:101}));
  assert.throws(()=>vat.calculatePurchase('manual',641,160,undefined,off));
  assert.throws(()=>vat.calculatePurchase('auto','1.001',160,undefined,off));
  assert.throws(()=>vat.calculatePurchase('auto',1000000000,1000000000,undefined,off));
  assert.throws(()=>vat.calculatePurchase('auto',-1,160,undefined,off));
  const upstream={bandwidth_allocation:641,unit_price:160,buying_price:102560,price_mode:'auto',vat_mode:'excluded',vat_percent:5,base_amount_paisa:10256000,vat_amount_paisa:512800,total_amount_paisa:10768800};
  assert.equal(vat.verifiedUpstreamVat(upstream).totalUnitPrice,168);
  assert.equal(vat.verifiedUpstreamVat(upstream).totalPayable,107688);
  assert.equal(vat.verifiedUpstreamVat({...upstream,vat_amount_paisa:null}),null);
  assert.equal(vat.verifiedUpstreamVat({...upstream,buying_price:1}),null);
  assert.equal(vat.verifiedUpstreamVat({...upstream,vat_percent:0}),null);
  const included={...upstream,price_mode:'manual',unit_price:105,buying_price:1050,vat_mode:'included',base_amount_paisa:100000,vat_amount_paisa:5000,total_amount_paisa:105000};
  assert.equal(vat.verifiedUpstreamVat(included).baseUnitPrice,100);
  assert.equal(vat.verifiedUpstreamVat(included).baseAmount,1000);
  const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:');
  db.exec("CREATE TABLE packages(id INTEGER PRIMARY KEY,price REAL);CREATE TABLE invoices(id INTEGER PRIMARY KEY,amount REAL,status TEXT);CREATE TABLE payments(id INTEGER PRIMARY KEY,amount REAL);CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);CREATE TABLE role_permissions(role_id,permission_id,allowed,UNIQUE(role_id,permission_id));INSERT INTO packages VALUES(1,300);INSERT INTO invoices VALUES(1,300,'paid');INSERT INTO payments VALUES(1,300);INSERT INTO roles VALUES(1,'admin'),(2,'staff');CREATE TABLE btrc_upstream_records(id INTEGER PRIMARY KEY,buying_price REAL);INSERT INTO btrc_upstream_records VALUES(1,102560);");
  db.exec(fs.readFileSync('migrations/2026-11-27-package-invoice-vat-foundation.sql','utf8'));
  const invoice=db.prepare('SELECT * FROM invoices').get();
  assert.equal(invoice.amount,300);assert.equal(invoice.status,'paid');assert.equal(invoice.base_amount,null);assert.equal(invoice.vat_amount,null);assert.equal(invoice.paid_vat_amount,null);
  assert.equal(db.prepare('SELECT is_vat_enabled FROM packages').get().is_vat_enabled,0);
  assert.equal(db.prepare('SELECT amount FROM payments').get().amount,300);
  assert.equal(db.prepare('SELECT count(*) n FROM role_permissions WHERE role_id=2').get().n,0);
  const legacyUpstream=db.prepare('SELECT * FROM btrc_upstream_records').get();
  assert.equal(legacyUpstream.buying_price,102560);
  for(const column of ['price_mode','vat_mode','vat_percent','base_amount_paisa','vat_amount_paisa','total_amount_paisa'])assert.equal(legacyUpstream[column],null);
  db.prepare('INSERT INTO btrc_upstream_records(id,buying_price,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa) VALUES(?,?,?,?,?,?,?,?)').run(2,102560,'auto','excluded',5,10256000,512800,10768800);
  assert.equal(db.prepare('SELECT total_amount_paisa FROM btrc_upstream_records WHERE id=2').get().total_amount_paisa,10768800);
  assert.throws(()=>db.prepare("UPDATE btrc_upstream_records SET vat_mode='invalid' WHERE id=2").run());
  db.close();console.log('PASS VAT integer arithmetic, legacy NULL evidence, unchanged ledger and restricted permissions');
})();

// Real upstream loader/action against isolated legacy, partial and migrated D1-like schemas.
void (async()=>{
 const {DatabaseSync}=require('node:sqlite');
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec("CREATE TABLE btrc_upstream_records(id INTEGER PRIMARY KEY,operator_type TEXT,operator_name TEXT,bandwidth_allocation REAL,unit_price REAL,bw_distribution_point TEXT,activation_date TEXT,from_date TEXT,to_date TEXT,buying_price REAL,report_month TEXT,created_by INTEGER,created_at TEXT);");
 sqlite.exec("CREATE TABLE btrc_upstream_import_receipts(staff_id INTEGER NOT NULL,operation_id TEXT NOT NULL,payload_sha256 TEXT NOT NULL,imported_rows INTEGER NOT NULL,invalid_rows INTEGER NOT NULL,PRIMARY KEY(staff_id,operation_id));");
 const vat={},route={};
 const compile=(file,jsx=false)=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,...(jsx?{jsx:ts.JsxEmit.ReactJSX}:{})}}).outputText;
 vm.runInNewContext(compile('app/lib/billing-vat.ts'),{exports:vat});
 const session={staffId:7,role:'admin',permissions:['btrc.upstream.view','btrc.upstream.manage','btrc.upstream.export','billing.vat.view']};
 vm.runInNewContext(compile('app/routes/btrc-upstream-report.tsx',true),{exports:route,Response,URL,TextEncoder,crypto:require('node:crypto').webcrypto,require(name){
  if(name==='../lib/upstream-vendor-directory.server')return upstreamVendorDirectoryFixture;
  if(name==='react'||name==='react/jsx-runtime')return require(name);
  if(name==='react-router'||name==='../lib/use-ui-language')return {};
  if(name==='../lib/billing-vat')return vat;
  if(name==='../lib/btrc-client-report-data')return loadPureFixtureModule('app/lib/btrc-client-report-data.ts');
  if(name==='../lib/auth.server')return {getAdminSession:async()=>session,getStaffSession:async()=>session,hasPermission:(s,p)=>s.permissions.includes(p),isSameOrigin:()=>true};
  throw Error('Unexpected upstream fixture import '+name);
 }});
 let schemaFailure=false,failPage=false,appendAfterBoundary=false,omitPage=false,writeReceipt="ok",batchReceipt="ok",summaryReceipt="ok";
 const statements=[];
 function statement(sql,args=[]){return {sql,bind(...values){return statement(sql,values)},async all(){
  if(schemaFailure&&sql.startsWith('PRAGMA'))throw Error('private fixture failure');
  if(sql.includes('SUM(bandwidth_allocation)')&&summaryReceipt!=='ok'){
   if(summaryReceipt==='missing')return {success:true,results:[]};
   return {success:false,results:[]};
  }
  if(failPage&&sql.includes('ORDER BY id LIMIT 250')&&args[1]>0)return {success:false,results:[]};
  if(omitPage&&sql.includes('ORDER BY id LIMIT 250')&&args[1]>0)return {success:true,results:[]};
  const results=sqlite.prepare(sql).all(...args);
  if(appendAfterBoundary&&sql.includes('MAX(id) AS max_id')){
   appendAfterBoundary=false;
   sqlite.exec("INSERT INTO btrc_upstream_records(operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa) VALUES('IIG','Later insert',10,100,'NOC','2026-11-01','2026-11-01','2026-11-30',1000,'2026-11','auto','excluded',5,100000,5000,105000)");
  }
  return {success:true,results};
 },async first(){return sqlite.prepare(sql).get(...args)??null},async run(){
  if(writeReceipt==='failed')return {success:false,meta:{changes:0}};
  if(writeReceipt==='zero')return {success:true,meta:{changes:0}};
  if(writeReceipt==='throw')throw Error('private provider outage');
  const result=sqlite.prepare(sql).run(...args);
  if(writeReceipt==='ambiguous')return {success:true};
  return {success:true,meta:{changes:Number(result.changes)}};
 }}}
 const env={DB:{prepare(sql){statements.push(sql);return statement(sql)},async batch(stmts){
  if(batchReceipt==='missing')return [];
  if(batchReceipt==='failed')return stmts.map(()=>({success:false,meta:{changes:0}}));
  // Model the atomic batch and the final receipt SELECT.
  sqlite.exec('BEGIN');
  try{
    const results=[];
    for(const stmt of stmts)results.push(await (/^SELECT /.test(stmt.sql)?stmt.all():stmt.run()));
    if(results.some(r=>r.success!==true))throw Error('Unverified batch');
    sqlite.exec('COMMIT');
    if(batchReceipt==='lost')return [];
    return results;
  }catch(error){sqlite.exec('ROLLBACK');throw error;}
 }}};
 const context={cloudflare:{env}};
 const origin='https://erp.example.invalid';
 const load=(extra='')=>route.loader({request:new Request(origin+'/reports/btrc-upstream?month=2026-11'+extra),context});
 const add=(more={})=>{const body=new URLSearchParams({intent:'add',report_month:'2026-11',operator_type:'IIG',operator_name:'Synthetic supplier',bandwidth_allocation:'10',unit_price:'100',bw_distribution_point:'NOC',activation_date:'2026-11-01',from_date:'2026-11-01',to_date:'2026-11-30',buying_price:'900',price_mode:'manual',vat_mode:'disabled',...more});return route.action({request:new Request(origin+'/reports/btrc-upstream',{method:'POST',body}),context})};
 const count=()=>sqlite.prepare('SELECT COUNT(*) n FROM btrc_upstream_records').get().n;
 try{
  assert.equal((await load()).vatSchemaPending,true);
  assert.equal((await load()).canViewVat,false);
  assert.equal((await add()).ok,true);assert.equal(count(),1);
  assert.equal((await add({price_mode:'auto'})).ok,true);assert.equal(count(),2);
  assert.equal(sqlite.prepare('SELECT buying_price FROM btrc_upstream_records WHERE id=2').get().buying_price,1000);
  assert.equal((await add({vat_mode:'excluded',vat_percent:'5'})).ok,false);assert.equal(count(),2);
  await assert.rejects(load('&vat_option=with_vat'),e=>e instanceof Response&&e.status===409);
  assert.equal((await load('&format=csv')).status,200);
  const migrations=fs.readFileSync('migrations/2026-11-27-package-invoice-vat-foundation.sql','utf8').split('\n').filter(l=>l.startsWith('ALTER TABLE btrc_upstream_records ADD COLUMN'));
  assert.equal(migrations.length,6);
  sqlite.exec(migrations[0]);
  assert.equal((await load()).vatSchemaPending,true);
  assert.equal((await add({vat_mode:'included',vat_percent:'5'})).ok,false);assert.equal(count(),2);
  schemaFailure=true;
  await assert.rejects(add(),e=>e instanceof Response&&e.status===503);assert.equal(count(),2);
  schemaFailure=false;
  for(const sql of migrations.slice(1))sqlite.exec(sql);
  assert.equal((await load()).canViewVat,true);
  assert.equal((await add({price_mode:'auto',vat_mode:'excluded',vat_percent:'5'})).ok,true);assert.equal(count(),3);
  assert.equal(sqlite.prepare('SELECT buying_price FROM btrc_upstream_records WHERE id=1').get().buying_price,900);
  assert.equal(sqlite.prepare('SELECT vat_amount_paisa FROM btrc_upstream_records WHERE id=1').get().vat_amount_paisa,null);
  assert.equal(sqlite.prepare('SELECT total_amount_paisa FROM btrc_upstream_records WHERE id=3').get().total_amount_paisa,105000);
  assert.equal((await load('&vat_option=with_vat')).vatMissing,2);
  await assert.rejects(load('&vat_option=with_vat&format=csv'),e=>e instanceof Response&&e.status===409);
  // Create 250 additional verified rows in the isolated fixture so the report
  // needs two pages. The two legacy rows remain deliberately unknown.
  const clone=sqlite.prepare("INSERT INTO btrc_upstream_records(operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa) SELECT operator_type,?,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,price_mode,vat_mode,vat_percent,base_amount_paisa,vat_amount_paisa,total_amount_paisa FROM btrc_upstream_records WHERE id=3");
  for(let i=0;i<250;i++)clone.run(i===0?'বাংলা':i===1?'A supplier':'Z supplier');
  const expected=sqlite.prepare("SELECT id FROM btrc_upstream_records ORDER BY operator_name,id").all().map(r=>r.id);
  const paged=await load('&vat_option=with_vat');assert.equal(paged.summary.total,253);
  assert.equal(JSON.stringify(paged.rows.map(r=>r.id)),JSON.stringify(expected));
  failPage=true;
  await assert.rejects(load('&vat_option=with_vat&format=csv'),e=>e instanceof Response&&e.status===503&&e.headers.get('Cache-Control')==='no-store');
  failPage=false;omitPage=true;
  await assert.rejects(load('&vat_option=with_vat'),e=>e instanceof Response&&e.status===409);
  omitPage=false;appendAfterBoundary=true;
  assert.equal((await load('&vat_option=with_vat')).summary.total,253);assert.equal(count(),254);
  assert.equal((await load('&vat_option=with_vat')).summary.total,254);
  session.permissions=session.permissions.filter(p=>p!=='billing.vat.view');
  await assert.rejects(load('&vat_option=with_vat'),e=>e instanceof Response&&e.status===403);
  await assert.rejects(add({vat_mode:'excluded',vat_percent:'5'}),e=>e instanceof Response&&e.status===403);assert.equal(count(),254);
  // Even successful HTTP transport is not proof that a D1 write committed.
  const unavailable=error=>error instanceof Response&&error.status===503&&error.headers.get('Cache-Control')==='no-store';
  const before=count();
  for(const mode of ['failed','zero','throw']){
   writeReceipt=mode;await assert.rejects(add(),unavailable);assert.equal(count(),before);
  }
  writeReceipt='ambiguous';await assert.rejects(add(),unavailable);
  assert.equal(count(),before+1,'An ambiguous receipt is never blindly retried');
  writeReceipt='ok';
  const operation='f0000000-0000-4000-8000-000000000001';
  const importCsv=(op=operation,supplier='Import fixture')=>route.action({request:new Request(origin+'/reports/btrc-upstream',{method:'POST',body:new URLSearchParams({intent:'import',report_month:'2026-11',import_operation:op,csv:'operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price\nIIG,'+supplier+',10,100,NOC,2026-11-01,2026-11-01,2026-11-30,1000'})}),context});
  for(const mode of ['missing','failed']){
   batchReceipt=mode;const result=await importCsv();assert.equal(result.ok,false);assert.equal(result.importRetryOperation,operation);assert.equal(count(),before+1);
  }
  batchReceipt='lost';const lost=await importCsv();assert.equal(lost.ok,false);assert.equal(lost.importRetryOperation,operation);assert.equal(count(),before+2);
  batchReceipt='ok';assert.equal((await importCsv()).ok,true);assert.equal(count(),before+2);
  assert.equal((await importCsv(operation,'Different supplier')).ok,false);assert.equal(count(),before+2);
  for(const mode of ['missing','failed']){
   summaryReceipt=mode;await assert.rejects(load(),unavailable);
  }
  summaryReceipt='ok';assert.equal((await load()).summary.total,before+2);
  console.log('PASS upstream VAT schema and permission guards, ordinary purchases/CSV, verified write receipts, ambiguous no-retry and missing summary rejection');
 }finally{sqlite.close()}
})().catch(error=>{console.error(error);process.exitCode=1;});
