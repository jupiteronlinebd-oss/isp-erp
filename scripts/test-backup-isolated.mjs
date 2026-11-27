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
for (const name of ["backup-crypto", "backup-d1-export", "backup-d1-encrypted-pages", "backup-large-documents", "backup-manifest", "backup-d1-verify", "backup-restore-isolated"]) {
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

const {exportLargeCustomerDocument}=await import(modules["backup-large-documents"]);
const {verifyBackupManifest}=await import(modules["backup-manifest"]);
const {verifyAndRestoreDocumentToIsolatedBucket}=await import(modules["backup-restore-isolated"]);
function docBucket() {
 const map=new Map();
 let seq=0;
 const head=key=>map.has(key)?{...map.get(key).meta,size:map.get(key).bytes.length,etag:map.get(key).etag}:null;
 const put=async(key,bytes,opts={})=>{
  if(opts.onlyIf?.get("If-None-Match")==="*"&&map.has(key))return null;
  map.set(key,{bytes:Uint8Array.from(bytes),etag:"etag-"+(++seq),meta:{httpMetadata:opts.httpMetadata??{},customMetadata:opts.customMetadata??{}}});
  return head(key);
 };
 return {map,head:async k=>head(k),put,
 async get(k,opts={}){const obj=map.get(k);if(!obj||opts.onlyIf?.etagMatches&&opts.onlyIf.etagMatches!==obj.etag)return null;
 const bytes=opts.range?obj.bytes.slice(opts.range.offset,opts.range.offset+opts.range.length):obj.bytes;
 return {...head(k),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}},
 async createMultipartUpload(k,opts){const parts=[];return {async uploadPart(n,b){parts.push(Uint8Array.from(b));return {partNumber:n,etag:"part"+n}},async complete(){const joined=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const p of parts){joined.set(p,offset);offset+=p.length}return put(k,joined,opts)},async abort(){}}}};
}
const documents=docBucket(),destination=docBucket();
const documentMeta={httpMetadata:{contentType:"application/octet-stream",cacheExpiry:new Date("2027-01-01T00:00:00.000Z")},customMetadata:{fixture:"yes"}};
const multi=new Uint8Array(4*1024*1024+9);multi[0]=17;multi[multi.length-1]=211;
await documents.put("synthetic/multi.bin",multi,documentMeta);
await documents.put("synthetic/empty.bin",new Uint8Array(0),documentMeta);
const docRun="isolated_document_inventory_001";
const multiRecord=await exportLargeCustomerDocument(documents,bucket,secret,docRun,"synthetic/multi.bin");
const emptyRecord=await exportLargeCustomerDocument(documents,bucket,secret,docRun,"synthetic/empty.bin");
assert.equal(multiRecord.chunks.length,2);assert.equal(emptyRecord.chunks.length,1);
const baseReceipt=await writeVerifiedBackupChunk(bucket,secret,docRun,"backups/"+docRun+"/database/fixture.enc",Uint8Array.of(1));
const docManifest={version:1,runId:docRun,createdAt:new Date().toISOString(),database:[baseReceipt],documents:[...multiRecord.chunks,...emptyRecord.chunks],documentCount:2,tableCount:1,documentInventory:[multiRecord,emptyRecord]};
await assert.rejects(()=>writeBackupManifest(bucket,secret,{...docManifest,documentInventory:[multiRecord,multiRecord]}),/duplicate/);
await assert.rejects(()=>writeBackupManifest(bucket,secret,{...docManifest,documents:multiRecord.chunks}),/chunk mismatch/);
const docManifestReceipt=await writeBackupManifest(bucket,secret,docManifest);
const docVerified=await verifyBackupManifest(bucket,secret,docRun,docManifestReceipt);
assert.equal(docVerified.verifiedObjects,4);
assert.deepEqual(docVerified.manifest.documentInventory.map(r=>r.sourceKey),["synthetic/multi.bin","synthetic/empty.bin"]);
await assert.rejects(()=>verifyAndRestoreDocumentToIsolatedBucket(bucket,destination,secret,docRun,{...multiRecord,chunks:[...multiRecord.chunks].reverse()},"isolated-restore/test"),/chunk identity/);
const multiResult=await verifyAndRestoreDocumentToIsolatedBucket(bucket,destination,secret,docRun,multiRecord,"isolated-restore/test");
const emptyResult=await verifyAndRestoreDocumentToIsolatedBucket(bucket,destination,secret,docRun,emptyRecord,"isolated-restore/test");
assert.equal(multiResult.bytes,multi.length);assert.equal(emptyResult.bytes,0);
assert.deepEqual(destination.map.get(multiResult.restoredKey).bytes,multi);
assert.deepEqual(destination.map.get(emptyResult.restoredKey).meta,documentMeta);
await assert.rejects(()=>verifyAndRestoreDocumentToIsolatedBucket(bucket,destination,secret,docRun,emptyRecord,"isolated-restore/test"),/already exists/);
console.log("PASS encrypted document inventory: exact multi-chunk/empty document metadata and bytes, wrong chunk/duplicate/missing inventory and overwrite denial");

