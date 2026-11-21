import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dashboard = readFileSync("app/routes/_index.tsx", "utf8");
const routes = readFileSync("app/routes.ts", "utf8");

assert.ok(routes.includes('route("billing/list", "routes/billing-list.tsx")'), "Billing List route exists");
assert.ok(routes.includes('route("support", "routes/support.tsx")'), "Support route exists");
assert.match(dashboard, /showBilling&&<Link to="\/billing\/list" className="jbd-action-white">[^<]*Billing List<\/Link>/, "Command Center links to Billing List only for billing readers");
assert.match(dashboard, /showSupport&&<Link to="\/support" className="jbd-action-white">[^<]*Open Ticket<\/Link>/, "Command Center ticket action uses the registered support route");
assert.match(dashboard, /const activeSupportTickets = \(tickets as any\[\]\)\.filter\(\(ticket:any\)=>\["open","pending","in_progress"\]\.includes\(String\(ticket\.status\|\|""\)\.trim\(\)\.toLowerCase\(\)\)\)/, "Active Support Tickets excludes resolved and closed tickets");
assert.match(dashboard, /Active Support Tickets<\/h2>[\s\S]*?activeSupportTickets\.map/, "Active Support Tickets renders only the filtered active list");
assert.match(dashboard, /SELECT p\.id,p\.amount,p\.payment_date,p\.payment_method/, "Recent collections include recorded payment method");
assert.ok(dashboard.includes("COALESCE(sr.name,se.name) AS collector_name"), "Collector only comes from recorded staff");
assert.ok(dashboard.includes("Some existing production databases may not yet have entry_by"), "Legacy D1 query fallback remains available");
assert.ok(dashboard.includes('<th scope="col">Method</th><th scope="col">Collected by</th>'), "Collections table exposes method and collector with scoped column headers");
assert.ok(dashboard.includes('String(p.payment_method||"—")'), "UI does not invent missing payment methods");
assert.ok(dashboard.includes('String(p.collector_name||"—")'), "UI does not invent missing receiving staff");
assert.match(dashboard, /<th scope="col">Priority<\/th>/, "Active support tickets need an accessible priority column");
assert.ok(dashboard.includes('String(ticket.priority||"—")'), "Ticket urgency is actual recorded data, not an invented priority");
assert.ok(dashboard.includes('aria-label="Active support tickets with priority"'), "Support ticket table must have an accessible name");
assert.ok(dashboard.includes('className="jbd-executive-grid"'), "Executive summary remains present");
assert.ok(dashboard.includes('className="jbd-legacy-details"'), "Existing KPI cards remain available");
assert.ok(dashboard.includes("const allowedCards=new Set(cardPermissions as string[]);"), "Dashboard card permissions remain enforced");
console.log("PASS: Command Center actions use registered, permission-gated routes and preserve dashboard cards");
