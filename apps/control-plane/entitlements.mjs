// Pure, fail-closed policy for ordinary licensed features. Not wired to live routes.
export function evaluateModuleAccess(tenantId, moduleKey, record, nowMs) {
  // Inputs MUST come from the trusted registry, never a request body or client flags.
  // No authorization or payment/renewal bypass is implied by a successful result.
  if (typeof tenantId !== "string" || !tenantId || typeof moduleKey !== "string" || !moduleKey ||
      !Number.isSafeInteger(nowMs) || nowMs < 0) return {allowed:false,reason:"invalid_context"};
  if (!record || record.tenantId !== tenantId || record.moduleKey !== moduleKey) return {allowed:false,reason:"missing_grant"};
  if (record.state !== "active") return {allowed:false,reason:"inactive_tenant"};
  if (!Number.isSafeInteger(record.startsAtMs) || record.startsAtMs < 0 ||
      !["trial","monthly","yearly","lifetime","custom"].includes(record.term)) return {allowed:false,reason:"invalid_license"};
  if (record.term === "lifetime") {
    if (record.expiresAtMs !== null) return {allowed:false,reason:"invalid_license"};
  } else if (!Number.isSafeInteger(record.expiresAtMs) || record.expiresAtMs <= record.startsAtMs) {
    return {allowed:false,reason:"invalid_license"};
  }
  if (nowMs < record.startsAtMs || (record.expiresAtMs !== null && nowMs >= record.expiresAtMs)) return {allowed:false,reason:"license_inactive"};
  if (record.enabled !== 1) return {allowed:false,reason:"module_disabled"};
  return {allowed:true,reason:"granted"};
}

export function evaluateCapacity(tenantId, resourceKey, limitRecord, currentCount, increment=1) {
  // A preflight only: actual creation requires atomic capacity reservation.
  if (!Number.isSafeInteger(currentCount)||currentCount<0||!Number.isSafeInteger(increment)||increment<=0||
      !Number.isSafeInteger(currentCount+increment)) return false;
  if (!limitRecord || limitRecord.tenantId!==tenantId || limitRecord.resourceKey!==resourceKey) return false;
  const max=limitRecord.maxCount;
  return max===null || (Number.isSafeInteger(max)&&max>=0&&currentCount+increment<=max);
}

// The independent controller supplies installation identity from its own
// verified binding/registry context, never from an ERP request body or cookie.
// Do not bind CONTROL_DB to an untrusted tenant Worker.
const installationSlug=v=>typeof v==="string"&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
const moduleSlug=v=>typeof v==="string"&&/^[a-z][a-z0-9_]{0,63}$/.test(v);
function validInstallationIdentity(identity){
 if(!identity||!installationSlug(identity.tenantId)||!installationSlug(identity.workerName)||typeof identity.hostname!=="string"||identity.hostname.length>253)return false;
 const host=identity.hostname,labels=host.split(".");
 return labels.length>=2&&labels.every(installationSlug)&&/[a-z]/.test(labels.at(-1));
}
// Read one consistent registry snapshot; fail closed on unavailable registry,
// unverified domain, wrong installation, unknown module, or missing grant.
export async function readRegisteredModuleAccess(db,identity,moduleKey,nowMs=Date.now()){
 const deny=reason=>({allowed:false,reason});
 if(!db||typeof db.prepare!=="function"||!validInstallationIdentity(identity)||!moduleSlug(moduleKey)||!Number.isSafeInteger(nowMs)||nowMs<0)return deny("invalid_context");
 const {tenantId,workerName,hostname}=identity;
 try{
  const row=await db.prepare("SELECT t.tenant_id AS tenantId,t.state,l.term,l.starts_at_ms AS startsAtMs,l.expires_at_ms AS expiresAtMs,g.module_key AS moduleKey,g.enabled FROM saas_tenants t JOIN saas_resource_assignments a ON a.tenant_id=t.tenant_id AND a.kind='worker' AND a.resource_id=? JOIN saas_domains d ON d.tenant_id=t.tenant_id AND d.hostname=? AND d.verified_at_ms IS NOT NULL AND d.verified_at_ms<=? LEFT JOIN saas_licenses l ON l.tenant_id=t.tenant_id LEFT JOIN saas_module_grants g ON g.tenant_id=t.tenant_id AND g.module_key=? WHERE t.tenant_id=?").bind(workerName,hostname,nowMs,moduleKey,tenantId).first();
  if(!row)return deny("installation_unverified");
  return evaluateModuleAccess(tenantId,moduleKey,row,nowMs);
 }catch{return deny("registry_unavailable")}
}
// Master Admin's existing pending settings page uses the very same policy
// helper to show why configured ON does not mean effective access.
export function summarizeConfiguredModules(config,nowMs=Date.now()){
 const keys=config?.keys;
 if(!Array.isArray(keys)||!keys.length||keys.length>100||new Set(keys).size!==keys.length||!keys.every(moduleSlug))return {configured:0,eligible:0,total:0};
 const t=config.tenant,l=config.license;
 let configured=0,eligible=0;
 for(const moduleKey of keys){
  const enabled=config.grants?.[moduleKey];
  if(enabled===1)configured++;
  if(evaluateModuleAccess(t?.tenant_id,moduleKey,{tenantId:t?.tenant_id,moduleKey,state:t?.state,term:l?.term,startsAtMs:l?.starts_at_ms,expiresAtMs:l?.expires_at_ms,enabled},nowMs).allowed)eligible++;
 }
 return {configured,eligible,total:keys.length};
}
