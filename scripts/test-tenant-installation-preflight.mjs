import assert from "node:assert/strict";
import {validateInstallationManifest} from "./tenant-installation-preflight.mjs";
function runTests(validate, assert) {
  const a = {tenantId:"synthetic-a",workerName:"erp-a",domains:["erp.a.example.test"],databaseId:"11111111-1111-1111-1111-111111111111",cacheNamespaceId:"1".repeat(32),buckets:{CUSTOMER_DOCUMENTS:"a-documents",BRAND_ASSETS:"a-documents",BACKUPS:"a-backups",MOBILE_APP_DOWNLOADS:"a-mobile"},credentialScope:"a-secrets",whiteLabelAppId:"test.example.a"};
  const b = {tenantId:"synthetic-b",workerName:"erp-b",domains:["erp.b.example.test"],databaseId:"22222222-2222-2222-2222-222222222222",cacheNamespaceId:"2".repeat(32),buckets:{CUSTOMER_DOCUMENTS:"b-documents",BRAND_ASSETS:"b-brand",BACKUPS:"b-backups",MOBILE_APP_DOWNLOADS:"b-mobile"},credentialScope:"b-secrets",whiteLabelAppId:"test.example.b"};
  const make=()=>JSON.parse(JSON.stringify({schemaVersion:1,tenants:[a,b]}));
  let count=0;
  const good=manifest=>{assert(validate(manifest).ok,"valid synthetic assignments rejected");count++;};
  const bad=(edit,expected)=>{const m=make();edit(m);const result=validate(m);assert(!result.ok,"invalid manifest accepted");assert(result.errors.some(e=>e.includes(expected)),`missing rejection: ${expected}`);count++;};
  good(make());
  const universal=make();delete universal.tenants[1].whiteLabelAppId;good(universal);
  for(const [key,kind] of [["tenantId","tenant"],["workerName","worker"],["databaseId","D1"],["cacheNamespaceId","KV"],["credentialScope","credential scope"],["whiteLabelAppId","Android application ID"]]) {
    bad(m=>m.tenants[1][key]=m.tenants[0][key],`duplicate ${kind}`);
  }
  bad(m=>m.tenants[1].domains=[m.tenants[0].domains[0]],"duplicate hostname");
  bad(m=>m.tenants[1].domains.push(m.tenants[1].domains[0]),"duplicate hostname");
  for(const host of ["https://erp.a.example.test","ERP.A.EXAMPLE.TEST","*.example.test","192.0.2.1","erp.a.example.test:443","erp.a.example.test.","localhost","a..test","0x7f.0x0.0x0.0x1","a".repeat(64)+".example.test"]) bad(m=>m.tenants[1].domains=[host],"canonical lowercase DNS hostname");
  for(const key of Object.keys(a.buckets)) bad(m=>m.tenants[1].buckets[key]=m.tenants[0].buckets.CUSTOMER_DOCUMENTS,"duplicate R2 bucket");
  bad(m=>m.tenants[1].buckets.BACKUPS=m.tenants[1].buckets.CUSTOMER_DOCUMENTS,"duplicate R2 bucket");
  bad(m=>delete m.tenants[1].buckets.BACKUPS,"invalid bucket name");
  bad(m=>m.tenants[1].databaseId="","invalid identifier");
  bad(m=>m.tenants[1].cacheNamespaceId="","invalid identifier");
  bad(m=>m.tenants[1].paymentSecret="DO-NOT-LOG","unexpected field");
  bad(m=>m.schemaVersion=2,"unsupported version");
  bad(m=>m.tenants=[],"nonempty array");
  bad(m=>m.tenants[1]=null,"expected object");
  assert(!validate(null).ok,"null manifest accepted");count++;
  const malformed=make();malformed.tenants[1].paymentSecret="DO-NOT-LOG";
  assert(!JSON.stringify(validate(malformed)).includes("DO-NOT-LOG"),"unexpected field values leaked");count++;
  return count;
}
console.log(`Tenant installation preflight: ${runTests(validateInstallationManifest,assert.ok)} checks passed`);
