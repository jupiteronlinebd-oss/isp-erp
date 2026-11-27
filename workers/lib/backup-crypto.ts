/**
 * Encrypted backup object primitives. This module is deliberately not a backup
 * scheduler: callers must first establish a consistent D1 snapshot, enumerate
 * all document objects and pass an isolated restore test before activation.
 *
 * One object per bounded chunk avoids holding the full ERP archive in memory.
 * Never log plaintext, the encryption secret or derived keys.
 */
const encoder = new TextEncoder();
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
const ENVELOPE_BYTES = 12 + 16;

export type BackupObjectReceipt = {
  key: string;
  plaintextBytes: number;
  ciphertextBytes: number;
  sha256: string;
  format: "jupiterbd-backup-chunk-v1";
};

function parseKey(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("Invalid backup encryption key configuration");
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function toHex(data: Uint8Array): string {
  return Array.from(data, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(data: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
}

/** Domain-separated HKDF primitive; callers must supply a trusted context and purpose-specific root. */
export async function deriveScopedAesGcmKey(secret: string, domain: string, context: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey("raw", parseKey(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode(domain),info:context},root,{name:"AES-GCM",length:256},false,usage);
}
async function objectKey(secret: string, runId: string, key: string, usage: KeyUsage[]): Promise<CryptoKey> {
  return deriveScopedAesGcmKey(secret,"jupiterbd:backup:v1",encoder.encode(JSON.stringify([runId,key])),usage);
}

function aad(runId: string, key: string): Uint8Array {
  return encoder.encode(JSON.stringify(["jupiterbd-backup-chunk-v1", runId, key]));
}

/** Write an encrypted chunk and verify its stored bytes before returning success. */
export async function writeVerifiedBackupChunk(
  bucket: R2Bucket,
  secret: string,
  runId: string,
  key: string,
  plain: Uint8Array,
): Promise<BackupObjectReceipt> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (!key.startsWith("backups/" + runId + "/") || key.includes("..") || key.length > 900) {
    throw new Error("Invalid backup object path");
  }
  if (plain.byteLength === 0 || plain.byteLength > MAX_CHUNK_BYTES) {
    throw new Error("Backup chunk must be between 1 byte and 4 MiB");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(runId, key) },
    await objectKey(secret, runId, key, ["encrypt"]), plain
  ));
  const packed = new Uint8Array(iv.length + encrypted.length);
  packed.set(iv);
  packed.set(encrypted, iv.length);
  const digest = await sha256(packed);
  // Atomic create-only write: never replace an already admitted chunk or
  // manifest, even when two writers race or a previous response was lost.
  const created = await bucket.put(key, packed, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: { format: "jupiterbd-backup-chunk-v1", sha256: digest },
  });
  if (!created) throw new Error("Backup object already exists; reconcile without overwriting");
  const stored = await bucket.get(key);
  if (!stored) throw new Error("Encrypted backup object could not be read back");
  if (stored.size !== packed.byteLength) throw new Error("Encrypted backup object integrity verification failed");
  const storedBytes = new Uint8Array(await stored.arrayBuffer());
  if (storedBytes.byteLength !== packed.byteLength || await sha256(storedBytes) !== digest) {
    throw new Error("Encrypted backup object integrity verification failed");
  }
  return { key, plaintextBytes: plain.byteLength, ciphertextBytes: packed.byteLength,
    sha256: digest, format: "jupiterbd-backup-chunk-v1" };
}

/** Used only by a trusted isolated restore/verifier; never expose via HTTP. */
export async function decryptVerifiedBackupChunk(
  bucket: R2Bucket,
  secret: string,
  runId: string,
  receipt: BackupObjectReceipt,
): Promise<Uint8Array> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId) || !receipt ||
      typeof receipt.key !== "string" || !receipt.key.startsWith("backups/" + runId + "/") ||
      receipt.key.includes("..") || receipt.key.length > 900) {
    throw new Error("Invalid backup receipt path");
  }
  if (receipt.format !== "jupiterbd-backup-chunk-v1" ||
      !Number.isSafeInteger(receipt.plaintextBytes) || receipt.plaintextBytes < 1 ||
      receipt.plaintextBytes > MAX_CHUNK_BYTES ||
      receipt.ciphertextBytes !== receipt.plaintextBytes + ENVELOPE_BYTES ||
      typeof receipt.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(receipt.sha256)) {
    throw new Error("Invalid backup receipt envelope");
  }
  const object = await bucket.get(receipt.key);
  if (!object) throw new Error("Backup object missing");
  // Check bounded object metadata before allocating its full body.
  if (object.size !== receipt.ciphertextBytes) throw new Error("Backup ciphertext integrity verification failed");
  const packed = new Uint8Array(await object.arrayBuffer());
  if (packed.byteLength !== receipt.ciphertextBytes || await sha256(packed) !== receipt.sha256) {
    throw new Error("Backup ciphertext integrity verification failed");
  }
  if (packed.length < 29) throw new Error("Invalid encrypted backup chunk");
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: packed.slice(0, 12), additionalData: aad(runId, receipt.key) },
    await objectKey(secret, runId, receipt.key, ["decrypt"]), packed.slice(12)
  ));
  if (plain.byteLength !== receipt.plaintextBytes) throw new Error("Backup plaintext size mismatch");
  return plain;
}
