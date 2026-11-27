// Actual route/component server rendering regression. Only route context and
// dependencies unused during SSR are stubbed; no D1, HTTP or device writes occur.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

let routeParams;
let routeSearch = new URLSearchParams();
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
    exports: values, Response, structuredClone,
    require(specifier) {
      if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
      if (specifier === 'react-router') return {Link:require('react-router').Link,NavLink:require('react-router').NavLink,useLoaderData:()=>routeData};
      // Downloads never run during SSR; fail if the real setup card tries one.
      if (specifier === '../lib/oracle-host-installer') return {default:unexpected};
      if (!specifier.startsWith('.')) throw new Error('Unexpected language import: ' + specifier);
      const base = path.resolve(path.dirname(absolute), specifier);
      if (base.endsWith('.json')) return {default:JSON.parse(fs.readFileSync(base,'utf8'))};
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


const output = ts.transpileModule(source + '\nexport { oracleSaveFeedback };', {
  fileName: 'module-placeholder.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const exported = {};
vm.runInNewContext(output, {
  exports: exported,
  require(specifier) {
    if (specifier === 'react' || specifier === 'react/jsx-runtime') return require(specifier);
    if (specifier === 'react-router') return { useParams: () => routeParams, useLoaderData: () => routeData, useSearchParams: () => [routeSearch], useRouteLoaderData: () => ({brand:{companyName:"Fixture ISP"}}) };
    if (specifier === '../lib/use-ui-language') return {
      useUiLanguage: () => useRealLanguage ? loadLocalTypescript('app/lib/use-ui-language.ts').useUiLanguage()
        : ({ t: text => { translationsUsed++; return language === 'bn' ? translations[text] || text : text; } }),
    };
    if (specifier === '../lib/collector-display') return loadLocalTypescript('app/lib/collector-display.ts');
    if (specifier === '../components/RouterCollectionSettings') return loadLocalTypescript('app/components/RouterCollectionSettings.tsx');
    if (specifier === '../components/OracleSetupCard') return loadLocalTypescript('app/components/OracleSetupCard.tsx');
    if (specifier === '../components/NetworkLocationFields') return loadLocalTypescript('app/components/NetworkLocationFields.tsx');
    if (specifier === '../lib/mikrotik-telemetry-registrations.server') return loadLocalTypescript('app/lib/mikrotik-telemetry-registrations.server.ts');
    if (specifier === '../lib/nms-snmp-secret.server') return {withOracleRouterTestStatuses:async(_db,rows)=>rows};
    if (specifier === '../components/RouterFailoverSettings') return {RouterFailoverSettings:()=>null};
    if (specifier === '../components/MikrotikPppoeAgentSetup') return { default: () => null };
    if (specifier === '../lib/mikrotik-router-agent-installer') return {...loadLocalTypescript('app/lib/mikrotik-router-agent-installer.ts'),buildMikrotikRouterAgentInstaller:unexpected};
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

// The exact production footer result reducer must not promote a staged save
// or an older test to a green connection result.
const oracleSubmitted={router_id:2,revision:'a'.repeat(64),host:'192.0.2.17',port:2207,transport:'api'};
const oracleReceipt={...oracleSubmitted,registered:true,state:'pending',reason:null,verified_at:null};
const oraclePassed={...oracleReceipt,state:'passed',reason:'verified',verified_at:'2026-11-25T19:52:25Z'};
assert.equal(exported.oracleSaveFeedback(null,oraclePassed),null);
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oracleReceipt).state,'pending');
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oracleReceipt).label,'API connection test in progress…');
assert.doesNotMatch(exported.oracleSaveFeedback(oracleSubmitted,oracleReceipt).detail,/Oracle/i);
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oraclePassed).state,'passed');
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oraclePassed).label,'API connection successful');
const oracleFailed={...oraclePassed,state:'failed',reason:'api_identity_or_resource_failed'};
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oracleFailed).state,'failed');
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oracleFailed).label,'API connection failed');
assert.equal(exported.oracleSaveFeedback(oracleSubmitted,oracleFailed).detail,'API authentication / resource verification failed');
for(const wrong of [null,{...oraclePassed,revision:'b'.repeat(64)},{...oraclePassed,router_id:3},{...oraclePassed,port:8728},{...oraclePassed,transport:'api-ssl'},{...oraclePassed,host:'192.0.2.18'},{...oraclePassed,verified_at:null},{...oraclePassed,reason:null}])
  assert.equal(exported.oracleSaveFeedback(oracleSubmitted,wrong).state,'unknown');
