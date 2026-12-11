import { ACTIVE_BILLING_CUSTOMER_SQL } from "./billing-eligibility";

export const CLIENT_DIRECTORY_VIEWS = ["all","active","pending","inactive","free","personal","left"] as const;
export type ClientDirectoryView = typeof CLIENT_DIRECTORY_VIEWS[number];

export function clientDirectoryView(value: unknown): ClientDirectoryView | null {
  return CLIENT_DIRECTORY_VIEWS.find(view=>view===value) ?? null;
}

const service="lower(trim(coalesce(c.status,'')))";
const billing="lower(trim(coalesce(c.billing_status,'')))";
const type="lower(trim(coalesce(c.client_type,'')))";
export const ORDINARY_CLIENT_DIRECTORY_SQL="lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'";

// Exclusive reporting buckets for current rows, never policy for router writes.
// A recorded Left decision wins. Explicit nonbillable and legacy Free/Personal
// type overrides win over lifecycle status; Active follows actual invoice eligibility.
export const CLIENT_DIRECTORY_CURRENT_STATUS_SQL=`CASE
  WHEN ${service}='left' OR ${billing}='left' THEN 'left'
  WHEN ${billing} IN ('free','personal') THEN ${billing}
  WHEN ${type} IN ('free','personal') THEN ${type}
  WHEN ${billing} IN ('pending','inactive') THEN ${billing}
  WHEN ${service} IN ('pending','inactive') THEN ${service}
  WHEN ${ACTIVE_BILLING_CUSTOMER_SQL} THEN 'active'
  WHEN ${service} IN ('blocked','deactivated','suspended') THEN ${service}
  WHEN ${billing} IN ('blocked','deactivated','suspended') THEN ${billing}
  ELSE 'unclassified' END`;

export function clientDirectoryViewSql(view: ClientDirectoryView): string {
  const validated=clientDirectoryView(view);
  if(!validated) return "0=1";
  return validated==="all" ? "1=1" : validated==="active" ? ACTIVE_BILLING_CUSTOMER_SQL : `(${CLIENT_DIRECTORY_CURRENT_STATUS_SQL})='${validated}'`;
}
