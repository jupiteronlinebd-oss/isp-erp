import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const read = (path) => readFileSync(path, "utf8");
const shell = read("app/root.tsx");
const logo = read("public/jupiter-logo.svg");
const theme = read("app/styles/jupiter-reference-ui.css");
const add = read("app/routes/customers.new.tsx");
const edit = read("app/routes/customers.$customerId.edit.tsx");
const nidFields = read("app/components/CustomerNidDocuments.tsx");
const dashboard = read("app/routes/_index.tsx");

// The user's existing logo remains the source of truth for brand identity.
for (const word of [">JUP</text>", ">TER</text>", "ONLINE SERVICES", "YOUR DIGITAL DREAM"]) {
  assert.ok(logo.includes(word), "Existing Jupiter logo lost its identity: " + word);
}
assert.ok(shell.includes('"/jupiter-logo.svg?v=20261122-ref"'), "ERP sidebar must show the current versioned Jupiter logo asset");
assert.ok(shell.includes('className="j-brand-mark"'), "ERP sidebar logo needs a legible cropped identity mark");
assert.ok(shell.includes('<div className="j-brand-name">{brand?.companyName||"JupiterBD ERP"}</div>'), "Use the approved readable sidebar ERP wordmark");
assert.ok(theme.includes(".j-shell .j-brand-mark .j-brand-logo"), "Reference logo icon crop must override inline legacy styling");
assert.ok(theme.includes(".j-shell .j-brand-identity .j-brand-name"), "ERP wordmark must be readable at sidebar scale");
assert.ok(read("app/lib/ui-catalog.ts").includes('"/jupiter-logo.svg?v=20261122-ref"'), "Login must not reuse an outdated cached logo");

assert.ok(shell.includes('import "./styles/jupiter-reference-ui.css";'), "Reference styles must load in the existing ERP layout");

// No replacement form, action route or separate submission endpoint is introduced.
assert.equal(add.split('<Form method="post" encType="multipart/form-data"').length - 1, 1, "New Customer must keep its one multipart form");
assert.equal(edit.split('<Form className="customer-edit-form" method="post" encType="multipart/form-data"').length - 1, 1, "Edit Customer must keep its one multipart form");
for (const section of ["Personal Information", "Contact Information", "Network & Product Information", "Service Information"]) {
  assert.ok(read("app/lib/customer-entry.ts").includes('"'+section+'"') && add.includes("layout.sections.map("), "New Customer section missing: " + section);
}
for (const name of ["name","phone","username","client_code","package_id","billing_status","pppoe_secret","customer_photo","registration_form_photo"]) {
  assert.ok(add.includes('name="' + name + '"'), "Existing new-client field missing: " + name);
  assert.ok(edit.includes('name="' + name + '"') || edit.includes('fieldNode("' + name + '"') || edit.includes('select("' + name + '"'), "Existing edit-client field missing: " + name);
}
assert.ok(add.includes("<CustomerNidDocuments") && edit.includes("<CustomerNidDocuments"), "Both multipart forms must render the shared NID fields");
for (const name of ["nid_photo", "nid_back_photo"]) {
  assert.equal(nidFields.split('name="' + name + '"').length - 1, 1, "Each NID side must have exactly one named upload control");
}
assert.ok(add.includes("<CustomerKycOcr"), "Existing Smart KYC was removed from New Customer");
assert.ok(edit.includes("<CustomerKycOcr"), "Existing Smart KYC was removed from Edit Customer");
assert.ok(add.includes("<CustomerMapPicker"), "Existing New Customer map was removed");
assert.ok(edit.includes("<CustomerMapPicker"), "Existing Edit Customer map was removed");
assert.ok(add.includes('className="new-customer-action-bar"'), "New Customer sticky Save area missing");
// Owner request #826 replaces the former tabbed layout with the configured Add layout.
assert.ok(edit.includes('className="new-customer-action-bar"'), "Edit uses the Add Customer sticky Save area");
// The owner-approved placement is a shared display-only projection. Both
// renderers must still honor configured sections and visible fields.
for (const form of [add,edit]) {
  assert.ok(form.includes('layout.sections.map(') && form.includes('visibleEntryFields(layout.fields,section)'), "Both forms must follow the shared published section and field visibility projection");
}
const entryLayoutSource=read("app/lib/customer-entry.ts");
assert.ok(entryLayoutSource.includes('const visible = fields.filter(f => f.section === section && !f.hidden);'), "Shared projection must retain the original section and hidden-field filter");
assert.ok(entryLayoutSource.includes('f.id === "ekyc" && !f.hidden') && entryLayoutSource.includes('f.id === "special_note" && !f.hidden') && entryLayoutSource.includes('f.id === "registration_form_no" && !f.hidden'), "Only visible fields can be relocated");
assert.ok(entryLayoutSource.includes('paired.splice(paired.indexOf(registration) + 1, 0, note)'), "Remarks must appear directly after Registration Form No.");
assert.ok(theme.includes('.registration-grid>.client-form-field:has([name="registration_form_no"])+.client-note'), "Only the paired Remarks field receives the gap-filling style");
assert.ok(edit.includes('name="entry_revision" value={layout.revision}'), "Edit must submit the current layout revision");
assert.ok(edit.includes('(hidden?current[key]:form.get(key)) ?? (parity?current[key]??"":"")'), "Omitted profile fields must retain existing values");
assert.ok(edit.includes('parity&&!visible("is_vip")?Number(current.is_vip||0)'), "Hidden VIP field must retain its saved state");
assert.ok(edit.includes('json_patch(COALESCE(customer_entry_values.custom_form_data'), "Custom fields must merge without replacing hidden data");
for(const [formLabel,src] of [["Add",add],["Edit",edit]]){
  assert.ok(src.includes('onSubmit={e=>{if(kycBusy||cardBusy)e.preventDefault();}}'), formLabel+" must prevent submitting while identity or contact-card processing is running");
  assert.ok(src.includes('type="submit" disabled={kycBusy||cardBusy}'), formLabel+" Save must stay disabled during either scan");
}
assert.ok(!edit.includes('data-edit-tab-panel="personal"'), "Edit must not use a different tabbed form");

