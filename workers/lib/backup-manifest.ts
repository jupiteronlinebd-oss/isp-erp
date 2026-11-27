import { decryptVerifiedBackupChunk, writeVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";
import { validateChunkedDocumentReceipt, type ChunkedDocumentReceipt } from "./backup-large-documents";
import { validateNativeD1Snapshot, type NativeD1Snapshot } from "./backup-d1-encrypted-pages";

/**
 * An encrypted, authenticated inventory for a single backup run.
 * This does not itself prove D1 snapshot consistency or restore correctness.
 */
export type BackupManifest = {
  version: 1;
  runId: string;
  createdAt: string;
  database: BackupObjectReceipt[];
  nativeSnapshot?: NativeD1Snapshot;
  documents: BackupObjectReceipt[];
  documentCount: number;
  // Optional for compatibility with legacy flat single-chunk manifests.
  documentInventory?: ChunkedDocumentReceipt[];
  tableCount: number;
};

const enc = new TextEncoder();
const dec = new TextDecoder();

function validateReceipt(receipt: BackupObjectReceipt, runId: string): void {
  if (!receipt || receipt.format !== "jupiterbd-backup-chunk-v1" ||
      typeof receipt.key !== "string" ||
      !receipt.key.startsWith("backups/" + runId + "/") ||
      receipt.key.includes("..") ||
      !/^[a-f0-9]{64}$/i.test(receipt.sha256) ||
      !Number.isSafeInteger(receipt.plaintextBytes) || receipt.plaintextBytes < 1 ||
      !Number.isSafeInteger(receipt.ciphertextBytes) || receipt.ciphertextBytes < 29) {
    throw new Error("Invalid backup manifest receipt");
  }
}

async function validateManifest(manifest: BackupManifest): Promise<void> {
  if (!manifest || manifest.version !== 1 ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(manifest.runId) ||
      !Number.isFinite(Date.parse(manifest.createdAt)) ||
      !Array.isArray(manifest.database) || !Array.isArray(manifest.documents) ||
      !Number.isSafeInteger(manifest.tableCount) || manifest.tableCount < 1 ||
      !Number.isSafeInteger(manifest.documentCount) || manifest.documentCount < 0) {
    throw new Error("Invalid backup manifest");
  }
  const seen = new Set<string>();
  for (const receipt of [...manifest.database, ...manifest.documents]) {
    validateReceipt(receipt, manifest.runId);
    if (seen.has(receipt.key)) throw new Error("Duplicate backup manifest object");
    seen.add(receipt.key);
  }
  if (manifest.database.length < 1) throw new Error("Incomplete backup manifest inventory");
  if(manifest.nativeSnapshot!==undefined){
    validateNativeD1Snapshot(manifest.nativeSnapshot,manifest.runId);
    const chunks=manifest.nativeSnapshot.chunks;
    if(chunks.length!==manifest.database.length||chunks.some((c,i)=>{
      const d=manifest.database[i];
      return c.key!==d.key||c.sha256!==d.sha256||c.format!==d.format||
        c.plaintextBytes!==d.plaintextBytes||c.ciphertextBytes!==d.ciphertextBytes;
    }))throw new Error("Native snapshot manifest inventory mismatch");
  }
  if (manifest.documentInventory === undefined) {
    if (manifest.documents.length !== manifest.documentCount) throw new Error("Incomplete backup manifest inventory");
    return;
  }
  if (!Array.isArray(manifest.documentInventory) || manifest.documentInventory.length !== manifest.documentCount ||
      manifest.documentInventory.length > 10000) throw new Error("Incomplete document source inventory");
  const sources = new Set<string>();
  const listed = new Map(manifest.documents.map(x => [x.key,x]));
  for (const record of manifest.documentInventory) {
    await validateChunkedDocumentReceipt(record, manifest.runId);
    if (record.metadata === undefined || sources.has(record.sourceKey)) throw new Error("Missing or duplicate document source metadata");
    sources.add(record.sourceKey);
    for (const chunk of record.chunks) {
      const stored = listed.get(chunk.key);
      if (!stored || stored.sha256!==chunk.sha256 || stored.format!==chunk.format ||
          stored.plaintextBytes!==chunk.plaintextBytes || stored.ciphertextBytes!==chunk.ciphertextBytes) {
        throw new Error("Document inventory chunk mismatch");
      }
      listed.delete(chunk.key);
    }
  }
  if (listed.size !== 0) throw new Error("Unassigned document chunks");
}

export async function writeBackupManifest(
  bucket: R2Bucket, secret: string, manifest: BackupManifest,
): Promise<BackupObjectReceipt> {
  await validateManifest(manifest);
  const key = "backups/" + manifest.runId + "/manifest.enc";
  if ([...manifest.database, ...manifest.documents].some(x => x.key === key)) {
    throw new Error("Manifest cannot include itself");
  }
  return writeVerifiedBackupChunk(bucket, secret, manifest.runId, key, enc.encode(JSON.stringify(manifest)));
}

/**
 * Verify that every listed object can be authenticated and decrypted.
 * Caller must additionally restore to an isolated D1/R2 environment.
 */
export async function verifyBackupManifest(
  bucket: R2Bucket, secret: string, runId: string, manifestReceipt: BackupObjectReceipt,
): Promise<{ manifest: BackupManifest; verifiedObjects: number; verifiedPlaintextBytes: number }> {
  if (manifestReceipt.key !== "backups/" + runId + "/manifest.enc") {
    throw new Error("Invalid manifest object key");
  }
  const plaintext = await decryptVerifiedBackupChunk(bucket, secret, runId, manifestReceipt);
  const manifest = JSON.parse(dec.decode(plaintext)) as BackupManifest;
  await validateManifest(manifest);
  if (manifest.runId !== runId) throw new Error("Backup run identifier mismatch");
  let bytes = 0;
  for (const receipt of [...manifest.database, ...manifest.documents]) {
    const chunk = await decryptVerifiedBackupChunk(bucket, secret, runId, receipt);
    bytes += chunk.byteLength;
  }
  return { manifest, verifiedObjects: manifest.database.length + manifest.documents.length,
    verifiedPlaintextBytes: bytes };
}
