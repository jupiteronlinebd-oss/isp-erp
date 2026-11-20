import { decryptVerifiedBackupChunk } from "./backup-crypto";
import type { ChunkedDocumentReceipt } from "./backup-large-documents";

/**
 * Restore one backed-up document ONLY into a separate destination bucket.
 * The caller is responsible for enforcing an isolated restore destination,
 * checking object key collisions and obtaining operator authorization.
 *
 * The source production documents bucket must NEVER be passed as destination.
 */
export async function verifyAndRestoreDocumentToIsolatedBucket(
  backups: R2Bucket,
  isolatedDestination: R2Bucket,
  secret: string,
  runId: string,
  record: ChunkedDocumentReceipt,
  destinationPrefix: string,
): Promise<{ restoredKey: string; bytes: number }> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run ID");
  if (!destinationPrefix.startsWith("isolated-restore/") || destinationPrefix.includes("..")) {
    throw new Error("Restore destination must be isolated");
  }
  if (!record.sourceKey || record.sourceKey.startsWith("/") || record.sourceKey.includes("..") ||
      !Number.isSafeInteger(record.sourceSize) || record.sourceSize < 0 ||
      !record.chunks.length) throw new Error("Invalid document restore receipt");
  const restoredKey = destinationPrefix.replace(/\/$/, "") + "/" + record.sourceKey;
  if (await isolatedDestination.head(restoredKey)) throw new Error("Restore destination already exists");

  // Coalesce 4 MiB encrypted chunks into multipart parts >= 5 MiB.
  // Only the final multipart part may be smaller.
  const upload = await isolatedDestination.createMultipartUpload(restoredKey, {
    customMetadata: { restoreRunId: runId, sourceEtag: record.sourceEtag },
  });
  const parts: R2UploadedPart[] = [];
  let total = 0;
  let buffered: Uint8Array[] = [];
  let bufferedSize = 0;
  const minPartBytes = 5 * 1024 * 1024;
  try {
    for (let index = 0; index < record.chunks.length; index++) {
      const plain = await decryptVerifiedBackupChunk(backups, secret, runId, record.chunks[index]);
      if (record.sourceSize === 0) {
        if (record.chunks.length !== 1 || plain.byteLength !== 1 || plain[0] !== 0) {
          throw new Error("Invalid empty-document marker");
        }
        await upload.abort();
        await isolatedDestination.put(restoredKey, new Uint8Array(0));
        return { restoredKey, bytes: 0 };
      }
      total += plain.byteLength;
      if (total > record.sourceSize) throw new Error("Restored document exceeds source size");
      buffered.push(plain);
      bufferedSize += plain.byteLength;
      const isFinal = index === record.chunks.length - 1;
      if (bufferedSize >= minPartBytes || isFinal) {
        const merged = new Uint8Array(bufferedSize);
        let offset = 0;
        for (const chunk of buffered) { merged.set(chunk, offset); offset += chunk.byteLength; }
        parts.push(await upload.uploadPart(parts.length + 1, merged));
        buffered = [];
        bufferedSize = 0;
      }
    }
    if (total !== record.sourceSize) throw new Error("Restored document size mismatch");
    await upload.complete(parts);
    const result = await isolatedDestination.head(restoredKey);
    if (!result || result.size !== total) throw new Error("Restored object verification failed");
    return { restoredKey, bytes: total };
  } catch (error) {
    try { await upload.abort(); } catch { /* preserve original failure */ }
    throw error;
  }
}
