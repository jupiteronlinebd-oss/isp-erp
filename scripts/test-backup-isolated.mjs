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

// Exercise existing archive/page/restore modules together on a separate SQLite
// destination; real production backup activation is not implied.
const modules = {};
for (const name of ["backup-crypto", "backup-d1-export", "backup-d1-encrypted-pages", "backup-manifest", "backup-d1-verify", "backup-restore-isolated"]) {
  const input=readFileSync(new URL("../workers/lib/"+name+".ts",import.meta.url),"utf8");
  let output=ts.transpileModule(input,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  output=output.replace(/from "\.\/([^"]+)"/g,(_,dep)=>{if(!modules[dep])throw Error("Unexpected runtime dependency "+dep);return "from "+JSON.stringify(modules[dep])});
  modules[name]="data:text/javascript;base64,"+Buffer.from(output).toString("base64");
}
const {exportEncryptedD1Page,readVerifiedD1Page}=await import(modules["backup-d1-encrypted-pages"]);
const {writeBackupManifest}=await import(modules["backup-manifest"]);
const {restoreVerifiedFixtureTable}=await import(modules["backup-restore-isolated"]);
const {DatabaseSync}=await import("node:sqlite");
const sourceDb=new DatabaseSync(":memory:"),targetDb=new DatabaseSync(":memory:");
for(const d of [sourceDb,targetDb])d.exec("CREATE TABLE synthetic_recovery(id INTEGER PRIMARY KEY, label TEXT NOT NULL, amount INTEGER NOT NULL)");
sourceDb.exec("INSERT INTO synthetic_recovery VALUES(1,'A',300),(2,'B',500)");
const asD1=db=>{
 const prepare=(sql,args=[])=>({bind(...p){return prepare(sql,p)},first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({success:true,results:db.prepare(sql).all(...args)}),run:()=>({success:true,meta:db.prepare(sql).run(...args)})});
 return {prepare,async batch(statements){db.exec("BEGIN");try{const r=statements.map(s=>s.run());db.exec("COMMIT");return r}catch(e){db.exec("ROLLBACK");throw e}}};
};
const fixtureRun="isolated_table_fixture_001",fixtureTable="synthetic_recovery";
const a=await exportEncryptedD1Page(asD1(sourceDb),bucket,secret,fixtureRun,fixtureTable,0,1);
const b=await exportEncryptedD1Page(asD1(sourceDb),bucket,secret,fixtureRun,fixtureTable,1,1);
const manifest=await writeBackupManifest(bucket,secret,{version:1,runId:fixtureRun,createdAt:new Date().toISOString(),database:[a.receipt,b.receipt],documents:[],tableCount:1,documentCount:0});
await assert.rejects(()=>readVerifiedD1Page(bucket,secret,fixtureRun,b.receipt,fixtureTable,0),/identity mismatch/);
await assert.rejects(()=>restoreVerifiedFixtureTable(asD1(targetDb),bucket,secret,fixtureRun,manifest,{mode:"live",table:fixtureTable,expectedRows:2}),/synthetic fixture/);
await assert.rejects(()=>restoreVerifiedFixtureTable(asD1(targetDb),bucket,secret,fixtureRun,manifest,{mode:"synthetic-only",table:fixtureTable,expectedRows:1}),/row count/);
assert.equal(targetDb.prepare("SELECT count(*) n FROM synthetic_recovery").get().n,0);
const unverifiedBatch={...asD1(targetDb),batch:async()=>[{success:false},{success:true}]};
await assert.rejects(()=>restoreVerifiedFixtureTable(unverifiedBatch,bucket,secret,fixtureRun,manifest,{mode:"synthetic-only",table:fixtureTable,expectedRows:2}),/batch unverified/);
assert.equal(targetDb.prepare("SELECT count(*) n FROM synthetic_recovery").get().n,0);
const result=await restoreVerifiedFixtureTable(asD1(targetDb),bucket,secret,fixtureRun,manifest,{mode:"synthetic-only",table:fixtureTable,expectedRows:2});
assert.equal(result.verifiedRows,2);assert.equal(result.fixtureOnly,true);assert.equal(result.documentsRestored,false);
assert.deepEqual(targetDb.prepare("SELECT * FROM synthetic_recovery ORDER BY id").all(),sourceDb.prepare("SELECT * FROM synthetic_recovery ORDER BY id").all());
await assert.rejects(()=>restoreVerifiedFixtureTable(asD1(targetDb),bucket,secret,fixtureRun,manifest,{mode:"synthetic-only",table:fixtureTable,expectedRows:2}),/must be empty/);
sourceDb.close();targetDb.close();
console.log("PASS authenticated encrypted D1 page chain, bounded fixture-only isolated restore, exact row readback and nonempty destination denial");
