// Validate customer Monitoring freshness semantics without a production D1 connection.
// Run: node scripts/test-customer-monitoring-freshness.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const code = readFileSync(new URL("../app/routes/customers.$customerId.tsx", import.meta.url), "utf8");
const helper = code.match(/function freshCustomerObservation\(value: unknown\): boolean \{[\s\S]*?\n\}/)?.[0];
assert.ok(helper, "freshness helper must exist");
const transpiled = ts.transpileModule(helper + "\nexports.freshCustomerObservation = freshCustomerObservation;", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const exports = {};
runInNewContext(transpiled, { exports, Date, Number, String }, { timeout: 2000 });
const fresh = exports.freshCustomerObservation;
const stamp = ms => new Date(Date.now() - ms).toISOString().replace("T", " ").replace("Z", "");
assert.equal(fresh(stamp(25_000)), true, "fresh Router Agent observation is usable");
assert.equal(fresh(stamp(4 * 60_000)), true, "observation within 5-minute freshness is usable");
assert.equal(fresh(stamp(6 * 60_000)), false, "retained session older than 5 minutes is not live");
assert.equal(fresh(stamp(-2 * 60_000)), false, "far-future timestamp cannot claim live");
assert.equal(fresh("not-a-timestamp"), false);
assert.equal(fresh(null), false);
assert.ok(code.includes('customer.connection_status="unknown"'), "unknown until fresh status is checked");
assert.ok(code.includes('freshCustomerObservation(state.last_checked_at)'), "current customer state needs a fresh observation");
assert.ok(code.includes('customer.connection_status==="online"'), "router-state verification is required for online evidence");
assert.ok(code.includes('sessionFresh?"online":"stale / unverified"'), "historic active session must not invent an online device");
assert.ok(code.includes('monitoringDeviceStatus(d)'), "connected devices must indicate stale data");
assert.ok(code.includes('monitoringSessionStatus(s)'), "historic active session must not claim live status");
assert.ok(code.includes("Refresh Monitoring"), "staff need a manual refresh action");
console.log("PASS customer monitoring freshness: historical active session/device never equals verified live status");
