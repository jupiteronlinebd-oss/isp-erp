#!/usr/bin/env node
// Isolated source+value regression checks for private customer profile (#370).
// No ERP credentials or live database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source=readFileSync(new URL("../app/routes/customers.$customerId.tsx",import.meta.url),"utf8");
const loader=source.split("export async function loader(",2)[1].split("const money=",1)[0];
const iAuth=loader.indexOf("const staff=await getStaffSession");
const iView=loader.indexOf('hasPermission(staff,"customers.view")');
const iCustomer=loader.indexOf("customer=await db.prepare");
assert(iAuth>0&&iView>iAuth&&iCustomer>iView, "profile authorization must precede customer queries");
const auditSection=loader.split('if(canViewNid && (customer.nid_number_ciphertext || customer.nid_number))',2)[1].split('if(customer.nid_number_ciphertext)',1)[0];
assert(auditSection.includes("try {")&&auditSection.includes("catch(error)")&&auditSection.includes("canViewNid=false"),"NID audit errors must mask NID and preserve profile availability");
assert(loader.includes('customer.nid_number=canViewNid?decrypted:maskNid(decrypted)'),"encrypted NID must be masked on audit failure");
assert(loader.includes('customer.nid_number=maskNid(String(customer.nid_number))'),"plaintext NID must also be masked on denied or failed audit");

const match=source.match(/const formatAuditDelta=\(value:any\)=>(\{[^}]+\});/);
assert(match, "safe change-log formatting helper missing");
const body=match[0].replace("(value:any)","(value)");
const format=runInNewContext(body+"\nformatAuditDelta",Object.create(null));
assert.equal(format(null),"—");
assert.equal(format("active"),"active");
assert.equal(format({from:null,to:"inactive"}),"— → inactive");
assert.equal(format({from:"inactive",to:"active"}),"inactive → active");
assert.equal(format({}),"— → —");
assert(source.split("formatAuditDelta(v)").length-1>=2,"both audit history tabs must avoid null dereferences");
console.log("PASS: profile gate, fail-closed NID access log, and null-safe audit history");