assert.match(source,/data-oracle-save-result=\{oracleFeedback\?\.state\}/);
assert.match(source,/epoch===oracleStatusEpoch\.current/);
assert.doesNotMatch(source,/setOracleStatus\(payload\);setResult\(\{success:true,message:payload\.message\}\)/);
console.log('PASS Oracle save feedback: pending, exact verified success, failure reason, stale and unavailable results');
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

const oracleSetup = loadLocalTypescript('app/components/OracleSetupCard.tsx').default;
const oracleSetupHtml = renderToStaticMarkup(React.createElement(oracleSetup));
assert.doesNotMatch(oracleSetupHtml.replace(/<[^>]*>/g,''),/\bOracle\b|ওরাকল|অরাকল/,'No provider branding in the setup text');
assert.match(oracleSetupHtml, /id="mikrotik-oracle-setup"/);
assert.match(oracleSetupHtml, /name="oracle-setup-download"/);
assert.match(oracleSetupHtml, /name="oracle-setup-status"/);
console.log('PASS actual Oracle setup SSR: renders the central setup card without browser globals, HTTP or installer execution.');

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
    if (specifier === '../lib/auth.server') return {
      getStaffSession: async () => loaderSession,
      hasPermission: (session, permission) => session.permissions.includes('*') || session.permissions.includes(permission),
    };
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
  routeData.routers=[{...existingInventory,oracle_test:{state:'passed',transport:'api',host:'192.0.2.17',port:2207,reason:'verified',verified_at:'2026-11-25T19:52:25Z',serial_verification:'not_checked'}}];
  const initialHtml = renderToStaticMarkup(React.createElement(exported.default));
  // Reported identity is inventory metadata only; inactive/foreign rows must
  // never be looked up or accidentally presented as verified API connectivity.
  const {withRouterTelemetryMetadata}=loadLocalTypescript('app/lib/mikrotik-telemetry-registrations.server.ts');
  const seen=[];
  const report={router_id:2,identity:'Fixture auto identity',board_name:'CCR',routeros_version:'7.24',uptime:'1d',cpu_load:10,free_memory:524288,total_memory:1048576,received_at:'2026-11-26T00:00:00Z'};
  const metadataDb={prepare(sql){assert.match(sql,/FROM network_router_telemetry WHERE router_id IN/);return {bind(...ids){seen.push(...ids);return {all:async()=>({results:[report,{...report,router_id:999,identity:'Foreign fixture'}]})}}}}};
  const enriched=await withRouterTelemetryMetadata(metadataDb,[existingInventory,{...existingInventory,id:5,is_active:0,telemetry_router_id:999},{...existingInventory,id:6,telemetry_router_id:null}]);
  assert.deepEqual(seen,[2]);
  assert.equal(enriched[0].reported_metadata.identity,'Fixture auto identity');
  assert.equal(enriched[1].reported_metadata,null);
  assert.equal(enriched[2].reported_metadata,null);
  const fallback=await withRouterTelemetryMetadata({prepare(){throw Error('Optional telemetry unavailable')}},[existingInventory]);
  assert.equal(fallback[0].reported_metadata,null);
  const priorInventoryRows=routeData.routers;
  routeData={...routeData,routers:[{...enriched[0],name:'Pending router 12345678-1234-4234-8234-123456789012'}]};
  const reportedHtml=renderToStaticMarkup(React.createElement(exported.default));
  assert.ok(reportedHtml.includes('Fixture auto identity')&&reportedHtml.includes('7.24')&&reportedHtml.includes('CCR'));
  assert.doesNotMatch(reportedHtml,/Foreign fixture|API Bridge test passed|Oracle test passed/);
  routeData={...routeData,routers:priorInventoryRows};

  const settingsDialog=initialHtml.match(/<dialog[^>]*class="nm-router-dialog"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(settingsDialog,'The real settings modal is rendered');
  assert.ok(settingsDialog.indexOf('Server &amp; Location')<settingsDialog.indexOf('Primary Connection &amp; Protocol'));
  assert.ok(settingsDialog.indexOf('Primary Connection &amp; Protocol')<settingsDialog.indexOf('Primary &amp; failover connections'));
  assert.ok(settingsDialog.indexOf('Primary &amp; failover connections')<settingsDialog.indexOf('Auto-discovery &amp; connected devices'));
  const portInput=settingsDialog.match(/<input\b(?=[^>]*\bname="port")[^>]*>/)?.[0];
  assert.ok(portInput,'Actual custom port input is rendered');
  assert.match(portInput,/\btype="number"/);
  assert.match(portInput,/\bmin="1"/);
  assert.match(portInput,/\bmax="65535"/);
  assert.match(portInput,/\bvalue="8729"/);
  assert.match(settingsDialog,/class="nm-dialog-footer"/);
  assert.match(settingsDialog,/form="nm-direct-router-form"/);
  assert.doesNotMatch(settingsDialog,/Generate Router Script/,'Direct API-SSL must not display script generation');
  // React can reorder attributes. Verify both attributes on the same input,
  // regardless of their serialization order; do not relax form ownership.
  const nameInput=settingsDialog.match(/<input\b(?=[^>]*\bname="name")[^>]*>/)?.[0];
  assert.ok(nameInput,'The optional server name input exists');
  assert.match(nameInput,/\bform="nm-direct-router-form"/);
  assert.doesNotMatch(nameInput,/\brequired\b/);
  assert.match(settingsDialog,/Auto detect from router/);
  const branchInput=settingsDialog.match(/<select\b(?=[^>]*\bname="branch_id")[^>]*>/)?.[0];
  assert.ok(branchInput,'Branch selector exists');
  assert.match(branchInput,/\bform="nm-direct-router-form"/);
  assert.match(settingsDialog,/Automatic Failover/);
  const reorder=loadLocalTypescript('app/components/RouterFailoverSettings.tsx').reorderRouterModes;
  const modes=[{mode_key:'direct_rest',priority:1,enabled:1},{mode_key:'tunnel_rest',priority:2,enabled:0},{mode_key:'outbound_agent',priority:3,enabled:1}];
  for(const mode of modes)for(const rank of [1,2,3]){
    const updated=reorder(modes,mode.mode_key,rank);
    assert.equal(updated.find(r=>r.mode_key===mode.mode_key).priority,rank);
    assert.equal(new Set(updated.map(r=>r.priority)).size,3);
    assert.ok(updated.every(r=>r.enabled===modes.find(m=>m.mode_key===r.mode_key).enabled));
  }
  assert.doesNotMatch(settingsDialog,/OLT detected: [0-9]+|ONU count: [0-9]+/,'No synthetic device counts');

  assert.equal((initialHtml.match(/JOS_GW/g)||[]).length,1);
  assert.ok(initialHtml.includes('Existing physical router') && initialHtml.includes('Waiting for first heartbeat'));
  assert.match(initialHtml,/name="router-search"/);
  const inventoryRow=(html,id)=>html.match(new RegExp('<tr[^>]*data-router-id="'+id+'"[^>]*>[\\s\\S]*?<\\/tr>'))?.[0]??'';
  const linkedRow=inventoryRow(initialHtml,4);
  const originalRouterRows=routeData;
  routeData={...routeData,routers:[...routeData.routers,{...existingInventory,id:5,name:'Second scoped router',telemetry_router_id:null}]};
  try {
    routeSearch=new URLSearchParams('router_id=4');
    const focused=renderToStaticMarkup(React.createElement(exported.default));
    assert.match(inventoryRow(focused,4),/Existing physical router/);
    assert.equal(inventoryRow(focused,5),'','The search result link focuses the selected scoped router');
    routeSearch=new URLSearchParams('router_id=999');
    const missing=renderToStaticMarkup(React.createElement(exported.default));
    assert.equal(inventoryRow(missing,4),'','An unavailable result must not fall back to other routers');
    assert.equal(inventoryRow(missing,5),'');
  } finally {
    routeData=originalRouterRows;
    routeSearch=new URLSearchParams();
  }
  assert.doesNotMatch(linkedRow.replace(/<[^>]*>/g,''),/\bOracle\b|ওরাকল|অরাকল/,'No provider branding in row text');
  const display=loadLocalTypescript('app/lib/collector-display.ts').collectorDisplayText;
  assert.equal(display('Oracle-only source restriction','router'),'collector-only source restriction');
  assert.equal(display('Oracle collector unavailable'),'Network Collector unavailable');
  assert.equal(display('Oracle receiver unavailable','receiver'),'Remote Receiver unavailable');
  assert.equal(display('oracle_sync_status'),'oracle_sync_status','Internal operation identity is preserved');
  assert.ok(linkedRow.includes('192.0.2.17:2207'),'Configured bridge endpoint shown instead of placeholder');
  assert.doesNotMatch(linkedRow,/HTTPS-only inventory record|User: router-agent|Test \/ Edit Connection/);
  assert.match(linkedRow,/Direct API-SSL not configured/);
  assert.match(linkedRow,/Previous test metadata is not evidence of API-SSL connectivity/);
  assert.match(linkedRow,/Heartbeat-based/);
  assert.match(linkedRow,/role="switch" aria-checked="true"[^>]*disabled=""/,'Linked server remains protected from archive');
  const originalRows=routeData.routers;
  routeData={...routeData,routers:[{...existingInventory,name:'Pending router 12345678-1234-4234-8234-123456789012',reported_metadata:{identity:'Fixture auto identity',board_name:'CCR',routeros_version:'7.24',uptime:'1d',cpu_load:10,total_memory:1048576,received_at:'2026-11-26T00:00:00Z'}}]};
  const reported=inventoryRow(renderToStaticMarkup(React.createElement(exported.default)),4);
  assert.ok(reported.includes('Fixture auto identity')&&reported.includes('7.24')&&reported.includes('CCR'));
  routeData={...routeData,routers:originalRows};
  routeData={...routeData,routers:[...originalRows,{...existingInventory,id:5,name:'Unused archived router',is_active:0,telemetry_router_id:null},{...existingInventory,id:6,name:'Unused active router',telemetry_router_id:null}]};
  const allHtml=renderToStaticMarkup(React.createElement(exported.default));
  assert.match(inventoryRow(allHtml,5),/role="switch" aria-checked="false"/,'Archived registration is visible and can be restored');
  assert.match(inventoryRow(allHtml,6),/role="switch" aria-checked="true"/);
  assert.doesNotMatch(inventoryRow(allHtml,6).match(/<button[^>]*role="switch"[^>]*>/)?.[0]??'',/disabled/);
  routeData={...routeData,routers:originalRows};
  assert.match(initialHtml,/data-oracle-test-state="passed"/);
  assert.match(initialHtml,/data-oracle-transport="api"[^>]*>[\s\S]*?API Bridge test passed[\s\S]*?192\.0\.2\.17:2207/);
  assert.match(initialHtml,/data-oracle-transport="api-ssl"[^>]*>[\s\S]*?No current API Bridge test/);
  assert.ok(initialHtml.includes('Read-only test — not live API status')&&initialHtml.includes('Router serial not checked'));
  assert.ok(initialHtml.includes('Full API Control')&&initialHtml.includes('Not enabled'));
  for(const state of ['pending','failed','stale_or_revoked','restricted','unavailable']){
    routeData={...routeData,routers:[{...existingInventory,oracle_test:{state,...(['pending','failed'].includes(state)?{transport:'api-ssl',host:'192.0.2.18',port:2208,reason:'tls_verification_failed'}:{})}}]};
    const html=renderToStaticMarkup(React.createElement(exported.default));
    assert.ok(html.includes('data-oracle-test-state="'+state+'"'));
    assert.ok(!html.includes('API Bridge test passed'),'Only verified receipt may show a successful test');
    if(state==='failed')assert.ok(html.includes('TLS certificate verification failed'));
    if(state==='restricted'||state==='stale_or_revoked')assert.ok(!html.includes('192.0.2.18'));
  }
  routeData={...routeData,routers:[existingInventory]};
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
  const network=navGroups[0].items.find(item=>item.to==='/network');
  assert.equal(network.label,'Network');
  assert.deepEqual(Array.from(network.children,item=>item.label),['Network Diagram','IP Management','MikroTik','OLT Management','Switch Management','Network Traffic Analytics','Online Clients Monitoring']);
  assert.deepEqual(Array.from(network.children,item=>item.catalogIndex),[0,2,4,5,6,1,3]);
  assert.ok(!navGroups.some(group=>group.items.some(item=>item.label==='Monitoring')),'Customer Monitoring must not create a global sidebar group');
  assert.ok(!network.children.some(item=>item.to==='/network/accounting'),'Do not inject customer Usage & Sessions into the global Network menu');
  const router=network.children.find(item=>item.label==='MikroTik');
  assert.deepEqual(Array.from(router.children,item=>item.to),['/modules/mikrotik','/modules/mikrotik/telemetry/live','/network/packet-loss']);
  assert.equal(mikrotikDestinations.length,4);
  assert.ok(!JSON.stringify(network).includes('/modules/mikrotik/telemetry/setup'));
  const shell=fs.readFileSync('app/root.tsx','utf8');
  assert.ok(!shell.includes('mikrotik-workspace-tabs'));
  assert.ok(shell.includes('<details className="j-monitor-menu"'),'The original header shortcut remains available');
  assert.match(shell,/data-menu-key=\{item\.label\}/,'The original Network appearance identity remains stable');
  assert.ok(shell.includes('<StaffAccountMenu')&&shell.includes('className="j-language-tabs"')&&shell.includes('aria-label="Open tickets"')&&shell.includes('aria-label="Unpaid invoices"'));
  assert.ok(fs.readFileSync('app/routes/_index.tsx','utf8').includes('<Link to="/network"><span>⌁</span><span>{tr("Network")}</span></Link>'),'The existing dashboard shortcut remains Network');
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
async function verifyGlobalNetworkNavigation() {
  const catalog=loadLocalTypescript('app/lib/ui-catalog.ts');
  const {defaultMenu,defaultUi,routeKey,label,capability}=catalog;
  const flatten=items=>Array.from(items).flatMap(item=>[item,...flatten(item.children)]);
  const builtIn=defaultMenu().find(item=>item.routeKey==='network');
  assert.equal(builtIn.key,'nav0.4');
  assert.equal(defaultMenu().find(item=>item.routeKey==='branches').key,'nav0.5','Other main-menu identities must not move');
  const stableRoutes={
    'nav0.4.0':'/network','nav0.4.1':'/network/traffic-analytics','nav0.4.2':'/network/ip-management',
    'nav0.4.3':'/network/online-clients','nav0.4.4':'/modules/mikrotik','nav0.4.5':'/modules/olts','nav0.4.6':'/modules/switches',
    'nav0.4.4.0':'/modules/mikrotik','nav0.4.4.1':'/modules/mikrotik/telemetry/live','nav0.4.4.2':'/network/packet-loss',
    'nav0.4.1.0':'/network/traffic-graphs','nav0.4.5.0':'/network/nms','nav0.4.5.1':'/network/olt-dashboard',
    'nav0.4.5.2':'/network/olt-snmp-monitoring','nav0.4.5.3':'/network/olt-router-discovery',
    'nav0.4.5.4':'/modules/olts','nav0.4.5.5':'/network#olt-topology-details','nav0.4.5.6':'/modules/network',
    'nav0.4.6.0':'/modules/switches','nav0.4.6.1':'/modules/network',
  };
  for(const [key,to] of Object.entries(stableRoutes))assert.equal(flatten([builtIn]).find(item=>item.key===key)?.routeKey,routeKey(to),key+' retains its destination');
  assert.ok(catalog.destinations[routeKey('/modules/mikrotik/telemetry/setup#mikrotik-agent-setup')],'Existing setup bookmarks remain in the catalog');

  const settings={};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/ui-settings.server.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{
    exports:settings,
    require(specifier){
      if(specifier==='./ui-catalog')return catalog;
      if(specifier==='./ui-navigation')return loadLocalTypescript('app/lib/ui-navigation.ts');
      if(specifier==='./auth.server')return {hasPermission:(session,permission)=>session.permissions.includes('*')||session.permissions.includes(permission)};
      if(specifier==='./ui-contract')return {validateUi:unexpected};
      if(specifier==='./bill-receive-design')return loadLocalTypescript('app/lib/bill-receive-design.ts');
      throw new Error('Unexpected UI projection import: '+specifier);
    },
  });
  // Use the real Worker permission resolver, including graph-category delegation.
  const workerSource=fs.readFileSync('workers/app.ts','utf8');
  const permissionStart=workerSource.indexOf('function requiredPermission(');
  const permissionEnd=workerSource.indexOf('\ntype InvoiceNoticeRow',permissionStart);
  assert.ok(permissionStart>=0&&permissionEnd>permissionStart);
  const workerPermissions={};
  vm.runInNewContext(ts.transpileModule(workerSource.slice(permissionStart,permissionEnd)+'\nexport {requiredPermission};',{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{exports:workerPermissions});
  const configFor=items=>({...defaultUi(),navigation:{...defaultUi().navigation,items}});
  const staff=permissions=>({staffId:19,role:'staff',permissions});
  const project=async(config,actor={staffId:1,role:'admin',permissions:['*']},managed=[])=>{
    const before=JSON.stringify(config);
    const db={prepare(sql){assert.match(sql,/^SELECT p\.permission_key FROM erp_ui_capabilities /);return {all:async()=>({results:managed.map(permission_key=>({permission_key}))})};}};
    const result=await settings.staffProjection(db,actor,{revision:1,config},workerPermissions.requiredPermission);
    assert.equal(JSON.stringify(config),before,'Projection must never mutate the saved layout');
    return result.navigation.items;
  };
  const legacyLabels=['Network Diagram','Network Traffic Analytics','IP Management','Online Clients Monitoring','MikroTik','OLT Management','Switch Management'];
  const legacy=(order=[0,2,4,5,6,1,3])=>({
    ...structuredClone(builtIn),label:label('Network'),children:order.map(index=>({
      ...structuredClone(builtIn.children.find(item=>item.key==='nav0.4.'+index)),label:label(legacyLabels[index]),
    })),
  });
  const childKeys=group=>Array.from(group.children,item=>item.key);
  const graphKey='nav0.4.1.0';
  const hasRoute=(items,route)=>flatten(items).some(item=>item.routeKey===routeKey(route));
  const item=(key,to,visible=true)=>({key,routeKey:routeKey(to),visible,label:label('Saved shortcut'),icon:'link',children:[]});
  for(const order of [[0,2,4,5,6,1,3],[0,1,2,3,4,5,6]]){
    const original=legacy(order),[shown]=await project(configFor([original]));
    assert.equal(shown.label.en,'Network');
    assert.equal(shown.label.bn,label('Network').bn);
    assert.deepEqual(childKeys(shown),childKeys(original),'Saved Network layouts keep their own ordering');
    for(const saved of original.children)assert.equal(JSON.stringify(shown.children.find(child=>child.key===saved.key).label),JSON.stringify(saved.label));
    assert.ok(!hasRoute([shown],'/network/accounting'),'Published layouts do not gain a Usage & Sessions link');
  }
  const withExtra=legacy();
  withExtra.children.splice(2,0,item('saved-extra','/my-profile'));
  const [withExtraShown]=await project(configFor([withExtra]));
  assert.equal(withExtraShown.children[2].key,'saved-extra','Custom children stay in their saved position');
  for(const customize of [
    group=>{group.label=label('Our operations');},
    group=>{group.children.reverse();},
    group=>{group.children[0].label=label('Our topology');},
  ]){
    const original=legacy();customize(original);
    const [shown]=await project(configFor([original]));
    assert.deepEqual(childKeys(shown),childKeys(original),'Customized ordering must be preserved');
    assert.equal(JSON.stringify(shown.label),JSON.stringify(original.label));
  }
  const unfamiliar=legacy();unfamiliar.key='saved-network';
  const [unfamiliarShown]=await project(configFor([unfamiliar]));
  assert.equal(unfamiliarShown.label.en,'Network');
  assert.deepEqual(childKeys(unfamiliarShown),childKeys(unfamiliar),'Unrecognized published groups must not be rewritten');

  assert.equal((await project(configFor([legacy()]),staff(['network.view']),[capability('menu','nav0.4')])).length,0);
  const hiddenGroup=legacy();hiddenGroup.visible=false;
  assert.equal((await project(configFor([hiddenGroup]))).length,0);

  for(const permissions of [[],['network.view'],['network.olt.manage'],['customers.view'],['network.mikrotik.view'],['network.olt.view'],['network.switch.view'],['*']]){
    loaderSession=staff(permissions);
    let routeAllowed=false;
    try{await graphExports.loader({context:{cloudflare:{env:{}}},request:new Request('https://erp.test/network/traffic-graphs')});routeAllowed=true;}
    catch(error){assert.equal(error.status,403);}
    const menu=await project(configFor(defaultMenu()),loaderSession);
    assert.equal(hasRoute(menu,'/network/traffic-graphs'),routeAllowed,'Published graph visibility must match the actual loader: '+permissions.join(','));
  }
  const hiddenGraph=structuredClone(builtIn);
  flatten([hiddenGraph]).find(node=>node.key===graphKey).visible=false;
  assert.ok(!hasRoute(await project(configFor([hiddenGraph]),staff(['network.olt.view'])),'/network/traffic-graphs'));
  assert.ok(!hasRoute(await project(configFor([builtIn]),staff(['network.olt.view']),[capability('menu',graphKey)]),'/network/traffic-graphs'));
  const PublishedMenu=loadLocalTypescript('app/components/PublishedUi.tsx').PublishedMenu;
  const html=renderToStaticMarkup(React.createElement(require('react-router').MemoryRouter,null,
    React.createElement(PublishedMenu,{items:await project(configFor([legacy()])),lang:'en'})));
  assert.ok(html.includes('data-menu-key="nav0.4"')&&html.includes('Network'));
  assert.ok(!html.includes('href="/network/accounting"'));
  assert.ok(!html.includes('href="/modules/mikrotik/telemetry/setup"'));
  console.log('PASS global Network navigation: original menu and identities, unchanged saved ordering and labels, hidden entries, graph permissions, immutable published config and actual published-menu SSR.');
}

async function verifySwitchDetailsSession() {
  const switchExports={};let actor=null,outage=false,authCalls=[],queries=[];
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/routes/network-switch-details.tsx','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
  }).outputText,{
    exports:switchExports,Response,Date,require(specifier){
      if(specifier==='react/jsx-runtime'||specifier==='react-router'||specifier==='../components/UiText')return {};
      if(specifier==='../lib/auth.server')return {getStaffSession:async(_env,_request,touch,options)=>{
        authCalls.push([touch,options?.throwOnError]);
        if(outage){if(options?.throwOnError)throw Error('private fixture failure');return null;}
        return actor;
      },hasPermission:(session,permission)=>session.permissions.includes(permission)};
      throw Error('Unexpected switch detail import: '+specifier);
    }
  });
  const DB={prepare(sql){queries.push(sql);return {bind(...args){return {first:async()=>{
    assert.match(sql,/staff_branch_scopes/);assert.deepEqual(args,[77,actor.role==='admin'?1:0,actor.staffId]);return actor.staffId===19?{id:77}:null;
  },all:async()=>{assert.match(sql,/switch_snmp_ports_latest/);assert.deepEqual(args,[77]);return {results:[]};}};}};}};
  const request=new Request('https://erp.test/network/switch/77');
  const load=(switchId='77')=>switchExports.loader({context:{cloudflare:{env:{DB}}},params:{switchId},request});
  const status=n=>error=>error instanceof Response&&error.status===n;
  outage=true;actor={role:'staff',staffId:19,permissions:['network.switch.view']};
  await assert.rejects(load(),error=>status(503)(error)&&error.headers.get('Cache-Control')==='private, no-store'&&!error.headers.has('Location'));
  assert.deepEqual(authCalls,[[false,true]]);assert.equal(queries.length,0);
  outage=false;actor=null;await assert.rejects(load(),status(401));
  actor={role:'staff',staffId:19,permissions:[]};await assert.rejects(load(),status(403));
  actor.permissions=['network.switch.view'];await assert.rejects(load('invalid'),status(400));assert.equal(queries.length,0);
  actor.staffId=20;await assert.rejects(load(),status(404));assert.equal(queries.length,1);
  actor.staffId=19;const data=await load();assert.equal(data.device.id,77);assert.equal(data.ports.length,0);assert.equal(queries.length,3);
  actor={role:'admin',staffId:19,permissions:[]};assert.equal((await load()).device.id,77);assert.equal(queries.length,5);
  console.log('PASS switch detail session outage: retryable 503, real expiry 401, RBAC 403, invalid ID 400, out-of-scope 404, authorized reads.');
}

