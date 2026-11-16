// Validate the read-only snapshot fallback and customer Monitoring diagnostics.
// Run: node scripts/test-monitoring-source-diagnostics.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const telemetrySource = readFileSync(new URL("../app/lib/mikrotik-telemetry-source.ts", import.meta.url), "utf8");
const telemetryJs = ts.transpileModule(telemetrySource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const telemetryExports = {};
runInNewContext(telemetryJs, { exports: telemetryExports, URL, Error }, { timeout: 3000 });

const installer = readFileSync(new URL("../app/lib/mikrotik-router-agent-installer.ts", import.meta.url), "utf8");
const moduleJs = ts.transpileModule(installer, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const exports = {};
const loadTelemetry = (specifier) => {
  assert.equal(specifier, "./mikrotik-telemetry-source");
  return telemetryExports;
};
runInNewContext(moduleJs, { exports, require: loadTelemetry, URL, Error }, { timeout: 3000 });

const generated = exports.buildMikrotikRouterAgentInstaller(
  "josmt_" + "a".repeat(64), "https://erp.jupiterbd.net");
const allFallbacks = generated.split(/\r?\n/).filter(line => line.includes(":set pollBody"));
assert.equal(allFallbacks.length, 6, "the same three fallbacks occur in existing-script upgrade and new-install source");
const fallback = allFallbacks.slice(0, 3);
assert.deepEqual(allFallbacks.slice(3), fallback, "upgrades and fresh installs must contain identical safe fallbacks");
assert.ok(fallback[0].includes('"profiles"') === false, "RouterOS should have escaped JSON keys, not nested bare quotes");
assert.ok(fallback[0].includes('profiles') && fallback[0].includes('active_sessions'),
  "first fallback must drop OLT neighbor metadata while retaining active PPPoE snapshot");
assert.ok(fallback[1].includes("active_sessions") && !fallback[1].includes("profiles"),
  "second fallback must keep active sessions before optional profiles");
assert.ok(!fallback[2].includes("active_sessions") && !fallback[2].includes("profiles"),
  "final heartbeat-only fallback must not send incomplete active session lists");
assert.ok(generated.includes("active session list exceeds safe request size"),
  "oversize snapshot must be explicitly logged on RouterOS");
assert.ok(!fallback.some(x => x.includes("profiles") && !x.includes("active_sessions")),
  "no profiles-only fallback may silently suppress live PPPoE status");
const escapedKey = String.fromCharCode(92) + '"agent_version' + String.fromCharCode(92) + '"';
assert.ok(fallback.every(x => x.includes(escapedKey)), "each RouterOS fallback must escape embedded JSON quotes");

const page = readFileSync(new URL("../app/routes/customers.$customerId.tsx", import.meta.url), "utf8");
for (const field of [
  "Monitoring Data Sources", "routerAgentLastSeen", "telemetryLastSeen",
  "accountingState", "lastUsageSample", "Router Agent Last Poll",
  "PPPoE Accounting Settings", "Latest PPPoE Usage Sample", "OLT Optical"
]) assert.ok(page.includes(field), "missing read-only Monitoring diagnostic: " + field);
assert.ok(page.includes("SELECT MAX(sampled_at) AS last_sample"),
  "usage freshness must be derived from actual recorded samples");
assert.ok(page.includes('freshCustomerObservation(monitoringSources.routerAgentLastSeen)'),
  "stale router agent must not appear as recently online");
assert.ok(page.includes("last_checked_at") && page.includes("Unknown — no fresh verified session observation"),
  "a router heartbeat must not be substituted for verified client status");
assert.ok(page.includes("No fresh") === false || page.includes("freshCustomerObservation"),
  "stale status remains explicit");
console.log("PASS safe PPPoE snapshot priority, RouterOS JSON escaping, source freshness diagnostics");
