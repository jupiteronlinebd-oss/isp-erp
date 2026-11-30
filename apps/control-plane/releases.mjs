// Independent Master Admin release catalog. No deployment or business-data writes.
import {verifySignedReleaseCatalog,compareProductReleaseVersions,reviewCloudflareReleaseTransition} from "../../scripts/tenant-installation-preflight.mjs";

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


const providerStageSlug=v=>typeof v==="string"&&/^stage-[a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?$/.test(v);
const providerUuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
// Verify the actual active Worker version's storage references against the
// existing isolated tenant registry. Never return IDs, secret values or
// credential scope claims. Unknown binding types require separate review.
function stageStorageBindingState(bindings,assignments){
 const expected={DB:["d1","d1","id"],CACHE:["kv_namespace","kv","namespace_id"],BACKUPS:["r2_bucket","r2","bucket_name"],BRAND_ASSETS:["r2_bucket","r2","bucket_name"],CUSTOMER_DOCUMENTS:["r2_bucket","r2","bucket_name"],MOBILE_APP_DOWNLOADS:["r2_bucket","r2","bucket_name"]};
 if(!Array.isArray(bindings)||!Array.isArray(assignments)||bindings.length>128)return "unverified";
 const seenNames=new Set(),seenResources=new Set();
 const owned=new Set(assignments.map(r=>r.kind+":"+r.resource_id));
 if(owned.size!==assignments.length||owned.size!==Object.keys(expected).length)return "unverified";
 for(const b of bindings){
  if(!b||typeof b.name!=="string"||!b.name||seenNames.has(b.name))return "unverified";
  seenNames.add(b.name);
  if(Object.hasOwn(expected,b.name)){
   const [type,kind,field]=expected[b.name],resource=b[field],key=kind+":"+resource;
   if(b.type!==type||typeof resource!=="string"||!resource||!owned.has(key)||seenResources.has(key))return "unverified";
   seenResources.add(key);
  }else if(!["secret_text","plain_text"].includes(b.type))return "unverified";
 }
 return seenResources.size===Object.keys(expected).length?"matched":"unverified";
}
const stageStorageFingerprint=bindings=>digest(encode.encode(JSON.stringify(bindings.filter(b=>["d1","kv_namespace","r2_bucket"].includes(b.type)).map(b=>[b.name,b.type,b.type==="d1"?b.id:b.type==="kv_namespace"?b.namespace_id:b.bucket_name]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0))));
// Signed provider-version mapping is separate from deployment authorization.
// This binds a publisher attestation to the exact observed stage identity and
// current signed catalog; it is not independent proof of uploaded code bytes.
function validStageMapping(receipt,scope,catalog,storageFingerprint,now){
 const keys=["product","schemaVersion","accountId","tenantId","workerName","providerVersionId","catalogDigest","releaseVersion","sourceSha","artifactSha256","storageFingerprint","issuedAt","expiresAt"];
 if(!receipt||typeof receipt!=="object"||Array.isArray(receipt)||Object.keys(receipt).length!==keys.length||!keys.every(k=>Object.hasOwn(receipt,k)))return false;
 if(receipt.product!=="jupiterbd-erp-stage-version"||receipt.schemaVersion!==1||
 receipt.accountId!==scope.accountId||receipt.tenantId!==scope.tenantId||receipt.workerName!==scope.workerName||receipt.providerVersionId!==scope.providerVersionId||
 receipt.catalogDigest!==catalog.digest||receipt.storageFingerprint!==storageFingerprint||
 !Number.isSafeInteger(now)||!Number.isSafeInteger(receipt.issuedAt)||!Number.isSafeInteger(receipt.expiresAt)||receipt.issuedAt<0||receipt.issuedAt>now||receipt.expiresAt<=now||receipt.expiresAt-receipt.issuedAt>86400||receipt.expiresAt>catalog.expiresAt)return false;
 const release=catalog.releases.find(r=>r.version===receipt.releaseVersion);
 return !!release&&release.securityBlocked===false&&release.sourceSha===receipt.sourceSha&&release.artifactSha256===receipt.artifactSha256;
}
async function readSignedStageMapping(env,scope,bindings,now=Math.floor(Date.now()/1000)){
 // Only called after exact provider storage references match the pending registry.
 // No browser input, no provider write, no private signing key in the Worker.
 try{
  if(!providerStageSlug(scope.workerName)||!providerUuid(scope.providerVersionId)||typeof scope.tenantId!=="string"||!/^[a-z0-9-]{1,63}$/.test(scope.tenantId)||!env.RELEASE_CATALOG||!env.RELEASE_CATALOG_PUBLIC_JWK)return null;
  const catalog=await readReleaseCatalogState(env.CONTROL_DB);
  if(!catalog||catalog.expiresAt<=now)return null;
  const key=await pinnedKey(env.RELEASE_CATALOG_PUBLIC_JWK);
  if(key.fingerprint!==catalog.keyFingerprint)return null;
  const admission=await env.CONTROL_DB.prepare("SELECT payload_json,signature_hex FROM saas_release_catalog_admissions WHERE digest=?").bind(catalog.digest).first();
  if(!admission||typeof admission.signature_hex!=="string"||!/^([a-f0-9]{2}){64}$/.test(admission.signature_hex))return null;
  const verified=await verifySignedReleaseCatalog({payload:encode.encode(admission.payload_json),signature:Uint8Array.from(admission.signature_hex.match(/../g),v=>parseInt(v,16)),publicKey:key.publicKey,now,previous:{sequence:catalog.sequence,digest:catalog.digest}});
  if(!verified.ok||verified.digest!==catalog.digest)return null;
  const storageFingerprint=await stageStorageFingerprint(bindings);
  const path="provider-versions/"+scope.workerName+"/"+scope.providerVersionId;
  const [payload,signature]=await Promise.all([readFixedObject(env.RELEASE_CATALOG,path+".json",8192),readFixedObject(env.RELEASE_CATALOG,path+".sig",64,64)]);
  if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key.publicKey,signature,payload))return null;
  const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(payload),receipt=JSON.parse(raw);
  if(JSON.stringify(receipt)!==raw||!validStageMapping(receipt,scope,catalog,storageFingerprint,now))return null;
  const latest=await readReleaseCatalogState(env.CONTROL_DB);
  if(latest?.digest!==catalog.digest)return null;
  return receipt.releaseVersion;
 }catch{return null}
}
// Read-only provider inventory. No browser-selected account, Worker or API URL.
// The independently provisioned credential must have Workers Scripts Read only.
export async function readStageProviderStatus(env,request=fetch){
 const account=env.RELEASE_CF_ACCOUNT_ID,token=env.RELEASE_CF_READ_TOKEN;
 if(typeof account!=="string"||!/^[a-f0-9]{32}$/.test(account)||typeof token!=="string"||!/^\S{16,512}$/.test(token))return {configured:false,rows:[]};
 let targets;
 try{
  if(typeof env.RELEASE_PREVIEW_TARGETS!=="string"||env.RELEASE_PREVIEW_TARGETS.length>8192)throw Error("targets");
  targets=JSON.parse(env.RELEASE_PREVIEW_TARGETS);
  if(!Array.isArray(targets)||targets.length<1||targets.length>8||new Set(targets.map(t=>t?.worker)).size!==targets.length)throw Error("targets");
  for(const t of targets){
   if(!t||Object.keys(t).length!==2||!Object.hasOwn(t,"origin")||!providerStageSlug(t.worker)||(t.origin!==null&&typeof t.origin!=="string"))throw Error("target");
   // Null origin explicitly permits read-only inventory, never preview or execution.
   if(t.origin===null)continue;
   const u=new URL(t.origin);
   if(u.protocol!=="https:"||u.origin!==t.origin||u.port||u.username||u.password||!u.hostname.startsWith(t.worker+".")||u.hostname.endsWith(".workers.dev")||u.hostname.endsWith(".pages.dev")||u.origin===env.MASTER_ORIGIN)throw Error("origin");
  }
 }catch{return {configured:false,rows:[]}}
 async function get(path){
  const response=await request("https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/scripts/"+path,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error("provider");
  const raw=await response.text();
  if(raw.length>1048576)throw Error("provider");
  const data=JSON.parse(raw);
  if(data.success!==true||!data.result)throw Error("provider");
  return data.result;
 }
 const single=result=>{
  const list=Array.isArray(result)?result:result.deployments;
  const d=Array.isArray(list)?list[0]:null;
  if(!providerUuid(d?.id)||!Array.isArray(d.versions)||d.versions.length!==1||d.versions[0].percentage!==100||!providerUuid(d.versions[0].version_id))throw Error("not-single-version");
  return {deploymentId:d.id,versionId:d.versions[0].version_id};
 };
 const rows=await Promise.all(targets.map(async t=>{
  const unavailable={worker:t.worker,state:"unavailable"};
  try{
   const privateInventory=t.origin===null;
   const assignment=async()=>privateInventory
    ?env.CONTROL_DB.prepare("SELECT a.tenant_id FROM saas_resource_assignments a JOIN saas_tenants t ON t.tenant_id=a.tenant_id WHERE a.kind='worker' AND a.resource_id=? AND t.state='pending' AND NOT EXISTS(SELECT 1 FROM saas_domains d WHERE d.tenant_id=t.tenant_id AND d.verified_at_ms IS NOT NULL)").bind(t.worker).first()
    :env.CONTROL_DB.prepare("SELECT a.tenant_id FROM saas_resource_assignments a JOIN saas_tenants t ON t.tenant_id=a.tenant_id JOIN saas_domains d ON d.tenant_id=a.tenant_id WHERE a.kind='worker' AND a.resource_id=? AND t.state='pending' AND d.hostname=? AND d.verified_at_ms IS NOT NULL").bind(t.worker,new URL(t.origin).hostname).first();
   const a=await assignment();
   if(!a?.tenant_id)return unavailable;
   const before=single(await get(t.worker+"/deployments"));
   const v=await get(t.worker+"/versions/"+before.versionId);
   const storageAssignments=async()=>env.CONTROL_DB.prepare("SELECT kind,resource_id FROM saas_resource_assignments WHERE tenant_id=? AND kind IN ('d1','kv','r2') ORDER BY kind,resource_id").bind(a.tenant_id).all();
   const firstStorage=(await storageAssignments()).results;
   const storageBindings=stageStorageBindingState(v.resources?.bindings,firstStorage);
   const mappedRelease=!privateInventory&&storageBindings==="matched"?await readSignedStageMapping(env,{accountId:account,tenantId:a.tenant_id,workerName:t.worker,providerVersionId:before.versionId},v.resources.bindings):null;
   const after=single(await get(t.worker+"/deployments"));
   const again=await assignment();
   const lastStorage=(await storageAssignments()).results;
   if(again?.tenant_id!==a.tenant_id||before.deploymentId!==after.deploymentId||before.versionId!==after.versionId||v.id!==before.versionId||!Number.isSafeInteger(v.number)||v.number<1||JSON.stringify(firstStorage)!==JSON.stringify(lastStorage))throw Error("stale");
   return {worker:t.worker,tenantId:a.tenant_id,state:"observed",...before,number:v.number,storageBindings,mappedRelease,domainVerified:!privateInventory};
  }catch{return unavailable}
 }));
 return {configured:true,rows};
}
// Reserved real provider transport; not a route or cron handler. A separate
// trusted authority must issue genuine short-lived evidence after independent
// artifact, backup, health, credential and exclusive-writer verification.
// Cloudflare does not provide a conditional deployment POST.
export async function executeReservedCloudflareStageDeployment(env,{attemptId}={},request=fetch,now=Math.floor(Date.now()/1000)){
 const deny=(reason,claimed=false)=>({ok:false,reason,claimed,deployAllowed:false,healthVerified:false});
 const account=env?.RELEASE_CF_ACCOUNT_ID,readToken=env?.RELEASE_CF_READ_TOKEN,writeToken=env?.RELEASE_CF_STAGE_WRITE_TOKEN,db=env?.CONTROL_DB;
 const token=v=>typeof v==="string"&&/^\S{16,512}$/.test(v),sha=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
 const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
 const clock=()=>Math.max(now,Math.floor(Date.now()/1000));
 if(env?.RELEASE_CF_STAGE_EXECUTION!=="reserved-stage-only"||!providerUuid(attemptId)||!Number.isSafeInteger(now)||now<0||typeof account!=="string"||!/^[a-f0-9]{32}$/.test(account)||!token(readToken)||!token(writeToken)||readToken===writeToken||!db?.prepare||!env.RELEASE_CATALOG||!env.RELEASE_STAGE_EXECUTION_PUBLIC_JWK||!env.RELEASE_CATALOG_PUBLIC_JWK)return deny("stage-provider-execution-disabled");
 let claimed=false;
 try{
  const row=await db.prepare("SELECT a.* FROM saas_stage_release_attempts a WHERE a.attempt_id=? AND NOT EXISTS(SELECT 1 FROM saas_stage_release_attempt_results r WHERE r.attempt_id=a.attempt_id) AND NOT EXISTS(SELECT 1 FROM saas_stage_provider_dispatches d WHERE d.attempt_id=a.attempt_id)").bind(attemptId).first();
  if(!row||!providerStageSlug(row.worker_name)||!providerUuid(row.expected_deployment_id)||!providerUuid(row.target_worker_version_id)||!sha(row.binding_fingerprint)||!sha(row.artifact_sha256))return deny("stage-reservation-unavailable");
  const worker=row.worker_name,tenant=row.tenant_id;
  if(typeof env.RELEASE_PREVIEW_TARGETS!=="string"||env.RELEASE_PREVIEW_TARGETS.length>8192)return deny("stage-target-unavailable");
  const targets=JSON.parse(env.RELEASE_PREVIEW_TARGETS),allowed=Array.isArray(targets)&&targets.filter(t=>t?.worker===worker);
  if(!allowed||allowed.length!==1||!keys(allowed[0],["worker","origin"]))return deny("stage-target-unavailable");
  const u=new URL(allowed[0].origin);
  if(u.protocol!=="https:"||u.origin!==allowed[0].origin||u.port||!u.hostname.startsWith(worker+".")||u.hostname.endsWith(".workers.dev")||u.hostname.endsWith(".pages.dev")||u.origin===env.MASTER_ORIGIN)return deny("stage-target-unavailable");
  const assignment=async()=>db.prepare("SELECT a.tenant_id FROM saas_resource_assignments a JOIN saas_tenants t ON t.tenant_id=a.tenant_id JOIN saas_domains d ON d.tenant_id=a.tenant_id WHERE a.kind='worker' AND a.resource_id=? AND a.tenant_id=? AND t.state='pending' AND d.hostname=? AND d.verified_at_ms IS NOT NULL").bind(worker,tenant,u.hostname).first();
  if((await assignment())?.tenant_id!==tenant)return deny("stage-assignment-unverified");
  const [key,publisher]=await Promise.all([pinnedKey(env.RELEASE_STAGE_EXECUTION_PUBLIC_JWK),pinnedKey(env.RELEASE_CATALOG_PUBLIC_JWK)]);
  if(key.fingerprint===publisher.fingerprint)return deny("independent-execution-key-required");
  const path="dispatch-permits/"+attemptId;
  const [payload,signature]=await Promise.all([readFixedObject(env.RELEASE_CATALOG,path+".json",16384),readFixedObject(env.RELEASE_CATALOG,path+".sig",64,64)]);
  if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key.publicKey,signature,payload))return deny("dispatch-permit-signature-invalid");
  const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(payload),p=JSON.parse(raw);
  const fields=["product","schemaVersion","accountId","attemptId","tenantId","workerName","operation","trigger","expectedDeploymentId","activeProviderVersionId","targetProviderVersionId","artifactSha256","bindingFingerprint","catalogDigest","policyRevision","previewRevision","previewDigest","actorSubject","businessSchemaVersion","evidence","issuedAt","expiresAt"];
  const required=["bindingOwnershipVerified","backupVerified","targetHealthChecksPassed","recoveryControllerHealthy","artifactBytesVerified","credentialIsolationVerified","exclusiveWriterVerified"];
  const evidenceKeys=[...required,"activeHealthChecksPassed","activeKnownGood","targetKnownGood","proofDigest"],e=p.evidence;
  if(JSON.stringify(p)!==raw||!keys(p,fields)||p.product!=="jupiterbd-erp-stage-dispatch"||p.schemaVersion!==1||p.accountId!==account||p.attemptId!==attemptId||p.tenantId!==tenant||p.workerName!==worker||p.operation!==row.operation||!["manual","automatic"].includes(p.trigger)||p.expectedDeploymentId!==row.expected_deployment_id||p.targetProviderVersionId!==row.target_worker_version_id||!providerUuid(p.activeProviderVersionId)||p.activeProviderVersionId===p.targetProviderVersionId||p.artifactSha256!==row.artifact_sha256||p.bindingFingerprint!==row.binding_fingerprint||p.catalogDigest!==row.catalog_digest||p.policyRevision!==row.policy_revision||p.previewRevision!==row.preview_revision||p.previewDigest!==row.preview_digest||p.actorSubject!==row.actor_subject||!Number.isSafeInteger(p.businessSchemaVersion)||p.businessSchemaVersion<0||!keys(e,evidenceKeys)||!required.every(k=>e[k]===true)||!["activeHealthChecksPassed","activeKnownGood","targetKnownGood"].every(k=>typeof e[k]==="boolean")||!sha(e.proofDigest)||!Number.isSafeInteger(p.issuedAt)||!Number.isSafeInteger(p.expiresAt)||p.issuedAt<0||p.issuedAt>clock()||p.expiresAt<=clock()||p.expiresAt-p.issuedAt>300)return deny("dispatch-permit-mismatch");
  const permitDigest=await digest(payload);
  const provider=async(suffix,method="GET",body)=>{
   const res=await request("https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/scripts/"+worker+"/"+suffix,{method,headers:{Authorization:"Bearer "+(method==="GET"?readToken:writeToken),Accept:"application/json",...(method==="POST"?{"Content-Type":"application/json"}:{})},redirect:"error",signal:AbortSignal.timeout(5000),...(body?{body:JSON.stringify(body)}:{})});
   if(!res.ok)throw Error("provider-unavailable");const raw=await res.text();if(raw.length>1048576)throw Error("provider-response-too-large");const data=JSON.parse(raw);if(data.success!==true||!data.result)throw Error("provider-unavailable");return data.result;
  };
  const active=async()=>{const x=await provider("deployments"),list=Array.isArray(x)?x:x.deployments,d=Array.isArray(list)?list[0]:null;if(!providerUuid(d?.id)||!Array.isArray(d.versions)||d.versions.length!==1||d.versions[0].percentage!==100||!providerUuid(d.versions[0].version_id))throw Error("active-ambiguous");return {id:d.id,version:d.versions[0].version_id,message:d.annotations?.["workers/message"]}};
  const matches=a=>a.id===p.expectedDeploymentId&&a.version===p.activeProviderVersionId;
  const before=await active();if(!matches(before))return deny("stage-deployment-stale");
  const storageRows=async()=>(await db.prepare("SELECT kind,resource_id FROM saas_resource_assignments WHERE tenant_id=? AND kind IN ('d1','kv','r2') ORDER BY kind,resource_id").bind(tenant).all()).results;
  const [v0,v1,storage]=await Promise.all([provider("versions/"+p.activeProviderVersionId),provider("versions/"+p.targetProviderVersionId),storageRows()]);
  const b0=v0.resources?.bindings,b1=v1.resources?.bindings;
  if(v0.id!==p.activeProviderVersionId||v1.id!==p.targetProviderVersionId||stageStorageBindingState(b0,storage)!=="matched"||stageStorageBindingState(b1,storage)!=="matched")return deny("stage-storage-unverified");
  const config=b=>JSON.stringify(b.map(x=>[x.name,x.type,x.type==="plain_text"?x.text:null]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0));
  if(await stageStorageFingerprint(b0)!==row.binding_fingerprint||await stageStorageFingerprint(b1)!==row.binding_fingerprint||config(b0)!==config(b1))return deny("stage-binding-changed");
  const [oldRelease,newRelease]=await Promise.all([readSignedStageMapping(env,{accountId:account,tenantId:tenant,workerName:worker,providerVersionId:p.activeProviderVersionId},b0,clock()),readSignedStageMapping(env,{accountId:account,tenantId:tenant,workerName:worker,providerVersionId:p.targetProviderVersionId},b1,clock())]);
  const catalog=await readReleaseCatalogState(db),policy=await readReleasePolicy(db);
  if(!catalog||catalog.digest!==row.catalog_digest||catalog.expiresAt<=clock()||p.expiresAt>catalog.expiresAt||policy.revision!==row.policy_revision||(p.trigger==="automatic"&&row.operation==="update"&&!policy.autoUpdate)||!oldRelease||newRelease!==row.target_version)return deny("stage-release-evidence-stale");
  const source=catalog.releases.find(r=>r.version===oldRelease),target=catalog.releases.find(r=>r.version===newRelease);
  const reviewed=reviewCloudflareReleaseTransition({intent:{operation:row.operation,channel:"stable",tenantId:tenant,workerName:worker,expectedDeploymentId:row.expected_deployment_id,targetVersion:row.target_version,expectedArtifactSha256:row.artifact_sha256,plannedSchemaVersion:p.businessSchemaVersion},observed:{tenantId:tenant,workerName:worker,deploymentId:before.id,operationInProgress:false,bindingFingerprint:row.binding_fingerprint,schemaVersion:p.businessSchemaVersion,release:{...source,workerVersionId:p.activeProviderVersionId,knownGood:e.activeKnownGood}},target:{...target,tenantId:tenant,workerName:worker,workerVersionId:p.targetProviderVersionId,bindingFingerprint:row.binding_fingerprint,knownGood:e.targetKnownGood,approved:true,signatureVerified:true},evidence:e});
  if(!reviewed.eligibleForReview)return deny("stage-transition-not-ready");
  const preview=async()=>{if(row.operation!=="update")return true;const x=await readFeaturePreview(env,row.target_version,clock());return x.ok&&x.catalog.digest===row.catalog_digest&&x.revision===row.preview_revision&&x.receiptDigest===row.preview_digest&&x.decision==="approved"&&x.receipt.expiresAt>clock()};
  if(!await preview())return deny("stage-preview-stale");
  const eligible="a.attempt_id=? AND NOT EXISTS(SELECT 1 FROM saas_stage_release_attempt_results r WHERE r.attempt_id=a.attempt_id) AND (SELECT digest FROM saas_release_catalog_admissions ORDER BY sequence DESC LIMIT 1)=a.catalog_digest AND (SELECT expires_at FROM saas_release_catalog_admissions WHERE digest=a.catalog_digest)>? AND EXISTS(SELECT 1 FROM saas_release_policy_revisions p WHERE p.revision=a.policy_revision AND p.revision=(SELECT MAX(revision) FROM saas_release_policy_revisions) AND (?<>'automatic' OR a.operation<>'update' OR p.auto_update=1)) AND EXISTS(SELECT 1 FROM saas_resource_assignments ra JOIN saas_tenants t ON t.tenant_id=ra.tenant_id JOIN saas_domains dm ON dm.tenant_id=ra.tenant_id WHERE ra.kind='worker' AND ra.resource_id=a.worker_name AND ra.tenant_id=a.tenant_id AND t.state='pending' AND dm.hostname=? AND dm.verified_at_ms IS NOT NULL) AND (a.operation='rollback' OR EXISTS(SELECT 1 FROM saas_feature_preview_reviews f WHERE f.catalog_digest=a.catalog_digest AND f.version=a.target_version AND f.revision=a.preview_revision AND f.receipt_digest=a.preview_digest AND f.decision='approved' AND f.revision=(SELECT MAX(revision) FROM saas_feature_preview_reviews WHERE catalog_digest=f.catalog_digest AND version=f.version))) AND NOT EXISTS(SELECT 1 FROM saas_stage_release_attempts aa LEFT JOIN saas_stage_release_attempt_results rr ON rr.attempt_id=aa.attempt_id WHERE aa.tenant_id=a.tenant_id AND aa.attempt_id<>a.attempt_id AND (rr.outcome IS NULL OR (rr.outcome='uncertain' AND NOT EXISTS(SELECT 1 FROM saas_stage_release_recovery_links l JOIN saas_stage_release_attempt_results rrr ON rrr.attempt_id=l.child_attempt_id WHERE l.parent_attempt_id=aa.attempt_id AND rrr.outcome='verified'))))";
  const claimSql="INSERT INTO saas_stage_provider_dispatches(attempt_id,permit_digest,claimed_at) SELECT a.attempt_id,?,? FROM saas_stage_release_attempts a WHERE "+eligible+" AND NOT EXISTS(SELECT 1 FROM saas_stage_provider_dispatches d WHERE d.attempt_id=a.attempt_id)";
  if(p.expiresAt<=clock()||JSON.stringify(storage)!==JSON.stringify(await storageRows())||!matches(await active()))return deny("stage-pre-dispatch-drift");
  const claim=await db.prepare(claimSql).bind(permitDigest,clock(),attemptId,clock(),p.trigger,u.hostname).run();
  if(Number(claim?.meta?.changes)!==1)return deny("stage-dispatch-claim-denied");
  claimed=true;
  const lastPolicy=await readReleasePolicy(db),lastCatalog=await readReleaseCatalogState(db);
  if(lastPolicy.revision!==row.policy_revision||lastCatalog?.digest!==row.catalog_digest||lastCatalog.expiresAt<=clock()||p.expiresAt<=clock()||(p.trigger==="automatic"&&row.operation==="update"&&!lastPolicy.autoUpdate)||!await preview()||(await assignment())?.tenant_id!==tenant||JSON.stringify(storage)!==JSON.stringify(await storageRows())||!matches(await active()))return deny("stage-dispatch-reconciliation-required",true);
  const finalGuard=await db.prepare("SELECT 1 AS allowed FROM saas_stage_release_attempts a WHERE "+eligible+" AND EXISTS(SELECT 1 FROM saas_stage_provider_dispatches d WHERE d.attempt_id=a.attempt_id AND d.permit_digest=?)").bind(attemptId,clock(),p.trigger,u.hostname,permitDigest).first();
  if(finalGuard?.allowed!==1||p.expiresAt<=clock())return deny("stage-dispatch-reconciliation-required",true);
  const message="JupiterBD reserved stage release "+attemptId;
  let posted=null;try{posted=await provider("deployments","POST",{strategy:"percentage",versions:[{version_id:p.targetProviderVersionId,percentage:100}],annotations:{"workers/message":message}})}catch{/* read back once; never retry */}
  let actual=null;try{actual=await active()}catch{}
  if(!actual||actual.id===p.expectedDeploymentId||actual.version!==p.targetProviderVersionId||actual.message!==message||(posted&&posted.id!==actual.id))return deny("stage-dispatch-reconciliation-required",true);
  return {ok:true,claimed:true,providerDeploymentVerified:true,deploymentId:actual.id,reason:"stage-provider-readback-verified-health-pending",deployAllowed:false,healthVerified:false};
 }catch{return deny(claimed?"stage-dispatch-reconciliation-required":"stage-provider-preflight-unavailable",claimed)}
}

