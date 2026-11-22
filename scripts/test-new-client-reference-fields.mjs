import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source=readFileSync("app/routes/customers.new.tsx","utf8");
const backend=readFileSync("app/lib/db.ts","utf8");
const workflow=readFileSync(".github/workflows/fast-erp-checks.yml","utf8");

assert.match(source, /name="protocol_type"><select name="protocol_type" defaultValue=""/, "New Client exposes protocol selection without silently switching existing customers to PPPoE");
for(const value of ["pppoe","ipoe","static-ip","hotspot","dhcp"]){
  assert.ok(source.includes('<option value="'+value+'">'), "Missing protocol "+value);
}
assert.ok(!source.includes('<Field label="Server Name (optional)"'), "Server Name is no longer a visible field");
assert.ok(!source.includes('<Field label={t("Client Profile")}'), "Client Profile is no longer a visible selector");
assert.ok(source.includes('name="client_profile" value="Home"'), "Legacy client profile remains submitted with a safe default");
assert.ok(!source.includes('name="server_name"'), "New customer no longer submits an unused server display label");
assert.match(source, /name="package_id" value=\{selectedPackageId\} onChange=\{event=>setSelectedPackageId/, "Package selection remains submitted");
assert.ok(source.includes("selectedPackage?Number(selectedPackage.price||0).toFixed(2)"), "Monthly Bill preview uses selected package's actual price");
assert.match(source, /aria-label="Monthly Bill from selected package"[^>]*readOnly/, "Monthly Bill preview must not override authoritative package billing");
assert.equal(source.includes('name="monthly_bill"'),false, "Do not submit a potentially stale client-side amount");
assert.ok(backend.includes('SELECT price FROM packages WHERE id = ? AND is_active = 1'), "Authoritative package pricing preserved");
assert.ok(backend.includes('const protocolType = (value("protocol_type", 40) || "").toLowerCase()'), "Existing PPPoE protocol validation remains");
assert.ok(source.includes("<CustomerKycOcr"), "Existing Smart KYC/OCR preserved");
assert.ok(source.includes("<CustomerMapPicker"), "Existing map preserved");
assert.ok(source.includes("<CustomerOnboardingExtras"), "Existing onboarding preserved");
assert.equal(source.split('<Form method="post" encType="multipart/form-data"').length-1,1,"Keep one multipart creation form");
assert.ok(workflow.includes("node scripts/test-new-client-reference-fields.mjs"),"Reference field test must run in Fast ERP CI");
console.log("PASS: New Client reference protocol and package price preview; backend billing and KYC preserved");
