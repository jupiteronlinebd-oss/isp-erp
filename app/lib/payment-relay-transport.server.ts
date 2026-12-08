/**
 * Optional transport for reviewed server-owned provider adapters.
 * This module cannot verify funds and is deliberately not wired into callbacks.
 * Never build its policy, operation or request identity from callback JSON.
 */
export type PaymentRelayPolicy =
  | { fixedIpRequired: false }
  | {
      fixedIpRequired: true;
      endpoint: string;
      tenantId: string;
      merchantId: string;
      keyId: string;
      hmacKeyHex: string;
    };

export class PaymentRelayError extends Error {
  constructor(
    public readonly code: string,
    public readonly requestId: string,
    public readonly uncertain: boolean,
  ) {
    super("Payment relay: " + code);
    this.name = "PaymentRelayError";
  }
}

const hexPattern = /^[a-f0-9]{64}$/;
const tokenPattern = /^[A-Za-z0-9_-]{1,64}$/;
const requestPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const encoder = new TextEncoder();
const bytesHex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
const unhex = (value: string) =>
  Uint8Array.from(value.match(/../g) ?? [], (pair) =>
    Number.parseInt(pair, 16),
  );
const hash = async (value: Uint8Array) =>
  bytesHex(await crypto.subtle.digest("SHA-256", new Uint8Array(value).buffer));
const maxReply = 196608;

function relayEndpoint(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/v1/relay" ||
    !/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/.test(url.hostname) ||
    !url.hostname.includes(".") ||
    /^[0-9.]+$/.test(url.hostname) ||
    /(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname)
  )
    throw new Error("Configured HTTPS relay origin required");
  return url.href;
}

async function boundedReply(response: Response): Promise<Uint8Array> {
  if (!response.body) throw new Error("Missing relay response");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(maxReply);
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      if (total + item.value.byteLength > maxReply) {
        void reader.cancel().catch(() => {});
        throw new Error("Relay response too large");
      }
      bytes.set(item.value, total);
      total += item.value.byteLength;
    }
    return bytes.subarray(0, total);
  } finally {
    reader.releaseLock();
  }
}

/**
 * The adapter must durably retain requestId for the logical operation before
 * calling. Reuse that same ID when investigating a lost response; the relay
 * never sends a second provider request for it. Reconcile uncertain outcomes
 * through the provider's separately implemented inquiry contract.
 *
 * direct is the adapter's existing transport. No fixed-IP policy means direct.
 * Any attempted relay, including failure before provider I/O, has NO fallback.
 */
