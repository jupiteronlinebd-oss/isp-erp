// Read-only regression checks for BTRC accounting source diagnostics.
// No router calls, D1 writes, permission bypass or sample data insertion.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");
const api=read("app/routes/api.network-accounting.tsx");
const page=read("app/routes/network-accounting.tsx");
assert.match(api,/getStaffSession/);
assert.match(api,/btrc\.accounting\.view/);
assert.match(api,/staff_branch_scopes/);
assert.match(api,/LEFT JOIN btrc_accounting_router_settings s ON s\.router_id=r\.id/);
for (const flag of ["accounting_enabled","session_enabled","usage_enabled","flow_enabled","nat_enabled","dns_enabled"]) {
  assert.ok(api.includes("AS "+flag),"Missing read-only collection flag: "+flag);
}
assert.match(page,/Source configuration/);
assert.match(page,/Saving ERP settings alone does not generate network logs/);
assert.match(page,/This source is disabled in ERP/);
assert.match(page,/newest update shown on this page/);
assert.match(page,/page===1&&allFiltersEmpty/);
assert.match(page,/Possible stale PPPoE history/);
assert.match(page,/Page refreshed/);
assert.match(page,/records on this page/);
assert.match(page,/Open BTRC Router Settings/);
assert.match(page,/canManage\?<Link/);
assert.match(page,/No matching records were found/);
assert.doesNotMatch(api+page,/\/ip firewall.*add|\/ppp secret.*set|DELETE FROM|TRUNCATE|DROP TABLE/i);
console.log("PASS: BTRC log view reports source flags, shows stale data warning, and preserves RBAC and no-write behaviour");
