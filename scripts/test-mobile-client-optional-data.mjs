// Static contract guard for the authenticated mobile client dashboard.
// Never needs a live D1 database, secrets, or production customer data.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const source = readFileSync("app/routes/api.mobile.client.tsx", "utf8");
for (const [name, pattern] of [
  ["client authentication", /getClientSession\(env, request\)/],
  ["customer-scoped base query", /WHERE c\.id=\? LIMIT 1/],
  ["customer-scoped optional queries", /WHERE customer_id=\?/g],
  ["independent optional data failures", /Promise\.allSettled\(/],
  ["fulfilled result handling", /result\.status === "fulfilled"/],
  ["no-store responses", /Cache-Control": "no-store"/],
  ["invoice fallback", /invoices: optionalRows\(invoices/],
  ["ticket fallback", /tickets: optionalRows\(tickets/],
  ["usage fallback", /usage: optionalRows\(usage/],
  ["session fallback", /sessions: optionalRows\(sessions/],
]) {
  const matches = source.match(pattern);
  assert(matches, `Missing mobile client contract: ${name}`);
  if (name === "customer-scoped optional queries") assert(matches.length >= 4, "All optional queries must be customer-scoped");
}
console.log("Mobile client optional-data contract checks passed");
