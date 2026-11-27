import { writeVerifiedBackupChunk, decryptVerifiedBackupChunk, type BackupObjectReceipt } from "./backup-crypto";
import { exportD1TablePage, type D1ExportPage } from "./backup-d1-export";

/**
 * Exports a single bounded D1 page as an encrypted, read-back-verified R2
 * object. The coordinator must persist the receipt + cursor atomically and
 * establish a consistent snapshot across pages before publishing a manifest.
 *
 * Unsupported binary values fail closed rather than silently corrupting data.
 */
export type EncryptedD1Page = {
  table: string;
  offset: number;
  nextOffset: number | null;
  rowCount: number;
  receipt: BackupObjectReceipt;
};

function validCell(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value) &&
     (!Number.isInteger(value) || Number.isSafeInteger(value)));
}

function canonicalPage(page: D1ExportPage): Uint8Array {
  for (const row of page.rows) {
    for (const column of page.columns) {
      const value = row[column];
      if (!validCell(value)) throw new Error("Unsupported or unsafe D1 value requires lossless encoding");
    }
  }
  return new TextEncoder().encode(JSON.stringify({
    version: 1, table: page.table, columns: page.columns,
    offset: page.offset, nextOffset: page.nextOffset, rows: page.rows,
  }));
}

export async function exportEncryptedD1Page(
  db: D1Database,
  backups: R2Bucket,
  secret: string,
  runId: string,
  table: string,
  offset: number,
  limit = 100,
): Promise<EncryptedD1Page> {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(runId)) throw new Error("Invalid backup run identifier");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error("Invalid table identifier");
  const page = await exportD1TablePage(db, table, offset, limit);
  const payload = canonicalPage(page);
  if (payload.byteLength > 4 * 1024 * 1024) {
    throw new Error("D1 page exceeds encrypted chunk size; retry with a smaller limit");
  }
  const key = "backups/" + runId + "/database/" + table + "/" +
    String(offset).padStart(14, "0") + ".enc";
  const receipt = await writeVerifiedBackupChunk(backups, secret, runId, key, payload);
  return { table, offset, nextOffset: page.nextOffset, rowCount: page.rows.length, receipt };
}

/** Authenticate and decode one existing archive page. No destination writes. */
export async function readVerifiedD1Page(
  backups: R2Bucket, secret: string, runId: string, receipt: BackupObjectReceipt,
  table: string, offset: number,
): Promise<D1ExportPage> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table) || !Number.isSafeInteger(offset) || offset < 0 ||
      receipt?.key !== "backups/" + runId + "/database/" + table + "/" + String(offset).padStart(14, "0") + ".enc") {
    throw new Error("D1 page receipt identity mismatch");
  }
  const bytes = await decryptVerifiedBackupChunk(backups, secret, runId, receipt);
  const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const exact = (obj: any, keys: string[]) => obj !== null && typeof obj === "object" &&
    !Array.isArray(obj) && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
  if (!exact(value, ["version", "table", "columns", "offset", "nextOffset", "rows"]) ||
      value.version !== 1 || value.table !== table || value.offset !== offset ||
      !Array.isArray(value.columns) || value.columns.length < 1 || value.columns.length > 100 ||
      value.columns.some((c: unknown) => typeof c !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(c)) ||
      new Set(value.columns).size !== value.columns.length || !Array.isArray(value.rows) || value.rows.length > 500 ||
      !(value.nextOffset === null || (value.rows.length > 0 &&
        Number.isSafeInteger(value.nextOffset) && value.nextOffset === offset + value.rows.length))) {
    throw new Error("Invalid authenticated D1 page");
  }
  for (const row of value.rows) {
    if (!exact(row, value.columns) || value.columns.some((c: string) => !validCell(row[c]))) {
      throw new Error("Invalid or unsafe authenticated D1 row");
    }
  }
  return { table, columns: value.columns, rows: value.rows, offset, nextOffset: value.nextOffset };
}

