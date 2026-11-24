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
