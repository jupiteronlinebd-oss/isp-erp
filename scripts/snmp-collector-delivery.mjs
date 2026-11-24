/** Shared, bounded delivery for the existing read-only SNMP collectors.
 * No polling, storage, scheduler or device control. The current receivers
 * deduplicate the same device/item/timestamp. This is in-process retry only.
 */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function deliverSnmpBatch(endpoint, token, batch, {fetcher=fetch, pause=sleep, maxAttempts=3}={}) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !["/api/olt/collector", "/api/switch/collector"].includes(url.pathname))
    throw new Error("Invalid collector endpoint");
  const isOlt = url.pathname === "/api/olt/collector";
  const count = (isOlt ? batch.readings : batch.ports)?.length;
  const stamp = batch.source_timestamp;
  if (!Number.isSafeInteger(batch.device_id) || batch.device_id < 1 ||
      !Number.isSafeInteger(count) || count < 1 || count > (isOlt ? 150 : 512) ||
      typeof stamp !== "string" || !Number.isFinite(Date.parse(stamp)) ||
      typeof token !== "string" || token.length < 32 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3)
    throw new Error("Invalid collector batch or retry configuration");
  const body = JSON.stringify(batch); // identical observation and timestamp on retry
  for (let attempt=1; attempt<=maxAttempts; attempt++) {
    let response;
    try {
      response = await fetcher(url, {
        method:"POST", redirect:"error",
        headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
        body, signal:AbortSignal.timeout(20000)
      });
    } catch {
      if (attempt === maxAttempts) throw new Error("Collector transport failed; batch not acknowledged");
      await pause(1000 * 2**(attempt-1));
      continue;
    }
    if (response.ok) {
      let ack;
      try {
        // The actual ERP ACK is a small JSON object; don't log raw responses.
        if (!response.body) throw new Error("Missing ACK");
        const reader=response.body.getReader();
        const decoder=new TextDecoder("utf-8",{fatal:true});
        let size=0, raw="";
        try {
          while (true) {
            const {done,value}=await reader.read();
            if (done) break;
            size+=value.byteLength;
            if (size>8192) { await reader.cancel(); throw new Error("Oversized ACK"); }
            raw+=decoder.decode(value,{stream:true});
          }
          raw+=decoder.decode();
        } finally { reader.releaseLock(); }
        ack=JSON.parse(raw);
      } catch { throw new Error("Collector ACK missing or invalid"); }
      if (ack?.success !== true || ack.device_id !== batch.device_id ||
          ack.accepted !== count || (isOlt ? ack.timestamp : ack.source_timestamp) !== stamp)
        throw new Error("Collector ACK does not match batch");
      return ack;
    }
    // Drain/cancel without exposing response contents. Authentication and
    // validation failures are not retried. Keep the original poll timestamp.
    if (response.body) { try { await response.body.cancel(); } catch {} }
    const status=response.status;
    if (!(status===408 || status===429 || (status>=500 && status<=599)) || attempt===maxAttempts)
      throw new Error("Collector ingest HTTP "+status+"; batch not acknowledged");
    await pause(1000 * 2**(attempt-1));
  }
}
