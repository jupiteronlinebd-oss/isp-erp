import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../app/routes/api.website-connection-requests.tsx", import.meta.url), "utf8");
const validation = source.split("\n").find(line => line.includes("if(name.length<2"));
assert.ok(validation, "Request validation must exist");
const patterns = [...validation.matchAll(/!\/((?:\\.|[^/])+)\/\.test\((phone|email)\)/g)];
const phoneSource = patterns.find(([, , field]) => field === "phone")?.[1];
const emailSource = patterns.find(([, , field]) => field === "email")?.[1];
assert.ok(phoneSource && emailSource, "Phone and email patterns must be present");
const phone = new RegExp(phoneSource);
const email = new RegExp(emailSource);
for (const valid of ["01712345678", "+8801712345678", "01712 345678"]) assert.ok(phone.test(valid), "Valid phone: " + valid);
for (const invalid of ["abc", "123", "01712@34567"]) assert.ok(!phone.test(invalid), "Invalid phone: " + invalid);
for (const valid of ["test@example.com", "a.b@example.org"]) assert.ok(email.test(valid), "Valid email: " + valid);
for (const invalid of ["bad-email", "a @example.com", "a@example"]) assert.ok(!email.test(invalid), "Invalid email: " + invalid);
assert.ok(source.includes("await request.text()"), "Read request body for explicit length check");
assert.ok(source.includes("new TextEncoder().encode(raw).byteLength>10000"), "Reject oversized UTF-8 body regardless of Content-Length");
console.log("Website connection request validation regression checks passed");
