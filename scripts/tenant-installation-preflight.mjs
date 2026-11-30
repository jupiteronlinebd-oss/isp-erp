import {domainToASCII,domainToUnicode} from "node:url";
function canonicalInstallationDnsHostname(value) {
  if (typeof value !== "string" || value.length > 253 || !value.includes(".") ||
    !/[a-z]/.test(value.split(".").at(-1)) || !value.split(".").every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.exec(label)?.[0]===label)) return false;
  for(const label of value.split(".").filter(part=>part.startsWith("xn--"))){
    const decoded=domainToUnicode(label);
    if(!decoded||decoded===label||domainToASCII(decoded)!==label)return false;
  }
  // Reject alternate IPv4 spellings and invalid DNS/IDNA labels consistently.
  try { return new URL("https://" + value).hostname === value; } catch { return false; }
}
// Offline declaration preflight only. This cannot attest to actual Cloudflare
// resource ownership, TLS, deployed bindings, secret isolation or request security.
// Never include credentials or customer records in the manifest.
export function validateInstallationManifest(manifest) {
  if (manifest?.schemaVersion === 2) return validatePortableInstallationManifest(manifest);
  const errors = [];
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const check = (condition, path, reason) => { if (!condition) errors.push(`${path}: ${reason}`); return condition; };
  const exact = (value, keys, path) => {
    if (!check(object(value), path, "expected object")) return false;
    for (const key of Object.keys(value)) if (!keys.includes(key)) errors.push(`${path}: unexpected field`);
    return true;
  };
  const slug = value => typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
  const hostname = canonicalInstallationDnsHostname;
  const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
  const kvId = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  const packageId = value => typeof value === "string" && value.length <= 150 && /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(value);
  if (!exact(manifest, ["schemaVersion","tenants"], "manifest")) return { ok:false, errors };
  check(manifest.schemaVersion === 1,"schemaVersion","unsupported version");
  if (!check(Array.isArray(manifest.tenants) && manifest.tenants.length > 0,"tenants","expected nonempty array")) return {ok:false, errors};
  const owners = new Map();
  const unique = (kind, value, owner, path, allowSameOwner=false) => {
    const key = `${kind}:${value}`;
    const prior = owners.get(key);
    if (prior !== undefined && !(allowSameOwner && prior === owner)) errors.push(`${path}: duplicate ${kind} assignment`);
    else owners.set(key, owner);
  };
  const bucketKeys = ["CUSTOMER_DOCUMENTS","BRAND_ASSETS","BACKUPS","MOBILE_APP_DOWNLOADS"];
  for (const [i,tenant] of manifest.tenants.entries()) {
    const p = `tenants[${i}]`;
    if (!exact(tenant,["tenantId","workerName","domains","databaseId","cacheNamespaceId","buckets","credentialScope","whiteLabelAppId"],p)) continue;
    const field = (key, valid, kind) => {
      const value=tenant[key];
      if (check(valid(value),`${p}.${key}`,"invalid identifier")) unique(kind,value,i,`${p}.${key}`);
    };
    field("tenantId",slug,"tenant");
    field("workerName",slug,"worker");
    field("databaseId",uuid,"D1");
    field("cacheNamespaceId",kvId,"KV");
    field("credentialScope",slug,"credential scope");
    if (tenant.whiteLabelAppId !== undefined) field("whiteLabelAppId",packageId,"Android application ID");
    if (check(Array.isArray(tenant.domains) && tenant.domains.length > 0,`${p}.domains`,"expected nonempty array")) {
      for (const [j,host] of tenant.domains.entries()) {
        const path=`${p}.domains[${j}]`;
        if (check(hostname(host),path,"expected canonical lowercase DNS hostname (no URL, wildcard, port, IP or trailing dot)")) unique("hostname",host,i,path);
      }
    }
    if (exact(tenant.buckets,bucketKeys,`${p}.buckets`)) {
      for (const key of bucketKeys) {
        const path=`${p}.buckets.${key}`, name=tenant.buckets[key];
        if (check(slug(name) && name.length>=3 && name.length<=63,path,"invalid bucket name")) {
          // Existing documents and brand assets may alias inside one installation,
          // but a bucket may never be assigned to two different tenants.
          const alias = key === "BRAND_ASSETS" && name === tenant.buckets.CUSTOMER_DOCUMENTS;
          unique("R2 bucket",name,i,path,alias);
        }
      }
    }
  }
  return {ok:errors.length===0, errors};
}

