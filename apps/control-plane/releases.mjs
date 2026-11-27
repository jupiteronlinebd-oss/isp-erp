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

export async function readReleasePolicy(db) {
 const row=await db.prepare("SELECT revision,auto_update,auto_rollback,channel FROM saas_release_policy_revisions ORDER BY revision DESC LIMIT 1").first();
 if(!row||!Number.isSafeInteger(row.revision)||row.revision<1||![0,1].includes(row.auto_update)||![0,1].includes(row.auto_rollback)||row.channel!=="stable")throw Error("Release policy unavailable");
 return {revision:row.revision,autoUpdate:row.auto_update===1,autoRollback:row.auto_rollback===1,channel:"stable"};
}
export async function saveReleasePolicy(db,form,actor) {
 const fields=["revision","auto_update","auto_rollback"];
 const raw=form.get("revision"),revision=Number(raw),update=form.get("auto_update"),rollback=form.get("auto_rollback");
 if(!safeIdentity(actor)||[...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1)||typeof raw!=="string"||!/^[1-9]\d*$/.test(raw)||!Number.isSafeInteger(revision)||String(revision)!==raw||revision>=Number.MAX_SAFE_INTEGER||!["0","1"].includes(update)||!["0","1"].includes(rollback))return {ok:false,status:400,reason:"invalid-policy"};
 try {
  const old=await readReleasePolicy(db);
  if(old.revision!==revision)return {ok:false,status:409,reason:"stale-policy"};
  if(old.autoUpdate===(update==="1")&&old.autoRollback===(rollback==="1"))return {ok:true,changed:false};
  await db.batch([db.prepare("INSERT INTO saas_release_policy_revisions(revision,auto_update,auto_rollback,channel,actor_subject) VALUES((SELECT CASE WHEN MAX(revision)=? THEN ? ELSE 0 END FROM saas_release_policy_revisions),?,?,'stable',?)").bind(revision,revision+1,Number(update),Number(rollback),actor)]);
  return {ok:true,changed:true};
 }catch{return {ok:false,status:409,reason:"policy-conflict-or-unavailable"}}
}
function releasePolicySection(policy,escape) {
 const options=on=>'<option value="1"'+(on?" selected":"")+'>ON</option><option value="0"'+(!on?" selected":"")+'>OFF</option>';
 return '<section><h2>Automatic release policy</h2><p>Auto Update: '+(policy.autoUpdate?"ON requested":"OFF")+' · Auto Rollback: '+(policy.autoRollback?"ON requested":"OFF")+'</p><p>Channel: Stable only. Effective automatic deployment: NOT ACTIVE — controller verification required.</p><form method="post" action="/system-update/policy"><input type="hidden" name="revision" value="'+escape(policy.revision)+'"><p><label>Auto Update <select name="auto_update">'+options(policy.autoUpdate)+'</select></label></p><p><label>Auto Rollback <select name="auto_rollback">'+options(policy.autoRollback)+'</select></label></p><button type="submit">Save automatic policy</button></form><p>Policy changes do not deploy a release, restore a database, or change a network device. Stable releases require independently verified approval, backups, compatibility, stage checks and recovery before rollout.</p></section>';
}

function validateFeaturePreviewReceipt(receipt,catalog,release,targets,masterOrigin,now){
 const exact=(v,keys)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
 const hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
 const id=v=>typeof v==="string"&&v.length===36&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
 const slug=v=>typeof v==="string"&&v.length<=63&&/^stage-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(v)&&!/\s/.test(v);
 const canonicalStageOrigin=value=>{
  if(typeof value!=="string"||value.length>253||!value.startsWith("https://")||value===masterOrigin)return false;
  const host=value.slice(8),labels=host.split(".");
  return labels.length>=3&&slug(labels[0])&&labels.every(l=>l.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l)&&!/\s/.test(l))&&/^[a-z]{2,63}$/.test(labels.at(-1))&&!host.endsWith(".workers.dev")&&!host.endsWith(".pages.dev");
 };
 const note=v=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=200&&!/[\u0000-\u001f\u007f]/.test(v);
 if(!exact(receipt,["product","schemaVersion","catalogDigest","version","sourceSha","artifactSha256","previewWorker","previewOrigin","previewDeploymentId","issuedAt","expiresAt","changedModules","summary"])||receipt.product!=="jupiterbd-erp-feature-preview"||receipt.schemaVersion!==1)return false;
 if(!catalog||!release||release.securityBlocked!==false||!hex(receipt.catalogDigest,64)||receipt.catalogDigest!==catalog.digest||receipt.version!==release.version||!hex(receipt.sourceSha,40)||receipt.sourceSha!==release.sourceSha||!hex(receipt.artifactSha256,64)||receipt.artifactSha256!==release.artifactSha256)return false;
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(receipt.issuedAt)||!Number.isSafeInteger(receipt.expiresAt)||!Number.isSafeInteger(catalog.expiresAt)||receipt.issuedAt<0||receipt.issuedAt>now||receipt.expiresAt<=now||receipt.expiresAt-receipt.issuedAt>86400||receipt.expiresAt>catalog.expiresAt)return false;
 if(!slug(receipt.previewWorker)||!canonicalStageOrigin(receipt.previewOrigin)||!id(receipt.previewDeploymentId)||!Array.isArray(targets)||!targets.some(t=>exact(t,["worker","origin"])&&t.worker===receipt.previewWorker&&t.origin===receipt.previewOrigin))return false;
 return note(receipt.summary)&&Array.isArray(receipt.changedModules)&&receipt.changedModules.length>=1&&receipt.changedModules.length<=20&&receipt.changedModules.every(note)&&new Set(receipt.changedModules).size===receipt.changedModules.length;
}

