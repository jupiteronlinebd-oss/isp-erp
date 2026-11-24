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