export async function readReleaseAttemptHistory(db){
 const r=await db.prepare("SELECT a.tenant_id,a.worker_name,a.operation,a.target_version,a.created_at,a.attempt_id,CASE WHEN r.outcome='uncertain' AND EXISTS(SELECT 1 FROM saas_stage_release_recovery_links l JOIN saas_stage_release_attempt_results rr ON rr.attempt_id=l.child_attempt_id WHERE l.parent_attempt_id=a.attempt_id AND rr.outcome='verified') THEN 'auto-rolled-back' ELSE r.outcome END AS outcome,r.observed_deployment_id FROM saas_stage_release_attempts a LEFT JOIN saas_stage_release_attempt_results r ON r.attempt_id=a.attempt_id ORDER BY a.created_at DESC,a.attempt_id DESC LIMIT 50").all();
 return r.results.map(x=>({tenantId:x.tenant_id,worker:x.worker_name,operation:x.operation,version:x.target_version,createdAt:x.created_at,attemptId:x.attempt_id,outcome:x.outcome||"outstanding",deploymentId:x.observed_deployment_id}));
}
function providerAndHistorySection(provider,history,escape){
 const cell=v=>"<td>"+escape(v)+"</td>";
 const rows=(provider?.rows||[]).map(r=>"<tr>"+cell(r.worker)+cell(r.tenantId||"—")+cell(r.state==="observed"?"Cloudflare version "+r.number:"Unavailable / changed")+cell(r.versionId||"—")+cell(r.deploymentId||"—")+cell(r.storageBindings==="matched"?"Registry matched":"Not verified")+cell(r.domainVerified===false?"Private inventory — domain unverified":r.mappedRelease?"Signed mapping: "+r.mappedRelease:"Not verified")+"</tr>").join("");
 const attempts=(history||[]).map(a=>"<tr>"+cell(a.tenantId)+cell(a.worker)+cell(a.operation)+cell(a.version)+cell(a.outcome)+cell(Number.isSafeInteger(a.createdAt)&&a.createdAt>=0&&a.createdAt<8640000000000?new Date(a.createdAt*1000).toISOString():"Unknown")+cell(a.attemptId)+cell(a.deploymentId||"—")+"</tr>").join("");
 return '<section><h2>Current Cloudflare stage versions</h2><p>'+escape(provider?.configured?"Read-only provider observation, storage registry comparison and signed publisher mapping. Not independent proof of code bytes, credential isolation, health, backup, or deployment authorization.":"Provider read-only connection not configured.")+'</p><div class="table"><table><thead><tr><th>Stage worker</th><th>ISP</th><th>Provider version</th><th>Version ID</th><th>Deployment ID</th><th>Storage bindings</th><th>Signed release mapping</th></tr></thead><tbody>'+(rows||'<tr><td colspan="7">No stage readback available.</td></tr>')+'</tbody></table></div></section><section><h2>Update / Rollback History</h2><p>Synthetic rehearsals only. Outstanding or unresolved uncertain attempts remain locked. A verified synthetic recovery is shown separately; production automatic recovery remains inactive.</p><div class="table"><table><thead><tr><th>ISP</th><th>Worker</th><th>Operation</th><th>Target release</th><th>Outcome</th><th>UTC time</th><th>Attempt ID</th><th>Deployment ID</th></tr></thead><tbody>'+(attempts||'<tr><td colspan="8">No rehearsal records.</td></tr>')+'</tbody></table></div></section>';
}

