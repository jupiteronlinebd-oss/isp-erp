import { createCipheriv, randomBytes } from "node:crypto";

const accountId=process.env.CLOUDFLARE_ACCOUNT_ID;
const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
const token=process.env.CLOUDFLARE_API_TOKEN;
const secret=process.env.NID_ENCRYPTION_KEY;
if(!accountId||!token) throw new Error("Missing Cloudflare D1 credentials.");
if(!secret||!/^[0-9a-f]{64}$/i.test(secret)) throw new Error("NID_ENCRYPTION_KEY GitHub secret must be a 64-character hex key.");
if (!databaseId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(databaseId)) throw new Error("Set CLOUDFLARE_D1_DATABASE_ID to the target installation database UUID.");
const endpoint=`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
async function query(sql,params=[]){
 const response=await fetch(endpoint,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({sql,params})});
 const payload=await response.json();
 if(!response.ok||!payload.success) throw new Error(`D1 query failed (${response.status}): ${JSON.stringify(payload.errors??payload)}`);
 return payload.result?.[0]?.results??[];
}
function encrypt(value){
 const iv=randomBytes(12);
 const cipher=createCipheriv("aes-256-gcm",Buffer.from(secret,"hex"),iv);
 cipher.setAAD(Buffer.from("jupiterbd:customer-nid:v1"));
 const ciphertext=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
 return "v1."+iv.toString("hex")+"."+Buffer.concat([ciphertext,cipher.getAuthTag()]).toString("hex");
}
const columns=await query("PRAGMA table_info(customers)");
const names=new Set(columns.map(x=>x.name));
if(!names.has("nid_number")||!names.has("nid_number_ciphertext")) throw new Error("NID columns missing; apply migration 0020 first.");
const rows=await query("SELECT id,nid_number FROM customers WHERE nid_number IS NOT NULL AND trim(nid_number)<>'' AND nid_number_ciphertext IS NULL");
console.log(`Encrypting ${rows.length} legacy NID values.`);
for(const row of rows){
 const ciphertext=encrypt(String(row.nid_number));
 await query("UPDATE customers SET nid_number_ciphertext=?,nid_number=NULL WHERE id=? AND nid_number_ciphertext IS NULL",[ciphertext,row.id]);
}
const remaining=await query("SELECT COUNT(*) AS total FROM customers WHERE nid_number IS NOT NULL AND trim(nid_number)<>''");
const total=Number(remaining[0]?.total||0);
if(total!==0) throw new Error(`NID backfill verification failed: ${total} plaintext values remain.`);
const invalid=await query("SELECT COUNT(*) AS total FROM customers WHERE nid_number_ciphertext IS NOT NULL AND nid_number IS NOT NULL AND trim(nid_number)<>''");
if(Number(invalid[0]?.total||0)!==0) throw new Error("Some customers still contain both plaintext and encrypted NID.");
console.log("NID encryption backfill verified: no non-empty plaintext NID values remain.");
