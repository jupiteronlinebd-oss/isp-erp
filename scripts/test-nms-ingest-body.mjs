import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readNmsIngestBody } from "../app/lib/nms-ingest-body.server.mjs";

const LIMIT = 1_048_576;
const encoder = new TextEncoder();
const streamRequest = (chunks, headers = {}) => ({
  body: new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }),
  headers: new Headers(headers),
});

const good = await readNmsIngestBody(streamRequest([encoder.encode('{"event_id":"e1"}') ]));
assert.deepEqual(good, { ok: true, body: { event_id: "e1" } }, "accepts valid JSON without Content-Length");

const multibyte = await readNmsIngestBody(streamRequest([encoder.encode('{"name":"বাংলা"}') ]));
assert.equal(multibyte.ok, true, "decodes valid multibyte UTF-8 by byte count");
assert.equal(multibyte.body.name, "বাংলা");

const exactBody = `"${"a".repeat(LIMIT - 2)}"`;
assert.equal(encoder.encode(exactBody).byteLength, LIMIT);
const exact = await readNmsIngestBody(streamRequest([encoder.encode(exactBody)]));
assert.equal(exact.ok, true, "accepts exactly 1 MiB");

let cancelled = false;
const overflow = await readNmsIngestBody({
  body: new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(LIMIT));
      controller.enqueue(new Uint8Array([0]));
    },
    cancel() { cancelled = true; },
  }),
  headers: new Headers({ "Content-Length": "1" }),
});
assert.deepEqual(overflow, { ok: false, reason: "too_large" }, "rejects actual bytes above limit despite understated Content-Length");
assert.equal(cancelled, true, "cancels oversized request stream");

const malformedUtf8 = await readNmsIngestBody(streamRequest([new Uint8Array([0x22, 0xff, 0x22])]));
assert.deepEqual(malformedUtf8, { ok: false, reason: "malformed" }, "rejects malformed UTF-8");

const malformedJson = await readNmsIngestBody(streamRequest([encoder.encode("{broken")]));
assert.deepEqual(malformedJson, { ok: false, reason: "malformed" }, "rejects malformed JSON");

const missing = await readNmsIngestBody({ body: null });
assert.deepEqual(missing, { ok: false, reason: "malformed" }, "rejects missing body");


// A forged/missing Content-Length must not bypass the actual stream limit.
const noHeaderOverflow = await readNmsIngestBody(streamRequest([
  new Uint8Array(LIMIT - 1), new Uint8Array([0, 1]),
]));
assert.deepEqual(noHeaderOverflow, { ok: false, reason: "too_large" }, "rejects overflow without Content-Length");

// UTF-8 sequences may span stream chunks without becoming malformed.
const splitUnicode = encoder.encode('{"name":"বাংলা"}');
const split = await readNmsIngestBody(streamRequest([
  splitUnicode.subarray(0, 11), splitUnicode.subarray(11, 13), splitUnicode.subarray(13),
]));
assert.deepEqual(split, { ok: true, body: { name: "বাংলা" } }, "decodes UTF-8 across chunk boundaries");

const ingestRoute = readFileSync("app/routes/api.nms.ingest.tsx", "utf8");
const bearerValidation = ingestRoute.indexOf('if(!/^[0-9a-f]{64}$/i.test(token))');
const tokenLookup = ingestRoute.indexOf('if(!agent||Number(agent.is_active)!==1');
const bodyRead = ingestRoute.indexOf("readNmsIngestBody(request)");
assert.ok(bearerValidation >= 0 && tokenLookup > bearerValidation, "requires bearer authentication and an active registered agent");
assert.ok(bodyRead > tokenLookup, "rejects unauthorized tokens before consuming the request body");

console.log("PASS: NMS ingest body limit, UTF-8/JSON validation and auth-before-body contract");

const { stripTypeScriptTypes } = await import("node:module");
const { createHash } = await import("node:crypto");
const source = stripTypeScriptTypes(ingestRoute)
  .replace(/^import .*$/gm, "")
  .replace("export async function action", "return async function action");
const action = new Function("digestHex", "safeSecretEqual", "readNmsIngestBody", "evaluateNmsAlerts", source)(
  value => createHash("sha256").update(value).digest("hex"),
  (a, b) => a === b,
  readNmsIngestBody,
  async () => {},
);
let savedEvent;
let failBatch = true;
let batchCalls = 0;
const DB = {
  prepare(sql) {
    return {
      bind(...params) {
        return {
          sql, params,
          async first() {
            if (sql.includes("token_hash=?")) return { id: 1, token_hash: params[0], is_active: 1 };
            if (sql.includes("nms_agent_device_map")) return { authorized: true };
            if (sql.includes("FROM nms_ingest_events")) return savedEvent;
            throw new Error("Unexpected query");
          },
          async run() {
            assert.match(sql, /^UPDATE nms_agent_registrations/);
          },
        };
      },
    };
  },
  async batch([receipt, observation]) {
    batchCalls++;
    assert.match(receipt.sql, /^INSERT INTO nms_ingest_events/);
    assert.match(observation.sql, /^INSERT INTO nms_metric_samples/);
    if (failBatch) throw new Error("Simulated rolled back batch");
    savedEvent = { agent_id: receipt.params[1], payload_hash: receipt.params[4] };
  },
};
const submit = (value = 5) => action({
  context: { cloudflare: { env: { DB } } },
  request: new Request("https://example.test/api/nms/ingest", {
    method: "POST",
    headers: { Authorization: "Bearer " + "a".repeat(64), "Content-Type": "application/json" },
    body: JSON.stringify({
      event_id: "test-event", event_type: "metric", device_id: 1, timestamp: "2026-11-22T00:00:00Z",
      metrics: [{ entity_kind: "device", entity_key: "router", metric_key: "load", value }],
    }),
  }),
});
assert.equal((await submit()).status, 503);
assert.equal(savedEvent, undefined);
failBatch = false;
assert.deepEqual(await (await submit()).json(), { success: true, accepted_metrics: 1 });
assert.deepEqual(await (await submit()).json(), { success: true, duplicate: true });
assert.equal((await submit(6)).status, 409);
assert.equal(batchCalls, 2);
console.log("PASS: NMS ingest retries failed storage and rejects conflicting event replays");