export async function sendWithPaymentRelay(
  input: {
    policy?: PaymentRelayPolicy;
    operation: string;
    requestId: string;
    payload: Record<string, unknown>;
    direct: () => Promise<Response>;
  },
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (!input.policy || input.policy.fixedIpRequired === false)
    return input.direct();
  const policy = input.policy;
  const fail = (code: string, uncertain: boolean): never => {
    throw new PaymentRelayError(code, input.requestId, uncertain);
  };
  let url: string, raw: Uint8Array, key: CryptoKey;
  try {
    if (
      policy.fixedIpRequired !== true ||
      !requestPattern.test(input.requestId) ||
      !/^[a-z][a-z0-9_-]{0,47}$/.test(input.operation) ||
      ![policy.tenantId, policy.merchantId, policy.keyId].every(
        (value) => typeof value === "string" && tokenPattern.test(value),
      ) ||
      typeof policy.hmacKeyHex !== "string" ||
      !hexPattern.test(policy.hmacKeyHex) ||
      !input.payload ||
      typeof input.payload !== "object" ||
      Array.isArray(input.payload)
    )
      return fail("invalid_configuration", false);
    url = relayEndpoint(policy.endpoint);
    raw = encoder.encode(
      JSON.stringify({
        schema: 1,
        tenant_id: policy.tenantId,
        merchant_id: policy.merchantId,
        operation: input.operation,
        request_id: input.requestId,
        payload: input.payload,
      }),
    );
    if (raw.length > 32768) return fail("request_too_large", false);
    key = await crypto.subtle.importKey(
      "raw",
      unhex(policy.hmacKeyHex),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    );
  } catch (error) {
    if (error instanceof PaymentRelayError) throw error;
    return fail("invalid_configuration", false);
  }
  const requestHash = await hash(raw);
  const stamp = String(Math.floor(Date.now() / 1000));
  const signedRequest = encoder.encode(
    [
      "jupiter-payment-relay/request/v1",
      stamp,
      input.requestId,
      requestHash,
    ].join("\n"),
  );
  const signature = bytesHex(
    await crypto.subtle.sign("HMAC", key, signedRequest),
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetcher(url, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Jupiter-Relay-Key": policy.keyId,
        "X-Jupiter-Relay-Timestamp": stamp,
        "X-Jupiter-Relay-Signature": signature,
      },
      body: new Uint8Array(raw).buffer,
    });
    if (response.status >= 300 && response.status < 400)
      return fail("relay_redirect_denied", true);
    const responseStamp =
      response.headers.get("X-Jupiter-Relay-Timestamp") ?? "";
    const responseSignature =
      response.headers.get("X-Jupiter-Relay-Signature") ?? "";
    if (
      response.headers.get("X-Jupiter-Relay-Key") !== policy.keyId ||
      response.headers.get("X-Jupiter-Relay-Request") !== input.requestId ||
      !/^[0-9]{10,12}$/.test(responseStamp) ||
      Math.abs(Date.now() / 1000 - Number(responseStamp)) > 90 ||
      !hexPattern.test(responseSignature)
    )
      return fail("untrusted_relay_response", true);
    const responseBytes = await boundedReply(response);
    const signedResponse = encoder.encode(
      [
        "jupiter-payment-relay/response/v1",
        responseStamp,
        input.requestId,
        requestHash,
        String(response.status),
        await hash(responseBytes),
      ].join("\n"),
    );
    if (
      !(await crypto.subtle.verify(
        "HMAC",
        key,
        unhex(responseSignature),
        signedResponse,
      ))
    )
      return fail("untrusted_relay_response", true);
    const body: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(responseBytes),
    );
    if (!body || typeof body !== "object" || Array.isArray(body))
      return fail("invalid_relay_response", true);
    const envelope = body as Record<string, unknown>;
    if (
      envelope.schema !== 1 ||
      envelope.request_id !== input.requestId ||
      typeof envelope.outcome !== "string"
    )
      return fail("invalid_relay_response", true);
    if (envelope.outcome !== "responded") {
      const code = /^[a-z_]{1,48}$/.test(envelope.outcome)
        ? envelope.outcome
        : "invalid_relay_response";
      return fail(code, envelope.uncertain !== false);
    }
    if (
      response.status !== 200 ||
      !Number.isInteger(envelope.provider_status) ||
      Number(envelope.provider_status) < 200 ||
      Number(envelope.provider_status) > 599 ||
      (Number(envelope.provider_status) >= 300 &&
        Number(envelope.provider_status) < 400) ||
      typeof envelope.content_type !== "string" ||
      !/^application\/(?:json|[a-z0-9.-]+\+json|octet-stream)$/.test(
        envelope.content_type,
      ) ||
      typeof envelope.body_base64 !== "string" ||
      envelope.body_base64.length > 174764 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        envelope.body_base64,
      )
    )
      return fail("invalid_relay_response", true);
    const providerBody = Uint8Array.from(atob(envelope.body_base64), (char) =>
      char.charCodeAt(0),
    );
    if (providerBody.length > 131072)
      return fail("invalid_relay_response", true);
    return new Response(
      [204, 205].includes(Number(envelope.provider_status))
        ? null
        : providerBody,
      {
        status: Number(envelope.provider_status),
        headers: {
          "Content-Type": envelope.content_type,
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    if (error instanceof PaymentRelayError) throw error;
    return fail("relay_unavailable", true);
  } finally {
    clearTimeout(timer);
  }
}