export function releaseCatalogPage(state,configured,escape,policy,now=Math.floor(Date.now()/1000),provider=null,history=[]) {
 const expired=!!state&&state.expiresAt<=now;
 const releases=state?[...state.releases].sort((a,b)=>compareProductReleaseVersions(b.version,a.version)??0):[];
 const rows=releases.map(r=>'<tr><td>'+escape(r.version)+'</td><td>'+escape(r.securityBlocked?"Security blocked":expired?"Catalog expired":"Catalog verified; deployment not approved")+'</td><td>'+escape(r.sourceSha.slice(0,12))+'</td><td>'+escape(r.schemaMin)+' – '+escape(r.schemaMax)+'</td><td>'+(!expired&&!r.securityBlocked?'<a href="/system-update/preview?version='+encodeURIComponent(r.version)+'">Preview &amp; review</a>':'Unavailable')+'</td></tr>').join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>System Update &amp; Recovery</title><style>:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0}header{background:#153660;color:white;padding:20px}main{max-width:1050px;margin:auto;padding:20px}section{border:1px solid #8791a2;border-radius:12px;padding:16px;margin:16px 0}button{font:inherit;padding:10px;border:1px solid #8791a2;border-radius:6px;background:#2357a1;color:white}button:disabled{opacity:.55}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:10px;border-bottom:1px solid #8791a2;white-space:nowrap}.table{overflow:auto}a{display:inline-block;padding:8px}h1{margin:0}</style></head><body><header><h1>System Update &amp; Recovery</h1>Independent Master Admin</header><main><a href="/">Back to ISP registry</a><section><h2>Release catalog</h2><p>'+escape(state?"Verified catalog sequence "+state.sequence+(expired?" — expired":""):"No verified release catalog")+'</p><p>Latest signed stable release: '+escape(!expired?(releases.find(r=>!r.securityBlocked&&/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(r.version))?.version||"Unavailable"):"Unavailable (expired catalog)") +'</p><form method="post" action="/system-update/catalog"><input type="hidden" name="action" value="refresh"><button'+(configured?'':' disabled')+'>Check for Update</button></form><p>Update and rollback remain unavailable until the independently verified deployment controller and recovery tests are complete. Refresh does not change any ISP deployment or data.</p></section>'+releasePolicySection(policy,escape)+'<section><h2>Signed release versions</h2><div class="table"><table><thead><tr><th>Version</th><th>Status</th><th>Source</th><th>Schema range</th><th>Feature review</th></tr></thead><tbody>'+(rows||'<tr><td colspan="5">No verified releases.</td></tr>')+'</tbody></table></div></section>'+providerAndHistorySection(provider,history,escape)+'</main></body></html>';
}