export async function readFeaturePreview(env,version,now=Math.floor(Date.now()/1000)){
 const deny=(status,reason)=>({ok:false,status,reason,deployAllowed:false});
 if(compareProductReleaseVersions(version,version)!==0)return deny(400,"invalid-version");
 if(!env.CONTROL_DB||!env.RELEASE_CATALOG||!env.RELEASE_CATALOG_PUBLIC_JWK||typeof env.RELEASE_PREVIEW_TARGETS!=="string"||env.RELEASE_PREVIEW_TARGETS.length>8192)return deny(503,"preview-not-configured");
 try{
  const catalog=await readReleaseCatalogState(env.CONTROL_DB);
  const release=catalog?.releases.find(r=>r.version===version);
  if(!catalog||catalog.expiresAt<=now||!release||release.securityBlocked!==false)return deny(409,"release-not-current-or-safe");
  const key=await pinnedKey(env.RELEASE_CATALOG_PUBLIC_JWK);
  if(key.fingerprint!==catalog.keyFingerprint)return deny(409,"catalog-key-change-requires-review");
  const targets=JSON.parse(env.RELEASE_PREVIEW_TARGETS);
  if(!Array.isArray(targets)||targets.length===0||targets.length>32)return deny(503,"preview-targets-not-configured");
  const path="previews/"+release.artifactSha256;
  const [payload,signature]=await Promise.all([readFixedObject(env.RELEASE_CATALOG,path+".json",16384),readFixedObject(env.RELEASE_CATALOG,path+".sig",64,64)]);
  if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key.publicKey,signature,payload))return deny(409,"preview-signature-invalid");
  const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(payload),receipt=JSON.parse(raw);
  if(JSON.stringify(receipt)!==raw||!validateFeaturePreviewReceipt(receipt,catalog,release,targets,env.MASTER_ORIGIN,now))return deny(409,"preview-receipt-mismatch");
  const receiptDigest=await digest(payload);
  const row=await env.CONTROL_DB.prepare("SELECT revision,decision,receipt_digest FROM saas_feature_preview_reviews WHERE catalog_digest=? AND version=? ORDER BY revision DESC LIMIT 1").bind(catalog.digest,version).first();
  return {ok:true,catalog,receipt,receiptDigest,raw,signatureHex:hex(signature),revision:row?.revision??0,decision:row?.receipt_digest===receiptDigest?row.decision:null,deployAllowed:false};
 }catch{return deny(503,"preview-evidence-unavailable")}
}
export async function saveFeaturePreviewReview(env,form,actor,now=Math.floor(Date.now()/1000)){
 const deny=(status,reason)=>({ok:false,status,reason,deployAllowed:false});
 const fields=["version","catalog_digest","receipt_digest","revision","decision","confirmation"];
 if(!safeIdentity(actor)||[...form.keys()].length!==fields.length||fields.some(k=>form.getAll(k).length!==1))return deny(400,"invalid-preview-review");
 const version=form.get("version"),catalogDigest=form.get("catalog_digest"),receiptDigest=form.get("receipt_digest"),rawRevision=form.get("revision"),revision=Number(rawRevision),decision=form.get("decision");
 if(!["approved","rejected"].includes(decision)||form.get("confirmation")!=="reviewed"||!Number.isSafeInteger(revision)||revision<0||revision>=Number.MAX_SAFE_INTEGER||String(revision)!==rawRevision)return deny(400,"invalid-preview-review");
 const current=await readFeaturePreview(env,version,now);
 if(!current.ok)return current;
 if(catalogDigest!==current.catalog.digest||receiptDigest!==current.receiptDigest||revision!==current.revision)return deny(409,"preview-review-stale");
 const sql="INSERT INTO saas_feature_preview_reviews(catalog_digest,version,revision,receipt_digest,receipt_json,signature_hex,decision,actor_subject,reviewed_at) VALUES(?,?,(SELECT CASE WHEN (SELECT digest FROM saas_release_catalog_admissions ORDER BY sequence DESC LIMIT 1)=? AND (SELECT expires_at FROM saas_release_catalog_admissions WHERE digest=?)>? AND COALESCE((SELECT MAX(revision) FROM saas_feature_preview_reviews WHERE catalog_digest=? AND version=?),0)=? THEN ? ELSE 0 END),?,?,?,?,?,?)";
 try{
  await env.CONTROL_DB.batch([env.CONTROL_DB.prepare(sql).bind(catalogDigest,version,catalogDigest,catalogDigest,now,catalogDigest,version,revision,revision+1,receiptDigest,current.raw,current.signatureHex,decision,actor,now)]);
  return {ok:true,deployAllowed:false};
 }catch{return deny(409,"preview-review-conflict")}
}
export function featurePreviewPage(state,escape){
 const p=state.receipt;
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Feature preview review</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{max-width:850px;margin:24px auto;padding:16px}section{border:1px solid currentColor;border-radius:10px;padding:16px;margin:16px 0}button,select{font:inherit;padding:8px}a{overflow-wrap:anywhere}label{display:block;margin:12px 0}</style></head><body><a href="/system-update">Back to System Update</a><h1>Feature Preview · '+escape(p.version)+'</h1><section><h2>What is changing</h2><p>'+escape(p.summary)+'</p><ul>'+p.changedModules.map(m=>'<li>'+escape(m)+'</li>').join("")+'</ul><p>Source: '+escape(p.sourceSha)+'</p><p>Artifact: '+escape(p.artifactSha256)+'</p><p>Signed stage descriptor: '+escape(p.previewDeploymentId)+'</p><p><a target="_blank" rel="noopener noreferrer" href="'+escape(p.previewOrigin)+'/">Open isolated stage preview</a></p><p>The signed descriptor is not independent proof of stage isolation or live health. Verify the preview before approving this exact artifact.</p></section><section><h2>Owner review</h2><p>Decision: '+escape(state.decision||"Awaiting review")+'</p><form method="post" action="/system-update/preview"><input type="hidden" name="version" value="'+escape(p.version)+'"><input type="hidden" name="catalog_digest" value="'+escape(state.catalog.digest)+'"><input type="hidden" name="receipt_digest" value="'+escape(state.receiptDigest)+'"><input type="hidden" name="revision" value="'+escape(state.revision)+'"><label><input type="checkbox" name="confirmation" value="reviewed" required> I reviewed the exact preview and understand that this records a decision only.</label><label>Decision <select name="decision"><option value="rejected">Reject / request changes</option><option value="approved">Approve feature preview</option></select></label><button type="submit">Save review decision</button></form><p>Update execution remains unavailable until the independent provider controller, staging and rollback are verified.</p></section></body></html>';
}