// Schema v2 adds an explicit provider and immutable installation identity.
// Local storage IDs are opaque declared resource identities, not D1 IDs,
// paths, passwords or proof that storage is private. No host operations occur.
function validatePortableInstallationManifest(manifest) {
  const errors=[], object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
  const check=(ok,path,reason)=>{if(!ok)errors.push(path+": "+reason);return ok;};
  const exact=(v,keys,p)=>{if(!check(object(v),p,"expected object"))return false;
    for(const k of Object.keys(v))if(!keys.includes(k))errors.push(p+": unexpected field");return true;};
  const match=(v,re)=>typeof v==="string"&&re.exec(v)?.[0]===v;
  const slug=v=>match(v,/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
  const uuid=v=>match(v,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)&&v!=="00000000-0000-0000-0000-000000000000";
  const appId=v=>typeof v==="string"&&v.length<=150&&match(v,/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/);
  const dns=canonicalInstallationDnsHostname;
  const ipv4=v=>typeof v==="string"&&v.split(".").length===4&&v.split(".").every(x=>match(x,/^(0|[1-9][0-9]{0,2})$/)&&Number(x)<=255)&&Number(v.split(".")[0])>0&&Number(v.split(".")[0])<224;
  const privateIp=v=>{if(!ipv4(v))return false;const [a,b]=v.split(".").map(Number);return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168);};
  const done=()=>({ok:errors.length===0,deployAllowed:false,errors});
  if(!exact(manifest,["schemaVersion","tenants"],"manifest"))return done();
  if(!check(Array.isArray(manifest.tenants)&&manifest.tenants.length>0,"tenants","expected nonempty array"))return done();
  const shared=["provider","installationId","tenantId","credentialScope","whiteLabelAppId"];
  const cf=["workerName","domains","databaseId","cacheNamespaceId","buckets"];
  const local=["hostId","os","architecture","endpoint","storage"];
  const objectKeys=["CUSTOMER_DOCUMENTS","BRAND_ASSETS","BACKUPS","MOBILE_APP_DOWNLOADS"];
  const assignments=new Set(),cloudflare=[];
  const claim=(kind,v,p)=>{const key=kind+":"+v;if(assignments.has(key))errors.push(p+": duplicate "+kind+" assignment");else assignments.add(key);};
  const field=(v,valid,kind,p)=>{if(check(valid(v),p,"invalid identifier"))claim(kind,v,p);};
  for(const [i,t] of manifest.tenants.entries()){
    const p="tenants["+i+"]";
    if(!check(object(t),p,"expected object"))continue;
    if(!check(t.provider==="cloudflare"||t.provider==="self_hosted",p+".provider","unsupported provider"))continue;
    exact(t,[...shared,...(t.provider==="cloudflare"?cf:local)],p);
    field(t.installationId,uuid,"installation",p+".installationId");
    field(t.tenantId,slug,"tenant",p+".tenantId");
    field(t.credentialScope,slug,"credential scope",p+".credentialScope");
    if(t.whiteLabelAppId!==undefined)field(t.whiteLabelAppId,appId,"Android application ID",p+".whiteLabelAppId");
    if(t.provider==="cloudflare"){
      const {provider,installationId,...legacy}=t;
      cloudflare.push({legacy,p});
      if(Array.isArray(t.domains))for(const d of t.domains)if(dns(d))claim("hostname",d,p+".domains");
      continue;
    }
    field(t.hostId,uuid,"host",p+".hostId");
    check(t.os==="ubuntu",p+".os","unsupported operating system");
    check(["arm64","amd64"].includes(t.architecture),p+".architecture","unsupported architecture");
    if(exact(t.endpoint,["scheme","host","port"],p+".endpoint")){
      const {scheme,host,port}=t.endpoint;
      check(scheme==="https",p+".endpoint.scheme","trusted TLS required");
      check(Number.isSafeInteger(port)&&port>=1&&port<=65535,p+".endpoint.port","invalid port");
      if(check(dns(host)||ipv4(host),p+".endpoint.host","expected canonical DNS or IPv4")){
        if(dns(host))claim("hostname",host,p+".endpoint.host");
        else if(!privateIp(host))claim("public endpoint",host+":"+port,p+".endpoint.host");
      }
    }
    if(exact(t.storage,["sqliteId","kvId","objects"],p+".storage")){
      field(t.storage.sqliteId,uuid,"local storage",p+".storage.sqliteId");
      field(t.storage.kvId,uuid,"local storage",p+".storage.kvId");
      if(exact(t.storage.objects,objectKeys,p+".storage.objects"))for(const k of objectKeys)field(t.storage.objects[k],uuid,"local storage",p+".storage.objects."+k);
    }
  }
  // Reuse the existing exact Cloudflare validation, rather than introducing
  // another D1/KV/R2 validation rule set. IDs cannot replace local storage.
  if(cloudflare.length){
    const legacy=validateInstallationManifest({schemaVersion:1,tenants:cloudflare.map(x=>x.legacy)});
    for(const e of legacy.errors)errors.push(e.replace(/^tenants\[(\d+)\]/,(_,i)=>cloudflare[Number(i)].p));
  }
  return done();
}

