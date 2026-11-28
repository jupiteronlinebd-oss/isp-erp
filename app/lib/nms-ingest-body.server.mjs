const DEFAULT_MAX_BYTES = 1_048_576;

/** Read and parse an NMS JSON request while enforcing the limit on actual bytes. */
export async function readNmsIngestBody(request, maxBytes = DEFAULT_MAX_BYTES, includeDigest = false) {
  const reader = request.body?.getReader();
  if (!reader) return { ok: false, reason: "malformed" };

  const chunks = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }

    const bytes = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const body = JSON.parse(text);
    if (!includeDigest) return { ok: true, body };
    // Digest the actual bounded request bytes, not a reconstructed object.
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const payloadHash = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    return { ok: true, body, payloadHash };
  } catch {
    await reader.cancel().catch(() => {});
    return { ok: false, reason: "malformed" };
  }
}
