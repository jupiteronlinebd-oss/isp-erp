// Independent Master Admin release catalog. No deployment or business-data writes.
import {verifySignedReleaseCatalog,compareProductReleaseVersions} from "../../scripts/tenant-installation-preflight.mjs";

const CURRENT="catalog/current.json";
const SIGNATURE="catalog/current.sig";
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const digest=async bytes=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
const encode=new TextEncoder();
const UUID_OR_EMAIL_LIMIT=256;
const safeIdentity=value=>typeof value==="string"&&value.length>0&&value.length<=UUID_OR_EMAIL_LIMIT&&!/[\u0000-\u001f\u007f]/.test(value);
export async function readReleaseCatalogState(db) {
 const row=await db.prepare("SELECT sequence,digest,issued_at,expires_at,payload_json,key_fingerprint FROM saas_release_catalog_admissions ORDER BY sequence DESC LIMIT 1").first();
 if(!row)return null;
 const catalog=JSON.parse(row.payload_json);
 if(catalog.sequence!==row.sequence||catalog.issuedAt!==row.issued_at||catalog.expiresAt!==row.expires_at||!Array.isArray(catalog.releases)||!/^[a-f0-9]{64}$/.test(row.digest)||!/^[a-f0-9]{64}$/.test(row.key_fingerprint)||await digest(encode.encode(row.payload_json))!==row.digest)throw Error("Catalog registry invalid");
 return {sequence:row.sequence,digest:row.digest,issuedAt:row.issued_at,expiresAt:row.expires_at,keyFingerprint:row.key_fingerprint,releases:catalog.releases};
}
async function readFixedObject(bucket,key,max,exact) {
 const object=await bucket.get(key);
 if(!object||!Number.isSafeInteger(object.size)||object.size<=0||object.size>max||(exact!==undefined&&object.size!==exact))throw Error("Missing or invalid signed catalog object");
 const bytes=new Uint8Array(await object.arrayBuffer());
 if(bytes.length!==object.size)throw Error("Incomplete catalog object");
 return bytes;
}
async function pinnedKey(raw) {
 if(typeof raw!=="string"||raw.length>2048)throw Error("Catalog key unavailable");
 const j=JSON.parse(raw);
 if(!j||j.kty!=="EC"||j.crv!=="P-256"||Object.hasOwn(j,"d")||!["x","y"].every(k=>typeof j[k]==="string"&&/^[A-Za-z0-9_-]{43}$/.test(j[k])))throw Error("Invalid pinned public key");
 const publicKey=await crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",x:j.x,y:j.y,ext:true,key_ops:["verify"]},{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 return {publicKey,fingerprint:await digest(encode.encode(JSON.stringify({kty:"EC",crv:"P-256",x:j.x,y:j.y})))};
}
export async function refreshReleaseCatalog(env,actor,now=Math.floor(Date.now()/1000)) {
 // actor, time and bindings originate in the independently authenticated Worker.
 // Browser requests contain only a refresh action; no keys, evidence or payloads.
 const deny=(status,reason)=>({ok:false,status,reason,deployAllowed:false});
 const db=env.CONTROL_DB,bucket=env.RELEASE_CATALOG;
 if(!safeIdentity(actor)||!Number.isSafeInteger(now)||now<0||!db?.batch||typeof bucket?.get!=="function"||!env.RELEASE_CATALOG_PUBLIC_JWK)return deny(503,"catalog-not-configured");
 let previous,verified,key,payload,signature;
 try{
  previous=await readReleaseCatalogState(db);
  key=await pinnedKey(env.RELEASE_CATALOG_PUBLIC_JWK);
  if(previous&&key.fingerprint!==previous.keyFingerprint)return deny(409,"catalog-key-change-requires-review");
  [payload,signature]=await Promise.all([readFixedObject(bucket,CURRENT,262144),readFixedObject(bucket,SIGNATURE,64,64)]);
  verified=await verifySignedReleaseCatalog({payload,signature,publicKey:key.publicKey,now,previous:previous?{sequence:previous.sequence,digest:previous.digest}:{sequence:0,digest:null}});
 }catch{return deny(503,"catalog-read-unavailable")}
 if(!verified.ok)return deny(409,verified.reason);
 if(previous&&verified.catalog.sequence===previous.sequence)return {ok:true,changed:false,sequence:previous.sequence,deployAllowed:false};
 const catalog=verified.catalog,raw=JSON.stringify(catalog),prior=previous?.sequence??0;
 // One D1 transaction. NOT NULL aborts if the sequence changed or a published
 // version has been remapped to different source/artifact/schema bytes.
 // Security-block flags may change in a newer signed catalog; identity may not.
 const insert="INSERT INTO saas_release_catalog_admissions(sequence,digest,issued_at,expires_at,payload_json,signature_hex,key_fingerprint,actor_subject,admitted_at) VALUES((SELECT CASE WHEN COALESCE((SELECT MAX(sequence) FROM saas_release_catalog_admissions),0)=? AND NOT EXISTS(SELECT 1 FROM saas_release_catalog_admissions WHERE key_fingerprint<>?) AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.releases') j JOIN saas_release_artifact_registry a ON a.version=json_extract(j.value,'$.version') WHERE a.source_sha<>json_extract(j.value,'$.sourceSha') OR a.artifact_sha256<>json_extract(j.value,'$.artifactSha256') OR a.schema_min<>json_extract(j.value,'$.schemaMin') OR a.schema_max<>json_extract(j.value,'$.schemaMax')) THEN ? ELSE NULL END),?,?,?,?,?,?,?,?)";
 try{
  await db.batch([
   db.prepare(insert).bind(prior,key.fingerprint,raw,catalog.sequence,verified.digest,catalog.issuedAt,catalog.expiresAt,raw,hex(signature),key.fingerprint,actor,now),
   db.prepare("INSERT INTO saas_release_artifact_registry(version,source_sha,artifact_sha256,schema_min,schema_max,first_sequence) SELECT json_extract(j.value,'$.version'),json_extract(j.value,'$.sourceSha'),json_extract(j.value,'$.artifactSha256'),json_extract(j.value,'$.schemaMin'),json_extract(j.value,'$.schemaMax'),? FROM json_each(?,'$.releases') j WHERE 1 ON CONFLICT(version) DO NOTHING").bind(catalog.sequence,raw)
  ]);
 }catch{return deny(409,"catalog-conflict-or-write-failed")}
 return {ok:true,changed:true,sequence:catalog.sequence,deployAllowed:false};
}
export function releaseCatalogPage(state,configured,escape,now=Math.floor(Date.now()/1000)) {
 const expired=!!state&&state.expiresAt<=now;
 const releases=state?[...state.releases].sort((a,b)=>compareProductReleaseVersions(b.version,a.version)??0):[];
 const rows=releases.map(r=>'<tr><td>'+escape(r.version)+'</td><td>'+escape(r.securityBlocked?"Security blocked":expired?"Catalog expired":"Catalog verified; deployment not approved")+'</td><td>'+escape(r.sourceSha.slice(0,12))+'</td><td>'+escape(r.schemaMin)+' – '+escape(r.schemaMax)+'</td></tr>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>System Update &amp; Recovery</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1050px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin:16px 0}button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:#2357a1;color:white}button:disabled{opacity:.55}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:10px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}a{display:inline-block;padding:8px}h1{margin:0}</style></head><body><header><h1>System Update &amp; Recovery</h1>Independent Master Admin</header><main><a href="/">Back to ISP registry</a><section><h2>Release catalog</h2><p>'+escape(state?"Verified catalog sequence "+state.sequence+(expired?" — expired":""):"No verified release catalog")+'</p><p>Current installed version: not yet connected to provider readback.</p><form method="post" action="/system-update/catalog"><input type="hidden" name="action" value="refresh"><button'+(configured?'':' disabled')+'>Check for Update</button></form><p>Update and rollback remain unavailable until the independently verified deployment controller and recovery tests are complete. Refresh does not change any ISP deployment or data.</p></section><section><h2>Signed release versions</h2><div class="table"><table><thead><tr><th>Version</th><th>Status</th><th>Source</th><th>Schema range</th></tr></thead><tbody>'+(rows||'<tr><td colspan="4">No verified releases.</td></tr>')+'</tbody></table></div></section></main></body></html>';
}