/** Bounded native snapshot transfer for isolated rehearsal only.
 * The provider-signed URL is a credential. Validate its scope, but pass the
 * original string unchanged; never log, store or render the URL.
 */
export type NativeD1Snapshot = {databaseId: string; bookmark: string; filename: string; plaintextBytes: number; chunks: BackupObjectReceipt[]};
export type NativeExportResult = {status: string; at_bookmark: string; result?: {filename: string; signed_url: string}};
export type NativeTransferScope = {mode: "synthetic-only"; databaseId: string; bookmark: string; downloadHost: string};
const NATIVE_CHUNK_BYTES = 4 * 1024 * 1024;
const NATIVE_MAX_BYTES = 64 * 1024 * 1024;
const nativeUuid = (v: unknown) => typeof v==="string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const nativeBookmark = (v: unknown) => typeof v==="string" && /^[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{32}$/.test(v);
const nativeKey = (runId: string,index: number) => "backups/"+runId+"/database/native-snapshot/"+String(index).padStart(8,"0")+".enc";

export function validateNativeD1Snapshot(snapshot: NativeD1Snapshot,runId: string): void {
  if (!snapshot || !/^[a-zA-Z0-9_-]{8,128}$/.test(runId) ||
      !nativeUuid(snapshot.databaseId) || !nativeBookmark(snapshot.bookmark) ||
      snapshot.filename!==snapshot.databaseId+"-"+snapshot.bookmark+".sql" ||
      !Number.isSafeInteger(snapshot.plaintextBytes)||snapshot.plaintextBytes<1||snapshot.plaintextBytes>NATIVE_MAX_BYTES||
      !Array.isArray(snapshot.chunks)||snapshot.chunks.length!==Math.ceil(snapshot.plaintextBytes/NATIVE_CHUNK_BYTES)) {
    throw new Error("Invalid native snapshot inventory");
  }
  for(let i=0;i<snapshot.chunks.length;i++){
    const c=snapshot.chunks[i],len=Math.min(NATIVE_CHUNK_BYTES,snapshot.plaintextBytes-i*NATIVE_CHUNK_BYTES);
    if(!c||c.key!==nativeKey(runId,i)||c.plaintextBytes!==len||c.ciphertextBytes!==len+28||
       c.format!=="jupiterbd-backup-chunk-v1"||!/^[a-f0-9]{64}$/.test(c.sha256))throw new Error("Invalid native snapshot chunk");
  }
}

