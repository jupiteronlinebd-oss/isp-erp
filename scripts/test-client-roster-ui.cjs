// Render the actual grouping component. Fixture permissions are already filtered
// by the server, just as ListView is in the routes; no server or network is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
let language = 'en';
const cache = new Map();
function load(file) {
  file = path.resolve(file);
  if (cache.has(file)) return cache.get(file);
  const exports = {}; cache.set(file, exports);
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(output, { exports, console, require(name) {
    if (name === 'react' || name === 'react/jsx-runtime' || name === 'react-dom') return require(name);
    if (name === 'react-router') return { Link: ({ to, children, ...props }) => React.createElement('a', { ...props, href: to }, children) };
    if (name.endsWith('/use-ui-language')) return { useUiLanguage: () => ({ language, t: value => value }) };
    if (name.endsWith('.css')) return {};
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(file), name);
      return load([base, base + '.ts', base + '.tsx'].find(candidate => fs.existsSync(candidate)));
    }
    throw new Error('Unexpected roster dependency: ' + name);
  } }, { filename: file });
  return exports;
}
const { GroupedListCells, ListColumns, ListActions } = load('app/components/ListColumns.tsx');
const { listItem, initialItems, normalizeRosterLayout } = load('app/lib/list-layout.ts');
const h = React.createElement;
let controlMounts = 0;
function Control() { controlMounts++; return h('button', { type: 'button', role: 'switch', 'aria-checked': false }, 'OFF'); }
const customId = 'custom_00000000-0000-4000-8000-000000000001';
const forbiddenCustom = 'custom_00000000-0000-4000-8000-000000000002';
const view = { revision: 3, canManage: false, items: [
  listItem('c0', 'Customer Code', 'column'),
  { ...listItem('c2', 'Custom client label', 'column'), labelBn: 'অনুমোদিত নাম', text: '#123456', background: '#fedcba' },
  listItem('c23', 'Internet ON/OFF', 'column'),
  listItem(customId, 'Floor number', 'column'),
] };
const groups = [
  { id: 'identity', label: 'Client / PPPoE / Code', columns: [2, 1, 0], labels: [2], secondary: [3] },
  { id: 'control', label: 'ON / OFF', columns: [23] },
  { id: 'private', label: 'Private denied group', columns: [7] },
];
const cells = Array.from({ length: 25 }, (_, index) => h('td', { key: index }, index === 0 ? 'CLIENT-01' : index === 2 ? 'Allowed name' : index === 23 ? h(Control) : 'DENIED-VALUE-' + index));
const row = { id: 1, listFields: { [customId]: 'Floor 3', [forbiddenCustom]: 'SECRET-ROOM' } };
function render(fields = view, values = row) { return renderToStaticMarkup(h('table', null, h('tbody', null,
  h('tr', null, h(GroupedListCells, { list: 'clients', view: fields, row: values, groups }, cells))))); }
