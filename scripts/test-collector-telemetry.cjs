const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const source = fs.readFileSync("app/lib/collector-telemetry.server.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = { exports: {} };
new Function("module", "exports", "require", compiled)(mod, mod.exports, name => {
  assert.equal(name, "./installation-identity.server");
  return { installationTenant: env => env.testTenant };
});

const env = {
  testTenant: "tenant-a",
  COLLECTOR_TELEMETRY_MODE: "receiver-v1",
  COLLECTOR_TELEMETRY_TENANT: "tenant-a",
  COLLECTOR_TELEMETRY_ORIGIN: "https://collector.example.test",
  COLLECTOR_TELEMETRY_WRITE_TOKEN: "w".repeat(40),
  COLLECTOR_TELEMETRY_READ_TOKEN: "r".repeat(40),
};
const { readCollectorTelemetry, storeRouterTelemetry } = mod.exports;
const realFetch = global.fetch;

(async () => {
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    const headers = new Headers(options.headers);
    assert.equal(url.origin, "https://collector.example.test");
    assert.equal(url.pathname, "/telemetry");
    assert.equal(options.redirect, "error");
    assert.equal(headers.get("Authorization"), "Bearer " + (options.method === "POST"
      ? env.COLLECTOR_TELEMETRY_WRITE_TOKEN : env.COLLECTOR_TELEMETRY_READ_TOKEN));
    if (options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body), {
        family: "ping", source: "router:5", event_id: "event-01", payload: { latency_ms: 4 },
      });
      return Response.json({ ack: true, event_id: "event-01", duplicate: false });
    }
    assert.equal(url.searchParams.get("family"), "ping");
    assert.equal(url.searchParams.get("format"), "csv");
    return new Response("source\r\nrouter:5\r\n", { headers: { "Content-Type": "text/csv" } });
  };

  assert.equal((await storeRouterTelemetry(env, "ping", 5, "event-01", { latency_ms: 4 })).meta.changes, 1);
  const query = new URLSearchParams("telemetry=ping&format=csv");
  const result = await readCollectorTelemetry(env, query);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  assert.equal(result.headers.get("Content-Disposition"), 'attachment; filename="collector-ping.csv"');
  assert.equal(await result.text(), "source\r\nrouter:5\r\n");

  assert.equal((await readCollectorTelemetry({ ...env, testTenant: "tenant-b" }, query)).status, 503);
  assert.equal((await readCollectorTelemetry(env, new URLSearchParams("telemetry=ping&limit=501"))).status, 400);
  await assert.rejects(storeRouterTelemetry({ ...env, COLLECTOR_TELEMETRY_ORIGIN: "http://collector.example.test" },
    "ping", 5, "event-01", { latency_ms: 4 }));
  assert.equal(requests.length, 2);

  global.fetch = async () => Response.json({ ack: true, event_id: "different", duplicate: false });
  await assert.rejects(storeRouterTelemetry(env, "ping", 5, "event-01", {}), /receipt mismatch/);
  assert.equal((await readCollectorTelemetry(env, query)).status, 503);
  console.log("PASS collector telemetry tenant pinning, distinct credentials, receipt validation and streamed CSV");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => { global.fetch = realFetch; });