const {archiveNativeD1Snapshot,validateNativeD1Snapshot}=await import(modules["backup-d1-encrypted-pages"]);
const snapshotRun="synthetic_native_snapshot_001";
const dbId="116331bd-531a-4c01-976d-0d2c93bef087",bookmark="00000009-00000000-00005130-cd3aeb99a7291351b90da5105da41fbb";
const host="a".repeat(32)+".r2.cloudflarestorage.com",filename=dbId+"-"+bookmark+".sql",issued=Date.parse("2026-11-27T12:25:08Z");
const signed="https://"+host+"/d1-sqlio-outgoing-prod/"+filename+"?X-Amz-Expires=3600&X-Amz-Date=20261127T122508Z&X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential="+"b".repeat(32)+"%2F20261127%2Fauto%2Fs3%2Faws4_request&X-Amz-SignedHeaders=host&X-Amz-Signature="+"c".repeat(64);
const exported={status:"complete",at_bookmark:bookmark,result:{filename,signed_url:signed}};
const opts={mode:"synthetic-only",databaseId:dbId,bookmark,downloadHost:host};
const payload=new Uint8Array(4*1024*1024+17);payload[0]=80;payload[payload.length-1]=59;
let requests=0;
const fetchFixture=async(url,init)=>{
  requests++;assert.equal(url,signed);assert.equal(init.method,"GET");assert.equal(init.redirect,"manual");assert.equal(init.headers,undefined);
  return new Response(payload,{headers:{"content-length":String(payload.length),"content-type":"application/octet-stream"}});
};
const badUrls=[signed+"&utm_source=chatgpt.com",signed.replace(host,"evil.example"),signed.replace(filename,"other.sql"),signed.replace("X-Amz-SignedHeaders=host","X-Amz-SignedHeaders=host&X-Amz-SignedHeaders=host")];
for(const url of badUrls)await assert.rejects(()=>archiveNativeD1Snapshot(bucket,secret,snapshotRun,{...exported,result:{filename,signed_url:url}},opts,fetchFixture,issued+1000),/signed parameters|scope mismatch/);
await assert.rejects(()=>archiveNativeD1Snapshot(bucket,secret,snapshotRun,exported,{...opts,mode:"live"},fetchFixture,issued+1000),/not authorized/);
await assert.rejects(()=>archiveNativeD1Snapshot(bucket,secret,snapshotRun,exported,opts,fetchFixture,issued+3600000),/expired/);
assert.equal(requests,0);
await assert.rejects(()=>archiveNativeD1Snapshot(bucket,secret,snapshotRun,exported,opts,async()=>new Response(null,{status:302,headers:{location:"https://evil.example"}}),issued+1000),/response unavailable/);
await assert.rejects(()=>archiveNativeD1Snapshot(bucket,secret,snapshotRun,exported,opts,async()=>new Response(Uint8Array.of(1),{headers:{"content-length":"2"}}),issued+1000),/incomplete/);
const native=await archiveNativeD1Snapshot(bucket,secret,snapshotRun,exported,opts,fetchFixture,issued+1000);
assert.equal(native.chunks.length,2);assert.equal(native.plaintextBytes,payload.length);assert.equal(requests,1);
assert.ok(!JSON.stringify(native).includes("X-Amz-"));
assert.throws(()=>validateNativeD1Snapshot({...native,chunks:[...native.chunks].reverse()},snapshotRun),/Invalid native snapshot chunk/);
const nativeManifest={version:1,runId:snapshotRun,createdAt:new Date(issued).toISOString(),database:native.chunks,nativeSnapshot:native,documents:[],documentCount:0,tableCount:1};
await assert.rejects(()=>writeBackupManifest(bucket,secret,{...nativeManifest,database:[native.chunks[0]]}),/inventory mismatch/);
const nativeReceipt=await writeBackupManifest(bucket,secret,nativeManifest);
const nativeVerified=await verifyBackupManifest(bucket,secret,snapshotRun,nativeReceipt);
assert.equal(nativeVerified.verifiedObjects,2);
assert.equal(nativeVerified.verifiedPlaintextBytes,payload.length);
const lastNative=await decryptVerifiedBackupChunk(bucket,secret,snapshotRun,native.chunks[1]);
assert.equal(lastNative[lastNative.length-1],59);
console.log("PASS native D1 signed URL unchanged, scope/expiry/redirect/length denial, encrypted bounded chunk transfer and exact native manifest inventory; no live fetch");
