import { getStaffSession, hasPermission, type AuthEnv } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

const KYC_SCAN_TABLES = { standard: "customer_kyc_documents", extended: "customer_kyc_extended_documents" } as const;
type KycScanSource = keyof typeof KYC_SCAN_TABLES;
type NidKycScan = { id: number; created_at: string; source: KycScanSource };

export async function getLatestNidKycScan(db: D1Database, customerId: number): Promise<NidKycScan | null> {
  // No image or storage key is sent to the profile. A scan may contain either
  // side or both; the original intake doesn't record a dependable side.
  const scans = await Promise.allSettled((Object.keys(KYC_SCAN_TABLES) as KycScanSource[]).map(async source => {
    const row = await db.prepare(`SELECT id,created_at FROM ${KYC_SCAN_TABLES[source]} WHERE customer_id=? AND is_archived=0 AND document_type IN ('nid_old','nid_smart') AND object_key GLOB 'customers/kyc/*' ORDER BY created_at DESC,id DESC LIMIT 1`)
      .bind(customerId).first<Omit<NidKycScan,"source">>();
    return row ? {...row,source} : null;
  }));
  const rows = scans.flatMap(scan=>scan.status==="fulfilled"&&scan.value?[scan.value]:[]);
  rows.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||b.id-a.id||a.source.localeCompare(b.source));
  if (!rows.length && scans.some(scan=>scan.status==="rejected")) throw new Error("KYC scan status unavailable.");
  return rows[0]??null;
}

export async function servePrivateKycScan(env: Env & AuthEnv & {CUSTOMER_DOCUMENTS?:R2Bucket}, request: Request, rawDocumentId: string | undefined, source: KycScanSource) {
  if(request.method!=="GET") throw new Response("Method not allowed",{status:405});
  const documentId=Number(rawDocumentId);
  if(!Number.isSafeInteger(documentId)||documentId<=0) throw new Response("Document not found",{status:404});
  const actor=await getStaffSession(env,request);
  if(!actor) throw new Response("Authentication required",{status:401});
  if(!hasPermission(actor,"customers.view")||!hasPermission(actor,"customers.nid.view")) throw new Response("KYC view permission required",{status:403});
  const admin=actor.role==="admin"||actor.role==="super_admin";
  const doc=await (async()=>{
    try {
      const query=env.DB.prepare(`SELECT d.id,d.customer_id,d.object_key,d.document_type FROM ${KYC_SCAN_TABLES[source]} d JOIN customers c ON c.id=d.customer_id WHERE d.id=? AND d.is_archived=0 AND c.archived_at IS NULL`+(admin?"":` AND ${STAFF_CUSTOMER_SCOPE_SQL}`));
      return await (admin?query.bind(documentId):query.bind(documentId,actor.staffId)).first<{id:number;customer_id:number;object_key:string;document_type:string}>();
    } catch { throw new Response("KYC document storage unavailable",{status:503}); }
  })();
  if(!doc?.object_key?.startsWith("customers/kyc/")) throw new Response("Document not found",{status:404});
  if(!env.CUSTOMER_DOCUMENTS) throw new Response("Private document storage unavailable",{status:503});
  // No document bytes leave private storage when auditing is unavailable.
  try {
    const audit=await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)")
      .bind(actor.staffId,"customer.kyc.document.view","customers","customer",String(doc.customer_id),
        JSON.stringify({document_id:doc.id,document_type:doc.document_type,source})).run();
    if(!audit.success) throw new Error("KYC access was not audited.");
  } catch { throw new Response("Document access audit is unavailable",{status:503}); }
  const object=await env.CUSTOMER_DOCUMENTS.get(doc.object_key);
  if(!object) throw new Response("Document was not found in private storage",{status:404});
  return new Response(object.body,{headers:{
    "Content-Type":"image/webp",
    "Content-Disposition":`inline; filename="customer-kyc-${doc.id}.webp"`,
    "Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff",
    "Referrer-Policy":"no-referrer"
  }});
}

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

export type ContactCardType="visiting"|"company";
type ContactCardInput={file:File;type:ContactCardType;company:string|null;title:string|null};
export type PreparedContactCard=Omit<ContactCardInput,"file">&{id:string;objectKey:string;staffId:number};
type ContactCardListItem={card_id:string;card_type:ContactCardType;company_name:string|null;job_title:string|null;created_at:string};
export const CONTACT_CARD_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function contactCardStorageReady(db:D1Database){
 try {return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_contact_cards'").first());}
 catch{return false;}
}

export async function readContactCardUpload(db:D1Database,form:FormData,allowed:boolean,bucket?:R2Bucket):Promise<ContactCardInput|null>{
 const file=form.get("contact_card_image");
 if(!file||(file instanceof File&&file.size===0))return null;
 if(!allowed)throw new Error("Private customer document permission required.");
 if(!(file instanceof File)||file.type!=="image/webp"||file.size>512*1024)throw new Error("Card photo must be a prepared WebP image, 512 KB or smaller.");
 await validateCustomerImageUploads([file]);
 const type=form.get("contact_card_type");
 if(type!=="visiting"&&type!=="company")throw new Error("Choose the card type before saving.");
 const field=(key:string,max:number)=>{
  const value=form.get(key);
  if(value===null)return null;
  if(typeof value!=="string"||value.length>max||/[\x00-\x1f\x7f]/.test(value))throw new Error("Review the company and job title before saving the card.");
  return value.trim()||null;
 };
 if(!bucket||!await contactCardStorageReady(db))throw new Error("Private contact card storage is unavailable. Existing documents were not changed.");
 return {file,type,company:field("contact_card_company",150),title:field("contact_card_title",100)};
}

export async function uploadContactCard(bucket:R2Bucket,input:ContactCardInput,staffId:number):Promise<PreparedContactCard>{
 const id=crypto.randomUUID(),objectKey="customers/contact-cards/"+id+".webp";
 await bucket.put(objectKey,input.file.stream(),{httpMetadata:{contentType:"image/webp",cacheControl:"private, no-store"}});
 return {id,objectKey,type:input.type,company:input.company,title:input.title,staffId};
}

/** Immediately after the guarded customer write. WITHOUT ROWID preserves the
 * original INSERT id for the existing form and first-invoice statements. */
export function insertContactCardAfterCustomerWrite(db:D1Database,card:PreparedContactCard,customerId:number|null){
 return db.prepare("INSERT INTO customer_contact_cards(customer_id,card_id,card_type,object_key,company_name,job_title,uploaded_by_staff_id) SELECT COALESCE(?,last_insert_rowid()),?,?,?,?,?,? WHERE changes()=1")
  .bind(customerId,card.id,card.type,card.objectKey,card.company,card.title,card.staffId);
}

export async function listContactCards(db:D1Database,customerId:number){
 const result=await db.prepare("SELECT card_id,card_type,company_name,job_title,created_at FROM customer_contact_cards WHERE customer_id=? ORDER BY created_at DESC,card_id DESC LIMIT 50")
   .bind(customerId).all<ContactCardListItem>();
 return result.results??[];
}

export async function getSavedContactCard(db:D1Database,customerId:number,cardId:string){
 return db.prepare("SELECT object_key FROM customer_contact_cards WHERE customer_id=? AND card_id=?")
  .bind(customerId,cardId).first<{object_key:string}>();
}
