import { writeVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";

/**
 * Read-only customer document export. Callers must checkpoint every cursor and
 * persist all receipts. A completed page is not a completed bucket backup.
 * Source objects are never mutated.
 */
export type DocumentExportPage = {
  receipts: BackupObjectReceipt[];
  nextCursor: string | null;
  listedCount: number;
};

function safeRunId(runId: string): void {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
}

function encodeSourceKey(key: string): string {
  const bytes = new TextEncoder().encode(key);
  // Hex avoids collisions from slashes, unicode and ambiguous URL encoding.
  return Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
}

export async function exportCustomerDocumentPage(
  documents: R2Bucket,
  backups: R2Bucket,
  secret: string,
  runId: string,
  cursor?: string,
  limit = 20,
): Promise<DocumentExportPage> {
  safeRunId(runId);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid page limit");
  const page = await documents.list({ limit, ...(cursor ? { cursor } : {}) });
  const receipts: BackupObjectReceipt[] = [];
  for (const entry of page.objects) {
    const source = await documents.get(entry.key);
    if (!source) throw new Error("Customer document disappeared during export");
    // Objects over 4 MiB require a separately implemented streaming/chunked
    // copier; never silently skip or truncate them.
    if (source.size > 4 * 1024 * 1024) {
      throw new Error("Document requires multipart backup handling");
    }
    const payload = new Uint8Array(await source.arrayBuffer());
    if (!payload.length) throw new Error("Empty customer document requires explicit format support");
    const key = "backups/" + runId + "/documents/" + encodeSourceKey(entry.key) + ".enc";
    receipts.push(await writeVerifiedBackupChunk(backups, secret, runId, key, payload));
  }
  return { receipts, nextCursor: page.truncated ? page.cursor ?? null : null, listedCount: page.objects.length };
}
