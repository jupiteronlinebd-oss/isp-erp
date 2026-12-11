import assert from "node:assert/strict";
import { createHash, createHmac, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

globalThis.crypto ??= webcrypto;
const path = new URL(
  "../app/lib/payment-relay-transport.server.ts",
  import.meta.url,
);
const compiled = ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
});
const { sendWithPaymentRelay, PaymentRelayError } = await import(
  "data:text/javascript;base64," +
    Buffer.from(compiled.outputText).toString("base64")
);
const policy = {
  fixedIpRequired: true,
  endpoint: "https://relay.example.test/v1/relay",
  tenantId: "synthetic-tenant",
  merchantId: "17",
  keyId: "synthetic-key",
  hmacKeyHex: "10".repeat(32),
};
const identity = "1372f23e-cd54-4d01-9271-fc1affba14df";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hmac = (message) =>
  createHmac("sha256", Buffer.from(policy.hmacKeyHex, "hex"))
    .update(message)
    .digest("hex");
const input = (extra = {}) => ({
  policy,
  operation: "inquiry",
  requestId: identity,
  payload: { transaction_id: "TEST-FIXTURE" },
  direct: async () => {
    throw new Error("Relay must not fall back");
  },
  ...extra,
});
function signedResponse(init, changes = {}, status = 200) {
  const raw = Buffer.from(init.body);
  const request = JSON.parse(raw);
  const envelope = {
    schema: 1,
    request_id: request.request_id,
    outcome: "responded",
    provider_status: 200,
    content_type: "application/json",
    body_base64: Buffer.from('{"status":"fixture"}').toString("base64"),
    ...changes,
  };
  const reply = Buffer.from(JSON.stringify(envelope));
  const stamp = String(Math.floor(Date.now() / 1000));
  const signature = hmac(
    [
      "jupiter-payment-relay/response/v1",
      stamp,
      request.request_id,
      digest(raw),
      String(status),
      digest(reply),
    ].join("\n"),
  );
  return new Response(reply, {
    status,
    headers: {
      "X-Jupiter-Relay-Key": policy.keyId,
      "X-Jupiter-Relay-Request": request.request_id,
      "X-Jupiter-Relay-Timestamp": stamp,
      "X-Jupiter-Relay-Signature": signature,
    },
  });
}

test("no fixed-IP requirement leaves the existing direct adapter in control", async () => {
  for (const configured of [undefined, { fixedIpRequired: false }]) {
    let calls = 0;
    const result = await sendWithPaymentRelay(
      input({
        policy: configured,
        direct: async () => {
          calls++;
          return new Response("direct");
        },
      }),
      async () => {
        throw new Error("Relay should not be contacted");
      },
    );
    assert.equal(await result.text(), "direct");
    assert.equal(calls, 1);
  }
});

test("signed relay round trip binds tenant, merchant, request ID, body and status", async () => {
  let attempts = 0;
  const result = await sendWithPaymentRelay(input(), async (url, init) => {
    attempts++;
    assert.equal(url, policy.endpoint);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.equal(JSON.parse(Buffer.from(init.body)).tenant_id, policy.tenantId);
    const stamp = init.headers["X-Jupiter-Relay-Timestamp"];
    assert.equal(
      init.headers["X-Jupiter-Relay-Signature"],
      hmac(
        [
          "jupiter-payment-relay/request/v1",
          stamp,
          identity,
          digest(Buffer.from(init.body)),
        ].join("\n"),
      ),
    );
    return signedResponse(init);
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { status: "fixture" });
  assert.equal(attempts, 1);
});

test("timeout, unsigned response, redirects and tampering have no retry or direct fallback", async () => {
  const cases = [
    async () => {
      throw new TypeError("synthetic timeout");
    },
    async () => new Response("{}", { status: 503 }),
    async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://elsewhere.example.test" },
      }),
    async (_url, init) => {
      const response = signedResponse(init);
      response.headers.set("X-Jupiter-Relay-Signature", "0".repeat(64));
      return response;
    },
    async (_url, init) => {
      const response = signedResponse(init);
      response.headers.set(
        "X-Jupiter-Relay-Request",
        "2372f23e-cd54-4d01-9271-fc1affba14df",
      );
      return response;
    },
    async (_url, init) => {
      const response = signedResponse(init);
      return new Response("tampered", {
        status: response.status,
        headers: response.headers,
      });
    },
  ];
  for (const fetcher of cases) {
    let attempts = 0;
    await assert.rejects(
      sendWithPaymentRelay(input(), (...args) => {
        attempts++;
        return fetcher(...args);
      }),
      (error) =>
        error instanceof PaymentRelayError &&
        error.uncertain &&
        error.requestId === identity,
    );
    assert.equal(attempts, 1);
  }
});

test("signed replay and unknown-outcome receipts remain explicit reconciliation errors", async () => {
  for (const outcome of [
    "already_attempted",
    "outcome_unknown",
    "request_conflict",
  ]) {
    await assert.rejects(
      sendWithPaymentRelay(input(), async (_url, init) =>
        signedResponse(init, { outcome, uncertain: true }, 409),
      ),
      (error) =>
        error instanceof PaymentRelayError &&
        error.code === outcome &&
        error.uncertain,
    );
  }
});

test("invalid configuration is blocked before relay or direct I/O", async () => {
  for (const changed of [
    { endpoint: "http://relay.example.test/v1/relay" },
    { endpoint: "https://relay.example.test/arbitrary" },
    { endpoint: "https://127.0.0.1/v1/relay" },
    { endpoint: "https://user:secret@relay.example.test/v1/relay" },
    { endpoint: "https://relay.example.test/v1/relay?next=other" },
    { hmacKeyHex: "placeholder" },
    { fixedIpRequired: "true" },
  ]) {
    let attempts = 0;
    await assert.rejects(
      sendWithPaymentRelay(
        input({ policy: { ...policy, ...changed } }),
        async () => {
          attempts++;
          throw new Error("Network is forbidden");
        },
      ),
      (error) => error instanceof PaymentRelayError && !error.uncertain,
    );
    assert.equal(attempts, 0);
  }
  await assert.rejects(
    sendWithPaymentRelay(input({ payload: { large: "x".repeat(32768) } })),
    (error) => error.code === "request_too_large" && !error.uncertain,
  );
});

test("authentic provider errors are returned to the adapter without claiming settlement", async () => {
  const response = await sendWithPaymentRelay(input(), async (_url, init) =>
    signedResponse(init, {
      provider_status: 422,
      body_base64: Buffer.from('{"error":"fixture"}').toString("base64"),
    }),
  );
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { error: "fixture" });
});
