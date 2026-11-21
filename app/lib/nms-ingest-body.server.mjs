const DEFAULT_MAX_BYTES = 1_048_576;

/** Read and parse an NMS JSON request while enforcing the limit on actual bytes. */
export async function readNmsIngestBody(request, maxBytes = DEFAULT_MAX_BYTES) {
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
    return { ok: true, body: JSON.parse(text) };
  } catch {
    await reader.cancel().catch(() => {});
    return { ok: false, reason: "malformed" };
  }
}