// Isolated synthetic provider rehearsal only. This is deliberately not wired to
// a Worker route, cron, provider token, real deployment binding or live tenant.
// A future provider adapter must prove the same conditional-write and readback
// contract independently. The caller never receives production authorization.
// Server-side automatic selection reuses the same existing isolated release
// journal and executor as manual rehearsal. It never accepts a browser plan,
// bypasses preview approval or dispatches a real Cloudflare operation.
export async function rehearseAutomaticStageUpdate(env,{attemptId,tenantId,workerName,actor,adapter}={},now=Math.floor(Date.now()/1000)){
 const deny=reason=>({ok:false,reason,deployAllowed:false});
 if(env?.STAGE_RELEASE_REHEARSAL!=="synthetic-only"||adapter?.mode!=="synthetic"||!["observe","apply","readback"].every(k=>typeof adapter[k]==="function")||!providerUuid(attemptId)||!providerStageSlug(workerName)||typeof tenantId!=="string"||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenantId)||!safeIdentity(actor)||!Number.isSafeInteger(now)||now<0)return deny("automatic-rehearsal-disabled");
 try{
  const [policy,catalog]=await Promise.all([readReleasePolicy(env.CONTROL_DB),readReleaseCatalogState(env.CONTROL_DB)]);
  if(!policy.autoUpdate)return deny("automatic-update-off");
  if(!catalog||catalog.expiresAt<=now)return deny("automatic-catalog-unavailable");
  // Require the newest nonblocked stable release. Do not silently fall back to
  // an older preview-approved release when the newest awaits owner review.
  const target=catalog.releases.filter(r=>r.securityBlocked===false&&/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(r.version)).sort((a,b)=>compareProductReleaseVersions(b.version,a.version)??0)[0];
  if(!target)return deny("automatic-no-stable-release");
  const observation=structuredClone(await adapter.observe({tenantId,workerName,operation:"update",targetVersion:target.version}));
  const active=observation?.observed;
  if(active?.tenantId!==tenantId||active?.workerName!==workerName||!providerUuid(active.deploymentId)||!Number.isSafeInteger(active.schemaVersion)||active.schemaVersion<0||active.operationInProgress!==false)return deny("automatic-stage-unavailable");
  if(compareProductReleaseVersions(target.version,active.release?.version)!==1)return deny("automatic-no-newer-stable-release");
  const preview=await readFeaturePreview(env,target.version,Math.max(now,Math.floor(Date.now()/1000)));
  if(!preview.ok||preview.catalog.digest!==catalog.digest||preview.decision!=="approved"||!Number.isSafeInteger(preview.revision)||preview.revision<1)return deny("automatic-preview-approval-required");
  const intent={tenantId,workerName,operation:"update",channel:"stable",expectedDeploymentId:active.deploymentId,targetVersion:target.version,expectedArtifactSha256:target.artifactSha256,plannedSchemaVersion:active.schemaVersion,catalogDigest:catalog.digest,policyRevision:policy.revision,previewRevision:preview.revision,previewReceiptDigest:preview.receiptDigest};
  return rehearseStageRelease(env,{attemptId,intent,actor,adapter,trigger:"automatic"},Math.max(now,Math.floor(Date.now()/1000)));
 }catch{return deny("automatic-preflight-unavailable")}
}

