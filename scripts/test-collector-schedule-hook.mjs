import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

function applicationModule(file, dependencies = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function("exports", "require", code)(exports, name => {
    assert.ok(Object.hasOwn(dependencies, name), "Unexpected application dependency: " + name);
    return dependencies[name];
  });
  return exports;
}
const grace = applicationModule("app/lib/customer-grace.ts");
const calendar = applicationModule("app/lib/daily-billing-preflight.ts", { "./customer-grace": grace });
const identity = applicationModule("app/lib/installation-identity.server.ts", {
  "./payment-tenant-policy.server": {
    paymentPortalTenant() { throw new Error("Missing-schema lifecycle must stop before tenant lookup"); },
  },
});
const expiredProfiles = applicationModule("app/lib/expired-profile-lifecycle.server.ts", {
  "./installation-identity.server": identity, "./customer-grace": grace, "./daily-billing-preflight": calendar,
});

// Execute the actual Worker method without loading its unrelated HTTP modules.
const source = readFileSync("workers/app.ts", "utf8");
const parsed = ts.createSourceFile("worker.ts", source, ts.ScriptTarget.Latest, true);
let method;
function visit(node) {
  if (ts.isMethodDeclaration(node) && node.name.getText(parsed) === "scheduled") method = node;
  ts.forEachChild(node, visit);
}
visit(parsed);
assert.ok(method, "Worker scheduled method must exist");
const methodSource = method.getText(parsed).replace(/^async scheduled\(/, "async function scheduled(")
  .replace(/\bimport\(/g, "importFixture(");
const javascript = ts.transpileModule(methodSource + "\nreturn scheduled;", {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
let installationBlocked = false, monitoringAllowed = true;
const automationCalls = [], imports = [], messages = [], routerTicks = [], lifecycleCalls = [], databaseReads = [];
const noOp = async () => ({});
const bindings = {
  installationGate: async () => installationBlocked,
  monitoringInstallation: async () => monitoringAllowed,
  importFixture: async path => {
    imports.push(path);
    if (path.endsWith("collector-automation.server")) return {
      runCollectorAutomations: async (env, time) => { automationCalls.push({ env, time }); return {}; },
    };
    if (path.endsWith("expired-profile-lifecycle.server")) return {
      reconcileExpiredProfiles: async (env, queue, time) => {
        const result = await expiredProfiles.reconcileExpiredProfiles(env, queue, time);
        lifecycleCalls.push({ env, queue, time, result });
        return result;
      },
    };
    return { deliverSupportNotifications: noOp, expirePortalPromises: noOp, expireStaffGrace: noOp };
  },
  syncTenantPackage: noOp, detectNmsDeviceOutages: noOp, rollupNmsMetrics: noOp,
  readDailyBillingPreflight: noOp, runIpamRetention: noOp,
  runHrmSecurityArchive: async () => ({ ok: true }), runStorageGovernanceReadOnly: noOp,
  runAutoSuspend: noOp, runMonthlyBtrcDisSchedule: noOp, runDueDiscovery: async env => { routerTicks.push(env); },
  compactIpamReceipts: noOp, runMonthEndCustomerInactivity: noOp, runScheduledMonthlyBilling: noOp,
  dispatchInvoiceNotificationQueue: noOp, runCustomerSchedules: noOp, reconcileTurboBoosts: noOp,
  runScheduledAutoOff: noOp,
  prepareMikrotikAgentCommand() { throw new Error("Missing-schema lifecycle cannot prepare a router command"); },
  enqueueMikrotikAgentCommand: noOp,
  console: { warn: (...values) => messages.push(values), error: (...values) => messages.push(values), info() {} },
};
const scheduled = new Function(...Object.keys(bindings), javascript)(...Object.values(bindings));
const now = Date.UTC(2026, 11, 2, 0);
async function tick(mode, cron = "*/5 * * * *") {
  automationCalls.length = 0; imports.length = 0; messages.length = 0; routerTicks.length = 0;
  lifecycleCalls.length = 0; databaseReads.length = 0;
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const pending = [], env = { ISP_PRODUCT_MODE: mode, DB: { prepare(query) {
    databaseReads.push(query);
    const statement = sql.prepare(query);
    return { first: async () => statement.get() ?? null };
  } } };
  try {
    await scheduled({ cron, scheduledTime: now }, env, { waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
    assert.deepEqual(messages, [], "No fixture error should disguise a missed integration");
    const expectedLifecycleCalls = !installationBlocked && mode === "erp" && cron === "*/5 * * * *" ? 1 : 0;
    assert.equal(lifecycleCalls.length, expectedLifecycleCalls, "Actual expired-profile helper runs only on the authorized ERP five-minute tick");
    assert.equal(imports.filter(path => path.endsWith("expired-profile-lifecycle.server")).length, expectedLifecycleCalls);
    assert.equal(databaseReads.filter(query => query.includes("sqlite_master")).length, expectedLifecycleCalls,
      "Actual lifecycle checks the real absent schema exactly once; other scheduler modes do not read it");
    if (expectedLifecycleCalls) assert.deepEqual(lifecycleCalls, [{ env, queue: bindings.prepareMikrotikAgentCommand, time: now,
      result: { enabled: false, checked: 0, queued: 0, restricted: 0, restoring: 0, review: 0, skipped: 0, errors: 0 } }]);
    assert.equal(sql.prepare("SELECT total_changes() AS n").get().n, 0, "Missing-schema scheduled lifecycle performs no data writes");
    assert.deepEqual(sql.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name), ["settings"],
      "Scheduler does not implicitly install the expired-profile schema");
    return env;
  } finally { sql.close(); }
}
installationBlocked = true;
await tick("monitoring"); assert.equal(imports.length, 0);
await tick("erp"); assert.equal(imports.length, 0);
installationBlocked = false; monitoringAllowed = false;
await tick("monitoring"); assert.equal(imports.length, 0, "Unverified monitoring installation cannot run automation");
monitoringAllowed = true;
for (const mode of ["monitoring", "erp"]) {
  const env = await tick(mode);
  assert.deepEqual(automationCalls, [{ env, time: now }], "Exactly one bounded automation invocation per five-minute tick");
  assert.equal(imports.filter(path => path.endsWith("collector-automation.server")).length, 1);
  await tick(mode, "0 2 * * *"); assert.equal(automationCalls.length, 0);
  await tick(mode, "5 18 * * *"); assert.equal(automationCalls.length, 0);
}
const minuteEnv=await tick("erp","* * * * *");
assert.deepEqual(routerTicks,[minuteEnv],"Dedicated minute tick runs only router synchronization");
assert.equal(automationCalls.length,0,"Minute tick does not accelerate collector automation");
assert.equal(imports.length,0,"Minute tick does not run billing/support/other imports");
await tick("monitoring","* * * * *");assert.equal(routerTicks.length,0,"Monitoring-only installation retains its existing scheduler");
installationBlocked=true;await tick("erp","* * * * *");assert.equal(routerTicks.length,0,"Unverified installation never runs router synchronization");
assert.ok(JSON.parse(readFileSync("wrangler.jsonc","utf8")).triggers.crons.includes("* * * * *"));
console.log("PASS Collector scheduled hook: five-minute automation preserved; actual expired-profile helper checks absent SQLite schema without writes or commands; separate one-minute router-only tick with installation gates");
