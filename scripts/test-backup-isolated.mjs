import assert from "node:assert/strict";
import { randomBytes, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
globalThis.crypto ??= webcrypto;
const source = readFileSync(new URL("../workers/lib/backup-crypto.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { writeVerifiedBackupChunk, decryptVerifiedBackupChunk } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const objects = new Map();
const bucket = {
  async put(key, value) { objects.set(key, Uint8Array.from(value)); },
  async get(key) { const bytes = objects.get(key); return bytes ? { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null; }
};
const secret = randomBytes(32).toString("hex");
const run = "isolated_test_001";
const key = "backups/" + run + "/sample.bin";
const original = new TextEncoder().encode("JupiterBD synthetic test record; not production data.");
const receipt = await writeVerifiedBackupChunk(bucket, secret, run, key, original);
assert.notDeepEqual(objects.get(key), original, "stored data must be encrypted");
assert.deepEqual(await decryptVerifiedBackupChunk(bucket, secret, run, receipt), original);
objects.get(key)[15] ^= 1;
await assert.rejects(() => decryptVerifiedBackupChunk(bucket, secret, run, receipt), /integrity/);
objects.get(key)[15] ^= 1;
await assert.rejects(() => decryptVerifiedBackupChunk(bucket, randomBytes(32).toString("hex"), run, receipt));
await assert.rejects(() => writeVerifiedBackupChunk(bucket, secret, run, "../unsafe", original), /Invalid backup object path/);
console.log("PASS: synthetic encrypted backup round-trip, tamper detection, wrong key, path validation. No production services accessed.");