export async function rehearseStageRelease(env,{attemptId,intent,actor,adapter,trigger="manual"}={},now=Math.floor(Date.now()/1000)){
 const deny=reason=>({ok:false,reason,deployAllowed:false});
 const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
 const hex64=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
 const slug=v=>typeof v==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
 const db=env?.CONTROL_DB;
 if(env?.STAGE_RELEASE_REHEARSAL!=="synthetic-only"||adapter?.mode!=="synthetic"||!db?.batch||!["observe","apply","readback"].every(k=>typeof adapter[k]==="function")||!uuid(attemptId)||!safeIdentity(actor)||!Number.isSafeInteger(now)||now<0)return deny("rehearsal-disabled");
 let plan;
 try{plan=structuredClone(intent)}catch{return deny("invalid-intent")}
 if(!["manual","automatic"].includes(trigger)||!plan||(trigger==="automatic"&&plan.operation!=="update")||!slug(plan.tenantId)||!slug(plan.workerName)||!plan.workerName.startsWith("stage-")||!uuid(plan.expectedDeploymentId)||!hex64(plan.catalogDigest)||!Number.isSafeInteger(plan.policyRevision)||plan.policyRevision<1||plan.channel!=="stable"||!["update","rollback"].includes(plan.operation))return deny("invalid-intent");
 const scope={tenantId:plan.tenantId,workerName:plan.workerName};
 let reservation=false,dispatched=false;
 const record=async(status,observedId=null)=>{
  try{
   await db.batch([db.prepare("INSERT INTO saas_stage_release_attempt_results(attempt_id,outcome,observed_deployment_id,recorded_at) VALUES(?,?,?,?)").bind(attemptId,status,observedId,Math.max(now,Math.floor(Date.now()/1000)))]);
   return true;
  }catch{return false}
 };
 async function inspect(p=plan){
  const checkedAt=Math.max(now,Math.floor(Date.now()/1000));
  const targets=JSON.parse(env.RELEASE_PREVIEW_TARGETS||"[]");
  const target=Array.isArray(targets)&&targets.find(t=>t?.worker===scope.workerName);
  if(!target||typeof target.origin!=="string")throw Error("stage-not-allowlisted");
  const url=new URL(target.origin);
  if(url.origin!==target.origin||url.protocol!=="https:"||url.port||!url.hostname.startsWith(scope.workerName+".")||url.hostname.endsWith(".workers.dev")||url.hostname.endsWith(".pages.dev"))throw Error("stage-origin-invalid");
  const assignment=await db.prepare("SELECT a.tenant_id FROM saas_resource_assignments a JOIN saas_tenants t ON t.tenant_id=a.tenant_id JOIN saas_domains d ON d.tenant_id=a.tenant_id WHERE a.kind='worker' AND a.resource_id=? AND a.tenant_id=? AND t.state='pending' AND d.hostname=? AND d.verified_at_ms IS NOT NULL").bind(scope.workerName,scope.tenantId,url.hostname).first();
  if(!assignment)throw Error("stage-assignment-unverified");
  const [catalog,policy,admission]=await Promise.all([readReleaseCatalogState(db),readReleasePolicy(db),db.prepare("SELECT signature_hex FROM saas_release_catalog_admissions WHERE digest=?").bind(p.catalogDigest).first()]);
  if(!catalog||catalog.digest!==p.catalogDigest||catalog.expiresAt<=checkedAt||policy.revision!==p.policyRevision||(trigger==="automatic"&&p.operation==="update"&&!policy.autoUpdate)||!admission||!/^([a-f0-9]{2}){64}$/.test(admission.signature_hex))throw Error("stale-release-evidence");
  const key=await pinnedKey(env.RELEASE_CATALOG_PUBLIC_JWK);
  if(key.fingerprint!==catalog.keyFingerprint)throw Error("catalog-key-mismatch");
  // Verify the original admitted bytes, including key order, rather than a
  // reserialized reconstruction (catalog producers may order fields differently).
  const row=await db.prepare("SELECT payload_json FROM saas_release_catalog_admissions WHERE digest=?").bind(p.catalogDigest).first();
  if(!row)throw Error("catalog-missing");
  const signed=await verifySignedReleaseCatalog({payload:encode.encode(row.payload_json),signature:Uint8Array.from(admission.signature_hex.match(/../g),v=>parseInt(v,16)),publicKey:key.publicKey,now:checkedAt,previous:{sequence:catalog.sequence,digest:catalog.digest}});
  if(!signed.ok)throw Error("signed-catalog-invalid");
  // Synthetic observations must pass the same existing transition review.
  const observedPlan=structuredClone(await adapter.observe({...scope,operation:p.operation,targetVersion:p.targetVersion}));
  const {observed,target:release,evidence}=observedPlan||{};
  const matches=r=>signed.catalog.releases.some(c=>c.version===r?.version&&["sourceSha","artifactSha256","schemaMin","schemaMax","securityBlocked"].every(k=>c[k]===r[k]));
  if(!matches(observed?.release)||!matches(release))throw Error("catalog-release-mismatch");
  // This rehearsal does not migrate any database, even the stage.
  if(p.plannedSchemaVersion!==observed.schemaVersion)throw Error("rehearsal-schema-change-forbidden");
  const transition=reviewCloudflareReleaseTransition({intent:p,observed,target:{...release,signatureVerified:true},evidence});
  if(!transition.eligibleForReview)throw Error("transition-not-ready");
  let previewRevision=0,previewDigest=null,previewExpiresAt=null;
  if(p.operation==="update"){
   // Until trusted patch classification exists, require exact owner review
   // for every update, even if the desired automatic preference is ON.
   const preview=await readFeaturePreview(env,p.targetVersion,Math.max(checkedAt,Math.floor(Date.now()/1000)));
   if(!preview.ok||preview.decision!=="approved"||preview.receiptDigest!==p.previewReceiptDigest||preview.revision!==p.previewRevision)throw Error("preview-approval-required");
   previewRevision=preview.revision;previewDigest=preview.receiptDigest;previewExpiresAt=preview.receipt.expiresAt;
  }
  // Provider observation and signature verification may await external work.
  // Recheck durable policy, catalog and preview after those awaits. A pause
  // committed during the final observation must stop this dispatch.
  const latest=await db.prepare("SELECT p.revision,p.auto_update,p.auto_rollback,c.digest,c.expires_at,(SELECT revision FROM saas_feature_preview_reviews WHERE catalog_digest=c.digest AND version=? ORDER BY revision DESC LIMIT 1) AS preview_revision,(SELECT receipt_digest FROM saas_feature_preview_reviews WHERE catalog_digest=c.digest AND version=? ORDER BY revision DESC LIMIT 1) AS preview_digest,(SELECT decision FROM saas_feature_preview_reviews WHERE catalog_digest=c.digest AND version=? ORDER BY revision DESC LIMIT 1) AS preview_decision FROM saas_release_policy_revisions p CROSS JOIN saas_release_catalog_admissions c WHERE p.revision=(SELECT MAX(revision) FROM saas_release_policy_revisions) AND c.sequence=(SELECT MAX(sequence) FROM saas_release_catalog_admissions)").bind(p.targetVersion,p.targetVersion,p.targetVersion).first();
  const finalTime=Math.max(checkedAt,Math.floor(Date.now()/1000));
  if(!latest||latest.revision!==p.policyRevision||latest.digest!==p.catalogDigest||latest.expires_at<=finalTime||(trigger==="automatic"&&p.operation==="update"&&latest.auto_update!==1)||(p.operation==="update"&&(latest.preview_revision!==previewRevision||latest.preview_digest!==previewDigest||latest.preview_decision!=="approved"||previewExpiresAt<=finalTime)))throw Error("release-evidence-changed-before-dispatch");
  return {observed,release,evidence,policy,hostname:url.hostname,previewRevision,previewDigest};
 }

 // A synthetic confirmed unhealthy deployment can recover while the original
 // lock is still held. Missing/ambiguous readback or policy changes never
 // authorize a compensating write. Real provider execution stays disabled.
 async function autoRecover(first,actual){
  if(plan.operation!=="update"||actual.healthChecksPassed!==false||actual.healthFailureConfirmed!==true||first.policy.autoRollback!==true)return null;
  const previous=first.observed.release;
  const recovery={...plan,operation:"rollback",expectedDeploymentId:actual.deploymentId,targetVersion:previous.version,expectedArtifactSha256:previous.artifactSha256};
  let childId=null,childReserved=false,childDispatched=false;
  const matches=state=>state.policy.autoRollback===true&&state.observed.deploymentId===actual.deploymentId&&state.observed.release.workerVersionId===first.release.workerVersionId&&state.observed.bindingFingerprint===first.observed.bindingFingerprint&&state.release.workerVersionId===previous.workerVersionId&&state.evidence.activeHealthChecksPassed===false;
  const finish=async(outcome,observedId)=>{
   const timestamp=Math.max(now,Math.floor(Date.now()/1000));
   try{
    await db.batch([
     db.prepare("INSERT INTO saas_stage_release_attempt_results(attempt_id,outcome,observed_deployment_id,recorded_at) VALUES(?,'uncertain',?,?)").bind(attemptId,actual.deploymentId,timestamp),
     db.prepare("INSERT INTO saas_stage_release_attempt_results(attempt_id,outcome,observed_deployment_id,recorded_at) VALUES(?,?,?,?)").bind(childId,outcome,observedId,timestamp)
    ]);return true;
   }catch{return false}
  };
  try{
   const fresh=await inspect(recovery);
   if(!matches(fresh))return null;
   childId=crypto.randomUUID();
   const sql="INSERT INTO saas_stage_release_attempts(attempt_id,tenant_id,worker_name,operation,expected_deployment_id,target_worker_version_id,target_version,artifact_sha256,binding_fingerprint,catalog_digest,policy_revision,preview_revision,preview_digest,actor_subject,created_at) SELECT ?,a.tenant_id,a.worker_name,'rollback',?,?,?,?,a.binding_fingerprint,a.catalog_digest,a.policy_revision,0,NULL,?,? FROM saas_stage_release_attempts a WHERE a.attempt_id=? AND a.operation='update' AND NOT EXISTS(SELECT 1 FROM saas_stage_release_attempt_results WHERE attempt_id=a.attempt_id) AND (SELECT digest FROM saas_release_catalog_admissions ORDER BY sequence DESC LIMIT 1)=a.catalog_digest AND (SELECT expires_at FROM saas_release_catalog_admissions WHERE digest=a.catalog_digest)>? AND EXISTS(SELECT 1 FROM saas_release_policy_revisions p WHERE p.revision=a.policy_revision AND p.revision=(SELECT MAX(revision) FROM saas_release_policy_revisions) AND p.auto_rollback=1) AND EXISTS(SELECT 1 FROM saas_resource_assignments ra JOIN saas_tenants t ON t.tenant_id=ra.tenant_id JOIN saas_domains d ON d.tenant_id=ra.tenant_id WHERE ra.kind='worker' AND ra.resource_id=a.worker_name AND ra.tenant_id=a.tenant_id AND t.state='pending' AND d.hostname=? AND d.verified_at_ms IS NOT NULL)";
   await db.batch([
    db.prepare(sql).bind(childId,actual.deploymentId,previous.workerVersionId,previous.version,previous.artifactSha256,actor,now,attemptId,now,fresh.hostname),
    db.prepare("INSERT INTO saas_stage_release_recovery_links(parent_attempt_id,child_attempt_id) VALUES(?,?)").bind(attemptId,childId)
   ]);
   childReserved=true;
   const finalCheck=await inspect(recovery);
   if(!matches(finalCheck))throw Error("recovery-observation-changed");
   childDispatched=true;
   try{await adapter.apply({...scope,attemptId:childId,expectedDeploymentId:actual.deploymentId,targetWorkerVersionId:previous.workerVersionId,artifactSha256:previous.artifactSha256})}catch{}
   let restored=null;
   try{restored=structuredClone(await adapter.readback({...scope,attemptId:childId}))}catch{}
   const verified=restored?.tenantId===scope.tenantId&&restored?.workerName===scope.workerName&&uuid(restored.deploymentId)&&restored.deploymentId!==actual.deploymentId&&restored.workerVersionId===previous.workerVersionId&&restored.artifactSha256===previous.artifactSha256&&restored.bindingFingerprint===first.observed.bindingFingerprint&&restored.schemaVersion===plan.plannedSchemaVersion&&restored.healthChecksPassed===true;
   const persisted=await finish(verified?"verified":"uncertain",uuid(restored?.deploymentId)?restored.deploymentId:null);
   if(verified&&persisted)return {ok:false,recovered:true,reason:"synthetic-auto-rollback-verified",deploymentId:restored.deploymentId,deployAllowed:false};
   return deny("outcome-uncertain-reconciliation-required");
  }catch{
   if(!childReserved)return null;
   await finish(childDispatched?"uncertain":"cancelled",null);
   return deny("outcome-uncertain-reconciliation-required");
  }
 }

 // Bind the lock to exact catalog/policy/approval revision and stage assignment.
 // A lost process or ambiguous write leaves an outstanding record indefinitely;
 // a later invocation cannot replay it merely because a timeout has elapsed.
 try{
  const first=await inspect();
  const reserve="INSERT INTO saas_stage_release_attempts(attempt_id,tenant_id,worker_name,operation,expected_deployment_id,target_worker_version_id,target_version,artifact_sha256,binding_fingerprint,catalog_digest,policy_revision,preview_revision,preview_digest,actor_subject,created_at) VALUES((SELECT CASE WHEN (SELECT digest FROM saas_release_catalog_admissions ORDER BY sequence DESC LIMIT 1)=? AND (SELECT expires_at FROM saas_release_catalog_admissions WHERE digest=?)>? AND (SELECT MAX(revision) FROM saas_release_policy_revisions)=? AND EXISTS(SELECT 1 FROM saas_resource_assignments a JOIN saas_tenants t ON t.tenant_id=a.tenant_id JOIN saas_domains d ON d.tenant_id=a.tenant_id WHERE a.kind='worker' AND a.resource_id=? AND a.tenant_id=? AND t.state='pending' AND d.hostname=? AND d.verified_at_ms IS NOT NULL) AND (?='rollback' OR EXISTS(SELECT 1 FROM saas_feature_preview_reviews p WHERE p.catalog_digest=? AND p.version=? AND p.revision=? AND p.receipt_digest=? AND p.decision='approved' AND p.revision=(SELECT MAX(revision) FROM saas_feature_preview_reviews WHERE catalog_digest=p.catalog_digest AND version=p.version))) AND NOT EXISTS(SELECT 1 FROM saas_stage_release_attempts a LEFT JOIN saas_stage_release_attempt_results r ON r.attempt_id=a.attempt_id WHERE a.tenant_id=? AND (r.outcome IS NULL OR (r.outcome='uncertain' AND NOT EXISTS(SELECT 1 FROM saas_stage_release_recovery_links l JOIN saas_stage_release_attempt_results rr ON rr.attempt_id=l.child_attempt_id WHERE l.parent_attempt_id=a.attempt_id AND rr.outcome='verified')))) THEN ? ELSE NULL END),?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
  await db.batch([db.prepare(reserve).bind(plan.catalogDigest,plan.catalogDigest,Math.max(now,Math.floor(Date.now()/1000)),plan.policyRevision,scope.workerName,scope.tenantId,first.hostname,plan.operation,plan.catalogDigest,plan.targetVersion,first.previewRevision,first.previewDigest,scope.tenantId,attemptId,scope.tenantId,scope.workerName,plan.operation,plan.expectedDeploymentId,first.release.workerVersionId,plan.targetVersion,plan.expectedArtifactSha256,first.observed.bindingFingerprint,plan.catalogDigest,plan.policyRevision,first.previewRevision,first.previewDigest,actor,now)]);
  reservation=true;
  const second=await inspect();
  if(second.observed.deploymentId!==first.observed.deploymentId||second.observed.release.workerVersionId!==first.observed.release.workerVersionId||second.observed.bindingFingerprint!==first.observed.bindingFingerprint||second.release.workerVersionId!==first.release.workerVersionId||second.previewRevision!==first.previewRevision||second.previewDigest!==first.previewDigest)throw Error("stage-observation-changed");
  // The synthetic adapter models a conditional compare-and-deploy. There is no
  // retry, no migration, no credential/device/payment operation, and no
  // automatic compensating write on an unverified outcome.
  dispatched=true;
  try{await adapter.apply({...scope,attemptId,expectedDeploymentId:plan.expectedDeploymentId,targetWorkerVersionId:first.release.workerVersionId,artifactSha256:plan.expectedArtifactSha256})}catch{/* still inspect actual outcome; never blindly repeat */}
  let actual=null;
  try{actual=structuredClone(await adapter.readback({...scope,attemptId}))}catch{}
  const exactReadback=actual?.tenantId===scope.tenantId&&actual?.workerName===scope.workerName&&uuid(actual.deploymentId)&&actual.deploymentId!==plan.expectedDeploymentId&&actual.workerVersionId===first.release.workerVersionId&&actual.artifactSha256===plan.expectedArtifactSha256&&actual.bindingFingerprint===first.observed.bindingFingerprint&&actual.schemaVersion===plan.plannedSchemaVersion;
  if(exactReadback&&actual.healthChecksPassed===false&&actual.healthFailureConfirmed===true){const recovered=await autoRecover(first,actual);if(recovered)return recovered;}
  const verified=exactReadback&&actual.healthChecksPassed===true;
  const persisted=await record(verified?"verified":"uncertain",uuid(actual?.deploymentId)?actual.deploymentId:null);
  if(!verified||!persisted)return deny("outcome-uncertain-reconciliation-required");
  return {ok:true,reason:"synthetic-readback-verified",deploymentId:actual.deploymentId,deployAllowed:false};
 }catch{
  if(reservation){
   const recorded=await record(dispatched?"uncertain":"cancelled");
   if(dispatched||!recorded)return deny("outcome-uncertain-reconciliation-required");
  }
  return deny(reservation?"rehearsal-cancelled-before-write":"rehearsal-preflight-or-lock-denied");
 }
}
