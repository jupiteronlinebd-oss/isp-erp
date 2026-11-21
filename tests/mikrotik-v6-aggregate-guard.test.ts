import { test } from "node:test";
import { strict as assert } from "node:assert";
import { buildMikrotikTelemetrySource } from "../app/lib/mikrotik-telemetry-source.ts";

test("RouterOS v7 retains existing aggregate bandwidth telemetry", () => {
  const script = buildMikrotikTelemetrySource("https://example.com/api/network-ingest/3","test-token","7");
  assert.match(script, /\/interface monitor-traffic aggregate once/);
  assert.match(script, /traffic_sample/);
});
test("RouterOS v6 excludes v7-only aggregate bandwidth syntax", () => {
  const script = buildMikrotikTelemetrySource("https://example.com/api/network-ingest/3","test-token","6");
  assert.doesNotMatch(script, /\/interface monitor-traffic aggregate once/);
  assert.doesNotMatch(script, /interface_name.*aggregate/);
});

test("RouterOS v6 uses flood-ping callbacks for built-in targets and gateway", () => {
  const script = buildMikrotikTelemetrySource("https://example.com/api/network-ingest/3","test-token","6");
  assert.equal((script.match(/\\/tool flood-ping address=/g) || []).length, 7);
  assert.doesNotMatch(script, /\\/ping address=.*as-value/);
  assert.doesNotMatch(script, /flood-ping address=.*as-value/);
  assert.equal((script.match(/\\/tool flood-ping address=.*do=\\{/g) || []).length, 7);
  assert.match(script, /\\$sent = 3/);
  assert.match(script, /\\$"avg-rtt"/);
  assert.match(script, /latency_ms/);
});
