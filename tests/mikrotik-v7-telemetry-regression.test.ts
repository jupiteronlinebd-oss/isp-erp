import { test } from "node:test";
import { strict as assert } from "node:assert";
import { buildMikrotikTelemetrySource } from "../app/lib/mikrotik-telemetry-source.ts";

const endpoint = "https://erp.example.net/api/network-ingest/3";
const token = "existing-test-token";
const v7 = buildMikrotikTelemetrySource(endpoint, token, "7");

test("RouterOS v7 script retains the existing heartbeat and authenticated endpoint", () => {
  assert.match(v7, /jos-erp-telemetry-heartbeat/);
  assert.ok(v7.includes(endpoint));
  assert.ok(v7.includes(token));
  assert.match(v7, /router_snapshot/);
  assert.match(v7, /Authorization: Bearer/);
});
test("RouterOS v7 retains all built-in ping targets and gateway telemetry", () => {
  for (const target of ["google", "facebook", "youtube", "whatsapp", "imo", "cloudflare"]) {
    assert.ok(v7.includes("pg-" + target), target + " ping must remain");
  }
  assert.match(v7, /pg-gateway/);
  assert.match(v7, /src-address=\$sourceIp/);
});
test("RouterOS v7 retains aggregate bandwidth telemetry", () => {
  assert.match(v7, /\/interface monitor-traffic aggregate once/);
  assert.match(v7, /traffic_sample/);
});
test("RouterOS v6 script does not emit v7-only aggregate command", () => {
  const v6 = buildMikrotikTelemetrySource(endpoint, token, "6");
  assert.doesNotMatch(v6, /\/interface monitor-traffic aggregate once/);
});
