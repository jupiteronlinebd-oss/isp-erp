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

  // R2 multipart upload allows large documents without buffering them all in memory.
  const upload = await isolatedDestination.createMultipartUpload(restoredKey, {
    customMetadata: { restoreRunId: runId, sourceEtag: record.sourceEtag },
  });
  const parts: R2UploadedPart[] = [];
  let total = 0;
  try {
    for (let index = 0; index < record.chunks.length; index++) {
      const plain = await decryptVerifiedBackupChunk(backups, secret, runId, record.chunks[index]);
      const isEmptyMarker = record.sourceSize === 0 && record.chunks.length === 1;
      if (isEmptyMarker && (plain.byteLength !== 1 || plain[0] !== 0)) {
        throw new Error("Invalid empty-document marker");
      }
      const bytes = isEmptyMarker ? new Uint8Array(0) : plain;
      total += bytes.byteLength;
      // Multipart R2 requires all non-final parts to be at least 5 MiB.
      // The backup chunks are at most 4 MiB, so this API must not be used
      // to restore multi-chunk files until a streaming coalescer is implemented.
      if (record.chunks.length > 1) throw new Error("Large-document restore coalescer not implemented");
      if (isEmptyMarker) {
        await upload.abort();
        await isolatedDestination.put(restoredKey, new Uint8Array(0));
        return { restoredKey, bytes: 0 };
      }
      parts.push(await upload.uploadPart(index + 1, bytes));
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
