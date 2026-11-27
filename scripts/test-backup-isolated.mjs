import assert from "node:assert/strict";
import { randomBytes, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
globalThis.crypto ??= webcrypto;
const source = readFileSync(new URL("../workers/lib/backup-crypto.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { writeVerifiedBackupChunk, decryptVerifiedBackupChunk } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const objects = new Map();
let gets=0, reads=0;
const bucket = {
  async put(key, value, options) {
    assert.equal(options.onlyIf.get("If-None-Match"), "*");
    if (objects.has(key)) return null;
    const bytes=Uint8Array.from(value);
    objects.set(key, bytes);
    return {size:bytes.length};
  },
  async get(key) {
    gets++;
    const bytes=objects.get(key);
    return bytes ? {size:bytes.length,arrayBuffer:async()=>{reads++;return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}} : null;
  }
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

const before=objects.get(key).slice();
await assert.rejects(()=>writeVerifiedBackupChunk(bucket,secret,run,key,Uint8Array.of(1)),/already exists/);
assert.deepEqual(objects.get(key),before);
const raceKey="backups/"+run+"/race.enc";
const race=await Promise.allSettled([
  writeVerifiedBackupChunk(bucket,secret,run,raceKey,Uint8Array.of(1)),
  writeVerifiedBackupChunk(bucket,secret,run,raceKey,Uint8Array.of(2))
]);
assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
assert.equal(race.filter(x=>x.status==="rejected").length,1);
assert.deepEqual(await decryptVerifiedBackupChunk(bucket,secret,run,receipt),original);
const beforeGets=gets;
for(const bad of [
  {...receipt,format:"wrong"},
  {...receipt,plaintextBytes:4194305,ciphertextBytes:4194333},
  {...receipt,ciphertextBytes:receipt.ciphertextBytes+1},
  {...receipt,sha256:"bad"},
  null
]){
  await assert.rejects(()=>decryptVerifiedBackupChunk(bucket,secret,run,bad),/Invalid backup receipt/);
}
assert.equal(gets,beforeGets,"invalid receipt must fail before requesting R2");
const beforeReads=reads;
await assert.rejects(()=>decryptVerifiedBackupChunk({get:async()=>({
  size:999999999,
  arrayBuffer:async()=>{reads++;throw Error("body must not be read")}
})},secret,run,receipt),/integrity/);
assert.equal(reads,beforeReads,"oversized object metadata must fail before reading the body");
console.log("PASS: backup create-only collision/race, preserved original receipt, invalid envelope and oversized body fail closed; synthetic R2 only.");
