// Regression guard for issue #419: existing v1.17 RouterOS agents must be upgraded,
// not merely have their authentication key replaced. This is source-level verification;
// live RouterOS compatibility and check-in still require operator-approved testing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../app/lib/mikrotik-router-agent-installer.ts", import.meta.url), "utf8");
const between = (start, end) => {
  const i = source.lastIndexOf(start);
  assert.ok(i >= 0, `Missing installer section: ${start}`);
  const j = source.indexOf(end, i + start.length);
  assert.ok(j > i, `Missing installer section terminator: ${end}`);
  return source.slice(i, j);
};

assert.ok(source.includes("agent_version") && source.includes("1.22"), "Current Router Agent version must be declared");
const upgrade = between("'  :if ([:len $scriptIds]=1) do={',", "'  } else={',");
for (const marker of [
  "Existing Router Agent script endpoint did not match",
  "Existing Router Agent does not match the supported 1.17+ source",
  "Multiple Router Agent token declarations found",
  "Existing Router Agent token format did not match",
  "Router Agent upgrade failed; previous script restored",
  "Agent source verification failed; original script restored",
  "Router Agent updated to 1.22",
]) assert.ok(upgrade.includes(marker), `Missing safe upgrade guard: ${marker}`);
assert.ok(upgrade.includes("source=$newSource") && source.includes("installerSource(source)"), "Existing script must receive full current source, not token-only replacement");
assert.ok(upgrade.includes("/system script set $scriptId source=$oldSource"), "Rollback must restore original source");
for (const marker of ["/poll", "accounting_due", "/ack", "1.22"]) {
  assert.ok(upgrade.includes(marker), `Upgrade verification must check ${marker}`);
}
assert.ok(source.includes("Existing Router Agent scheduler was left unchanged."), "Preserve existing scheduler");
assert.ok(source.includes("Telemetry scheduler exists without its script; no changes made"), "Preserve telemetry safeguards");
console.log("Router Agent existing-script upgrade regression guards passed");