// Central release review (Issue #819): offline declarations, not provider evidence.
function parseProductReleaseVersion(v) {
  if(typeof v!=="string"||v.length>64)return null;
  const m=/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/.exec(v);
  if(!m||m[0]!==v)return null;
  const parts=m.slice(1,4).map(Number),beta=m[4]===undefined?null:Number(m[4]);
  return parts.every(Number.isSafeInteger)&&(beta===null||Number.isSafeInteger(beta))?{parts,beta}:null;
}
export function compareProductReleaseVersions(left,right) {
  const a=parseProductReleaseVersion(left),b=parseProductReleaseVersion(right);
  if(!a||!b)return null;
  for(let i=0;i<3;i++)if(a.parts[i]!==b.parts[i])return a.parts[i]<b.parts[i]?-1:1;
  if(a.beta===b.beta)return 0;
  if(a.beta===null)return 1;
  if(b.beta===null)return -1;
  return a.beta<b.beta?-1:1;
}
export function reviewCloudflareReleaseTransition(input) {
  // Offline declaration review only. Never accepts authority to deploy.
  const {intent,observed,target,evidence}=input||{};
  const errors=[],check=(ok,reason)=>{if(!ok)errors.push(reason)};
  const slug=v=>typeof v==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
  const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
  const digest=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
  const sha=v=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
  const schema=v=>Number.isSafeInteger(v)&&v>=0;
  const compatible=(r,n)=>schema(r?.schemaMin)&&schema(r?.schemaMax)&&schema(n)&&r.schemaMin<=n&&n<=r.schemaMax;
  const identity=r=>!!parseProductReleaseVersion(r?.version)&&sha(r?.sourceSha)&&digest(r?.artifactSha256)&&uuid(r?.workerVersionId);
  const active=observed?.release;
  check(["update","rollback"].includes(intent?.operation),"invalid-operation");
  check(["stable","beta"].includes(intent?.channel),"invalid-channel");
  check(slug(intent?.tenantId)&&slug(intent?.workerName)&&intent.tenantId===observed?.tenantId&&intent.tenantId===target?.tenantId&&intent.workerName===observed?.workerName&&intent.workerName===target?.workerName,"tenant-worker-mismatch");
  check(uuid(intent?.expectedDeploymentId)&&intent.expectedDeploymentId===observed?.deploymentId,"stale-deployment");
  check(observed?.operationInProgress===false,"operation-in-progress-or-unknown");
  check(identity(active)&&identity(target),"invalid-release-identity");
  check(digest(intent?.expectedArtifactSha256)&&intent.expectedArtifactSha256===target?.artifactSha256&&intent?.targetVersion===target?.version,"target-identity-mismatch");
  check(digest(observed?.bindingFingerprint)&&observed.bindingFingerprint===target?.bindingFingerprint,"binding-mismatch");
  check(target?.approved===true&&target?.signatureVerified===true&&target?.securityBlocked===false,"target-not-approved-verified-safe");
  check(evidence?.bindingOwnershipVerified===true&&evidence?.backupVerified===true&&evidence?.targetHealthChecksPassed===true&&evidence?.recoveryControllerHealthy===true,"missing-preflight-evidence");
  if(intent?.channel==="stable")check(parseProductReleaseVersion(target?.version)?.beta===null,"prerelease-on-stable-channel");
  const order=compareProductReleaseVersions(target?.version,active?.version),current=observed?.schemaVersion,planned=intent?.plannedSchemaVersion;
  check(schema(current)&&schema(planned)&&planned>=current,"schema-regression-or-invalid");
  check(compatible(active,current)&&compatible(target,planned),"schema-incompatible");
  if(intent?.operation==="update"){
    check(order===1,"update-not-newer");
    check(evidence?.activeHealthChecksPassed===true,"active-health-not-verified-for-update");
    check(active?.knownGood===true&&active?.securityBlocked===false&&compatible(active,planned),"no-safe-current-code-fallback");
    if(schema(current)&&schema(planned)&&planned>current)check(evidence?.additiveMigrationVerified===true,"migration-not-verified-additive");
  }else if(intent?.operation==="rollback"){
    check(order===-1&&target?.knownGood===true,"rollback-target-not-previous-known-good");
    check(planned===current,"rollback-must-not-revert-data-schema");
  }
  return {eligibleForReview:errors.length===0,deployAllowed:false,errors};
}

