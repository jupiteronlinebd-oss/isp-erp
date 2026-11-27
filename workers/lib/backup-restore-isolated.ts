import { decryptVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";
import { readVerifiedD1Page } from "./backup-d1-encrypted-pages";
import { exportD1TablePage } from "./backup-d1-export";
import { verifyBackupManifest } from "./backup-manifest";
import { verifyIsolatedD1Restore } from "./backup-d1-verify";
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

/**
 * Bounded synthetic-only restore rehearsal. A trusted caller must supply a
 * separately provisioned, dedicated destination with no concurrent writer and
 * an independently reviewed schema. Never use env.DB or expose this via HTTP.
 * This does not create a schema, restore documents, or authorize a production
 * restore. Unknown/large archives remain unavailable rather than being truncated.
 */
export async function restoreVerifiedFixtureTable(
  isolatedDb: D1Database, backups: R2Bucket, secret: string, runId: string,
  manifestReceipt: BackupObjectReceipt,
  options: { mode: "synthetic-only"; table: string; expectedRows: number },
) {
  const { table, expectedRows } = options || {};
  if (options?.mode !== "synthetic-only" || !/^(?:synthetic_[a-z0-9_]+|recovery_fixture)$/.test(table || "") ||
      !Number.isSafeInteger(expectedRows) || expectedRows < 0 || expectedRows > 100) {
    throw new Error("Only a bounded synthetic fixture may be restored");
  }
  const quote = (id: string) => '"' + id + '"';
  const verified = await verifyBackupManifest(backups, secret, runId, manifestReceipt);
  const manifest = verified.manifest;
  if (manifest.tableCount !== 1 || manifest.database.length < 1 || manifest.database.length > 20) {
    throw new Error("Fixture restore requires one complete bounded table");
  }
  // Validate the complete authenticated chain before any insert.
  const rows: Record<string, unknown>[] = [];
  let columns: string[] | null = null, offset: number | null = 0, bytes = 0;
  for (const receipt of manifest.database) {
    if (offset === null) throw new Error("Unexpected page after terminal page");
    bytes += receipt.plaintextBytes;
    if (bytes > 4 * 1024 * 1024) throw new Error("Fixture restore exceeds memory bound");
    const page = await readVerifiedD1Page(backups, secret, runId, receipt, table, offset);
    if (columns && JSON.stringify(columns) !== JSON.stringify(page.columns)) throw new Error("D1 page schema changed");
    columns = page.columns;
    rows.push(...page.rows);
    if (rows.length > expectedRows) throw new Error("Fixture row count mismatch");
    offset = page.nextOffset;
  }
  if (offset !== null || !columns || columns.length > 50 || rows.length !== expectedRows) {
    throw new Error("Incomplete fixture page chain");
  }
  const info = await isolatedDb.prepare("PRAGMA table_info(" + quote(table) + ")").all<{name: string; pk: number}>();
  if (info.success !== true || !Array.isArray(info.results) || JSON.stringify(info.results.map(c => c.name)) !== JSON.stringify(columns) ||
      !info.results.some(c => c.pk > 0)) throw new Error("Destination schema mismatch");
  const count = await isolatedDb.prepare("SELECT COUNT(*) AS count FROM " + quote(table)).first<{count:number}>();
  if (!count || count.count !== 0) throw new Error("Destination fixture must be empty");
  const c = columns;
  const sql = "INSERT INTO " + quote(table) + " (" + c.map(quote).join(",") + ") VALUES (" +
    c.map(() => "?").join(",") + ")";
  // Plain INSERT, no REPLACE or conflict-ignore. D1 batch is atomic for writes.
  if (rows.length) {
    const applied = await isolatedDb.batch(rows.map(row => isolatedDb.prepare(sql).bind(...c.map(k => row[k]))));
    if (!Array.isArray(applied) || applied.length !== rows.length || applied.some(result => result.success !== true)) {
      throw new Error("Fixture restore batch unverified; do not retry into the same destination");
    }
  }
  const status = await verifyIsolatedD1Restore(isolatedDb, [{table, expectedRows}]);
  const readback = await exportD1TablePage(isolatedDb, table, 0, Math.max(1, expectedRows));
  const canon = (row: Record<string, unknown>) => JSON.stringify(c.map(k => row[k]));
  if (readback.nextOffset !== null || JSON.stringify(readback.rows.map(canon)) !== JSON.stringify(rows.map(canon))) {
    throw new Error("Restored fixture content mismatch; do not retry into the same destination");
  }
  return { ...status, fixtureOnly: true, documentsRestored: false };
}
