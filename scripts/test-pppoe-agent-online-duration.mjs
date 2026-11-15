// Regression for Router Agent connection-state transitions and legacy D1.
// Run: node scripts/test-pppoe-agent-online-duration.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const worker = readFileSync(new URL("../workers/lib/mikrotik-agent.ts", import.meta.url), "utf8");

function extractSql(variable) {
  const tick = String.fromCharCode(96);
  const marker = "const " + variable + " = " + tick;
  const start = worker.indexOf(marker);
  assert.ok(start >= 0, variable + " SQL must be present");
  const open = start + marker.length;
  const close = worker.indexOf(tick + ";", open);
  assert.ok(close > open, "SQL closing delimiter must exist");
  return worker.slice(open, close);
}
const modern = extractSql("connectionStateSql");
const legacy = extractSql("legacyConnectionStateSql");
assert.match(modern, /last_checked_at<datetime\('now','-5 minutes'\)/);
assert.match(modern, /excluded.last_session_id!=customer_connection_state.last_session_id/);
assert.match(modern, /WHEN excluded.connection_status!='online' THEN NULL/);
assert.match(worker, /missingOptionalAgentSchema\(error, "online_since"\)/);
assert.match(worker, /await env\.DB\.batch\(statements\(false\)\)/);

function db(withSince) {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE customer_connection_state (" +
    "customer_id INTEGER PRIMARY KEY, connection_status TEXT NOT NULL, status_source TEXT, " +
    "offline_since TEXT, last_online_at TEXT, last_checked_at TEXT, last_session_id TEXT, updated_at TEXT" +
    (withSince ? ", online_since TEXT" : "") + ")");
  return d;
}
function poll(d, sql, status, session, customerId = 42, withSince = true) {
  const args = [customerId, status, status, status, session];
  if (withSince) args.push(status);
  d.prepare(sql).run(...args);
  return d.prepare("SELECT * FROM customer_connection_state WHERE customer_id=?").get(customerId);
}
{
  const d = db(true);
  let state = poll(d, modern, "online", "s1");
  assert.equal(state.connection_status, "online");
  assert.ok(state.online_since);
  d.prepare("UPDATE customer_connection_state SET online_since='2026-11-14 13:45:00' WHERE customer_id=42").run();
  state = poll(d, modern, "online", "s1");
  assert.equal(state.online_since, "2026-11-14 13:45:00", "repeat poll preserves online start");
  state = poll(d, modern, "online", null);
  assert.equal(state.online_since, "2026-11-14 13:45:00", "missing RouterOS session ID must not reset online duration");
  state = poll(d, modern, "offline", null);
  assert.equal(state.connection_status, "offline");
  assert.equal(state.online_since, null, "offline clears current online duration");
  assert.ok(state.offline_since, "offline start must be recorded");
  state = poll(d, modern, "online", "s3");
  assert.equal(state.connection_status, "online");
  assert.ok(state.online_since, "reconnect starts new verified duration");
  assert.equal(state.offline_since, null);
  d.close();
}
{
  const d = db(true);
  poll(d, modern, "online", "s1");
  d.prepare("UPDATE customer_connection_state SET online_since='2026-11-14 13:45:00',last_session_id='s1' WHERE customer_id=42").run();
  const state = poll(d, modern, "online", "s2");
  assert.notEqual(state.online_since, "2026-11-14 13:45:00", "verified new session ID resets duration");
  d.close();
}
{
  const d = db(false);
  assert.throws(() => poll(d, modern, "online", "s1"), /online_since/, "new SQL needs additive column");
  const state = poll(d, legacy, "online", "s1", 42, false);
  assert.equal(state.connection_status, "online", "legacy fallback records authenticated online status");
  assert.ok(state.last_checked_at);
  d.close();
}
console.log("PASS Router Agent online duration transitions and schema-safe legacy status");