// Signed product catalog verification. The controller must supply a pinned public
// key and durable anti-replay state; this is not a deployment authorization.
export async function verifySignedReleaseCatalog({payload,signature,publicKey,now,previous}={}) {
  const deny=reason=>({ok:false,reason,deployAllowed:false});
  const integer=v=>Number.isSafeInteger(v)&&v>=0;
  const hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
  const exact=(v,keys)=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  if(!integer(now)||!exact(previous,["sequence","digest"])||!integer(previous.sequence)||
    (previous.sequence===0?previous.digest!==null:!hex(previous.digest,64)))return deny("invalid-trusted-state");
  if(!(payload instanceof Uint8Array)||payload.length===0||payload.length>262144||!(signature instanceof Uint8Array)||signature.length!==64)return deny("invalid-envelope");
  if(publicKey?.type!=="public"||publicKey.algorithm?.name!=="ECDSA"||publicKey.algorithm?.namedCurve!=="P-256"||!publicKey.usages?.includes("verify"))return deny("invalid-trusted-key");
  // Copy before the first await: the checked bytes must be the parsed bytes.
  const bytes=new Uint8Array(payload),sig=new Uint8Array(signature);
  try {
    if(!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},publicKey,sig,bytes))return deny("signature-invalid");
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
    const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes),catalog=JSON.parse(raw);
    if(JSON.stringify(catalog)!==raw||!exact(catalog,["product","schemaVersion","sequence","issuedAt","expiresAt","releases"])||catalog.product!=="jupiterbd-erp"||catalog.schemaVersion!==1||!integer(catalog.sequence)||catalog.sequence===0)return deny("invalid-catalog");
    if(catalog.sequence<previous.sequence||(catalog.sequence===previous.sequence&&digest!==previous.digest))return deny("catalog-replay-or-conflict");
    if(!integer(catalog.issuedAt)||!integer(catalog.expiresAt)||catalog.issuedAt>now||catalog.expiresAt<=now||catalog.expiresAt-catalog.issuedAt>604800)return deny("catalog-time-invalid");
    if(!Array.isArray(catalog.releases)||catalog.releases.length===0||catalog.releases.length>256)return deny("invalid-releases");
    const versions=new Set();
    for(const release of catalog.releases){
      if(!exact(release,["version","sourceSha","artifactSha256","schemaMin","schemaMax","securityBlocked"])||!parseProductReleaseVersion(release.version)||!hex(release.sourceSha,40)||!hex(release.artifactSha256,64)||!integer(release.schemaMin)||!integer(release.schemaMax)||release.schemaMin>release.schemaMax||typeof release.securityBlocked!=="boolean"||versions.has(release.version))return deny("invalid-release");
      versions.add(release.version);Object.freeze(release);
    }
    Object.freeze(catalog.releases);Object.freeze(catalog);
    return {ok:true,catalog,digest,deployAllowed:false};
  } catch {return deny("catalog-verification-failed");}
}


// Join the authenticated catalog to the exact proposed transition. This is a
// read-only controller preflight: provider observations, approval, backup and
// binding evidence must come from the independent controller, not HTTP input.
export async function reviewSignedCloudflareReleaseTransition({transition,catalogEnvelope}={}) {
  const denied=(reason)=>({eligibleForReview:false,deployAllowed:false,errors:[reason]});
  if(!transition||typeof transition!=="object")return denied("invalid-transition");
  // Snapshot trusted observations before asynchronous verification so the
  // reviewed target cannot change while signature verification is in flight.
  let snapshot;
  try {snapshot=structuredClone(transition)} catch {return denied("invalid-transition")}
  const signed=await verifySignedReleaseCatalog(catalogEnvelope);
  if(!signed.ok)return denied("signed-catalog:"+signed.reason);
  const exactRelease=(release)=>{
    const entry=signed.catalog.releases.find(r=>r.version===release?.version);
    return !!entry&&["sourceSha","artifactSha256","schemaMin","schemaMax","securityBlocked"].every(k=>entry[k]===release[k]);
  };
  if(!exactRelease(snapshot.target))return denied("target-not-in-signed-catalog");
  if(!exactRelease(snapshot.observed?.release))return denied("active-not-in-signed-catalog");
  // A caller boolean cannot substitute for the actual signed bytes. Approval,
  // provider mapping, and known-good evidence are still distinct requirements.
  snapshot.target.signatureVerified=true;
  const review=reviewCloudflareReleaseTransition(snapshot);
  return {...review,catalogSequence:signed.catalog.sequence,catalogDigest:signed.digest};
}
