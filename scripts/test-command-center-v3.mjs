import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dashboard = readFileSync("app/routes/_index.tsx", "utf8");
const routes = readFileSync("app/routes.ts", "utf8");

assert.ok(routes.includes('route("billing/list", "routes/billing-list.tsx")'), "Billing List route exists");
assert.ok(routes.includes('route("support", "routes/support.tsx")'), "Support route exists");
assert.match(dashboard, /showBilling&&<Link to="\/billing\/list" className="jbd-action-white">[^<]*Billing List<\/Link>/, "Command Center links to Billing List only for billing readers");
assert.match(dashboard, /showSupport&&<Link to="\/support" className="jbd-action-white">[^<]*Open Ticket<\/Link>/, "Command Center ticket action uses the registered support route");
assert.ok(dashboard.includes('className="jbd-executive-grid"'), "Executive summary remains present");
assert.ok(dashboard.includes('className="jbd-legacy-details"'), "Existing KPI cards remain available");
assert.ok(dashboard.includes("const allowedCards=new Set(cardPermissions as string[]);"), "Dashboard card permissions remain enforced");
console.log("PASS: Command Center actions use registered, permission-gated routes and preserve dashboard cards");