const html = render();
assert.match(html, /Allowed name/);
assert.match(html, /CLIENT-01/);
assert.doesNotMatch(html, /DENIED-VALUE|SECRET-ROOM|Private denied group/);
assert.match(html, /Floor 3/);
assert.equal((html.match(/Floor 3/g) || []).length, 1, 'custom value is rendered once');
assert.equal(controlMounts, 1, 'desktop and mobile share one mounted stateful control');
assert.equal((html.match(/<tbody>/g) || []).length, 1);
assert.equal((html.match(/<button\b[^>]*role="switch"/g) || []).length, 1);
assert.match(html, /Custom client label/);
assert.match(html, /data-list-col="c2"/);
assert.match(html, /data-list-ink="#123456"/);
assert.match(html, /data-list-paper="#fedcba"/);
assert.match(html, /--list-text:#123456/);
assert.match(html, /--list-background:#fedcba/);
assert.match(html, /data-roster-label="ON \/ OFF"/);
assert.match(html, /data-roster-group="custom"/);
assert.match(html, /data-roster-list="clients" data-roster-fields="c0 c2" data-roster-order="custom"/);
assert.doesNotMatch(html, /data-roster-fields="[^"]*(?:c1 |c3 |c7 )/);
const hidden = render({ ...view, items: view.items.filter(item => item.id !== customId && item.id !== 'c23') });
assert.doesNotMatch(hidden, /Floor 3|data-roster-group="custom"|role="switch"|ON \/ OFF/);
language = 'bn';
assert.match(render(), /অনুমোদিত নাম/);
language = 'en';
const headerCells = Array.from({ length: 25 }, (_, i) => h('th', { key: i }, i === 0 ? h('a', { to: '/customers?sort=code', href: '/customers?sort=code' }, 'Code') : 'Field ' + i));
const heading = renderToStaticMarkup(h('table', null, h('thead', null, h('tr', null,
  h(GroupedListCells, { list: 'clients', view, groups }, headerCells)))));
assert.match(heading, /scope="col"/);
assert.match(heading, /href="\/customers\?sort=code"/);
assert.doesNotMatch(heading, /Private denied group/);
assert.match(heading, /data-roster-fields="c0 c2"/);
assert.match(heading, /data-list-col="c0"/,'sort actions retain source field visibility');
const nested = [...cells];
nested[2] = h('td', {key:2}, h('span', {'data-list-col':'c23'}, 'Source-dependent badge'));
const nestedHtml = renderToStaticMarkup(h('table',null,h('tbody',null,h('tr',null,h(GroupedListCells,{list:'clients',view,row,groups},nested)))));
assert.match(nestedHtml, /data-roster-fields="c0 c2"/,'nested source markers do not count as group members');
const defaultHidden = {...view,items:view.items.map(item=>({...item,showByDefault:item.id==='c23'}))};
const visibility = renderToStaticMarkup(h(ListColumns,{list:'clients',view:defaultHidden}));
assert.match(visibility,/data-roster-list="clients"/);
assert.match(visibility,/data-roster-fields~="c23"/);
assert.doesNotMatch(visibility,/data-roster-fields~="c0"/,'default-hidden fields cannot keep an empty group visible');
const commands={refresh:h('button'),excel:h('button'),csv:h('button')};
const defaultView={revision:0,canManage:true,items:initialItems('clients')};
const toolbar=renderToStaticMarkup(h(ListActions,{list:'clients',view:defaultView,commands,mode:'page',compact:true}));
assert.match(toolbar,/>Add Client<\/a>/);
assert.match(toolbar,/data-menu-key="clients-import"[^>]*>Import<\/a>/);
assert.equal((toolbar.match(/data-menu-key="clients-excel"/g)||[]).length,1);
assert.equal((toolbar.match(/data-menu-key="clients-csv"/g)||[]).length,1);
assert.match(toolbar,/class="list-menu roster-page-more"[\s\S]*data-menu-key="clients-refresh"/,'refresh belongs to the default overflow menu');
const customToolbar=renderToStaticMarkup(h(ListActions,{list:'clients',view:{...defaultView,revision:4,items:defaultView.items.map(item=>item.id==='new'?{...item,label:'My custom add',text:'#123456',background:'#fedcba'}:item)},commands,mode:'page',compact:true}));
assert.match(customToolbar,/>My custom add<\/a>/);
assert.match(customToolbar,/color:#123456;background:#fedcba/);
assert.match(customToolbar,/roster-page-export/,'saved labels/colors retain the compact export menu');
assert.match(customToolbar,/class="list-menu roster-page-more"[\s\S]*data-menu-key="clients-refresh"/,'saved layouts also put refresh in the overflow');
const legacyView={...normalizeRosterLayout('clients',{revision:7,items:initialItems('clients').map(item=>item.id==='profile'?{...item,place:'row-button',display:'both',symbol:'◆'}:item)}),canManage:true};
const legacyRow=renderToStaticMarkup(h(ListActions,{list:'clients',view:legacyView,row:{id:1,client_code:'CLIENT-01'},commands:{},mode:'row',exclude:['receive']}));
assert.match(legacyRow,/class="list-row-tools"><details class="list-row-actions"/,'one dropdown contains every default row action');
assert.doesNotMatch(legacyRow,/◆|Receive Bill/);
assert.ok(legacyRow.indexOf('clients-profile')<legacyRow.indexOf('clients-extend-date'));
assert.ok(legacyRow.indexOf('clients-extend-date')<legacyRow.indexOf('clients-history'));
const legacyIdentity=render(legacyView);
assert.ok(legacyIdentity.indexOf('Allowed name')<legacyIdentity.indexOf('CLIENT-01'),'saved layouts also use name-first identity');
assert.match(legacyIdentity,/data-roster-order="default"/);
// Mobile customer cards condense secondary details only: the original
// permission-filtered row, live sparkline, ON/OFF and Action menu stay mounted.
const clientRoute=fs.readFileSync('app/routes/customers._index.tsx','utf8');
const rosterCss=fs.readFileSync('app/styles/client-roster.css','utf8');
assert.match(clientRoute,/data-mobile-expanded=\{expandedMobileRows\.includes\(/);
assert.match(clientRoute,/className="roster-mobile-expand"/);
assert.match(clientRoute,/aria-expanded=\{expandedMobileRows\.includes\(/);
assert.match(clientRoute,/ClientTrafficSparkline history=\{customer\.live_traffic\.rate_history\|\|\[\]\} compact/);
assert.match(clientRoute,/role="switch"|ConnectionControl/);
assert.match(clientRoute,/ListActions/);
assert.match(rosterCss,/@media\(max-width:600px\)\{/);
assert.match(rosterCss,/data-mobile-expanded="false"[^\n]*data-roster-group="contact"/);
assert.match(rosterCss,/data-roster-group="package"\] \.roster-bandwidth\{display:block\}/);
assert.doesNotMatch(rosterCss,/data-mobile-expanded="false"[^\n]*(?:data-roster-group="package"|data-roster-group="control"|data-roster-group="actions")\]\{display:none/);
// The same shared List shell and roster styles back Client, Billing, and
// Online Monitoring. The logo default is plum/cyan, never hard-coded blue;
// published tenant themes have their own priority, even with a stock preset.
const listShellCss=fs.readFileSync('app/styles/client-list-shell.css','utf8');
const commonRosterCss=fs.readFileSync('app/styles/client-roster.css','utf8');
assert.match(listShellCss,/data-list-reference="true"\]:not\(\[data-customized="yes"\]\)/,
  'Logo defaults apply only without an explicitly published theme');
assert.match(listShellCss,/--jos-plum:#8c258e/);
assert.match(listShellCss,/--jos-cyan:#0098d2/);
assert.match(listShellCss,/--jos-chrome-header:#402345/);
assert.match(listShellCss,/data-list-page\]\[data-customized="yes"\]/,
  'Published theme is respected even when its named preset matches the shipped preset');
assert.doesNotMatch(listShellCss,/--erp-primary:\s*#1266ed\s*!important/i,
  'No forced reference blue that breaks the Jupiter logo/published palette');
assert.match(commonRosterCss,/accent-color:var\(--jos-action,#006785\)/);
assert.match(commonRosterCss,/\.roster-kpi\[aria-current="true"\]\{border-color:var\(--jos-action/);
assert.match(commonRosterCss,/\.client-traffic-sparkline\{/,
  'Existing per-client real live graph is still displayed');
assert.match(commonRosterCss,/\.roster-presence-dot\.online\{background:#15934a\}/,
  'Semantic Online green remains distinct from branding');
assert.match(commonRosterCss,/\.roster-presence-dot\.offline\{background:#e84c5c\}/,
  'Semantic Offline red remains distinct from branding');
console.log('PASS actual grouped roster: permission/visibility metadata, custom fields/order/colors, source-aware sorting, one control tree, compact saved toolbar, reference identity and single Action menu.');
