// Regression guard for PR #470: a Pay-linked customer must see their own
// outstanding invoices even when the general collection list is truncated.
// This is static verification; it does not touch production data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync("app/routes/daily-collection.tsx", "utf8");
assert.match(s, /const initialCustomerId=Number\(url\.searchParams\.get\("customer_id"\)\)/);
assert.match(s, /Number\.isSafeInteger\(initialCustomerId\)&&initialCustomerId>0/);
assert.match(s, /if\(initialCustomer\)\s*\{/);
assert.match(s, /WHERE i\.customer_id=\? AND i\.archived_at IS NULL AND c\.archived_at IS NULL/);
assert.match(s, /\.bind\(initialCustomerId,\.\.\.scopeArgs\)\.all\(\)/);
assert.match(s, /const loaded=new Set\(/);
assert.match(s, /if\(!loaded\.has\(Number\(invoice\.id\)\)\)invoices\.push\(invoice\)/);
assert.match(s, /setSubmissionCopy\(\{receiptId:fetcher\.data\.receipt_id/);
assert.match(s, /Pending approval/);
assert.match(s, /This copy is not proof of an approved or settled payment\./);
assert.match(s, /NOT A PAYMENT RECEIPT/);
assert.match(s, /onClick=\{\(\)=>window\.print\(\)\}/);
console.log("Pay-linked customer invoice scope checks passed");
