// Actual route/component server rendering regression. Only route context and
// unused server dependencies are stubbed; no D1, HTTP or device writes occur.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let routeParams;
let routeData;
let loaderSession = null;
let language;
let useRealLanguage = false;
const localModules = new Map();
function loadLocalTypescript(filename) {
  const absolute = path.resolve(filename);
  if (localModules.has(absolute)) return localModules.get(absolute);
  const values = {};
  localModules.set(absolute, values);
  const javascript = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), {
    fileName: absolute,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(javascript, {
    exports: values, Response,
    require(specifier) {
      if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
      if (specifier === 'react-router') return {Link:require('react-router').Link,useLoaderData:()=>routeData};
      if (!specifier.startsWith('.')) throw new Error('Unexpected language import: ' + specifier);
      const base = path.resolve(path.dirname(absolute), specifier);
      const target = [base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(file => fs.existsSync(file));
      assert.ok(target, 'Local language module must exist');
      return loadLocalTypescript(target);
    },
  }, { filename: absolute });
  return values;
}
const translations = {
  'Registered Devices': 'নিবন্ধিত ডিভাইস',
  'JupiterBD ERP / Network': 'জুপিটারবিডি ইআরপি / নেটওয়ার্ক',
};
let translationsUsed = 0;
const unexpected = () => { throw new Error('SSR must not call a server/device API'); };
const source = fs.readFileSync(path.resolve('app/routes/module-placeholder.tsx'), 'utf8');
// Guard the client-side navigation regression that server-only SSR cannot observe:
// category changes must remount the form; data revalidation must replace cached rows.
assert.match(source, /<NetworkDeviceInventory key=\{module\}/,
  'Changing OLT/Switch menu cards must remount the inventory state');
assert.match(source, /inventoryRows\.source===devices\?inventoryRows\.rows:devices/,
  'A new server loader snapshot must synchronously take precedence over cached rows');
assert.match(source, /setInventoryRows\(\{source:devices,rows:\(j\.data\|\|\[\]\)\.filter/,
  'API refreshes must bind their rows to the loader snapshot that initiated them');
assert.doesNotMatch(source, /useEffect\(\(\)=>\{setRows\(devices\);\},\[devices\]\)/,
  'Post-paint effects must not briefly expose old scoped inventory rows');

assert.match(source, /const savedRouters=routerAccessDenied\?\[\]:routerRows\.source===routers\?routerRows\.rows:routers;/,
  'A new MikroTik loader snapshot must synchronously supersede cached API inventory');
assert.match(source, /setRouterRows\(\{source:routers,rows:Array\.isArray\(payload\.data\)\?payload\.data:\[\],standalone:payload\.standaloneTelemetry\?\?null\}\)/,
  'Router refresh must be scoped to the loader snapshot that initiated it');
assert.match(source, /\},\[routers\]\);\s*const buildStagedAgentInstaller=/,
  'Periodic router refresh must attach to the current loader snapshot');
assert.match(source, /const stagedAgentToken=canManage&&!routerLoadError&&savedRouters\.some\(/,
  'Staged Router Agent keys must be hidden as soon as manage/scope validity is lost');
assert.match(source, /\{stagedAgentToken\?<div role="group"/,
  'The one-time installer must never display with revoked management permission');
assert.doesNotMatch(source, /\{agentTokenResult\?<div role="group"/,
  'Do not render stale staged credentials after a loader revalidation');

// A live 401/403 is not a transient database failure: discard privileged
// cached rows and staged installer before the next loader revalidation.
assert.match(source, /const canManage=serverCanManage&&!routerAccessDenied;/,
  'Router writes must be disabled after a denied list request');
assert.match(source, /if\(response\.status===401\|\|response\.status===403\)\{[\s\S]*?setRouterAccessDenied\(true\);setRouterRows\(\{source:routers,rows:\[\],standalone:\[\]\}\);setAgentTokenResult\(null\);/,
  'Denied router list reads must hide both cached rows and a staged agent token');
assert.match(source, /const rows=readAccessDenied\?\[\]:inventoryRows\.source===devices\?inventoryRows\.rows:devices;/,
  'Denied device list reads must hide cached device rows');
assert.match(source, /if\(r\.status===401\|\|r\.status===403\)\{[\s\S]*?setReadAccessDenied\(true\);setInventoryRows\(\{source:devices,rows:\[\]\}\);/,
  'Denied device API requests must drop stale client data');
assert.match(source, /if\(readAccessDenied\)return <main role="alert"/,
  'Denied device access must hide edit/delete controls and show a notice');


const output = ts.transpileModule(source, {
  fileName: 'module-placeholder.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const exported = {};
vm.runInNewContext(output, {
  exports: exported,
  require(specifier) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === 'react-router') return { useParams: () => routeParams, useLoaderData: () => routeData };
    if (specifier === '../lib/use-ui-language') return {
      useUiLanguage: () => useRealLanguage ? loadLocalTypescript('app/lib/use-ui-language.ts').useUiLanguage()
        : ({ t: text => { translationsUsed++; return language === 'bn' ? translations[text] || text : text; } }),
    };
    if (specifier === '../components/RouterCollectionSettings') return loadLocalTypescript('app/components/RouterCollectionSettings.tsx');
    if (specifier === '../components/NetworkLocationFields') return loadLocalTypescript('app/components/NetworkLocationFields.tsx');
    if (specifier === '../lib/mikrotik-telemetry-registrations.server') return loadLocalTypescript('app/lib/mikrotik-telemetry-registrations.server.ts');
    if (specifier === '../components/RouterFailoverSettings') return {RouterFailoverSettings:()=>null};
    if (specifier === '../components/MikrotikPppoeAgentSetup') return { default: () => null };
    if (specifier === '../lib/mikrotik-router-agent-installer') return { buildMikrotikRouterAgentInstaller: unexpected };
    if (specifier === '../lib/auth.server') return {
      getStaffSession: async () => loaderSession,
      hasPermission: (session, permission) => session.permissions.includes('*') || session.permissions.includes(permission),
    };
    throw new Error('Unexpected import: ' + specifier);
  },
  console,
  URL,
  Date,
  Response,
  fetch: unexpected,
}, { filename: 'module-placeholder.ssr.cjs' });

const failures = [];
let rendered = 0;
for (const moduleName of ['olts', 'switches']) {
  const deviceType = moduleName === 'olts' ? 'olt' : 'switch';
  for (language of ['en', 'bn']) {
    for (const populated of [false, true]) {
      for (const manage of [false, true]) {
        const label = `${moduleName}/${language}/${populated ? 'populated' : 'empty'}/${manage ? 'manage' : 'read-only'}`;
        routeParams = { module: moduleName };
        routeData = {
          devices: populated ? [{ id: 77, device_type: deviceType, name: 'Fixture Device', vendor: 'Fixture Vendor', model: null,
            management_host: '192.0.2.10', management_port: 161, serial_number: null, branch_id: 1, pop_id: 10,
            branch_name: 'Fixture Branch', pop_name: 'Fixture POP', status: 'offline', notes: null }] : [],
          branches: [{ id: 1, name: 'Fixture Branch', branch_code: 'FIX' }],
          pops: [{ id: 10, name: 'Fixture POP', branch_id: 1 }],
          allowedTypes: [deviceType], manageTypes: manage ? [deviceType] : [],
        };
        translationsUsed = 0;
        try {
          const html = renderToStaticMarkup(React.createElement(exported.default));
          assert.match(html, new RegExp(deviceType === 'olt' ? 'OLT Management' : 'Switch Management'));
          assert.ok(html.includes(language === 'bn' ? translations['Registered Devices'] : 'Registered Devices'));
          assert.ok(translationsUsed > 0, 'Inventory must use its language hook');
          if (populated) {
            assert.ok(html.includes('Fixture Device') && html.includes('Fixture Branch') && html.includes('Fixture POP'));
            if (deviceType === 'switch') assert.ok(html.includes('href="/network/switch/77"'));
            assert.equal(html.includes('Delete (Archive)'), manage, 'Mutation controls must follow supplied authorization');
            if (!manage) assert.ok(html.includes('View only'));
          } else assert.ok(html.includes(`No ${deviceType === 'switch' ? 'Switch' : 'OLT'} registered yet.`));
          rendered++;
        } catch (error) { failures.push(`${label}: ${error.message}`); }
      }
    }
  }
}
assert.equal(failures.length, 0, failures.join('\n'));
assert.equal(rendered, 16);
// Use the actual hook and locale files as well: its default server language
// must render without accessing localStorage, window or document during SSR.
useRealLanguage = true;
for (const moduleName of ['olts', 'switches']) {
  routeParams = { module: moduleName };
  routeData = { devices: [], branches: [], pops: [], allowedTypes: [moduleName === 'olts' ? 'olt' : 'switch'], manageTypes: [] };
  const html = renderToStaticMarkup(React.createElement(exported.default));
  assert.ok(html.includes('OLT Management') || html.includes('Switch Management'));
  assert.ok(html.includes('নিবন্ধিত ডিভাইস'));
}
console.log('PASS actual network inventory SSR: 16 OLT/Switch, English/Bangla, empty/populated and read-only/manage scenarios plus two real-language-hook renders; no browser globals, HTTP, D1 or device calls.');

// Render the actual Traffic Graph child as well. Its parent having a language
// hook cannot provide a lexical `t` binding to this separate component. Export
// it only in the isolated test module; production routes/exports stay unchanged.
const graphOutput = ts.transpileModule(
  fs.readFileSync(path.resolve('app/routes/network-traffic-graphs.tsx'), 'utf8') + '\nexport { Graph as TrafficGraphForTest };', {
    fileName: 'network-traffic-graphs.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
const graphExports = {};
vm.runInNewContext(graphOutput, {
  exports: graphExports,
  require(specifier) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === '../lib/use-ui-language') return loadLocalTypescript('app/lib/use-ui-language.ts');
    if (specifier === '../lib/traffic-graph') return loadLocalTypescript('app/lib/traffic-graph.ts');
    if (specifier === 'react-router') return { redirect: unexpected, useLoaderData: unexpected };
    if (specifier === '../lib/auth.server') return { getStaffSession: unexpected, hasPermission: unexpected };
    throw new Error('Unexpected traffic graph import: ' + specifier);
  },
  console, URL, Date, Response, fetch: unexpected,
}, { filename: 'network-traffic-graphs.ssr.cjs' });
const { UiLanguageContext } = loadLocalTypescript('app/lib/ui-language-context.ts');
const graphPoints = [
  { id: 1, rx_bps: 1_000_000, tx_bps: 2_000_000, source_timestamp: '2026-11-23T12:00:00Z' },
  { id: 2, rx_bps: 2_000_000, tx_bps: 3_000_000, source_timestamp: '2026-11-23T12:00:30Z' },
];
const trafficFailures = [];
for (const graphLanguage of ['en', 'bn']) {
  for (const populated of [false, true]) {
    try {
      const html = renderToStaticMarkup(React.createElement(UiLanguageContext.Provider, { value: graphLanguage },
        React.createElement(graphExports.TrafficGraphForTest, { points: populated ? graphPoints : [], unit: 'Auto', mode: 'raw' })));
      if (populated) {
        const title = graphLanguage === 'bn' ? 'রেকর্ড করা RX ও TX গ্রাফ' : 'Recorded RX and TX graph';
        assert.ok(html.includes(`aria-label="${title}"`), 'Graph accessible label must use its real language context');
        assert.ok(html.includes(graphLanguage === 'bn' ? '● গ্রহণ (RX)' : '● RX'));
        assert.ok(html.includes(graphLanguage === 'bn' ? '● প্রেরণ (TX)' : '● TX'));
        assert.equal((html.match(/<path /g) || []).length, 2, 'Measured RX and TX must still render both series');
        assert.ok(html.includes('2 actual samples · 2 points'));
        assert.ok(html.includes('Observed Peak RX 2.00 Mbps') && html.includes('Observed Peak TX 3.00 Mbps'));
      } else {
        assert.ok(html.includes(graphLanguage === 'bn'
          ? 'এই ইন্টারফেসের RX/TX ট্রাফিকের মাপা তথ্য এখনো নেই। কোনো ডেমো মান দেখানো হচ্ছে না।'
          : 'No measured RX/TX traffic for this interface yet. No demo values are plotted.'));
        assert.ok(!html.includes('<svg'), 'Empty traffic must not produce a fabricated series');
      }
    } catch (error) { trafficFailures.push(`${graphLanguage}/${populated ? 'populated' : 'empty'}: ${error.message}`); }
  }
}
assert.equal(trafficFailures.length, 0, trafficFailures.join('\n'));
console.log('PASS actual Traffic Graph SSR: empty and measured RX/TX in English/Bangla using the real language hook; no browser, HTTP, D1 or router calls.');

 
// Exercise the actual route loader with a simulated read-only D1 boundary.
// An inventory/scope database failure must not become the generic 500 error
// from clicking a Dashboard card, and it must never expose mutation controls.
async function verifyNetworkInventoryLoaderFailures() {
  const branches = [{ id: 1, name: 'Fixture Branch', branch_code: 'FIX' }];
  const pops = [{ id: 10, name: 'Fixture POP', branch_id: 1 }];
  const devices = ['olt', 'switch'].map((device_type, index) => ({
    id: index + 1, device_type, name: 'Fixture ' + device_type, status: 'online',
    branch_id: 1, pop_id: 10, vendor: null, model: null, management_host: null,
    management_port: null, serial_number: null, branch_name: 'Fixture Branch',
    pop_name: 'Fixture POP', notes: null,
  }));
  const db = failures => ({
    prepare(sql) {
      if (sql.includes('FROM network_ingest_routers r')) {
        assert.equal(loaderSession.role, 'admin', 'Standalone registration lookup is administrator-only');
        assert.ok(sql.includes('WHERE r.mikrotik_router_id IS NULL'));
        return {all: async () => ({results:[{id:4,name:'JOS_GW',is_active:1,mikrotik_router_id:null,telemetry_online:0,last_seen_at:null}]})};
      }
      const table = sql.includes('FROM branches b') ? 'branches'
        : sql.includes('FROM pops p') ? 'pops'
        : sql.includes('FROM network_devices d') ? 'devices'
        : sql.includes('FROM erp_mikrotik_routers r') ? 'routers' : null;
      assert.ok(table, 'Only the four existing read-only inventory queries are allowed');
      if (failures.includes(table + '-prepare')) throw Error('Fixture prepare failure');
      return {
        bind(...args) {
          if (table === 'devices' || table === 'routers') assert.equal(args.length, 2);
          return {
            async all() {
              if (failures.includes(table)) throw Error('Fixture read failure');
              return { results: { branches, pops, devices, routers: [] }[table] };
            },
          };
        },
      };
    },
  });
  const load = (module, failures = []) => exported.loader({
    context: { cloudflare: { env: { DB: db(failures) } } },
    request: { url: 'https://erp.example.invalid/modules/' + module },
    params: { module },
  });
  loaderSession = { staffId: 7, role: 'admin', permissions: ['*'] };
  routeParams = {module:'mikrotik'};
  useRealLanguage=false; language='en';
  routeData = await load('mikrotik');
  const existingInventory={id:4,name:'Existing physical router',host:'router.invalid',port:0,username:'router-agent',
    branch_id:1,pop_id:10,is_active:1,telemetry_router_id:2,telemetry_online:0};
  routeData.routers=[existingInventory];
  const initialHtml = renderToStaticMarkup(React.createElement(exported.default));
  assert.equal((initialHtml.match(/JOS_GW/g)||[]).length,1);
  assert.ok(initialHtml.includes('Existing physical router') && initialHtml.includes('Waiting for first heartbeat'));
  const standaloneAction = html => html.match(/<tr[^>]*data-registration-type="standalone-https"[^>]*>([\s\S]*?)<\/tr>/)?.[1] ?? '';
  assert.match(standaloneAction(initialHtml), /<button[^>]*>Edit<\/button>/);
  assert.match(standaloneAction(initialHtml), /Collection settings/);
  assert.match(initialHtml, /name="collection_on"[^>]*><option value="off" selected="">(?:All off|সব বন্ধ)<\/option><option value="on">(?:All on|সব চালু)<\/option>/);
  routeData = {...routeData,canEditTelemetry:false};
  assert.doesNotMatch(standaloneAction(renderToStaticMarkup(React.createElement(exported.default))), /<button/);

  const agentSetup=loadLocalTypescript('app/components/MikrotikPppoeAgentSetup.tsx').default;
  const panel=loadLocalTypescript('app/components/RouterCollectionSettings.tsx').RouterCollectionSettings;
  for(const telemetryId of [null,1]){
    const extra={routers:[],canManage:true,branches:[],pops:[],requestedRegistration:null,onRegistrationChanged:unexpected};
    const html=renderToStaticMarkup(React.createElement(require('react-router').MemoryRouter,null,
      telemetryId&&React.createElement(panel,{id:2,kind:'inventory',name:'Router',canManage:true,telemetryId}),
      React.createElement(agentSetup,{...extra,setupVisibleInSettings:!!telemetryId})));
    const links=Array.from(html.matchAll(/href="([^"]*\/modules\/mikrotik\/telemetry\/setup[^"]*)"/g),m=>m[1]);
    assert.deepEqual(links,[telemetryId?'/modules/mikrotik/telemetry/setup?router_id=1#mikrotik-agent-setup':'/modules/mikrotik/telemetry/setup#mikrotik-agent-setup']);
  }
  const {navGroups,mikrotikDestinations}=loadLocalTypescript('app/lib/ui-navigation.ts');
  const network=navGroups[0].items.find(item=>item.label==='Network');
  assert.deepEqual(Array.from(network.children.slice(0,5),item=>item.label),['Network Diagram','IP Management','MikroTik','OLT Management','Switch Management']);
  const router=network.children.find(item=>item.label==='MikroTik');
  assert.deepEqual(Array.from(router.children,item=>item.to),['/modules/mikrotik','/modules/mikrotik/telemetry/live','/network/packet-loss']);
  assert.equal(mikrotikDestinations.length,4);
  assert.ok(!JSON.stringify(network).includes('/modules/mikrotik/telemetry/setup'));
  assert.ok(!fs.readFileSync('app/root.tsx','utf8').includes('mikrotik-workspace-tabs'));
  const telemetry=loadLocalTypescript('app/routes/modules-mikrotik-telemetry.tsx');
  for(const section of ['setup','live']){
    routeData=telemetry.loader({params:{section}});
    const html=renderToStaticMarkup(React.createElement(telemetry.default));
    assert.equal(html.includes('id="mikrotik-agent-setup"'),section==='setup');
    assert.equal(html.includes('id="mikrotik-operations"'),section==='live');
    assert.ok(!html.includes('id="olt-topology-details"'));
    assert.ok(!html.includes('Registered OLT Topology'));
  }
  assert.throws(()=>telemetry.loader({params:{section:'unknown'}}),error=>error.status===404);
  const normal = await load('olts');
  assert.equal(normal.loadError, false);
  assert.equal(normal.devices.length, 1);
  assert.equal(normal.devices[0].device_type, 'olt');
  assert.equal(normal.manageTypes.length, 1);
  const missingDevice = await load('olts', ['devices']);
  assert.equal(missingDevice.loadError, true);
  assert.equal(missingDevice.devices.length, 0);
  assert.equal(missingDevice.manageTypes.length, 0);
  const thrownPrepare = await load('olts', ['devices-prepare']);
  assert.equal(thrownPrepare.loadError, true);
  assert.equal(thrownPrepare.manageTypes.length, 0);
  const missingBranch = await load('olts', ['branches']);
  assert.equal(missingBranch.loadError, true);
  assert.equal(missingBranch.devices.length, 1, 'Authorized rows remain visible if the device read succeeded');
  assert.equal(missingBranch.manageTypes.length, 0, 'Branch scope failure must block writes');
  const missingPop = await load('switches', ['pops-prepare']);
  assert.equal(missingPop.loadError, true);
  assert.equal(missingPop.devices.length, 1);
  assert.equal(missingPop.devices[0].device_type, 'switch');
  assert.equal(missingPop.manageTypes.length, 0);
  const mikrotik = await load('mikrotik', ['branches']);
  assert.equal(mikrotik.routerLoadError, true);
  assert.equal(mikrotik.canManage, false);
  const missingRouter = await load('mikrotik', ['routers-prepare']);
  assert.equal(missingRouter.routerLoadError, true);
  assert.equal(missingRouter.canManage, false);
  routeParams = { module: 'mikrotik' };
  routeData = missingRouter;
  useRealLanguage = false; language = 'en';
  const routerHtml = renderToStaticMarkup(React.createElement(exported.default));
  assert.match(routerHtml, /Router list temporarily unavailable/,
    'A failed router read must not report that zero routers are registered');
  assert.match(routerHtml, /Active Routers \(\?\)/,
    'A failed router read must not show a fabricated zero count');
  assert.doesNotMatch(routerHtml, /Add \/ Update Router · Test & Save/,
    'A failed router read must disable router creation');


  loaderSession = { staffId: 19, role: 'staff', permissions: ['network.switch.view'] };
  const scoped = await load('switches');
  assert.equal(scoped.loadError, false);
  assert.equal(scoped.devices.length, 1);
  assert.equal(scoped.devices[0].device_type, 'switch');
  assert.equal(scoped.allowedTypes.length, 1);
  assert.equal(scoped.manageTypes.length, 0);
  const noOlt = await load('olts');
  assert.equal(noOlt.devices.length, 0);
  assert.equal(noOlt.manageTypes.length, 0);

  loaderSession = null;
  await assert.rejects(load('olts'), error => error instanceof Response && error.status === 401,
    'Unauthenticated visitors must never receive a device inventory fallback');
  routeParams = { module: 'olts' };
  routeData = { ...missingDevice, allowedTypes: ['olt'] };
  useRealLanguage = false; language = 'en';
  const html = renderToStaticMarkup(React.createElement(exported.default));
  assert.match(html, /role="alert"/);
  assert.match(html, /temporarily unavailable/);
  assert.match(html, /\(unavailable\)/);
  assert.doesNotMatch(html, /Save Device/);
  assert.doesNotMatch(html, /Delete \(Archive\)/);
}
verifyNetworkInventoryLoaderFailures().then(() => {
  console.log('PASS OLT/Switch loader: normal, missing devices, synchronous prepare failure, Branch/POP failures, MikroTik read-only fallback, RBAC, 401 and unavailable SSR.');
}).catch(error => { console.error(error); process.exitCode = 1; });
