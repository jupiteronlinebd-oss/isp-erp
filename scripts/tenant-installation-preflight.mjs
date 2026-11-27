// Offline declaration preflight only. This cannot attest to actual Cloudflare
// resource ownership, TLS, deployed bindings, secret isolation or request security.
// Never include credentials or customer records in the manifest.
export function validateInstallationManifest(manifest) {
  const errors = [];
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const check = (condition, path, reason) => { if (!condition) errors.push(`${path}: ${reason}`); return condition; };
  const exact = (value, keys, path) => {
    if (!check(object(value), path, "expected object")) return false;
    for (const key of Object.keys(value)) if (!keys.includes(key)) errors.push(`${path}: unexpected field`);
    return true;
  };
  const slug = value => typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
  const hostname = value => {
    if (typeof value !== "string" || value.length > 253 || !value.includes(".") ||
      !/[a-z]/.test(value.split(".").at(-1)) || !value.split(".").every(slug)) return false;
    // Reject alternate IPv4 spellings that the WHATWG URL parser normalizes.
    try { return new URL("https://" + value).hostname === value; } catch { return false; }
  };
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

// Central release review (Issue #819): offline declarations, not provider evidence.
function parseProductReleaseVersion(v) {
  if(typeof v!=="string"||v.length>64)return null;
  const m=/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/.exec(v);
  if(!m)return null;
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
  check(evidence?.bindingOwnershipVerified===true&&evidence?.backupVerified===true&&evidence?.healthChecksPassed===true,"missing-preflight-evidence");
  if(intent?.channel==="stable")check(parseProductReleaseVersion(target?.version)?.beta===null,"prerelease-on-stable-channel");
  const order=compareProductReleaseVersions(target?.version,active?.version),current=observed?.schemaVersion,planned=intent?.plannedSchemaVersion;
  check(schema(current)&&schema(planned)&&planned>=current,"schema-regression-or-invalid");
  check(compatible(active,current)&&compatible(target,planned),"schema-incompatible");
  if(intent?.operation==="update"){
    check(order===1,"update-not-newer");
    check(active?.knownGood===true&&active?.securityBlocked===false&&compatible(active,planned),"no-safe-current-code-fallback");
    if(schema(current)&&schema(planned)&&planned>current)check(evidence?.additiveMigrationVerified===true,"migration-not-verified-additive");
  }else if(intent?.operation==="rollback"){
    check(order===-1&&target?.knownGood===true,"rollback-target-not-previous-known-good");
    check(planned===current,"rollback-must-not-revert-data-schema");
  }
  return {eligibleForReview:errors.length===0,deployAllowed:false,errors};
}
