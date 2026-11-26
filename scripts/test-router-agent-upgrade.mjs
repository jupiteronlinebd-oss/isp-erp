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

assert.ok(source.includes("agent_version") && source.includes('SPLIT_AGENT_VERSION="1.23"') && source.includes("1.22"), "Split and compatible legacy agent versions must be declared");
const upgrade = between("'  :if ([:len $scriptIds]=1) do={',", "'  } else={',");
for (const marker of [
  "Existing Router Agent script endpoint did not match",
  "Existing Router Agent does not match the supported 1.17+ source",
  "Multiple Router Agent token declarations found",
  "Existing Router Agent token format did not match",
  "Router Agent upgrade failed; previous script restored",
  "Agent source verification failed; original script restored",
  "Router Agent updated to 1.22",
  "Router Agent updated to 1.23",
]) assert.ok(upgrade.includes(marker), `Missing safe upgrade guard: ${marker}`);
assert.ok(upgrade.includes("source=$newSource") && source.includes("installerSource(source)"), "Existing script must receive full current source, not token-only replacement");
assert.ok(upgrade.includes("/system script set $scriptId source=$oldSource"), "Rollback must restore original source");
for (const marker of ["/poll", "accounting_due", "/ack", "1.22"]) {
  assert.ok(upgrade.includes(marker), `Upgrade verification must check ${marker}`);
}
assert.ok(source.includes("Existing Router Agent scheduler was left unchanged."), "Preserve existing scheduler when the operator opts out");
assert.ok(upgrade.includes("agent_role") && upgrade.includes("ipam_binding"), "Verify the distinct split-agent program and reject legacy IPAM content");
assert.ok(source.includes("Ambiguous ERP scripts; no changes made"), "Do not replace an ambiguous or unrelated script");
assert.ok(source.includes("Telemetry scheduler exists without its script; no changes made"), "Preserve telemetry safeguards");
// Optional IPv6 metadata cannot be a precondition for IPv4 accounting. Keep
// this guard separate from the outer block that reports a whole-batch failure.
assert.ok(source.includes(':local ipv6UsedRows [:toarray ""]'));
assert.match(source, /:onerror ipv6PoolReadError in=\{ :set ipv6UsedRows \[\/ipv6 pool used print as-value proplist=info,prefix\] \} do=\{ :log warning "JOS ERP IPv6 pool read unavailable; accounting continues" \}/);
assert.ok(source.includes(':if ([:typeof $separator]="num") do={'), "Absent counter delimiter must not be treated as a numeric position");
assert.ok(source.includes('([:typeof $download]="num") && ([:typeof $upload]="num") && ($download>=0) && ($upload>=0)'),
  "Null or malformed RouterOS counters must not enter an accounting payload");
assert.ok(source.includes('} else={ :set skippedStats ($skippedStats+1) }') && source.includes(':if ($skippedStats=0) do={'),
  "Missing counters must keep a snapshot incomplete so unmeasured sessions are not closed");
// The split program must reject collisions with non-PPPoE and ambiguous
// service=any secrets before any existing secret is mutated. Legacy is unchanged.
const split = between("function splitPppoeSource(", "function splitMonitorPoll(");
assert.ok(split.includes('...b.commands.flatMap'));
assert.ok(split.includes("if(line==='      :local oldService [/ppp secret get $secretId service]')"));
assert.ok(split.includes('return [line,\'      :if ($oldService!="pppoe") do={ :error "Existing secret is not explicitly PPPoE; no changes made" }\'];'));
const legacyRead = source.indexOf("'      :local oldService [/ppp secret get $secretId service]'");
const firstExistingWrite = source.indexOf("/ppp secret set $secretId password=$password", legacyRead);
assert.ok(legacyRead >= 0 && firstExistingWrite > legacyRead);
assert.equal(source.split('Existing secret is not explicitly PPPoE; no changes made').length, 2, "Guard must be limited to the split program");
console.log("Router Agent existing-script upgrade regression guards passed");
