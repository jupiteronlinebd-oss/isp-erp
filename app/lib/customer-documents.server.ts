/**
 * The original customers.nid_photo_key remains the current front/legacy image.
 * NID backs reuse the existing append-only document history, with the valid
 * document_kind='nid' family and a reserved, server-generated '-nid-back' key
 * suffix. The newest matching history id is current; earlier versions remain
 * private and retained. No schema change or existing object rewrite is needed.
 */
export async function getLatestNidBackDocument(db: D1Database, customerId: number) {
  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new Error("Invalid customer ID.");
  return db.prepare("SELECT id,object_key,replaced_at FROM customer_document_history WHERE customer_id=? AND document_kind='nid' AND object_key GLOB 'customers/*-nid-back' ORDER BY id DESC LIMIT 1")
    .bind(customerId).first<{ id: number; object_key: string; replaced_at: string }>();
}

/** Validate the complete selection before the caller uploads any private file. */
export async function validateCustomerImageUploads(files: unknown[]): Promise<void> {
  for (const file of files) {
    if (!(file instanceof File) || file.size === 0) continue;
    if (file.size > 5 * 1024 * 1024) throw new Error("Each customer image must be 5 MB or smaller.");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Only JPG, PNG or WebP images are allowed.");
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
    const webp = bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70
      && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80;
    if (!(file.type === "image/jpeg" ? jpeg : file.type === "image/png" ? png : webp)) {
      throw new Error("The selected image contents do not match its JPG, PNG or WebP file type.");
    }
  }
}

/** Each insert adds a new current back version without replacing a saved row. */
export function nidBackHistoryStatement(db: D1Database, customerId: number, objectKey: string, staffId: number): D1PreparedStatement {
  if (!Number.isSafeInteger(customerId) || customerId <= 0 || !Number.isSafeInteger(staffId) || staffId <= 0) {
    throw new Error("Invalid customer or staff ID for the NID back document.");
  }
  const key = /^customers\/(pending|[1-9]\d*)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-nid-back$/.exec(objectKey);
  if (!key || (key[1] !== "pending" && key[1] !== String(customerId))) throw new Error("Invalid private NID back document key.");
  return db.prepare("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(?,'nid',?,?)")
    .bind(customerId, objectKey, staffId);
}

/** Replace the canonical private profile photo, never an identity document. */
export async function saveClientProfilePhoto(db:D1Database,bucket:R2Bucket,customerId:number,file:File):Promise<boolean>{
 if(!Number.isSafeInteger(customerId)||customerId<=0||!(file instanceof File)||!file.size)return false;
 await validateCustomerImageUploads([file]);
 const own=await db.prepare("SELECT customer_photo_key FROM customers WHERE id=?").bind(customerId).first<{customer_photo_key:string|null}>();
 if(!own)return false;
 const previous=own.customer_photo_key??null;
 const key=`customers/${customerId}/${crypto.randomUUID()}-photo`;
 await bucket.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:file.type}});
 const statements=[
  db.prepare("UPDATE customers SET customer_photo_key=? WHERE id=? AND customer_photo_key IS ?").bind(key,customerId,previous),
  db.prepare("INSERT INTO customer_audit_logs(customer_id,action,changes_json) SELECT id,'profile_photo_updated',? FROM customers WHERE id=? AND customer_photo_key=?").bind(JSON.stringify({actor:"customer"}),customerId,key),
 ];
 if(previous)statements.push(db.prepare("INSERT OR IGNORE INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) SELECT id,'photo',?,NULL FROM customers WHERE id=? AND customer_photo_key=?").bind(previous,customerId,key));
 // An ambiguous database error may have committed. Do not delete a possibly referenced object.
 const result=await db.batch(statements);
 if(Number(result[0]?.meta?.changes||0)===1)return true;
 await bucket.delete(key).catch(()=>{});
 return false;
}