verifyNetworkInventoryLoaderFailures().then(async () => {
  await verifySwitchDetailsSession();
  console.log('PASS OLT/Switch loader: normal, missing devices, synchronous prepare failure, Branch/POP failures, MikroTik read-only fallback, RBAC, 401 and unavailable SSR.');
  await verifyGlobalNetworkNavigation();
}).catch(error => { console.error(error); process.exitCode = 1; });

 // The exact-ID API edit is separate from the old metadata / add registration path.
 assert.match(source,/name="op" value="edit-api-ssl"/);
 assert.match(source,/name="password" type="password" autoComplete="new-password"/);
 assert.match(source,/\/network\/nms\?device_id=/);
 const workerSource=fs.readFileSync('workers/app.ts','utf8');
 const routerEdit=workerSource.slice(workerSource.indexOf('if(op==="edit-api-ssl")'),workerSource.indexOf('if(op==="archive"||op==="restore")'));
 assert.match(routerEdit,/networkIsAdmin\(session\)/);
 assert.match(routerEdit,/networkBranchPopAllowed/);
 assert.match(routerEdit,/original\.serial!==verified\.serial/);
 assert.match(routerEdit,/password_ciphertext IS \?/);
 assert.doesNotMatch(routerEdit,/INSERT INTO erp_mikrotik_routers|UPDATE mikrotik_router_agent_tokens|UPDATE customers|UPDATE invoices/);
 console.log('PASS: exact-ID API-SSL edit, matching hardware identity gate and connection settings links');

