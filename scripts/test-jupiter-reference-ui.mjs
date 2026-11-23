import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
  assert.ok(edit.includes('name="' + name + '"'), "Existing edit-client field missing: " + name);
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
assert.ok(edit.includes('className="customer-edit-action-bar"'), "Edit Customer Save area missing");
assert.ok(edit.includes('data-edit-tab-panel="personal"'), "Existing tabbed edit panels must remain");
assert.ok(edit.includes('aria-selected={showAllSections}'), "Edit must offer screenshot-style complete form");
assert.ok(edit.includes('setShowAllSections(false)'), "Tabbed edit and hidden invalid field handling must remain");
assert.ok(edit.includes('noValidate onSubmit={validateBeforeSubmit}'), "Existing cross-tab validation must remain");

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
console.log("PASS: reference logo, live V3 dashboard, preserved create/edit forms, KYC, map, tabs and responsive UI");