// Screenshot composition, with real DB metrics rather than screenshot sample numbers.
for (const key of ["jbd-command-bar", "jbd-executive-grid", "jbd-command-mini", "jbd-reference-row", "jbd-operations-panels"]) {
  assert.ok(dashboard.includes(key), "Command Center section not retained: " + key);
}
assert.match(dashboard, /getDashboardStats\(db,\s*session,\s*\{customers:readCustomers,invoices:readBilling,payments:readBilling,support:readSupport,network:readNetwork,staff:readPayroll\}\)/, "Live dashboard metrics must retain authenticated Branch/POP scope and module read gates");
assert.match(dashboard, /const session = await getStaffSession\(env as AuthEnv,\s*request,\s*false,\s*\{throwOnError:true\}\)/, "Live dashboard principal must come from explicit server authentication (without treating KV/D1 outages as logout)");
assert.match(dashboard, /if\s*\(!session\)\s*throw new Response\(/, "Anonymous requests must stop before live dashboard reads");
assert.ok(theme.includes(".jbd-dashboard:not([data-theme=\"dark\"])"), "Dashboard must preserve dark-mode design");
assert.ok(theme.includes("@media(max-width:750px)"), "Client forms and dashboard must remain responsive");
assert.ok(theme.includes(".j-shell:not([data-theme=\"dark\"]) .j-sidebar"), "Branding must preserve dark theme overrides");
console.log("PASS: reference logo, live V3 dashboard, preserved create/edit forms, KYC, map, shared layout and responsive UI");

// Exercise actual published rules with both table density choices. Repeated
// data-list-col markers on grouped fields/avatar/traffic must not gain padding.
const publishedExports = {};
const require = createRequire(import.meta.url);
vm.runInNewContext(ts.transpileModule(read("app/components/PublishedUi.tsx"), {
  fileName: "PublishedUi.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText, {
  exports: publishedExports,
  require(name) {
    if (name === "react/jsx-runtime") return require(name);
    if (name === "react-router") return {};
    if (name.endsWith("/ui-catalog")) return { routeKey: path => path.replace(/^\//, "").replace(/[^a-zA-Z0-9_.:-]/g, "-") };
    throw new Error("Unexpected published-rules dependency: " + name);
  },
});
function publishedDensity(path, clientDensity, billingDensity) {
  return publishedExports.PublishedRules({path, ui: {
    tables: [{key: "clients", density: clientDensity}, {key: "billing", density: billingDensity}],
    widgets: [], helpLocations: [], appearanceOverrides: [],
  }}).props.children;
}
for (const [clientDensity, billingDensity] of [["compact", "comfortable"], ["comfortable", "compact"]]) {
  for (const [path, density] of [["/customers", clientDensity], ["/billing/list", billingDensity]]) {
    const css = publishedDensity(path, clientDensity, billingDensity);
    const rule = css.match(/^([^{}]+)\{padding-block:(\d+)px!important\}$/);
    assert.ok(rule, "The selected route receives exactly one density rule");
    assert.equal(Number(rule[2]), density === "compact" ? 3 : 9, "Saved compact/comfortable density is preserved");
    const selectors = rule[1].split(",").map(selector => selector.trim());
    assert.ok(selectors.every(selector => /(?:^|\s)(th|td)\[data-(list-col|roster-group)\]$/.test(selector)), "Density targets cells only, never inner div/span/i visibility markers");
    assert.ok(selectors.includes("th[data-list-col]") && selectors.includes("td[data-list-col]"), "Original list cells retain density");
    assert.ok(selectors.some(selector => /^\.client-roster-table\s+td\[data-roster-group\]$/.test(selector)), "Grouped body cells receive density once");
  }
}
assert.equal(publishedDensity("/reports", "compact", "comfortable"), "", "An unrelated route does not inherit list density");
console.log("PASS: actual published density rules preserve compact/comfortable cell padding without padding grouped field or visibility wrappers");



const jupiterConfig=JSON.parse(read("docs/white-label/jupiter-defaults.json"));
const jupiterLight=publishedExports.themeVariables(jupiterConfig.theme,"light");
assert.equal(jupiterConfig.branding.tagline.en,"YOUR DIGITAL DREAM");
for(const [key,value] of Object.entries({primary:"#0088CC",secondary:"#7A2382",background:"#E8EEF5",card:"#FFFFFF",header:"#FFFFFF",headerIcon:"#7A2382",text:"#1E293B",border:"#E2E8F0"})){
  assert.equal(jupiterLight["--erp-"+key],value,key);
}
const other=JSON.parse(JSON.stringify(jupiterConfig.theme));
other.presets[0].light={...other.presets[0].light,primary:"#175D78",secondary:"#FDFDFD",background:"#F7F8F9",header:"#ECEFF1",text:"#192335"};
const beforeOther=JSON.stringify(other);
const vars=publishedExports.themeVariables(other,"light");
assert.equal(vars["--erp-primary"],"#175D78");
assert.equal(vars["--erp-secondary"],"#FDFDFD");
assert.equal(vars["--erp-background"],"#F7F8F9");
assert.equal(vars["--erp-header"],"#ECEFF1");
assert.equal(vars["--erp-headerIcon"],"#192335","Low-contrast custom icon must use readable ink");
assert.equal(JSON.stringify(other),beforeOther,"Rendering must not mutate tenant preferences");
assert.equal(publishedExports.themeVariables(jupiterConfig.theme,"dark")["--erp-background"],jupiterConfig.theme.presets[0].dark.background);
assert.ok(read("app/styles/jupiter-brand.css").includes("border-bottom:2px solid var(--erp-primary)!important"));
assert.ok(!read("app/styles/client-list-shell.css").includes("--erp-primary: #1266ed!important"));
console.log("PASS: Jupiter light preset, independent ISP palette and shared chrome");

assert.ok(!/\.j-shell:has\(\.jbd-dashboard\)\s+\.j-sidebar\s*\{[^}]*display\s*:\s*none/.test(dashboard),
  "Dashboard must never hide the root sidebar while its mobile backdrop is visible");
assert.ok(shell.includes('id="erp-main-navigation"')&&shell.includes('onClick={toggleSidebar}')&&shell.includes('sidebarOpen, toggleSidebar,'),
  "Top-bar trigger and dashboard must share the root menu state");
assert.ok(dashboard.includes('aria-controls="erp-main-navigation" aria-expanded={!!shell.sidebarOpen} onClick={shell.toggleSidebar}'),
  "The dashboard More button must open the same drawer and report its open state");

const sharedImages=read("app/components/CustomerImagePreview.tsx");
const rosterImages=read("app/components/ListColumns.tsx");
const profileImages=read("app/routes/customers.$customerId.tsx");
const documentCss=read("app/styles/client-roster.css");
assert.ok(sharedImages.includes("function CustomerImagePreview")&&sharedImages.includes("dialog.current.showModal()")&&rosterImages.includes('<CustomerImagePreview key={id}'),
  "Roster and document previews must share the existing native image viewer");
assert.ok(profileImages.includes('contact-card?card=${card.card_id}`} label=')&&profileImages.includes('label={t("View protected scan")} documentImage'),
  "Saved contact cards and NID scans must use protected in-page image controls");
assert.ok(!nidFields.includes('href={savedUrl}')&&!edit.includes('target="_blank" rel="noreferrer">{t("View current customer photo")}'),
  "Client Edit document previews must not navigate away");
assert.ok(documentCss.includes(".customer-document-dialog .roster-photo-stage")&&documentCss.includes("touch-action:pan-x pan-y"),
  "Document previews must remain rectangular and pannable");


// Execute the actual JSX controls and the shell's toggle function with synthetic role/state.
function drawerControl(source,file,predicate) {
  const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  assert.equal(ast.parseDiagnostics.length,0,`${file} must parse`);
  const matches=[];
  function visit(node) {
    if(predicate(node,ast)) matches.push(ts.isJsxExpression(node)?node.expression.getText(ast):node.getText(ast));
    ts.forEachChild(node,visit);
  }
  visit(ast);
  assert.equal(matches.length,1,`${file} must have one matching drawer control`);
  return ts.transpileModule(`(${matches[0]})`,{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
}
const isDrawerButton=(name)=>(node,ast)=>(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node))
  && (ts.isJsxElement(node)?node.openingElement:node).attributes.properties.some(p=>ts.isJsxAttribute(p)&&p.name.getText(ast)==="className"&&p.getText(ast).includes(name));
const topDrawer=drawerControl(shell,"root.tsx",isDrawerButton("j-menu-toggle"));
const backdropDrawer=drawerControl(shell,"root.tsx",isDrawerButton("j-sidebar-backdrop"));
const toggleSource=shell.match(/const toggleSidebar\s*=\s*([^;]+);/);
assert.ok(toggleSource,"Shared drawer toggle must be present");
const moreDrawer=drawerControl(dashboard,"_index.tsx",(node,ast)=>ts.isJsxExpression(node)&&
  node.getText(ast).includes('tr("More")')&&ts.isJsxElement(node.parent)&&
  node.parent.openingElement.tagName.getText(ast)==="nav"&&node.getText(ast).includes("toggleSidebar"));
const React={createElement:(tag,props,...children)=>({tag,props,children})};
const evaluate=(source,scope)=>vm.runInNewContext(source,{React,...scope});
let drawerOpen=false;
const setSidebarOpen=(value)=>{drawerOpen=typeof value==="function"?value(drawerOpen):value;};
const toggleSidebar=evaluate(toggleSource[1],{setSidebarOpen});
const top=()=>evaluate(topDrawer,{sidebarOpen:drawerOpen,toggleSidebar});
const backdrop=()=>evaluate(backdropDrawer,{sidebarOpen:drawerOpen,setSidebarOpen});
const more=(allowed=true,withShell=true)=>evaluate(moreDrawer,{
  shell:withShell?{sidebarOpen:drawerOpen,toggleSidebar}:null,
  canViewModule:module=>module==="settings"&&allowed,tr:value=>value,Link:"link"
});
assert.equal(top().props["aria-expanded"],false);
assert.equal(more().props["aria-controls"],top().props["aria-controls"]);
top().props.onClick();
assert.equal(more().props["aria-expanded"],true);
assert.match(backdrop().props.className,/j-backdrop-open/);
backdrop().props.onClick();
assert.equal(top().props["aria-expanded"],false);
more().props.onClick();
assert.equal(top().props["aria-expanded"],true);
top().props.onClick();
assert.equal(drawerOpen,false);
assert.equal(more(false),false,"More must preserve the existing Settings permission gate");
assert.equal(more(true,false).props.to,"/modules/settings","No-shell fallback must preserve Settings route");
console.log("PASS: both dashboard entry points control one drawer; backdrop closes and More preserves permissions");