export function releaseCatalogPage(state,configured,escape,policy,now=Math.floor(Date.now()/1000)) {
 const expired=!!state&&state.expiresAt<=now;
 const releases=state?[...state.releases].sort((a,b)=>compareProductReleaseVersions(b.version,a.version)??0):[];
 const rows=releases.map(r=>'<tr><td>'+escape(r.version)+'</td><td>'+escape(r.securityBlocked?"Security blocked":expired?"Catalog expired":"Catalog verified; deployment not approved")+'</td><td>'+escape(r.sourceSha.slice(0,12))+'</td><td>'+escape(r.schemaMin)+' – '+escape(r.schemaMax)+'</td><td>'+(!expired&&!r.securityBlocked?'<a href="/system-update/preview?version='+encodeURIComponent(r.version)+'">Preview &amp; review</a>':'Unavailable')+'</td></tr>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>System Update &amp; Recovery</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1050px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin:16px 0}button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:#2357a1;color:white}button:disabled{opacity:.55}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:10px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}a{display:inline-block;padding:8px}h1{margin:0}</style></head><body><header><h1>System Update &amp; Recovery</h1>Independent Master Admin</header><main><a href="/">Back to ISP registry</a><section><h2>Release catalog</h2><p>'+escape(state?"Verified catalog sequence "+state.sequence+(expired?" — expired":""):"No verified release catalog")+'</p><p>Current installed version: not yet connected to provider readback.</p><form method="post" action="/system-update/catalog"><input type="hidden" name="action" value="refresh"><button'+(configured?'':' disabled')+'>Check for Update</button></form><p>Update and rollback remain unavailable until the independently verified deployment controller and recovery tests are complete. Refresh does not change any ISP deployment or data.</p></section>'+releasePolicySection(policy,escape)+'<section><h2>Signed release versions</h2><div class="table"><table><thead><tr><th>Version</th><th>Status</th><th>Source</th><th>Schema range</th><th>Feature review</th></tr></thead><tbody>'+(rows||'<tr><td colspan="5">No verified releases.</td></tr>')+'</tbody></table></div></section></main></body></html>';
}
