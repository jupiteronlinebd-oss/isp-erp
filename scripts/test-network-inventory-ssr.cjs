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
let language;
let useRealLanguage = false;
const localModules = new Map();
function loadLocalTypescript(filename) {
  const absolute = path.resolve(filename);
  if (localModules.has(absolute)) return localModules.get(absolute);
  const values = {};
  localModules.set(absolute, values);
  const javascript = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(javascript, {
    exports: values,
    require(specifier) {
      if (specifier === 'react') return React;
      if (!specifier.startsWith('.')) throw new Error('Unexpected language import: ' + specifier);
      const base = path.resolve(path.dirname(absolute), specifier);
      const target = [base + '.ts', path.join(base, 'index.ts')].find(file => fs.existsSync(file));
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
    if (specifier === '../components/MikrotikPppoeAgentSetup') return { default: () => null };
    if (specifier === '../lib/mikrotik-router-agent-installer') return { buildMikrotikRouterAgentInstaller: unexpected };
    if (specifier === '../lib/auth.server') return { getStaffSession: unexpected, hasPermission: unexpected };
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