export async function archiveNativeD1Snapshot(
  backups: R2Bucket, secret: string, runId: string, exported: NativeExportResult,
  options: NativeTransferScope, request: typeof fetch=fetch, now=Date.now(),
): Promise<NativeD1Snapshot> {
  const o=options, raw=exported?.result?.signed_url, filename=exported?.result?.filename;
  if(o?.mode!=="synthetic-only"||!nativeUuid(o.databaseId)||!nativeBookmark(o.bookmark)||
     !/^[a-zA-Z0-9_-]{8,128}$/.test(runId)||!/^[a-fA-F0-9]{64}$/.test(secret)||
     typeof o.downloadHost!=="string"||!/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(o.downloadHost)||
     exported?.status!=="complete"||exported.at_bookmark!==o.bookmark||
     filename!==o.databaseId+"-"+o.bookmark+".sql"||typeof raw!=="string"||raw.length>4096||!Number.isFinite(now)) {
    throw new Error("Native snapshot transfer is not authorized or ready");
  }
  let u: URL;
  try {u=new URL(raw)} catch {throw new Error("Invalid native snapshot URL")}
  const path="/d1-sqlio-outgoing-prod/"+filename;
  if(u.protocol!=="https:"||u.hostname!==o.downloadHost||u.port||u.username||u.password||u.hash||
     u.pathname!==path||!raw.startsWith("https://"+o.downloadHost+path+"?"))throw new Error("Native snapshot URL scope mismatch");
  const fields=["X-Amz-Expires","X-Amz-Date","X-Amz-Algorithm","X-Amz-Credential","X-Amz-SignedHeaders","X-Amz-Signature"];
  let fieldCount=0;
  u.searchParams.forEach(()=>fieldCount++);
  if(fieldCount!==fields.length||fields.some(k=>u.searchParams.getAll(k).length!==1)||
     u.searchParams.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||u.searchParams.get("X-Amz-SignedHeaders")!=="host"||
     !/^[a-f0-9]{64}$/.test(u.searchParams.get("X-Amz-Signature")||""))throw new Error("Invalid native snapshot signed parameters");
  const stamp=u.searchParams.get("X-Amz-Date")||"",expiryRaw=u.searchParams.get("X-Amz-Expires")||"";
  const expiry=Number(expiryRaw);
  if(!/^\d{8}T\d{6}Z$/.test(stamp)||!/^[1-9]\d{0,3}$/.test(expiryRaw)||expiry>3600||
     !new RegExp("^[a-f0-9]{32}/"+stamp.slice(0,8)+"/auto/s3/aws4_request$").test(u.searchParams.get("X-Amz-Credential")||"")) {
    throw new Error("Invalid native snapshot signing time");
  }
  const issued=Date.parse(stamp.slice(0,4)+"-"+stamp.slice(4,6)+"-"+stamp.slice(6,8)+"T"+stamp.slice(9,11)+":"+stamp.slice(11,13)+":"+stamp.slice(13,15)+"Z");
  if(!Number.isFinite(issued)||issued>now+60000||now>=issued+expiry*1000||
     new Date(issued).toISOString().replace(/[-:]/g,"").replace(".000","")!==stamp)throw new Error("Native snapshot URL expired or invalid");
  // No Authorization header and no redirect. Do not reconstruct the URL.
  let response: Response;
  try {response=await request(raw,{method:"GET",redirect:"manual",signal:AbortSignal.timeout(60000)})}
  catch {throw new Error("Native snapshot download unavailable")}
  const lengthRaw=response.headers.get("content-length")||"",length=Number(lengthRaw);
  const encoding=response.headers.get("content-encoding");
  if(response.status!==200||!response.body||!/^[1-9]\d{0,8}$/.test(lengthRaw)||
     !Number.isSafeInteger(length)||length>NATIVE_MAX_BYTES||response.headers.has("content-range")||
     (encoding!==null&&encoding.toLowerCase()!=="identity")) {
    try{await response.body?.cancel()}catch{}
    throw new Error("Native snapshot response unavailable or exceeds bounded transfer");
  }
  const reader=response.body.getReader(),chunks: BackupObjectReceipt[]=[];
  let buffered=new Uint8Array(NATIVE_CHUNK_BYTES),used=0,total=0;
  const flush=async()=>{
    if(!used)return;
    chunks.push(await writeVerifiedBackupChunk(backups,secret,runId,nativeKey(runId,chunks.length),buffered.subarray(0,used)));
    buffered=new Uint8Array(NATIVE_CHUNK_BYTES);used=0;
  };
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if(!(value instanceof Uint8Array)||total+value.length>length)throw new Error("Native snapshot length mismatch");
      total+=value.length;
      for(let offset=0;offset<value.length;){
        const n=Math.min(NATIVE_CHUNK_BYTES-used,value.length-offset);
        buffered.set(value.subarray(offset,offset+n),used);used+=n;offset+=n;
        if(used===NATIVE_CHUNK_BYTES)await flush();
      }
    }
    if(total!==length)throw new Error("Native snapshot length mismatch");
    await flush();
    const snapshot={databaseId:o.databaseId,bookmark:o.bookmark,filename,plaintextBytes:total,chunks};
    validateNativeD1Snapshot(snapshot,runId);
    return snapshot;
  }catch{
    // Partial encrypted chunks may remain; no completed descriptor or manifest.
    try{await reader.cancel()}catch{}
    throw new Error("Native snapshot transfer incomplete; reconcile the unique run before retry");
  }finally{reader.releaseLock()}
}
