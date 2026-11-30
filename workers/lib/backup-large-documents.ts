import { writeVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";

/**
 * Bounded R2 range-copy helper for documents of any size. Does not alter the
 * source object. A coordinator must persist the returned chunk receipts and
 * original object key, size, etag and metadata in its encrypted manifest.
 */
export type ChunkedDocumentReceipt = {
  sourceKey: string;
  sourceSize: number;
  sourceEtag: string;
  chunks: BackupObjectReceipt[];
  metadata?: DocumentBackupMetadata;
};

export type DocumentBackupMetadata = {
  http: Record<string, string>;
  custom: Record<string, string>;
};

const CHUNK_SIZE = 4 * 1024 * 1024;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function sourceId(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return hex(new Uint8Array(digest));
}


const HTTP_FIELDS = ["contentType", "contentLanguage", "contentDisposition", "contentEncoding", "cacheControl", "cacheExpiry"];
function normalizeMetadata(value: unknown): DocumentBackupMetadata {
  const v = value as DocumentBackupMetadata;
  if (!v || typeof v !== "object" || Array.isArray(v) ||
      Object.keys(v).length !== 2 || !v.http || !v.custom ||
      typeof v.http !== "object" || typeof v.custom !== "object" ||
      Array.isArray(v.http) || Array.isArray(v.custom)) throw new Error("Invalid document metadata");
  const http = Object.entries(v.http), custom = Object.entries(v.custom);
  if (http.some(([k, x]) => !HTTP_FIELDS.includes(k) || typeof x !== "string" ||
      x.length > 2048 || (k === "cacheExpiry" && (!Number.isFinite(Date.parse(x)) || new Date(x).toISOString() !== x))) ||
      custom.length > 128 || custom.some(([k, x]) => !k || k.length > 256 || typeof x !== "string" || x.length > 4096) ||
      new TextEncoder().encode(JSON.stringify(v)).length > 16384) throw new Error("Invalid document metadata");
  return {http: Object.fromEntries(http.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)),
    custom: Object.fromEntries(custom.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))};
}

export function captureBackupDocumentMetadata(object: R2Object): DocumentBackupMetadata {
  const http = Object.fromEntries(HTTP_FIELDS.flatMap(k => {
    const v = object.httpMetadata?.[k as keyof R2HTTPMetadata];
    return v === undefined ? [] : [[k, v instanceof Date ? v.toISOString() : v]];
  }));
  return normalizeMetadata({http, custom: object.customMetadata ?? {}});
}

export function restoreDocumentMetadata(record: ChunkedDocumentReceipt): {httpMetadata: R2HTTPMetadata; customMetadata: Record<string,string>} {
  const v = normalizeMetadata(record.metadata ?? {http:{}, custom:{}});
  const {cacheExpiry, ...http} = v.http;
  return {httpMetadata:{...http,...(cacheExpiry ? {cacheExpiry:new Date(cacheExpiry)} : {})},
    customMetadata:v.custom};
}

/** Validate exact source-key hash, ordered chunk identities, sizes and receipt envelope. */
export async function validateChunkedDocumentReceipt(record: ChunkedDocumentReceipt, runId: string): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId) || !record ||
      typeof record.sourceKey !== "string" || !record.sourceKey || record.sourceKey.startsWith("/") ||
      record.sourceKey.includes("..") || record.sourceKey.length > 900 ||
      typeof record.sourceEtag !== "string" || !record.sourceEtag || record.sourceEtag.length > 256 ||
      !Number.isSafeInteger(record.sourceSize) || record.sourceSize < 0 ||
      !Array.isArray(record.chunks) || record.chunks.length !== Math.max(1, Math.ceil(record.sourceSize / CHUNK_SIZE)) ||
      record.chunks.length > 10000) throw new Error("Invalid document receipt");
  if (record.metadata !== undefined) normalizeMetadata(record.metadata);
  const id = await sourceId(record.sourceKey);
  for (let i=0;i<record.chunks.length;i++) {
    const chunk=record.chunks[i], len=record.sourceSize===0 ? 1 : Math.min(CHUNK_SIZE,record.sourceSize-i*CHUNK_SIZE);
    if (!chunk || chunk.key!=="backups/"+runId+"/documents/"+id+"/"+String(i).padStart(8,"0")+".enc" ||
        chunk.format!=="jupiterbd-backup-chunk-v1" || chunk.plaintextBytes!==len ||
        chunk.ciphertextBytes!==len+28 || !/^[a-f0-9]{64}$/.test(chunk.sha256)) throw new Error("Invalid document chunk identity or size");
  }
}

export async function exportLargeCustomerDocument(
  documents: R2Bucket,
  backups: R2Bucket,
  secret: string,
  runId: string,
  sourceKey: string,
): Promise<ChunkedDocumentReceipt> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (documents === backups || !sourceKey || sourceKey.startsWith("/") || sourceKey.includes("..") || sourceKey.length > 900) throw new Error("Invalid document source");
  const original = await documents.head(sourceKey);
  if (!original) throw new Error("Source document missing");
  if (!Number.isSafeInteger(original.size) || original.size < 0) throw new Error("Invalid source size");
  const metadata = captureBackupDocumentMetadata(original);
  const id = await sourceId(sourceKey);
  const chunks: BackupObjectReceipt[] = [];
  const count = Math.max(1, Math.ceil(original.size / CHUNK_SIZE));
  if (count > 10000) throw new Error("Document exceeds chunk inventory limit");
  for (let index = 0; index < count; index++) {
    const offset = index * CHUNK_SIZE;
    const length = Math.min(CHUNK_SIZE, original.size - offset);
    // Empty documents need a distinct encrypted marker, since the encrypted
    // chunk writer intentionally refuses zero-byte payloads.
    const payload = length === 0
      ? new Uint8Array([0])
      : new Uint8Array(await (async () => {
          const part = await documents.get(sourceKey, {
            range: { offset, length },
            onlyIf: { etagMatches: original.etag },
          });
          if (!part || part.etag !== original.etag || !("arrayBuffer" in part)) throw new Error("Document changed during range export");
          const bytes = await part.arrayBuffer();
          if (bytes.byteLength !== length) throw new Error("Incomplete document range");
          return bytes;
        })());
    const key = "backups/" + runId + "/documents/" + id + "/" + index.toString().padStart(8, "0") + ".enc";
    chunks.push(await writeVerifiedBackupChunk(backups, secret, runId, key, payload));
  }
  const after = await documents.head(sourceKey);
  if (!after || after.etag !== original.etag || after.size !== original.size ||
      JSON.stringify(captureBackupDocumentMetadata(after)) !== JSON.stringify(metadata)) {
    throw new Error("Document changed during backup; do not publish manifest");
  }
  const record = { sourceKey, sourceSize: original.size, sourceEtag: original.etag, chunks, metadata };
  await validateChunkedDocumentReceipt(record, runId);
  return record;
}
